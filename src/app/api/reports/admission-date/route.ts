import { NextResponse } from "next/server";
import { db, query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { reportCsvCell, schoolReportDates } from "@/lib/report-format";

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const exportCsv = url.searchParams.get("export") === "1";
  if (user.role !== "admin" && (exportCsv || user.role !== "staff")) {
    return NextResponse.json({ error: exportCsv ? "Report export needs admin permission." : "Admission report access is restricted." }, { status: 403 });
  }
  const dates = schoolReportDates(url.searchParams.get("fromDate"), url.searchParams.get("toDate"));
  if (!dates) {
    return NextResponse.json({ error: "Enter valid dates. From date must be on or before To date." }, { status: 400 });
  }
  const { fromDate, toDate } = dates;
  const campus = text(url.searchParams.get("campus"), 100);
  const className = text(url.searchParams.get("className"), 60);
  const status = text(url.searchParams.get("status"), 30);

  try {
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r);

    const scope = user.role === "admin" ? "" : "EXISTS (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = a.campus)";
    const scopeParams = scope ? [user.id] : [];
    const where: string[] = ["a.admission_date >= ?", "a.admission_date <= ?"];
    const params: unknown[] = [fromDate, toDate, ...scopeParams];
    if (scope) where.push(scope);
    if (campus) { where.push("a.campus = ?"); params.push(campus); }
    if (className) { where.push("a.class_name = ?"); params.push(className); }
    if (status) { where.push("a.status = ?"); params.push(status); }

    const rows = (await q(
      `SELECT a.id, a.application_no AS applicationNo, a.admission_no AS admissionNo, a.full_name AS fullName,
              a.gender, a.campus, a.session_name AS sessionName, DATE_FORMAT(a.admission_date, '%Y-%m-%d') AS admissionDate,
              a.class_name AS className, a.section_name AS sectionName, a.admission_type AS admissionType,
              a.admission_source AS source, a.status,
              DATE_FORMAT(a.submitted_at, '%Y-%m-%d') AS submittedAt, a.submitted_by AS submittedBy,
              DATE_FORMAT(a.approved_at, '%Y-%m-%d') AS approvedAt,
              CASE WHEN a.approved_at IS NOT NULL
                     AND (a.decision_at IS NULL OR a.decision_at = a.approved_at)
                THEN a.decision_by END AS approvedBy,
              DATE_FORMAT(a.activated_at, '%Y-%m-%d') AS activatedAt, a.activated_by AS activatedBy,
              a.created_by AS createdBy, DATE_FORMAT(a.created_at, '%Y-%m-%d') AS createdAt
         FROM admissions a
        WHERE ${where.join(" AND ")}
        ORDER BY a.admission_date DESC, a.id DESC`,
      params,
    )) as Record<string, unknown>[];

    const reportRows = (rows as Record<string, unknown>[]).map((r) => ({
      id: Number(r.id),
      applicationNo: String(r.applicationNo),
      admissionNo: r.admissionNo ? String(r.admissionNo) : "",
      fullName: String(r.fullName || ""),
      gender: String(r.gender || ""),
      campus: String(r.campus),
      sessionName: String(r.sessionName),
      admissionDate: String(r.admissionDate).slice(0, 10),
      className: String(r.className || ""),
      sectionName: String(r.sectionName || ""),
      admissionType: String(r.admissionType),
      source: String(r.source || ""),
      status: String(r.status),
      submittedAt: r.submittedAt ? String(r.submittedAt).slice(0, 10) : "",
      submittedBy: String(r.submittedBy || ""),
      approvedAt: r.approvedAt ? String(r.approvedAt).slice(0, 10) : "",
      approvedBy: String(r.approvedBy || ""),
      activatedAt: r.activatedAt ? String(r.activatedAt).slice(0, 10) : "",
      activatedBy: String(r.activatedBy || ""),
      createdBy: String(r.createdBy || ""),
      createdAt: String(r.createdAt || "").slice(0, 10),
    }));

    const totals = {
      applications: reportRows.length,
      activated: reportRows.filter((r) => r.activatedAt).length,
      approved: reportRows.filter((r) => r.approvedAt).length,
      submitted: reportRows.filter((r) => r.submittedAt).length,
    };

    if (exportCsv) {
      const header = "Application No,Admission No,Student,Campus,Session,Class,Section,Admission Date,Type,Source,Status,Submitted At,Submitted By,Approved At,Approved By,Activated At,Activated By";
      const body = reportRows
        .map((r) => [r.applicationNo, r.admissionNo, r.fullName, r.campus, r.sessionName,
          r.className, r.sectionName, r.admissionDate, r.admissionType, r.source, r.status,
          r.submittedAt, r.submittedBy, r.approvedAt, r.approvedBy, r.activatedAt, r.activatedBy]
          .map(reportCsvCell).join(","))
        .join("\n");
      const csv = header + "\n" + body + "\n";
      return new NextResponse(csv, {
        status: 200,
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="admission-date-report.csv"` },
      });
    }

    const optionsFor = async (column: "campus" | "session_name" | "class_name" | "status" | "admission_source") => {
      const rows = await query<{ value: string }>(
        `SELECT DISTINCT a.${column} AS value FROM admissions a
          WHERE a.${column} <> '' ${scope ? `AND ${scope}` : ""} ORDER BY value`,
        scopeParams,
      );
      return rows.map(({ value }) => value);
    };
    const [campuses, sessions, classNames, statuses, sources] = await Promise.all([
      optionsFor("campus"), optionsFor("session_name"), optionsFor("class_name"),
      optionsFor("status"), optionsFor("admission_source"),
    ]);
    return NextResponse.json({
      dateBasis: "The date range uses the recorded admission date. Submission, approval, and activation dates are shown separately.",
      fromDate,
      toDate,
      filters: { campus, className, status },
      options: { campuses, sessions, classNames, statuses, sources },
      rows: reportRows,
      totals,
      userRole: user.role,
    });
  } catch (err) {
    console.error("admission date report failed", err);
    return NextResponse.json({ error: "The admission date report could not be generated." }, { status: 500 });
  }
}
