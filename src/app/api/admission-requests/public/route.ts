import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  REQUEST_SOURCES,
  isoDate,
  text,
} from "@/lib/admission-requests";

const year = () => new Date().getFullYear();

async function nextRequestNo(conn: Awaited<ReturnType<typeof db.getConnection>>): Promise<string> {
  const rows = (await conn.query(
    "SELECT request_no AS no FROM admission_requests WHERE request_no LIKE ? ORDER BY request_no DESC LIMIT 1",
    [`REQ-${year()}-%`],
  ))[0] as { no: string }[];
  const current = rows[0]?.no?.match(/(\d+)$/)?.[1];
  return `REQ-${year()}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

/**
 * GET /api/admission-requests/public — unauthenticated bootstrap for the
 * public admission form (/apply): active classes + campuses only.
 */
export async function GET() {
  try {
    const [classRows, settingsRows] = await Promise.all([
      db
        .query("SELECT name FROM classes WHERE status = 'Active' ORDER BY name")
        .then(([rows]) => rows as { name: string }[]),
      db
        .query("SELECT setting_value FROM school_settings WHERE setting_key = 'campuses' LIMIT 1")
        .then(([rows]) => rows as { setting_value: string }[]),
    ]);
    const campuses = (settingsRows[0]?.setting_value ?? "Main Campus")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    return NextResponse.json({
      classes: classRows.map((r) => ({ name: r.name })),
      campuses: campuses.length ? campuses : ["Main Campus"],
    });
  } catch (error) {
    console.error("Public admission boot failed:", error);
    return NextResponse.json({ error: "Admission form could not be loaded." }, { status: 500 });
  }
}

/**
 * POST /api/admission-requests/public — public admission form / parent portal
 * intake. No session required. Only the Public Form / Parent Portal sources
 * are accepted here; staff walk-in intake stays behind auth (POST /api/admission-requests).
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid admission request payload." }, { status: 400 });
  }

  const studentName = text(body.studentName, 160);
  const desiredClass = text(body.desiredClass, 60);
  const guardianName = text(body.guardianName, 160);
  const guardianMobile = text(body.guardianMobile, 30);

  if (!studentName) return NextResponse.json({ error: "Student name is required." }, { status: 400 });
  if (!desiredClass) return NextResponse.json({ error: "Desired class is required." }, { status: 400 });
  if (!guardianName) return NextResponse.json({ error: "Guardian name is required." }, { status: 400 });
  if (!guardianMobile) return NextResponse.json({ error: "Guardian mobile is required." }, { status: 400 });
  if (!/^[+\d][\d\s-]{6,}$/.test(guardianMobile)) {
    return NextResponse.json({ error: "Guardian mobile looks invalid." }, { status: 400 });
  }

  const rawSource = text(body.source, 40) || "Public Form";
  const source = ["Public Form", "Parent Portal"].includes(rawSource) ? rawSource : "Public Form";
  if (!REQUEST_SOURCES.includes(source)) {
    return NextResponse.json({ error: "Invalid request source." }, { status: 400 });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const requestNo = await nextRequestNo(connection);
    const result = (await connection.query(
      `INSERT INTO admission_requests
         (request_no, status, student_name, date_of_birth, gender, desired_class, campus,
          previous_school, guardian_name, guardian_relation, guardian_mobile, guardian_email,
          address, source, created_by)
       VALUES (:requestNo, 'New', :studentName, :dateOfBirth, :gender, :desiredClass, :campus,
               :previousSchool, :guardianName, :guardianRelation, :guardianMobile, :guardianEmail,
               :address, :source, :createdBy)`,
      {
        requestNo,
        studentName,
        dateOfBirth: isoDate(body.dateOfBirth),
        gender: text(body.gender, 20),
        desiredClass,
        campus: text(body.campus, 100) || "Main Campus",
        previousSchool: text(body.previousSchool, 180),
        guardianName,
        guardianRelation: text(body.guardianRelation, 40) || "Guardian",
        guardianMobile,
        guardianEmail: text(body.guardianEmail, 150),
        address: text(body.address, 255),
        source,
        createdBy: source,
      },
    ))[0] as { insertId: number };

    await connection.query(
      `INSERT INTO admission_request_events (request_id, actor, event, to_status, note)
       VALUES (:requestId, :actor, 'created', 'New', :note)`,
      { requestId: result.insertId, actor: source, note: `Request received via ${source}.` },
    );

    await connection.commit();
    return NextResponse.json({ id: result.insertId, requestNo, status: "New" }, { status: 201 });
  } catch (error) {
    await connection.rollback();
    console.error("Public admission request failed:", error);
    return NextResponse.json({ error: "Admission request could not be submitted." }, { status: 500 });
  } finally {
    connection.release();
  }
}
