import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Stock & Inventory > Manage Categories (PRD).
 *
 *   "Category name, code, description aur Active > create/edit >
 *    products link. Linked category archive ya products reassign
 *    karke remove. Product count show."
 *
 * Contract:
 *  - There is NO delete. A category leaves the catalogue through
 *    ARCHIVE only. An archived category keeps its product history.
 *  - A category that products reference is archive-only (its name
 *    cannot be changed, otherwise the product.category string would
 *    silently reclassify). Products can be reassigned to another
 *    category via the reassign action.
 *  - Product count is shown per category.
 */

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const categories = (await q(
      `SELECT c.id, c.name, c.code, c.description, c.is_active, DATE_FORMAT(c.created_at, '%Y-%m-%d') AS created_at,
              (SELECT COUNT(*) FROM pos_products p WHERE p.category = c.name) AS productCount
         FROM pos_categories c
        ORDER BY c.is_active DESC, c.name`,
    )) as Record<string, unknown>[];
    const products = (await q(
      "SELECT id, barcode, name, category, selling_price, stock_qty, is_active FROM pos_products ORDER BY name",
    )) as Record<string, unknown>[];
    const campuses = (await q("SELECT DISTINCT campus FROM pos_products ORDER BY campus")) as { campus: string }[];

    return NextResponse.json({
      categories: (categories as Record<string, unknown>[]).map((c) => ({
        id: Number(c.id),
        name: String(c.name),
        code: String(c.code || ""),
        description: String(c.description || ""),
        isActive: Number(c.is_active) === 1,
        createdAt: String(c.created_at || "").slice(0, 10),
        productCount: Number(c.productCount) || 0,
        used: Number(c.productCount) > 0,
      })),
      products: (products as Record<string, unknown>[]).map((p) => ({
        id: Number(p.id),
        barcode: String(p.barcode),
        name: String(p.name),
        category: String(p.category),
        sellingPrice: Number(p.selling_price) || 0,
        stockQty: Number(p.stock_qty) || 0,
        isActive: Number(p.is_active) === 1,
      })),
      options: {
        campuses: campuses.map((c) => c.campus),
      },
      userRole: user.role,
    });
  } catch (err) {
    console.error("pos categories GET failed", err);
    return NextResponse.json({ error: "The categories could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      if (kind === "toggle") {
        const id = Number(body.id);
        if (!id) return NextResponse.json({ error: "No category selected." }, { status: 400 });
        const [rows] = await connection.query("SELECT id, name, is_active FROM pos_categories WHERE id = ? FOR UPDATE", [id]);
        const cat = (rows as { id: number; name: string; is_active: number }[])[0];
        if (!cat) return NextResponse.json({ error: "That category no longer exists." }, { status: 404 });
        const next = typeof body.isActive === "boolean" ? Number(body.isActive) : Number(cat.is_active) === 1 ? 0 : 1;
        await connection.query("UPDATE pos_categories SET is_active = ? WHERE id = ?", [next, id]);
        await connection.commit();
        return NextResponse.json({
          message: next === 1 ? `${cat.name} reactivated.` : `${cat.name} archived. Linked products keep their category.`,
        });
      }

      if (kind === "reassign") {
        const fromCategory = text(body.fromCategory, 60);
        const toCategory = text(body.toCategory, 60);
        if (!fromCategory || !toCategory) return NextResponse.json({ error: "Both categories are required." }, { status: 400 });
        const [rows] = await connection.query(
          `SELECT id, name, is_active, name = ? AS is_source, name = ? AS is_target
             FROM pos_categories WHERE name IN (?, ?) ORDER BY id FOR UPDATE`,
          [fromCategory, toCategory, fromCategory, toCategory],
        );
        const matches = rows as { id: number; name: string; is_active: number; is_source: number; is_target: number }[];
        const source = matches.find((row) => row.is_source);
        const target = matches.find((row) => row.is_target);
        if (!source) return NextResponse.json({ error: "The source category no longer exists." }, { status: 404 });
        if (!target || !target.is_active) {
          return NextResponse.json({ error: "The target category must be active." }, { status: 409 });
        }
        if (source.id === target.id) return NextResponse.json({ error: "Choose a different target category." }, { status: 400 });
        const [result] = await connection.query("UPDATE pos_products SET category = ? WHERE category = ?", [target.name, source.name]);
        const moved = (result as { affectedRows: number }).affectedRows;
        if (!moved) return NextResponse.json({ error: "The source category has no products to move." }, { status: 409 });
        await connection.commit();
        return NextResponse.json({
          message: `Moved ${moved} ${moved === 1 ? "product" : "products"} from ${source.name} to ${target.name}.`,
        });
      }

      if (kind !== "save") {
        return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
      }

      const id = Number(body.id) || 0;
      const name = text(body.name, 60);
      const code = text(body.code, 16).toUpperCase();
      const description = text(body.description, 255);
      if (!name) return NextResponse.json({ error: "The category name is required." }, { status: 400 });

      if (id) {
        const [rows] = await connection.query(
          "SELECT id, name FROM pos_categories WHERE id = ? FOR UPDATE",
          [id],
        );
        const existing = (rows as { id: number; name: string }[])[0];
        if (!existing) return NextResponse.json({ error: "That category no longer exists." }, { status: 404 });

        if (name !== existing.name) {
          const [linked] = await connection.query("SELECT id FROM pos_products WHERE category = ? LIMIT 1", [existing.name]);
          if ((linked as unknown[]).length) {
            return NextResponse.json({ error: "Move the linked products before renaming this category." }, { status: 409 });
          }
        }
        const [dup] = await connection.query("SELECT id FROM pos_categories WHERE name = ? AND id <> ?", [name, id]);
        if ((dup as unknown[]).length) {
          return NextResponse.json({ error: `A category named ${name} already exists.` }, { status: 409 });
        }
        await connection.query(
          "UPDATE pos_categories SET name = ?, code = ?, description = ? WHERE id = ?",
          [name, code, description, id],
        );
        await connection.commit();
        return NextResponse.json({ message: `${name} updated.` });
      }

      const [dup] = await connection.query("SELECT id FROM pos_categories WHERE name = ?", [name]);
      if ((dup as unknown[]).length) {
        return NextResponse.json({ error: `A category named ${name} already exists.` }, { status: 409 });
      }
      const [result] = await connection.query(
        `INSERT INTO pos_categories (name, code, description, is_active, created_by) VALUES (?, ?, ?, 1, ?)`,
        [name, code, description, actor],
      );
      await connection.commit();
      return NextResponse.json({ message: `${name} saved.`, id: Number((result as { insertId: number }).insertId) });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }
  } catch (err) {
    if ((err as { code?: string }).code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "A category with that name already exists." }, { status: 409 });
    }
    console.error("pos categories POST failed", err);
    return NextResponse.json({ error: "The category action could not be completed." }, { status: 500 });
  }
}
