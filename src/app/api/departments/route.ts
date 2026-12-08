import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const validStatuses = new Set(["Active", "Archived"]);

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const scope = campusScope(request, "d.campus");
  try {
    const [rows] = await db.query(
      `SELECT d.id, d.name, d.code, d.campus, COALESCE(d.head, '') AS head,
              COALESCE(d.description, '') AS description, d.status,
              COUNT(s.id) AS staffCount,
              DATE_FORMAT(d.created_at, '%Y-%m-%d') AS createdAt
       FROM departments d
       LEFT JOIN staff s ON s.department_id = d.id
       ${scope.sql ? `WHERE ${scope.sql}` : ""}
       GROUP BY d.id, d.name, d.code, d.campus, d.head, d.description, d.status, d.created_at
       ORDER BY d.name, d.campus`,
      scope.values,
    );
    return NextResponse.json(rows);
  } catch (error) {
    console.error("Departments query failed:", error);
    return NextResponse.json({ error: "Departments could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid department payload." }, { status: 400 });

  const name = text(body.name, 120);
  const code = text(body.code, 30).toUpperCase();
  const campus = text(body.campus, 100);
  if (!name) return NextResponse.json({ error: "Department name is required." }, { status: 400 });
  if (!code) return NextResponse.json({ error: "Department code is required." }, { status: 400 });
  if (!campus) return NextResponse.json({ error: "Campus scope is required." }, { status: 400 });

  try {
    const [result] = await db.query(
      `INSERT INTO departments (name, code, campus, head, description, status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [name, code, campus, text(body.head, 120) || null,
       text(body.description, 255) || null, validStatuses.has(String(body.status)) ? String(body.status) : "Active"],
    );
    return NextResponse.json({ id: Number((result as { insertId?: number }).insertId), name, code }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "That department code already exists for this campus." }, { status: 409 });
    }
    console.error("Department creation failed:", error);
    return NextResponse.json({ error: "Department could not be created." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const id = Number(body?.id);
  const name = text(body?.name, 120);
  const code = text(body?.code, 30).toUpperCase();
  const campus = text(body?.campus, 100);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A valid department is required." }, { status: 400 });
  if (!name || !code) return NextResponse.json({ error: "Department name and code are required." }, { status: 400 });
  if (!campus) return NextResponse.json({ error: "Campus scope is required." }, { status: 400 });

  try {
    const [result] = await db.query(
      `UPDATE departments SET name = ?, code = ?, campus = ?, head = ?, description = ?, status = ? WHERE id = ?`,
      [name, code, campus, text(body?.head, 120) || null,
       text(body?.description, 255) || null, validStatuses.has(String(body?.status)) ? String(body?.status) : "Active", id],
    );
    if (!(result as { affectedRows?: number }).affectedRows) return NextResponse.json({ error: "Department not found." }, { status: 404 });
    return NextResponse.json({ id });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "That department code already exists for this campus." }, { status: 409 });
    }
    console.error("Department update failed:", error);
    return NextResponse.json({ error: "Department could not be updated." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(new URL(request.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "A valid department is required." }, { status: 400 });

  try {
    const [assigned] = await db.query("SELECT COUNT(*) AS total FROM staff WHERE department_id = ?", [id]);
    if (Number((assigned as { total: number }[])[0]?.total ?? 0) > 0) {
      return NextResponse.json({ error: "This department has linked staff. Reassign them or archive the department instead." }, { status: 409 });
    }
    const [result] = await db.query("DELETE FROM departments WHERE id = ?", [id]);
    if (!(result as { affectedRows?: number }).affectedRows) return NextResponse.json({ error: "Department not found." }, { status: 404 });
    return NextResponse.json({ deleted: true });
  } catch (error) {
    console.error("Department deletion failed:", error);
    return NextResponse.json({ error: "Department could not be deleted." }, { status: 500 });
  }
}
