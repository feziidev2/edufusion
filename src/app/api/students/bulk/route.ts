import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const STATUSES = ["Active", "Inactive", "Transferred", "Alumni"];
const SECTIONS = ["A", "B", "C", "D"];
const OPERATIONS = ["status", "section", "promote", "delete"];

type RowPacket = { affectedRows?: number };

const nextGrade = (grade: string) => {
  const number = Number(grade.match(/\d+/)?.[0] ?? 0);
  if (!number) return grade;
  return number >= 12 ? "" : `Grade ${number + 1}`;
};

export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const operation = text(body?.operation, 20);
  const value = text(body?.value, 60);
  const studentIds = Array.isArray(body?.studentIds) ? body.studentIds.map((id) => text(id, 32)).filter(Boolean).slice(0, 500) : [];

  if (!studentIds.length) return NextResponse.json({ error: "Select at least one student." }, { status: 400 });
  if (!OPERATIONS.includes(operation)) return NextResponse.json({ error: "Unknown bulk operation." }, { status: 400 });
  if (operation === "status" && !STATUSES.includes(value)) return NextResponse.json({ error: "Invalid status value." }, { status: 400 });
  if (operation === "section" && !SECTIONS.includes(value)) return NextResponse.json({ error: "Invalid section value." }, { status: 400 });

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    let updated = 0;

    if (operation === "status") {
      const [result] = await connection.query(`UPDATE students SET status = ? WHERE admission_no IN (?)`, [value, studentIds]);
      updated = (result as RowPacket).affectedRows ?? 0;
    } else if (operation === "section") {
      const [result] = await connection.query(`UPDATE students SET section = ? WHERE admission_no IN (?)`, [value, studentIds]);
      updated = (result as RowPacket).affectedRows ?? 0;
    } else if (operation === "delete") {
      await connection.query(`DELETE FROM student_transfer_tc WHERE admission_no IN (?)`, [studentIds]);
      const [result] = await connection.query(`DELETE FROM students WHERE admission_no IN (?)`, [studentIds]);
      updated = (result as RowPacket).affectedRows ?? 0;
    } else {
      const rows = (await connection.query(`SELECT admission_no, grade FROM students WHERE admission_no IN (?)`, [studentIds]))[0] as unknown as Array<{ admission_no: string; grade: string }>;
      for (const row of rows) {
        const next = nextGrade(row.grade);
        if (!next) {
          const [result] = await connection.query(`UPDATE students SET status = 'Alumni' WHERE admission_no = ?`, [row.admission_no]);
          updated += (result as RowPacket).affectedRows ?? 0;
        } else {
          const [result] = await connection.query(`UPDATE students SET grade = ? WHERE admission_no = ?`, [next, row.admission_no]);
          updated += (result as RowPacket).affectedRows ?? 0;
        }
      }
    }

    await connection.commit();
    return NextResponse.json({ updated });
  } catch (error) {
    console.error("Bulk operation failed:", error);
    await connection.rollback();
    return NextResponse.json({ error: "Bulk operation could not be completed." }, { status: 500 });
  } finally {
    connection.release();
  }
}
