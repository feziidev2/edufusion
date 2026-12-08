import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { STATUS_GROUPS, groupForStatus, isStudentStatus, text } from "@/lib/students";

type StudentRow = {
  admissionNo: string;
  fullName: string;
  profilePhoto: string | null;
  grade: string | null;
  section: string | null;
  campus: string | null;
  rollNumber: string | null;
  sessionName: string | null;
  status: string;
  guardianName: string | null;
  guardianMobile: string | null;
  fatherName: string | null;
  dateOfBirth: string | null;
  gender: string;
  primaryContact: string;
};

/**
 * GET /api/students
 *   ?q=        search by admission number, name or guardian mobile
 *   ?class=    exact class
 *   ?status=   exact status, or one of Active / Inactive / Left
 *   ?summary=1 counts per status bucket for the metric cards
 *
 * Scoped by the selected campus (PRD module 38). The live class/section comes
 * from the active enrollment so the list agrees with the roster.
 */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "s.campus");

  try {
    const conditions: string[] = [];
    const values: (string | number)[] = [];

    if (scope.sql) {
      conditions.push(scope.sql);
      values.push(...scope.values);
    }

    const q = text(params.get("q"), 100);
    if (q) {
      conditions.push("(s.admission_no LIKE ? OR s.full_name LIKE ? OR s.guardian_mobile LIKE ? OR s.guardian_name LIKE ?)");
      const like = `%${q}%`;
      values.push(like, like, like, like);
    }

    const className = text(params.get("class"), 60);
    if (className) {
      conditions.push("COALESCE(e.class_name, s.grade) = ?");
      values.push(className);
    }

    const status = text(params.get("status"), 40);
    if (status === "All" || !status) {
      // no status filter
    } else if ((STATUS_GROUPS as readonly string[]).includes(status)) {
      // Group buckets: "Left" is the human label for the terminal statuses.
      conditions.push(
        status === "Active"
          ? "s.status IN ('Active', 'On Leave')"
          : status === "Inactive"
            ? "s.status = 'Inactive'"
            : "s.status IN ('Transferred', 'Dropped', 'Alumni')",
      );
    } else if (isStudentStatus(status)) {
      conditions.push("s.status = ?");
      values.push(status);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const rows = (await db.query(
      `SELECT s.admission_no AS admissionNo,
              s.full_name AS fullName,
              s.profile_photo AS profilePhoto,
              COALESCE(e.class_name, s.grade) AS grade,
              COALESCE(e.section_name, s.section) AS section,
              e.session_name AS sessionName,
              s.campus,
              COALESCE(e.roll_number, s.roll_number) AS rollNumber,
              s.status,
              s.guardian_name AS guardianName,
              s.guardian_mobile AS guardianMobile,
              s.father_name AS fatherName,
              s.gender,
              -- DATE columns are formatted in SQL so MySQL returns a plain
              -- string. Letting mysql2 build a JS Date shifts the calendar day
              -- whenever the server timezone is not UTC.
              DATE_FORMAT(s.date_of_birth, '%Y-%m-%d') AS dateOfBirth,
              -- The students table keeps the primary contact on guardian_name /
              -- father_name only, so fall back through those rather than a
              -- mother_name column that does not exist.
              COALESCE(p.full_name, s.guardian_name, s.father_name, '—') AS primaryContact
         FROM students s
         LEFT JOIN student_enrollments e
                ON e.admission_no = s.admission_no AND e.status = 'Active'
         LEFT JOIN parent_accounts p
                ON p.id = s.primary_guardian_id
        ${where}
        ORDER BY s.full_name
        LIMIT 1000`,
      values,
    ))[0] as StudentRow[];

    const presented = rows.map((row) => {
      const rawStatus = String(row.status ?? "Active");
      return {
        admissionNo: String(row.admissionNo ?? ""),
        name: String(row.fullName ?? ""),
        photo: row.profilePhoto ?? "",
        className: String(row.grade ?? ""),
        section: String(row.section ?? ""),
        campus: String(row.campus ?? ""),
        rollNumber: String(row.rollNumber ?? ""),
        status: rawStatus,
        statusLabel: rawStatus === "Transferred" || rawStatus === "Dropped" ? "Left" : rawStatus,
        statusGroup: groupForStatus(rawStatus),
        primaryContact: String(row.primaryContact ?? "—"),
        guardianMobile: String(row.guardianMobile ?? ""),
        dateOfBirth: String(row.dateOfBirth ?? ""),
        gender: String(row.gender ?? ""),
        session: String(row.sessionName ?? ""),

        // Compatibility aliases for the older views in edufusion-app.tsx
        // (Promotion, Transfer/TC, ID Cards, Profile, Records) that still read
        // the original field names. New code should use the camelCase fields
        // above; these keep the existing screens working unchanged.
        id: String(row.admissionNo ?? ""),
        grade: String(row.grade ?? ""),
        father: String(row.primaryContact ?? "Guardian"),
        profilePhoto: row.profilePhoto ?? "",
      };
    });

    if (params.get("summary") === "1") {
      const buckets: Record<string, number> = { Active: 0, Inactive: 0, Left: 0 };
      for (const row of presented) buckets[row.statusGroup] += 1;
      return NextResponse.json({ total: presented.length, ...buckets });
    }

    return NextResponse.json(presented);
  } catch (error) {
    console.error("Student list query failed:", error);
    return NextResponse.json({ error: "Students could not be loaded." }, { status: 500 });
  }
}
