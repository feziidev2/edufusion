import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getSettings } from "@/lib/admissions";
import { campusScope } from "@/lib/campus-scope";
import {
  AGE_BUCKETS,
  COLUMNS,
  DEFAULT_COLUMNS,
  EXPORT_ROLES,
  MASK_LEVELS,
  SENSITIVE_COLUMNS,
  ageOn,
  isReportType,
  maskValue,
  text,
  type MaskLevel,
} from "@/lib/student-info-reports";

/** Expected client-side failures so they surface with their real status code. */
class ReportError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "ReportError";
  }
}

/** Kept in one place — it is the label used in both the gate and the report. */
const BIRTH_CERTIFICATE = "Birth Certificate / B-Form";

type FilterShape = {
  campus: string;
  session: string;
  className: string;
  status: string;
  gender: string;
  admissionFrom: string;
  admissionTo: string;
  missingDocuments: boolean;
};

function sanitizeFilters(body: Record<string, unknown>): FilterShape {
  const date = (value: unknown) => {
    const clean = text(value, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
  };
  return {
    campus: text(body.campus, 100),
    session: text(body.session, 60),
    className: text(body.className, 60),
    status: text(body.status, 40),
    gender: text(body.gender, 20),
    admissionFrom: date(body.admissionFrom),
    admissionTo: date(body.admissionTo),
    missingDocuments: body.missingDocuments === true || body.missingDocuments === "1",
  };
}

/** The student cohort every report is built from. */
function cohortWhere(filters: FilterShape, scopeSql: string, scopeValues: (string | number)[], alias = "s") {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (scopeSql) {
    conditions.push(scopeSql);
    values.push(...scopeValues);
  }
  if (filters.campus) {
    conditions.push(`${alias}.campus = ?`);
    values.push(filters.campus);
  }
  if (filters.session) {
    conditions.push("e.session_name = ?");
    values.push(filters.session);
  }
  if (filters.className) {
    conditions.push("COALESCE(e.class_name, s.grade) = ?");
    values.push(filters.className);
  }
  if (filters.status) {
    // Accept the display buckets the students screen uses, plus raw statuses.
    if (filters.status === "Active") conditions.push(`${alias}.status IN ('Active','On Leave')`);
    else if (filters.status === "Inactive") conditions.push(`${alias}.status = 'Inactive'`);
    else if (filters.status === "Left") conditions.push(`${alias}.status IN ('Transferred','Dropped','Alumni')`);
    else {
      conditions.push(`${alias}.status = ?`);
      values.push(filters.status);
    }
  }
  if (filters.gender) {
    conditions.push(`${alias}.gender = ?`);
    values.push(filters.gender);
  }
  if (filters.admissionFrom) {
    conditions.push(`${alias}.admission_date >= ?`);
    values.push(filters.admissionFrom);
  }
  if (filters.admissionTo) {
    conditions.push(`${alias}.admission_date <= ?`);
    values.push(filters.admissionTo);
  }
  return { sql: conditions.length ? conditions.join(" AND ") : "", values };
}

const BASE_SELECT = `
  s.admission_no AS admissionNo,
  s.full_name AS name,
  COALESCE(DATE_FORMAT(s.date_of_birth, '%Y-%m-%d'), '') AS dateOfBirth,
  s.gender,
  COALESCE(s.campus, '') AS campus,
  -- session lives on the enrollment, not on the students table
  COALESCE(e.session_name, '') AS sessionName,
  COALESCE(e.class_name, s.grade, '') AS className,
  COALESCE(e.section_name, s.section, '') AS section,
  COALESCE(e.roll_number, s.roll_number, '') AS rollNumber,
  s.status,
  COALESCE(s.guardian_name, s.father_name, '') AS guardianName,
  COALESCE(s.guardian_mobile, '') AS guardianMobile,
  COALESCE(NULLIF(a.guardian_relationship, ''), p.relationship, '') AS relation,
  COALESCE(p.full_name, '') AS linkedParent,
  COALESCE(p.email, '') AS guardianEmail,
  COALESCE(p.status, '') AS parentAccountStatus,
  COALESCE(a.status, '') AS admissionStatus,
  COALESCE(a.application_no, '') AS admissionNoRef,
  COALESCE(a.documents_complete, 0) AS documentsComplete`;

const BASE_JOINS = `
  FROM students s
  LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
  LEFT JOIN parent_accounts p ON p.id = s.primary_guardian_id
  LEFT JOIN admissions a ON a.admission_no = s.admission_no`;

/**
 * Document state per student.
 *
 * Both halves matter and must not be confused:
 *   uploaded — every doc type that exists on file (Verified included)
 *   pending  — doc types that exist but are not yet Verified
 * A B-Form that was uploaded and verified is NOT a gap, even when the stale
 * `documents_complete` flag on the admission still says 0.
 */
async function documentState(admissionNos: string[]): Promise<Map<string, { uploaded: string[]; pending: string[] }>> {
  if (!admissionNos.length) return new Map();
  const rows = (await db.query(
    `SELECT a.admission_no AS admissionNo, d.doc_type AS docType, d.verification
       FROM admission_documents d
       JOIN admissions a ON a.id = d.admission_id
      WHERE a.admission_no IN (${admissionNos.map(() => "?").join(",")})`,
    admissionNos,
  ))[0] as { admissionNo: string; docType: string; verification: string }[];

  const map = new Map<string, { uploaded: string[]; pending: string[] }>();
  for (const row of rows) {
    const entry = map.get(row.admissionNo) ?? { uploaded: [], pending: [] };
    if (!entry.uploaded.includes(row.docType)) entry.uploaded.push(row.docType);
    // A satisfied document is Verified or carries an authorized exception.
    if (row.verification !== "Verified" && !entry.pending.includes(row.docType)) {
      entry.pending.push(row.docType);
    }
    map.set(row.admissionNo, entry);
  }
  return map;
}

/** GET /api/student-info-reports â€” filter options, columns and permissions. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const settings = await getSettings();
    const [campuses, sessions, classes, sourceRows] = await Promise.all([
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => r as { name: string }[]),
      db.query("SELECT name FROM academic_years ORDER BY start_date DESC").then(([r]) => r as { name: string }[]),
      db.query("SELECT name FROM classes WHERE status = 'Active' ORDER BY name").then(([r]) => r as { name: string }[]),
      db.query("SELECT DISTINCT gender FROM students WHERE gender IS NOT NULL AND gender <> '' ORDER BY gender")
        .then(([r]) => r as { gender: string }[]),
    ]);

    const maskSetting = settings.student_report_masking ?? "partial";
    const maskLevel = (MASK_LEVELS as readonly string[]).includes(maskSetting) ? (maskSetting as MaskLevel) : "partial";
    const exportSetting = settings.student_report_export_permission ?? "admin";
    const exportRole = (EXPORT_ROLES as readonly string[]).includes(exportSetting) ? exportSetting : "admin";

    return NextResponse.json({
      campuses: campuses.map((r) => r.name),
      sessions: sessions.map((r) => r.name),
      classes: classes.map((r) => r.name),
      genders: sourceRows.map((r) => r.gender),
      columns: COLUMNS,
      defaultColumns: DEFAULT_COLUMNS,
      // What this user may do. The screen hides Export entirely when false so
      // the permission is visible rather than a surprise 403 on click.
      canExport: exportRole === "all" || user.role === exportRole,
      exportRole,
      maskLevel,
      isAdmin: user.role === "admin",
    });
  } catch (error) {
    console.error("Student report options failed:", error);
    return NextResponse.json({ error: "Report options could not be loaded." }, { status: 500 });
  }
}

/**
 * POST /api/student-info-reports
 *
 * body: { report, filters, columns?, mode?: "view" | "export", unmasked?: true }
 *
 * Masking is applied server-side to every sensitive column before the rows are
 * returned. `mode: "export"` additionally requires the export permission and
 * is the only path that can return unmasked identifiers.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const report = body.report;
  if (!isReportType(report)) {
    return NextResponse.json({ error: "Unknown report." }, { status: 400 });
  }

  const mode = text(body.mode, 20) === "export" ? "export" : "view";
  const settings = await getSettings();
  const exportSetting = settings.student_report_export_permission ?? "admin";
  const exportRole = (EXPORT_ROLES as readonly string[]).includes(exportSetting) ? exportSetting : "admin";
  const canExport = exportRole === "all" || user.role === exportRole;

  // Export is a separate permission from viewing.
  if (mode === "export" && !canExport) {
    return NextResponse.json(
      { error: "You do not have permission to export student reports. Ask an admin to change \"Student Report Export Permission\"." },
      { status: 403 },
    );
  }

  const maskSetting = settings.student_report_masking ?? "partial";
  // An export that was explicitly permitted is unmasked; a view is always masked.
  const maskLevel: MaskLevel = mode === "export" ? "none" : (MASK_LEVELS as readonly string[]).includes(maskSetting) ? (maskSetting as MaskLevel) : "partial";

  const filters = sanitizeFilters(body.filters && typeof body.filters === "object" ? (body.filters as Record<string, unknown>) : {});
  const scope = campusScope(request, "s.campus");
  const cohort = cohortWhere(filters, scope.sql, scope.values);
  const where = cohort.sql ? `WHERE ${cohort.sql}` : "";

  // Column selector, validated against the catalog so a client cannot ask for
  // a field the report never defines.
  const available = COLUMNS[report];
  const requested = Array.isArray(body.columns)
    ? body.columns.map((c) => text(c, 40)).filter((key) => available.some((column) => column.key === key))
    : DEFAULT_COLUMNS[report];
  const columns = [...new Set(requested)].slice(0, available.length);

  try {
    const now = new Date();
    let rows: Record<string, unknown>[] = [];

    if (report === "class-roster" || report === "guardian-contacts") {
      const extras = report === "guardian-contacts"
        ? `, (SELECT COUNT(*) FROM sms_opt_outs o WHERE o.mobile = s.guardian_mobile) AS smsOptOut`
        : "";
      const sql = `SELECT ${BASE_SELECT}${extras} ${BASE_JOINS} ${where} ORDER BY COALESCE(e.class_name, s.grade), COALESCE(e.section_name, s.section), COALESCE(e.roll_number, s.roll_number), s.full_name`;
      rows = (await db.query(sql, cohort.values))[0] as Record<string, unknown>[];

      if (filters.missingDocuments) {
        const state = await documentState(rows.map((r) => String(r.admissionNo)));
        const requiresBirthCertificate = settings.require_birth_certificate === "1";
        rows = rows.filter((row) => {
          const entry = state.get(String(row.admissionNo)) ?? { uploaded: [], pending: [] };
          if (requiresBirthCertificate && !entry.uploaded.includes(BIRTH_CERTIFICATE)) return true;
          return entry.pending.length > 0;
        });
      }
    } else if (report === "demographics") {
      const sql = `SELECT ${BASE_SELECT} ${BASE_JOINS} ${where} ORDER BY COALESCE(e.class_name, s.grade), COALESCE(e.section_name, s.section)`;
      rows = (await db.query(sql, cohort.values))[0] as Record<string, unknown>[];

      // Aggregate into class/section buckets with gender and age split.
      const buckets = new Map<string, Record<string, unknown>>();
      for (const row of rows) {
        const key = `${row.className}|${row.section}`;
        if (!buckets.has(key)) {
          buckets.set(key, {
            className: row.className || "Unassigned",
            section: row.section || "â€”",
            total: 0, male: 0, female: 0, other: 0,
            age0to5: 0, age6to10: 0, age11to15: 0, age16plus: 0,
          });
        }
        const bucket = buckets.get(key)!;
        bucket.total = Number(bucket.total) + 1;
        const gender = String(row.gender ?? "").toLowerCase();
        if (gender === "male") bucket.male = Number(bucket.male) + 1;
        else if (gender === "female") bucket.female = Number(bucket.female) + 1;
        else bucket.other = Number(bucket.other) + 1;

        const age = ageOn(String(row.dateOfBirth ?? ""), now);
        if (age !== null) {
          const found = AGE_BUCKETS.find((b) => b.test(age));
          if (found) bucket[found.key] = Number(bucket[found.key]) + 1;
        }
      }
      rows = [...buckets.values()];
    } else if (report === "enrollment-changes") {
      const conditions: string[] = [];
      const values: (string | number)[] = [];
      if (scope.sql) {
        conditions.push(scope.sql.replace(/\bs\.campus\b/g, "s.campus"));
        values.push(...scope.values);
      }
      if (filters.campus) { conditions.push("s.campus = ?"); values.push(filters.campus); }
      if (filters.session) { conditions.push("en.session_name = ?"); values.push(filters.session); }
      if (filters.className) { conditions.push("en.class_name = ?"); values.push(filters.className); }
      if (filters.status) { conditions.push("s.status = ?"); values.push(filters.status); }
      if (filters.gender) { conditions.push("s.gender = ?"); values.push(filters.gender); }
      if (filters.admissionFrom) { conditions.push("s.admission_date >= ?"); values.push(filters.admissionFrom); }
      if (filters.admissionTo) { conditions.push("s.admission_date <= ?"); values.push(filters.admissionTo); }

      const enrollmentWhere = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      // Every enrollment row, not just the active one â€” that is the history.
      rows = (await db.query(
        `SELECT s.admission_no AS admissionNo, s.full_name AS name,
                en.session_name AS sessionName, en.class_name AS className,
                en.section_name AS section, en.roll_number AS rollNumber,
                en.status AS enrollmentStatus,
                DATE_FORMAT(en.created_at, '%Y-%m-%d %H:%i') AS createdAt
           FROM student_enrollments en
           JOIN students s ON s.admission_no = en.admission_no
           ${enrollmentWhere}
          ORDER BY en.session_name DESC, en.class_name, s.full_name
          LIMIT 2000`,
        values,
      ))[0] as Record<string, unknown>[];
    } else {
      // document-gaps
      rows = (await db.query(
        `SELECT ${BASE_SELECT} ${BASE_JOINS} ${where} ORDER BY s.full_name LIMIT 2000`,
        cohort.values,
      ))[0] as Record<string, unknown>[];

      const state = await documentState(rows.map((r) => String(r.admissionNo)));
      const requiresBirthCertificate = settings.require_birth_certificate === "1";
      rows = rows
        .map((row) => {
          const entry = state.get(String(row.admissionNo)) ?? { uploaded: [], pending: [] };
          const missing = [...entry.pending];
          // Distinguish "never uploaded" from "uploaded but not verified yet".
          if (requiresBirthCertificate && !entry.uploaded.includes(BIRTH_CERTIFICATE)) {
            missing.push(`${BIRTH_CERTIFICATE} (not uploaded)`);
          }
          return { ...row, missingDocs: missing };
        })
        .filter((row) => (row.missingDocs as string[]).length > 0);
    }

    // Mask sensitive columns on the server. Nothing masked leaves this block.
    const presentRows = rows.map((row) => {
      const output: Record<string, unknown> = {};
      for (const column of available) {
        const value = row[column.key];
        const asText = column.key === "smsOptOut" || column.key === "documentsComplete"
          ? Number(value) ? "Yes" : "No"
          : value === null || value === undefined ? "" : String(value);
        output[column.key] = SENSITIVE_COLUMNS.has(column.key) ? maskValue(column.key, asText, maskLevel) : asText;
      }
      return output;
    });

    return NextResponse.json({
      report,
      columns,
      rows: presentRows,
      total: presentRows.length,
      maskLevel,
      mode,
      canExport,
    });
  } catch (error) {
    if (error instanceof ReportError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Student report failed:", error);
    return NextResponse.json({ error: "The report could not be generated." }, { status: 500 });
  }
}

