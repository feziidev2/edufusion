import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Reporting Area > Class Wise Basic Reports (PRD).
 *
 *   "Campus/session/class/status select > enrolled students, capacity,
 *    gender totals aur class contacts generate. Historical date par
 *    enrollment effective dates use hon. Count click se roster khule."
 *
 * Contract:
 *  - Read-only aggregation over student_enrollments joined to students
 *    and sections. Cancelled/withdrawn/transferred/completed enrollments
 *    are excluded from the official totals by default.
 *  - The as-of date is visibly labeled: only enrollments created on or
 *    before that date count, so a historical snapshot is reproducible.
 *  - Drill-down returns the roster for a clicked (class, section).
 *  - Export is restricted to admin.
 */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const campus = text(url.searchParams.get("campus"), 100);
  const session = text(url.searchParams.get("session"), 40);
  const className = text(url.searchParams.get("className"), 60);
  const status = text(url.searchParams.get("status"), 20) || "Active";
  // Student Information groups students on leave with active students. A profile
  // can be marked as transferred before its enrollment row is updated.
  const activeProfileFilter = status === "Active" ? "AND s.status IN ('Active', 'On Leave')" : "";
  const asOfDate = text(url.searchParams.get("asOfDate"), 10) || new Date().toISOString().slice(0, 10);
  const detail = url.searchParams.get("detail"); // "class|section"
  const sectionId = Number(url.searchParams.get("sectionId"));
  const exportCsv = url.searchParams.get("export") === "1";

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    /* --------------------------- drill-down roster --------------------------- */
    if (detail) {
      const [cls, sec] = detail.split("|");
      const rows = (await q(
        `SELECT se.admission_no AS admissionNo, se.roll_number AS rollNumber, s.full_name AS fullName,
                s.gender, s.guardian_name AS guardianName, s.guardian_mobile AS guardianMobile,
                s.campus, se.status, DATE_FORMAT(se.created_at, '%Y-%m-%d') AS enrolledAt
           FROM student_enrollments se
           LEFT JOIN students s ON s.admission_no = se.admission_no
          WHERE se.class_name = ? AND se.section_name = ? AND se.campus = ?
            AND se.status = ? AND DATE(se.created_at) <= ?
            ${activeProfileFilter}
            ${session ? "AND se.session_name = ?" : ""}
            ${sectionId > 0 ? "AND se.section_id = ?" : ""}
          ORDER BY se.roll_number, se.admission_no`,
        [cls, sec, campus || "Main Campus", status, asOfDate, ...(session ? [session] : []), ...(sectionId > 0 ? [sectionId] : [])],
      )) as Record<string, unknown>[];
      return NextResponse.json({
        roster: (rows as Record<string, unknown>[]).map((r) => ({
          admissionNo: String(r.admissionNo),
          rollNumber: String(r.rollNumber || ""),
          fullName: String(r.fullName || ""),
          gender: String(r.gender || ""),
          guardianName: String(r.guardianName || ""),
          guardianMobile: String(r.guardianMobile || ""),
          campus: String(r.campus || ""),
          status: String(r.status),
          enrolledAt: String(r.enrolledAt || "").slice(0, 10),
        })),
      });
    }

    /* --------------------------- export (restricted) --------------------------- */
    if (exportCsv) {
      if (user.role !== "admin") {
        return NextResponse.json({ error: "Report export needs admin permission." }, { status: 403 });
      }
      const rows = (await q(
        `SELECT se.class_name AS className, se.section_name AS sectionName, se.campus,
                COUNT(*) AS enrolled,
                SUM(CASE WHEN s.gender = 'Male' THEN 1 ELSE 0 END) AS male,
                SUM(CASE WHEN s.gender = 'Female' THEN 1 ELSE 0 END) AS female,
                SUM(CASE WHEN s.gender = 'Other' THEN 1 ELSE 0 END) AS other,
                sec.student_capacity AS capacity
           FROM student_enrollments se
           LEFT JOIN students s ON s.admission_no = se.admission_no
           LEFT JOIN sections sec ON sec.id = se.section_id
          WHERE se.status = ? AND DATE(se.created_at) <= ?
            ${activeProfileFilter}
            ${campus ? "AND se.campus = ?" : ""}
            ${session ? "AND se.session_name = ?" : ""}
            ${className ? "AND se.class_name = ?" : ""}
          GROUP BY se.class_name, se.section_name, se.campus, sec.student_capacity
          ORDER BY se.class_name, se.section_name`,
        [status, asOfDate, ...(campus ? [campus] : []), ...(session ? [session] : []), ...(className ? [className] : [])],
      )) as Record<string, unknown>[];
      const header = "Class,Section,Campus,Enrolled,Capacity,Male,Female,Other";
      const body = (rows as Record<string, unknown>[])
        .map((r) => `${r.className},${r.sectionName},"${r.campus}",${r.enrolled},${r.capacity ?? ""},${r.male},${r.female},${r.other}`)
        .join("\n");
      const csv = header + "\n" + body + "\n";
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="class-wise-basic-report.csv"`,
        },
      });
    }

    /* --------------------------- main report --------------------------- */
    const sections = (await q("SELECT id, class_id, name, student_capacity, status FROM sections WHERE status = 'Active' ORDER BY name")) as Record<string, unknown>[];
    const sectionMap: Record<number, Record<string, unknown>> = {};
    for (const sec of sections as { id: number }[]) sectionMap[Number(sec.id)] = sec;

    const rows = (await q(
      `SELECT se.class_name AS className, se.section_name AS sectionName, se.campus, se.section_id AS sectionId,
              COUNT(*) AS enrolled,
              SUM(CASE WHEN s.gender = 'Male' THEN 1 ELSE 0 END) AS male,
              SUM(CASE WHEN s.gender = 'Female' THEN 1 ELSE 0 END) AS female,
              SUM(CASE WHEN s.gender = 'Other' THEN 1 ELSE 0 END) AS other
         FROM student_enrollments se
         LEFT JOIN students s ON s.admission_no = se.admission_no
        WHERE se.status = ? AND DATE(se.created_at) <= ?
          ${activeProfileFilter}
          ${campus ? "AND se.campus = ?" : ""}
          ${session ? "AND se.session_name = ?" : ""}
          ${className ? "AND se.class_name = ?" : ""}
        GROUP BY se.class_name, se.section_name, se.campus, se.section_id
        ORDER BY se.class_name, se.section_name`,
      [status, asOfDate, ...(campus ? [campus] : []), ...(session ? [session] : []), ...(className ? [className] : [])],
    )) as Record<string, unknown>[];

    /* class teacher contact per section */
    const sectionIds = (rows as { sectionId: number }[]).map((r) => Number(r.sectionId)).filter(Boolean);
    const teacherMap: Record<number, { name: string; mobile: string }> = {};
    if (sectionIds.length) {
      const secs = (await q(
        `SELECT sec.id, st.first_name, st.last_name, st.mobile
           FROM sections sec LEFT JOIN staff st ON st.id = sec.class_teacher_id
          WHERE sec.id IN (${sectionIds.map(() => "?").join(",")})`,
        sectionIds,
      )) as Record<string, unknown>[];
      for (const s of secs as { id: number; first_name: string; last_name: string; mobile: string }[]) {
        teacherMap[Number(s.id)] = { name: `${s.first_name || ""} ${s.last_name || ""}`.trim(), mobile: String(s.mobile || "") };
      }
    }

    const reportRows = (rows as Record<string, unknown>[]).map((r) => {
      const secId = Number(r.sectionId);
      const cap = sectionMap[secId]?.student_capacity ?? null;
      const enrolled = Number(r.enrolled) || 0;
      const teacher = teacherMap[secId] || { name: "", mobile: "" };
      return {
        className: String(r.className),
        sectionName: String(r.sectionName),
        campus: String(r.campus),
        sectionId: secId,
        enrolled,
        capacity: cap === null ? null : Number(cap),
        utilization: cap ? Math.round((enrolled / Number(cap)) * 100) : null,
        male: Number(r.male) || 0,
        female: Number(r.female) || 0,
        other: Number(r.other) || 0,
        classTeacher: teacher.name,
        classTeacherMobile: teacher.mobile,
      };
    });

    /* filter options */
    const campuses = (await q("SELECT DISTINCT campus FROM student_enrollments ORDER BY campus")) as Record<string, unknown>[];
    const sessions = (await q("SELECT DISTINCT session_name FROM student_enrollments ORDER BY session_name")) as Record<string, unknown>[];
    // Include configured classes without enrollments and historical names used by older records.
    const classNames = (await q(
      "SELECT name AS className FROM classes UNION SELECT class_name FROM student_enrollments",
    )) as { className: string }[];

    const totals = {
      classes: new Set(reportRows.map((r) => r.className)).size,
      sections: reportRows.length,
      enrolled: reportRows.reduce((a, r) => a + r.enrolled, 0),
      capacity: reportRows.reduce((a, r) => a + (r.capacity || 0), 0),
      male: reportRows.reduce((a, r) => a + r.male, 0),
      female: reportRows.reduce((a, r) => a + r.female, 0),
      other: reportRows.reduce((a, r) => a + r.other, 0),
    };

    return NextResponse.json({
      dateBasis: "Counts enrollments created by the as-of date with the selected enrollment status. Active also requires the current student profile to be Active or On Leave.",
      asOfDate,
      filters: { campus, session, className, status },
      options: {
        campuses: (campuses as { campus: string }[]).map((c) => c.campus),
        sessions: (sessions as { session_name: string }[]).map((s) => s.session_name),
        classNames: classNames.map((c) => c.className).sort((a, b) => a.localeCompare(b, "en-PK", { numeric: true })),
        statuses: ["Active", "Completed", "Transferred", "Withdrawn"],
      },
      rows: reportRows,
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("class wise basic report failed", err);
    return NextResponse.json({ error: "The class wise basic report could not be generated." }, { status: 500 });
  }
}
