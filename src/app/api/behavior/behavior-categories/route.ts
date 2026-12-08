import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Manage Student Behavior > Behavior Categories (PRD).
 *
 *   "Name*, positive/concern type*, default severity/points,
 *    allowed roles aur follow-up requirement > Save. Used category
 *    archive; default points update old incidents ke points na
 *    badle."
 *
 * Contract:
 *  - name + tone are REQUIRED; severity/points defaults, allowed
 *    roles (admin / staff / teacher) and follow-up flag optional.
 *  - duplicate name -> 409 (same pattern as POS categories).
 *  - DELETE does not exist: used (or any) category is ARCHIVED
 *    (is_active = 0), with restore to make it active again.
 *  - Default points / severity edits NEVER rewrite incidents:
 *    incidents store their own name/tone/severity/points snapshot at
 *    record time - the save path here touches behavior_categories
 *    only, so old incidents are immutable by construction.
 *  - tone is immutable once the category has recorded incidents
 *    (recorded incidents snapshot tone; flipping it would corrupt
 *    the positive/concern meaning of existing rows).
 */

type Rows = Record<string, unknown>[];

const KNOWN_ROLES = ["admin", "staff", "teacher"] as const;
const SEVERITIES = ["Low", "Medium", "High", "Critical"] as const;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const showArchived = url.searchParams.get("archived") === "1";

    const categories = (await q(
      `SELECT c.id, c.name, c.code, c.tone, c.default_severity, c.default_points,
              c.allowed_roles, c.followup_required, c.description, c.is_active, c.created_by,
              c.created_at, c.updated_at,
              (SELECT COUNT(*) FROM behavior_incidents i WHERE i.category_id = c.id) AS usage_count
         FROM behavior_categories c
        ORDER BY c.tone, c.name`,
    )) as Rows;

    const mapped = categories.map((cat) => ({
      id: Number(cat.id),
      name: String(cat.name),
      code: String(cat.code || ""),
      tone: String(cat.tone),
      defaultSeverity: String(cat.default_severity || "Low"),
      defaultPoints: Number(cat.default_points) || 0,
      allowedRoles: String(cat.allowed_roles || "").split(",").filter(Boolean),
      followupRequired: Number(cat.followup_required) === 1,
      description: String(cat.description || ""),
      isActive: Number(cat.is_active) === 1,
      createdBy: String(cat.created_by || ""),
      createdAt: String(cat.created_at).slice(0, 19).replace("T", " "),
      updatedAt: cat.updated_at ? String(cat.updated_at).slice(0, 19).replace("T", " ") : "",
      usageCount: Number(cat.usage_count) || 0,
    }));

    const totals = {
      count: mapped.length,
      active: mapped.filter((m) => m.isActive).length,
      archived: mapped.filter((m) => !m.isActive).length,
      positive: mapped.filter((m) => m.isActive && m.tone === "Positive").length,
      concern: mapped.filter((m) => m.isActive && m.tone === "Concern").length,
      used: mapped.filter((m) => m.usageCount > 0).length,
    };

    return NextResponse.json({
      categories: showArchived ? mapped : mapped.filter((m) => m.isActive),
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("behavior-categories GET failed", err);
    return NextResponse.json({ error: "Categories could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only an administrator may manage behavior categories." }, { status: 403 });
  }
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    /* ============ save-category (create or update) ============ */
    if (kind === "save-category") {
      const name = text(body.name, 120).trim();
      const code = text(body.code, 24).trim() || name.replace(/[^A-Za-z]/g, "").slice(0, 4).toUpperCase() || "BCAT";
      const tone = text(body.tone, 10).trim();
      const defaultSeverity = text(body.defaultSeverity, 10).trim() || "Low";
      const defaultPoints = Number(body.defaultPoints ?? 0);
      const roles = Array.isArray(body.allowedRoles) ? body.allowedRoles.map((r) => String(r).trim()) : ["admin", "staff"];
      const followup = body.followupRequired === true;
      const description = text(body.description, 255).trim();
      const categoryId = Number(body.categoryId ?? 0);

      if (!name) return bad("Category name is required.");
      if (!["Positive", "Concern"].includes(tone)) return bad("Positive ya Concern type zaroori hai.");
      if (!SEVERITIES.includes(defaultSeverity as (typeof SEVERITIES)[number])) {
        return bad("Default severity Low, Medium, High ya Critical honi chahiye.");
      }
      if (!Number.isSafeInteger(categoryId) || categoryId < 0) return bad("Choose a valid category.");
      if (!Number.isInteger(defaultPoints) || defaultPoints < -100 || defaultPoints > 100) return bad("Default points must be a whole number from -100 to 100.");
      if (!roles.length || roles.some((r) => !(KNOWN_ROLES as readonly string[]).includes(r))) return bad("Select at least one valid recording role.");
      const allowedRolesCsv = [...new Set(roles)].join(",");

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        if (categoryId) {
          const [exRows] = (await connection.query(
            "SELECT tone FROM behavior_categories WHERE id = ? FOR UPDATE",
            [categoryId],
          )) as unknown as [Rows];
          const existing = exRows[0];
          if (!existing) {
            await connection.rollback();
            return bad("That category no longer exists.");
          }
          if (existing.tone !== tone) {
            const [usedRows] = (await connection.query("SELECT 1 FROM behavior_incidents WHERE category_id = ? LIMIT 1", [categoryId])) as unknown as [Rows];
            if (usedRows.length) {
              await connection.rollback();
              return NextResponse.json({ error: "The type is locked because this category has been used in a recording." }, { status: 409 });
            }
          }
          await connection.query(
            `UPDATE behavior_categories
                SET name = ?, code = ?, tone = ?, default_severity = ?, default_points = ?,
                    allowed_roles = ?, followup_required = ?, description = ?, updated_at = NOW()
              WHERE id = ?`,
            [name, code, tone, defaultSeverity, defaultPoints, allowedRolesCsv, followup ? 1 : 0, description, categoryId],
          );
          await connection.commit();
          /* NOTE: ye update SIRF behavior_categories touch karta hai -
             incidents apne snapshot (name/tone/points) rakhte hain */
          return NextResponse.json({ message: `${name} updated.` });
        }

        await connection.query(
          `INSERT INTO behavior_categories (name, code, tone, default_severity, default_points, allowed_roles, followup_required, description, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [name, code, tone, defaultSeverity, defaultPoints, allowedRolesCsv, followup ? 1 : 0, description, actor],
        );
        await connection.commit();
        return NextResponse.json({
          message: `${name} saved.`,
        });
      } catch (err) {
        await connection.rollback();
        if ((err as { code?: string }).code === "ER_DUP_ENTRY") {
          return NextResponse.json({ error: `A category named "${name}" already exists.` }, { status: 409 });
        }
        throw err;
      } finally {
        connection.release();
      }
    }

    /* ============ archive / restore ============ */
    if (kind === "archive" || kind === "restore") {
      const categoryId = Number(body.categoryId) || 0;
      if (!Number.isSafeInteger(categoryId) || categoryId < 1) return bad("No category selected.");
      const target = kind === "archive" ? 0 : 1;
      const [result] = await db.query("UPDATE behavior_categories SET is_active = ?, updated_at = NOW() WHERE id = ?", [target, categoryId]);
      if (!(result as { affectedRows: number }).affectedRows) {
        const [rows] = await db.query("SELECT id FROM behavior_categories WHERE id = ?", [categoryId]);
        if (!(rows as Rows).length) return NextResponse.json({ error: "That category no longer exists." }, { status: 404 });
      }
      return NextResponse.json({
        message: kind === "archive"
          ? "Category archived. Existing incident records are available in the register."
          : "Category restored for new recordings.",
      });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("behavior-categories POST failed", err);
    return NextResponse.json({ error: "The category could not be saved." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
