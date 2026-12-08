import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { INQUIRY_SOURCES } from "@/lib/admission-inquiries";
import {
  ADMITTED_STATUSES,
  CLOSED_APPLICATION_STATUSES,
  PENDING_APPLICATION_STATUSES,
  isReportView,
  sanitizeFilters,
  type ReportFilters,
  type ReportView,
} from "@/lib/admission-reports";
import { campusScope } from "@/lib/campus-scope";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;

/** conn.query returns [rows, fields]; the codebase convention is to cast [0]. */
const q = (result: unknown) => (result as [unknown])[0];

type Clause = { sql: string; values: (string | number)[] };

/**
 * Merges a base cohort clause with extra conditions. Always builds a valid
 * WHERE (never a leading `AND` when the base clause is empty).
 */
function where(base: Clause, extraConditions: string[], extraValues: (string | number)[] = []): Clause {
  const conditions = [...(base.sql ? [base.sql] : []), ...extraConditions];
  return { sql: conditions.length ? conditions.join(" AND ") : "", values: [...base.values, ...extraValues] };
}

/** Renders a clause as `WHERE ...` or an empty string. */
const asWhere = (clause: Clause) => (clause.sql ? `WHERE ${clause.sql}` : "");

/**
 * WHERE builder for the INQUIRY cohort. The inquiry funnel, the conversion
 * rate and the conversion-time averages are all computed from exactly this
 * set, so the denominator can never drift.
 */
function inquiryWhere(filters: ReportFilters, scopeSql: string, scopeValues: (string | number)[], alias = "i") {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (scopeSql) {
    conditions.push(scopeSql.replace(/\bi\.campus\b/g, `${alias}.campus`));
    values.push(...scopeValues);
  }
  // The inquiry cohort date window is its received date.
  if (filters.applicationFrom) {
    conditions.push(`DATE(${alias}.created_at) >= ?`);
    values.push(filters.applicationFrom);
  }
  if (filters.applicationTo) {
    conditions.push(`DATE(${alias}.created_at) <= ?`);
    values.push(filters.applicationTo);
  }
  if (filters.campus) {
    conditions.push(`${alias}.campus = ?`);
    values.push(filters.campus);
  }
  if (filters.className) {
    conditions.push(`${alias}.desired_class = ?`);
    values.push(filters.className);
  }
  if (filters.source) {
    conditions.push(`${alias}.source = ?`);
    values.push(filters.source);
  }
  if (filters.officer) {
    conditions.push(`${alias}.assigned_officer = ?`);
    values.push(filters.officer);
  }
  if (filters.status) {
    conditions.push(`${alias}.status = ?`);
    values.push(filters.status);
  }
  return { sql: conditions.length ? conditions.join(" AND ") : "", values };
}

/** WHERE builder for the APPLICATION cohort. */
function applicationWhere(filters: ReportFilters, scopeSql: string, scopeValues: (string | number)[]) {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (scopeSql) {
    conditions.push(scopeSql);
    values.push(...scopeValues);
  }
  if (filters.applicationFrom) {
    conditions.push("DATE(a.created_at) >= ?");
    values.push(filters.applicationFrom);
  }
  if (filters.applicationTo) {
    conditions.push("DATE(a.created_at) <= ?");
    values.push(filters.applicationTo);
  }
  if (filters.admissionFrom) {
    conditions.push("a.admission_date >= ?");
    values.push(filters.admissionFrom);
  }
  if (filters.admissionTo) {
    conditions.push("a.admission_date <= ?");
    values.push(filters.admissionTo);
  }
  if (filters.campus) {
    conditions.push("a.campus = ?");
    values.push(filters.campus);
  }
  if (filters.session) {
    conditions.push("a.session_name = ?");
    values.push(filters.session);
  }
  if (filters.className) {
    conditions.push("a.class_name = ?");
    values.push(filters.className);
  }
  if (filters.source) {
    conditions.push("a.admission_source = ?");
    values.push(filters.source);
  }
  if (filters.status) {
    conditions.push("a.status = ?");
    values.push(filters.status);
  }
  return { sql: conditions.length ? conditions.join(" AND ") : "", values };
}

const num = (value: unknown) => Number(value ?? 0);
const day = (value: number | null) => (value == null ? null : Math.round(value * 10) / 10);

/** GET /api/admission-reports â€” filter options for the report screen. */
export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const [campuses, sessions, classes, sourceRows, officerRows, applicationSources] = await Promise.all([
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => r as { name: string }[]),
      db.query("SELECT name FROM academic_years ORDER BY start_date DESC").then(([r]) => r as { name: string }[]),
      db.query("SELECT name FROM classes WHERE status = 'Active' ORDER BY name").then(([r]) => r as { name: string }[]),
      db.query("SELECT DISTINCT source FROM admission_inquiries ORDER BY source").then(([r]) => r as { source: string }[]),
      db
        .query(
          `SELECT DISTINCT name FROM (
             SELECT assigned_officer AS name FROM admission_inquiries WHERE assigned_officer IS NOT NULL AND assigned_officer <> ''
             UNION
             SELECT created_by AS name FROM admissions WHERE created_by IS NOT NULL AND created_by <> ''
             UNION
             SELECT CONCAT(TRIM(first_name), ' ', TRIM(COALESCE(last_name, ''))) AS name FROM staff WHERE status = 'Active'
           ) t WHERE name <> '' ORDER BY name`,
        )
        .then(([r]) => r as { name: string }[]),
      db
        .query("SELECT DISTINCT admission_source FROM admissions WHERE admission_source IS NOT NULL AND admission_source <> '' ORDER BY admission_source")
        .then(([r]) => r as { admission_source: string }[]),
    ]);

    const sources = [...new Set([...INQUIRY_SOURCES, ...sourceRows.map((r) => r.source), ...applicationSources.map((r) => r.admission_source)])].sort();

    return NextResponse.json({
      campuses: campuses.map((r) => r.name),
      sessions: sessions.map((r) => r.name),
      classes: classes.map((r) => r.name),
      sources,
      officers: officerRows.map((r) => r.name),
    });
  } catch (error) {
    console.error("Admission report filters failed:", error);
    return NextResponse.json({ error: "Report filters could not be loaded." }, { status: 500 });
  }
}

type DrillPayload = { view?: unknown; key?: unknown };

/**
 * POST /api/admission-reports
 * body: { filters, view, drill?: { view, key } }
 *
 * Without `drill` it returns the summary for one view; with `drill` it returns
 * the underlying records behind a single number.
 */
export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid report payload." }, { status: 400 });
  }

  const filters = sanitizeFilters(body.filters && typeof body.filters === "object" ? (body.filters as Record<string, unknown>) : {});
  const drill = body.drill && typeof body.drill === "object" ? (body.drill as DrillPayload) : null;
  const view = String(drill?.view ?? body.view ?? "");

  if (!isReportView(view)) {
    return NextResponse.json({ error: "Unknown report view." }, { status: 400 });
  }
  const drillKey = drill ? String(drill.key ?? "") : "";

  const scope = campusScope(request, "campus");
  const conn: Conn = await db.getConnection();

  try {
    // Apply the same Converted rule the inquiry list uses, otherwise the funnel
    // and conversion rate would under-report until someone opened that screen.
    const { syncConvertedInquiries } = await import("@/lib/inquiry-conversion");
    await syncConvertedInquiries(conn);

    const inq = inquiryWhere(filters, scope.sql, scope.values);
    const app = applicationWhere(filters, scope.sql, scope.values);

    // ---------------------------- DRILL-DOWN -------------------------------
    if (drill) {
      return NextResponse.json(await drillDown(conn, view, drillKey, inq, app));
    }

    // ------------------------------ SUMMARY --------------------------------
    if (view === "inquiries-funnel") {
      const rows = q(await conn.query(
        `SELECT i.status, COUNT(*) AS n
           FROM admission_inquiries i
          ${inq.sql ? `WHERE ${inq.sql}` : ""}
          GROUP BY i.status
          ORDER BY FIELD(i.status, 'New','Contacted','Visit Scheduled','Assessment','Application Started','Converted','Not Interested','Closed')`,
        inq.values,
      )) as { status: string; n: number }[];
      const byStatus = new Map(rows.map((r) => [r.status, num(r.n)]));
      const total = rows.reduce((sum, r) => sum + num(r.n), 0);
      const stages = [
        "New", "Contacted", "Visit Scheduled", "Assessment", "Application Started",
        "Converted", "Not Interested", "Closed",
      ].map((status) => ({ status, count: byStatus.get(status) ?? 0 }));
      const converted = byStatus.get("Converted") ?? 0;
      return NextResponse.json({
        view,
        total,
        stages,
        // PRD: denominator is the inquiry cohort only.
        converted,
        conversionRate: total ? Math.round((converted / total) * 1000) / 10 : 0,
        denominatorNote: "Denominator = inquiries in this cohort only. Applications and active admissions are counted in their own views and are never added here.",
      });
    }

    if (view === "pending-documents") {
      const clause = where(
        app,
        [
          `a.status IN (${PENDING_APPLICATION_STATUSES.map(() => "?").join(", ")})`,
          "COALESCE(a.documents_complete, 0) = 0",
        ],
        [...PENDING_APPLICATION_STATUSES],
      );
      const rows = q(await conn.query(
        `SELECT a.status, COUNT(*) AS n
           FROM admissions a
          ${asWhere(clause)}
          GROUP BY a.status`,
        clause.values,
      )) as { status: string; n: number }[];
      const totals = q(await conn.query(
        `SELECT COUNT(*) AS n FROM admissions a ${asWhere(clause)}`,
        clause.values,
      )) as { n: number }[];
      return NextResponse.json({
        view,
        total: num(totals?.[0]?.n),
        stages: rows.map((r) => ({ status: r.status, count: num(r.n) })),
        note: "Applications still awaiting document clearance before approval.",
      });
    }

    if (view === "admitted-students") {
      const clause = where(app, [`a.status IN (${ADMITTED_STATUSES.map(() => "?").join(", ")})`], [...ADMITTED_STATUSES]);
      const rows = q(await conn.query(
        `SELECT a.class_name, COUNT(*) AS n
           FROM admissions a
          ${asWhere(clause)}
          GROUP BY a.class_name
          ORDER BY a.class_name`,
        clause.values,
      )) as { class_name: string; n: number }[];
      const totals = q(await conn.query(
        `SELECT COUNT(*) AS n FROM admissions a ${asWhere(clause)}`,
        clause.values,
      )) as { n: number }[];
      return NextResponse.json({
        view,
        total: num(totals?.[0]?.n),
        stages: rows.map((r) => ({ status: r.class_name || "Unassigned", count: num(r.n) })),
        note: "Applications whose student is Active â€” these are admissions, not the inquiry conversion denominator.",
      });
    }

    if (view === "closed-applications") {
      const clause = where(app, [`a.status IN (${CLOSED_APPLICATION_STATUSES.map(() => "?").join(", ")})`], [...CLOSED_APPLICATION_STATUSES]);
      const rows = q(await conn.query(
        `SELECT a.status, COUNT(*) AS n
           FROM admissions a
          ${asWhere(clause)}
          GROUP BY a.status`,
        clause.values,
      )) as { status: string; n: number }[];
      const totals = q(await conn.query(
        `SELECT COUNT(*) AS n FROM admissions a ${asWhere(clause)}`,
        clause.values,
      )) as { n: number }[];
      return NextResponse.json({
        view,
        total: num(totals?.[0]?.n),
        stages: rows.map((r) => ({ status: r.status, count: num(r.n) })),
        note: "Applications that ended without an active student.",
      });
    }

    if (view === "source-wise") {
      const rows = q(await conn.query(
        `SELECT COALESCE(NULLIF(a.admission_source, ''), 'Unattributed') AS source,
                SUM(a.status IN ('Active')) AS admitted,
                SUM(a.status IN ('Draft','Submitted','Under Review','Pending Documents','Changes Requested')) AS in_progress,
                SUM(a.status IN ('Rejected','Withdrawn')) AS closed,
                COUNT(*) AS total
           FROM admissions a
          ${asWhere(app)}
          GROUP BY source
          ORDER BY total DESC`,
        app.values,
      )) as { source: string; admitted: number; in_progress: number; closed: number; total: number }[];
      return NextResponse.json({
        view,
        total: rows.reduce((sum, r) => sum + num(r.total), 0),
        stages: rows.map((r) => ({
          status: r.source,
          count: num(r.total),
          admitted: num(r.admitted),
          inProgress: num(r.in_progress),
          closed: num(r.closed),
        })),
        note: "Split by application source. Admission outcomes per source â€” not part of the inquiry conversion rate.",
      });
    }

    // conversion-time â€” timing is measured on the inquiry cohort only.
    const convertedClause = where(inq, ["i.status = 'Converted'", "i.converted_at IS NOT NULL"]);
    const rows = q(await conn.query(
      `SELECT i.source,
              COUNT(*) AS converted,
              AVG(TIMESTAMPDIFF(DAY, DATE(i.created_at), DATE(i.converted_at))) AS avg_days,
              MIN(TIMESTAMPDIFF(DAY, DATE(i.created_at), DATE(i.converted_at))) AS min_days,
              MAX(TIMESTAMPDIFF(DAY, DATE(i.created_at), DATE(i.converted_at))) AS max_days
         FROM admission_inquiries i
        ${asWhere(convertedClause)}
        GROUP BY i.source
        ORDER BY avg_days IS NULL, avg_days ASC`,
      convertedClause.values,
    )) as { source: string; converted: number; avg_days: number | null; min_days: number | null; max_days: number | null }[];

    const overall = q(await conn.query(
      `SELECT COUNT(*) AS converted,
              AVG(TIMESTAMPDIFF(DAY, DATE(i.created_at), DATE(i.converted_at))) AS avg_days,
              MIN(TIMESTAMPDIFF(DAY, DATE(i.created_at), DATE(i.converted_at))) AS min_days,
              MAX(TIMESTAMPDIFF(DAY, DATE(i.created_at), DATE(i.converted_at))) AS max_days
         FROM admission_inquiries i
        ${asWhere(convertedClause)}`,
      convertedClause.values,
    )) as { converted: number; avg_days: number | null; min_days: number | null; max_days: number | null }[];

    const cohort = q(await conn.query(
      `SELECT COUNT(*) AS n FROM admission_inquiries i ${asWhere(inq)}`,
      inq.values,
    )) as { n: number }[];

    const inProgress = q(await conn.query(
      `SELECT COUNT(*) AS n FROM admission_inquiries i ${asWhere(where(inq, ["i.status = 'Application Started'"]))}`,
      inq.values,
    )) as { n: number }[];

    const cohortSize = num(cohort?.[0]?.n);
    const convertedCount = num(overall?.[0]?.converted);

    return NextResponse.json({
      view,
      total: convertedCount,
      cohort: cohortSize,
      converted: convertedCount,
      conversionRate: cohortSize ? Math.round((convertedCount / cohortSize) * 1000) / 10 : 0,
      inProgress: num(inProgress?.[0]?.n),
      avgDays: day(overall?.[0]?.avg_days == null ? null : Number(overall[0].avg_days)),
      minDays: overall?.[0]?.min_days == null ? null : Number(overall[0].min_days),
      maxDays: overall?.[0]?.max_days == null ? null : Number(overall[0].max_days),
      stages: rows.map((r) => ({
        status: r.source,
        count: num(r.converted),
        avgDays: day(r.avg_days == null ? null : Number(r.avg_days)),
        minDays: r.min_days == null ? null : Number(r.min_days),
        maxDays: r.max_days == null ? null : Number(r.max_days),
      })),
      denominatorNote: "Only Converted inquiries from the inquiry cohort are timed. Applications are not used here.",
    });
  } catch (error) {
    console.error("Admission report failed:", error);
    return NextResponse.json({ error: "The admission report could not be generated." }, { status: 500 });
  } finally {
    conn.release();
  }
}

/** Records behind one number in a report. */
async function drillDown(
  conn: Conn,
  view: ReportView,
  key: string,
  inq: { sql: string; values: (string | number)[] },
  app: { sql: string; values: (string | number)[] },
) {
  const inquiryColumns = `i.id, i.inquiry_no AS reference, i.contact_name AS party, i.student_name AS student,
      i.mobile, i.desired_class AS className, i.campus, i.source, i.status,
      i.assigned_officer AS officer, DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i') AS at,
      i.application_no AS applicationNo`;

  const applicationColumns = `a.id, a.application_no AS reference, COALESCE(a.full_name, '') AS party,
      a.full_name AS student, COALESCE(a.father_name, a.mother_name, a.guardian_name, '') AS mobile,
      a.class_name AS className, a.campus, COALESCE(a.admission_source, '') AS source, a.status,
      COALESCE(a.created_by, '') AS officer,
      DATE_FORMAT(COALESCE(a.admission_date, a.created_at), '%Y-%m-%d %H:%i') AS at,
      COALESCE(a.admission_no, '') AS applicationNo`;

  if (view === "inquiries-funnel" || view === "conversion-time") {
    const clause = where(inq, ["i.status = ?"], [key]);
    const rows = q(await conn.query(
      `SELECT ${inquiryColumns} FROM admission_inquiries i
        ${asWhere(clause)}
        ORDER BY i.created_at DESC LIMIT 500`,
      clause.values,
    )) as Record<string, unknown>[];
    return { view, key, records: rows.map(present) };
  }

  if (view === "source-wise") {
    const clause = where(app, ["COALESCE(NULLIF(a.admission_source, ''), 'Unattributed') = ?"], [key]);
    const rows = q(await conn.query(
      `SELECT ${applicationColumns} FROM admissions a
        ${asWhere(clause)}
        ORDER BY a.created_at DESC LIMIT 500`,
      clause.values,
    )) as Record<string, unknown>[];
    return { view, key, records: rows.map(present) };
  }

  // pending-documents / admitted-students / closed-applications share the
  // application cohort; the key is either a class name or a status.
  if (view === "admitted-students") {
    const clause = where(
      app,
      [
        `a.status IN (${ADMITTED_STATUSES.map(() => "?").join(", ")})`,
        "COALESCE(NULLIF(a.class_name, ''), 'Unassigned') = ?",
      ],
      [...ADMITTED_STATUSES, key],
    );
    const rows = q(await conn.query(
      `SELECT ${applicationColumns} FROM admissions a
        ${asWhere(clause)}
        ORDER BY a.created_at DESC LIMIT 500`,
      clause.values,
    )) as Record<string, unknown>[];
    return { view, key, records: rows.map(present) };
  }

  const allowed = view === "closed-applications" ? CLOSED_APPLICATION_STATUSES : PENDING_APPLICATION_STATUSES;
  const extra = [`a.status IN (${allowed.map(() => "?").join(", ")})`, "a.status = ?"];
  if (view === "pending-documents") extra.push("COALESCE(a.documents_complete, 0) = 0");
  const clause = where(app, extra, [...allowed, key]);
  const rows = q(await conn.query(
    `SELECT ${applicationColumns} FROM admissions a
    ${asWhere(clause)}
    ORDER BY a.created_at DESC LIMIT 500`,
    clause.values,
  )) as Record<string, unknown>[];
  return { view, key, records: rows.map(present) };
}

/** One drill-down row, normalized to the same shape for inquiries and applications. */
const present = (row: Record<string, unknown>) => ({
  id: Number(row.id),
  reference: String(row.reference ?? ""),
  party: String(row.party ?? ""),
  student: String(row.student ?? ""),
  mobile: String(row.mobile ?? ""),
  className: String(row.className ?? ""),
  campus: String(row.campus ?? ""),
  source: String(row.source ?? ""),
  status: String(row.status ?? ""),
  officer: String(row.officer ?? ""),
  at: String(row.at ?? ""),
  applicationNo: String(row.applicationNo ?? ""),
});
