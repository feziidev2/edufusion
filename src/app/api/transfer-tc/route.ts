import { NextResponse } from "next/server";
import { db, query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type TransferRow = {
  admissionNo: string;
  studentName: string;
  grade: string;
  section: string;
  actionType: "Transfer" | "TC";
  actionDate: string;
  destinationSchool: string | null;
  reason: string | null;
};

const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rows = await query<TransferRow>(
    `SELECT
      t.admission_no AS admissionNo,
      s.full_name AS studentName,
      s.grade,
      s.section,
      t.action_type AS actionType,
      DATE_FORMAT(t.action_date, '%Y-%m-%d') AS actionDate,
      t.destination_school AS destinationSchool,
      t.reason
    FROM student_transfer_tc t
    JOIN students s ON s.admission_no = t.admission_no
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT 25`,
  );

  return NextResponse.json(rows);
}

export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const studentIds = Array.isArray(body?.studentIds) ? body.studentIds.map((id) => text(id, 32)).filter(Boolean).slice(0, 100) : [];
  const actionType = body?.actionType === "TC" ? "TC" : body?.actionType === "Transfer" ? "Transfer" : "";
  const actionDate = text(body?.actionDate, 10);

  if (!studentIds.length || !actionType || !/^\d{4}-\d{2}-\d{2}$/.test(actionDate)) {
    return NextResponse.json({ error: "Select students, action, and valid date." }, { status: 400 });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `INSERT INTO student_transfer_tc (admission_no, action_type, action_date, destination_school, reason) VALUES ?`,
      [studentIds.map((admissionNo) => [admissionNo, actionType, actionDate, text(body?.destinationSchool, 180) || null, text(body?.reason, 255) || null])],
    );
    await connection.query(`UPDATE students SET status = 'Transferred' WHERE admission_no IN (?)`, [studentIds]);
    await connection.commit();
    return NextResponse.json({ updated: studentIds.length });
  } catch (error) {
    console.error("Transfer/TC save failed:", error);
    await connection.rollback();
    return NextResponse.json({ error: "Transfer / TC could not be saved." }, { status: 500 });
  } finally {
    connection.release();
  }
}
