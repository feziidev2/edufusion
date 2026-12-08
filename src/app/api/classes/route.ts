import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type ClassDetails = {
  order?: number;
  campus?: string;
  level?: string;
  group?: string;
  next?: string;
  setup?: boolean;
  final?: boolean;
};
type ClassRow = {
  id: number;
  name: string;
  code: string;
  status: "Active" | "Inactive";
  managementDetails: ClassDetails | string | null;
  archivedAt: string | null;
  sections: number;
  students: number;
};

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const classDefaults = (name: string) => {
  const grade = Number(name.match(/^Grade (\d+)$/)?.[1]);
  const level = ["Playgroup", "Nursery", "Kindergarten"].includes(name)
    ? "Early Years"
    : !Number.isInteger(grade) ? "Primary" : grade <= 5 ? "Primary" : grade <= 8 ? "Middle" : grade <= 10 ? "Secondary" : "Higher Secondary";
  const next = name === "Playgroup" ? "Nursery" : name === "Nursery" ? "Kindergarten"
    : name === "Kindergarten" ? "Grade 1" : grade === 12 ? "Graduate"
    : Number.isInteger(grade) ? `Grade ${grade + 1}` : "Not mapped";
  return { level, next, final: grade === 12 };
};
const detailsOf = (value: ClassRow["managementDetails"]): ClassDetails => {
  if (!value) return {};
  if (typeof value === "string") {
    try { return JSON.parse(value) as ClassDetails; } catch { return {}; }
  }
  return value;
};

export async function GET() {
  if (!(await getSessionUser()))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const [rows] = await db.query(
      `SELECT c.id,c.name,c.code,c.status,c.management_details AS managementDetails,
              DATE_FORMAT(c.archived_at,'%Y-%m-%d %H:%i') AS archivedAt,
              (SELECT COUNT(*) FROM sections sec WHERE sec.class_id=c.id AND sec.status='Active') AS sections,
              (SELECT COUNT(DISTINCT s.admission_no) FROM students s
               LEFT JOIN student_enrollments e ON e.admission_no=s.admission_no AND e.status='Active'
               WHERE COALESCE(e.class_name,s.grade)=c.name AND s.status IN ('Active','On Leave')) AS students
       FROM classes c ORDER BY c.id`,
    );
    const classes = (rows as ClassRow[]).map((row) => {
      const details = detailsOf(row.managementDetails);
      const defaults = classDefaults(row.name);
      return {
        id: row.id,
        name: row.name,
        code: row.code,
        status: row.archivedAt ? "Archived" : row.status,
        order: Number(details.order) || row.id,
        campus: details.campus || "All Campuses",
        level: details.level || defaults.level,
        group: details.group || (defaults.level === "Early Years" ? "Foundation" : defaults.level === "Primary" ? "Primary Core" : defaults.level === "Middle" ? "Middle Core" : "General"),
        next: details.next || defaults.next,
        setup: details.setup ?? Number(row.sections) > 0,
        final: details.final ?? defaults.final,
        sections: Number(row.sections),
        students: Number(row.students),
        referenced: Number(row.sections) > 0 || Number(row.students) > 0,
      };
    });
    return NextResponse.json({ classes });
  } catch (error) {
    console.error("Class directory failed:", error);
    return NextResponse.json({ error: "Classes could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid class data." }, { status: 400 });
  const id = Number(body.id || 0);
  const name = clean(body.name, 60);
  const code = clean(body.code, 32).toUpperCase();
  if (!name || !code || !/^[A-Z0-9_-]+$/.test(code) || (id && (!Number.isInteger(id) || id < 1)))
    return NextResponse.json({ error: "Valid class name and unique code are required." }, { status: 400 });
  const status = body.status === "Inactive" ? "Inactive" : "Active";
  const details: ClassDetails = {
    order: Math.min(999, Math.max(1, Number(body.order) || 1)),
    campus: clean(body.campus, 100) || "All Campuses",
    level: clean(body.level, 50) || "Primary",
    group: clean(body.group, 100) || "General",
    next: clean(body.next, 60) || "Not mapped",
    setup: Boolean(body.setup),
    final: Boolean(body.final),
  };
  try {
    if (id) {
      const [result] = await db.query(
        "UPDATE classes SET name=?,code=?,status=?,management_details=?,archived_at=NULL WHERE id=?",
        [name, code, status, JSON.stringify(details), id],
      );
      if (!(result as { affectedRows: number }).affectedRows)
        return NextResponse.json({ error: "Class not found." }, { status: 404 });
      return NextResponse.json({ id });
    }
    const [result] = await db.query(
      "INSERT INTO classes (name,code,status,management_details) VALUES (?,?,?,?)",
      [name, code, status, JSON.stringify(details)],
    );
    return NextResponse.json({ id: Number((result as { insertId: number }).insertId) }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY")
      return NextResponse.json({ error: "This class code already exists." }, { status: 409 });
    console.error("Class save failed:", error);
    return NextResponse.json({ error: "Class could not be saved." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id < 1 || !["archive", "restore"].includes(String(body?.action)))
    return NextResponse.json({ error: "Invalid class action." }, { status: 400 });
  try {
    const [result] = await db.query(
      body?.action === "archive"
        ? "UPDATE classes SET status='Inactive',archived_at=NOW() WHERE id=?"
        : "UPDATE classes SET status='Inactive',archived_at=NULL WHERE id=?",
      [id],
    );
    if (!(result as { affectedRows: number }).affectedRows)
      return NextResponse.json({ error: "Class not found." }, { status: 404 });
    return NextResponse.json({ id });
  } catch (error) {
    console.error("Class status change failed:", error);
    return NextResponse.json({ error: "Class could not be updated." }, { status: 500 });
  }
}
