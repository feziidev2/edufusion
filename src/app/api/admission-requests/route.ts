import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  PENDING_STATUSES,
  REQUEST_SELECT_COLUMNS,
  REQUEST_SOURCES,
  isRequestStatus,
  isoDate,
  presentRequest,
  text,
} from "@/lib/admission-requests";
import { campusScope } from "@/lib/campus-scope";

const year = () => new Date().getFullYear();

/** REQ-<year>-0001 style number, mirroring nextApplicationNo in lib/admissions. */
async function nextRequestNo(conn: Awaited<ReturnType<typeof db.getConnection>>): Promise<string> {
  const rows = (await conn.query(
    "SELECT request_no AS no FROM admission_requests WHERE request_no LIKE ? ORDER BY request_no DESC LIMIT 1",
    [`REQ-${year()}-%`],
  ))[0] as { no: string }[];
  const current = rows[0]?.no?.match(/(\d+)$/)?.[1];
  return `REQ-${year()}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

/**
 * GET /api/admission-requests            — list with q/status/source filters.
 * GET /api/admission-requests?summary=1  — dynamic menu badge counts only.
 *
 * Both are scoped by the selected campus (PRD module 38), so the badge and the
 * list always agree about which campus the user is looking at.
 */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "campus");
  try {
    if (params.get("summary") === "1") {
      const placeholders = PENDING_STATUSES.map(() => "?").join(", ");
      const [counts] = await db.query(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status IN (${placeholders}) THEN 1 ELSE 0 END) AS pending
         FROM admission_requests
         ${scope.sql ? `WHERE ${scope.sql}` : ""}`,
        // Status placeholders appear in the CASE, before the WHERE.
        [...PENDING_STATUSES, ...scope.values],
      );
      const row = (counts as { total: number; pending: number | null }[])[0] ?? { total: 0, pending: 0 };
      return NextResponse.json({ total: Number(row.total ?? 0), pendingCount: Number(row.pending ?? 0) });
    }

    const conditions: string[] = [];
    const values: (string | number)[] = [];
    const status = params.get("status") ?? "";
    const source = params.get("source") ?? "";
    const q = text(params.get("q"), 100);

    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }
    if (status && isRequestStatus(status)) {
      conditions.push("status = ?");
      values.push(status);
    }
    if (source && REQUEST_SOURCES.includes(source)) {
      conditions.push("source = ?");
      values.push(source);
    }
    if (q) {
      conditions.push("(student_name LIKE ? OR guardian_name LIKE ? OR guardian_mobile LIKE ? OR request_no LIKE ?)");
      const like = `%${q}%`;
      values.push(like, like, like, like);
    }

    const rows = await db.query(
      `SELECT ${REQUEST_SELECT_COLUMNS}
       FROM admission_requests
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY created_at DESC
       LIMIT 500`,
      values,
    ).then(([rows]) => rows as Record<string, unknown>[]);

    return NextResponse.json(rows.map(presentRequest));
  } catch (error) {
    console.error("Admission requests query failed:", error);
    return NextResponse.json({ error: "Admission requests could not be loaded." }, { status: 500 });
  }
}

/** POST /api/admission-requests — staff intake for a walk-in / phone parent. */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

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

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const requestNo = await nextRequestNo(connection);
    const source = REQUEST_SOURCES.includes(text(body.source, 40)) ? text(body.source, 40) : "Walk-In";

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
        createdBy: user.name,
      },
    ))[0] as { insertId: number };

    await connection.query(
      `INSERT INTO admission_request_events (request_id, actor, event, to_status, note)
       VALUES (:requestId, :actor, 'created', 'New', :note)`,
      { requestId: result.insertId, actor: user.name, note: `Request received via ${source}.` },
    );

    await connection.commit();
    return NextResponse.json({ id: result.insertId, requestNo, status: "New" }, { status: 201 });
  } catch (error) {
    await connection.rollback();
    console.error("Admission request creation failed:", error);
    return NextResponse.json({ error: "Admission request could not be created." }, { status: 500 });
  } finally {
    connection.release();
  }
}
