import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { examError, examRows, type ExamRow } from "@/lib/exam-workflow";
import { calculateFinalResults, findFinalSources } from "@/lib/final-exam-results";
import type { FinalPrintDetail, FinalPrintScheme, FinalPrintStudent } from "@/lib/final-exam-print";
import type { SessionUser } from "@/lib/session";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const localDate = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const positiveId = (id: number) => Number.isSafeInteger(id) && id > 0;

function date(value: unknown) {
  if (value instanceof Date) return localDate.format(value);
  return String(value || "").slice(0, 10);
}

function summary(row: ExamRow): FinalPrintScheme {
  return {
    id: Number(row.id), schemeNo: String(row.scheme_no || ""), name: String(row.name || ""),
    className: String(row.class_name || ""), campus: String(row.campus || ""),
    academicYear: String(row.academic_year_name || ""), term: String(row.term || ""),
    version: Number(row.version) || 1, publishedDate: date(row.published_at),
  };
}

function scoped(user: SessionUser, campus: string) {
  const owner = user.role === "admin" ? "" : " AND created_by_id = ?";
  return {
    sql: (campus ? " AND campus = ?" : "") + owner,
    params: [...(campus ? [campus] : []), ...(owner ? [user.id] : [])],
  };
}

function json(payload: unknown) {
  return NextResponse.json(payload, { headers: { "Cache-Control": "private, no-store" } });
}

function studentSnapshot({ id, name, admissionNo, rollNumber, section, outcome, result }: FinalPrintStudent) {
  return { id, name, admissionNo, rollNumber, section, outcome, result };
}

async function readDetail(select: Query, record: ExamRow, canIssue: boolean): Promise<FinalPrintDetail> {
  const scheme = summary(record);
  const [{ rows }, remarks, positions, issues, [profile], [settings]] = await Promise.all([
    calculateFinalResults(select, record, { releasedOnly: true }),
    select("SELECT student_id, overall_progress, promotion_recommendation, final_comment FROM exam_final_remarks WHERE scheme_id = ? AND status = 'Approved'", [scheme.id]),
    select(`SELECT student_id, position_no, final_percentage, rank_scope FROM exam_final_position_holders
      WHERE scheme_id = ? AND scheme_version = ? AND status = 'Published'
        AND version = (SELECT MAX(version) FROM exam_final_position_holders WHERE scheme_id = ? AND scheme_version = ? AND status = 'Published')`,
    [scheme.id, scheme.version, scheme.id, scheme.version]),
    select("SELECT id, student_id, snapshot, issued_at FROM exam_final_marksheet_issues WHERE scheme_id = ? AND scheme_version = ?", [scheme.id, scheme.version]),
    select("SELECT school_name, logo FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
    select("SELECT marksheet_template FROM exam_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"),
  ]);

  const byStudent = (records: ExamRow[]) => new Map(records.map((row) => [Number(row.student_id), row]));
  const approved = byStudent(remarks);
  const ranks = byStudent(positions);
  const issued = byStudent(issues);
  const logo = String(profile?.logo || "");
  const school = {
    name: String(profile?.school_name || "EduFusion School"),
    logo: /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/]+=*$/i.test(logo) ? logo : "",
  };
  const template = settings?.marksheet_template === "compact" || settings?.marksheet_template === "detailed" ? settings.marksheet_template : "standard";
  const students: FinalPrintStudent[] = rows.map((row) => {
    const identity = { id: row.studentId, name: row.fullName, admissionNo: row.admissionNo, rollNumber: row.rollNumber, section: row.section };
    const hasReportedComponent = row.enteredCount > 0 || row.detail.some((component) => component.status === "Absent");
    if (row.finalPercentage === null || !hasReportedComponent) {
      const outcome = row.result === "Withheld" || row.result === "Excluded" ? row.result : "Not Entered";
      return { ...identity, outcome, result: null, issue: null };
    }
    const issue = issued.get(row.studentId);
    if (issue) {
      // MySQL returns JSON directly. Some compatible servers return its text form.
      const snapshot = (typeof issue.snapshot === "string" ? JSON.parse(issue.snapshot) : issue.snapshot) as Omit<FinalPrintStudent, "issue">;
      return { ...snapshot, issue: { number: "FR-" + String(issue.id).padStart(8, "0"), date: date(issue.issued_at) } };
    }
    const remark = approved.get(row.studentId);
    const rank = ranks.get(row.studentId);
    const result = {
      percentage: row.finalPercentage, grade: row.grade, outcome: row.result,
      promotionEligible: row.promotionEligible,
      promotionRecommendation: String(remark?.promotion_recommendation || ""),
      position: rank?.final_percentage != null && Number(rank.final_percentage) === row.finalPercentage
        ? { number: Number(rank.position_no), scope: String(rank.rank_scope || "Class-wide") } : null,
      components: row.detail.filter((component) => component.status !== "Not applicable" && component.status !== "Source unavailable"),
      remarks: [
        { label: "Overall progress", value: String(remark?.overall_progress || "") },
        { label: "Final remarks", value: String(remark?.final_comment || "") },
      ].filter((item) => item.value.trim()),
    };
    return { ...identity, outcome: row.result, result, issue: null };
  });

  // The number and issue date do not change the reviewed academic content.
  const revision = createHash("sha256").update(JSON.stringify([
    scheme, school, template, students.map(studentSnapshot),
  ], (_key, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value)).digest("base64url");
  return { scheme, students, school, template, revision, canIssue };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const { searchParams } = new URL(request.url);
  const schemeId = Number(searchParams.get("schemeId"));
  if (searchParams.has("schemeId") && !positiveId(schemeId)) return examError("Choose a valid final-result scheme.");
  const scope = scoped(user, campusFromCookie(request));

  try {
    if (!schemeId) {
      const schemes = await query("SELECT * FROM exam_final_schemes WHERE status = 'Published'" + scope.sql +
        " ORDER BY published_at DESC, id DESC LIMIT 250", scope.params);
      return json({ schemes: schemes.map(summary) });
    }
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const select: Query = (sql, params) => examRows(connection, sql, params);
      const [scheme] = await select("SELECT * FROM exam_final_schemes WHERE id = ? AND status = 'Published'" + scope.sql, [schemeId, ...scope.params]);
      if (!scheme) return examError("This published scheme is unavailable in the current scope.", 404);
      return json(await readDetail(select, scheme, user.role === "admin"));
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Final marksheets lookup failed", error);
    return examError("Final marksheets could not be loaded.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (user.role !== "admin") return examError("Only administrators can issue final marksheets.", 403);
  const body = await request.json().catch(() => null) as { schemeId?: unknown; studentIds?: unknown; revision?: unknown; signature?: unknown } | null;
  const schemeId = Number(body?.schemeId);
  const ids = Array.isArray(body?.studentIds) ? [...new Set(body.studentIds.map(Number))] : [];
  if (!positiveId(schemeId) || !ids.length || !ids.every(positiveId) || typeof body?.revision !== "string") return examError("Choose a reviewed scheme and one or more eligible students.");
  if (body.signature !== "physical") return examError("Choose the physical signature policy to issue the marksheets.");
  const scope = scoped(user, campusFromCookie(request));

  try {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const select: Query = (sql, params) => examRows(connection, sql, params);
      const [scheme] = await select("SELECT * FROM exam_final_schemes WHERE id = ? AND status = 'Published'" + scope.sql + " FOR UPDATE", [schemeId, ...scope.params]);
      if (!scheme) return examError("This published scheme is unavailable in the current scope.", 404);

      const components = await select("SELECT source_type, source_id FROM exam_final_scheme_items WHERE scheme_id = ? FOR UPDATE", [schemeId]);
      await findFinalSources(select, components, true);
      const detail = await readDetail(select, scheme, true);
      const wanted = new Set(ids);
      const students = detail.students.filter((student) => wanted.has(student.id) && student.result);
      if (students.length !== ids.length || body.revision !== detail.revision) {
        return NextResponse.json({ error: "The results changed. Review the refreshed preview before issuing.", detail }, { status: 409 });
      }

      const unissued = students.filter((student) => !student.issue);
      if (unissued.length) {
        const values = unissued.map((student) => [schemeId, detail.scheme.version, student.id, JSON.stringify(studentSnapshot(student)), user.id]);
        await connection.query(
          "INSERT INTO exam_final_marksheet_issues (scheme_id, scheme_version, student_id, snapshot, issued_by_id) VALUES ?", [values],
        );
        await connection.query("INSERT INTO exam_final_position_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)", [
          schemeId, "Final marksheets issued", user.name || user.email, `v${detail.scheme.version} · ${unissued.length} marksheet(s) issued for physical signing`,
        ]);
      }

      const updated = unissued.length ? await readDetail(select, scheme, true) : detail;
      await connection.commit();
      return json({ detail: updated, issuedCount: unissued.length });
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Final marksheet issuance failed", error);
    return examError("The final marksheets could not be issued.", 500);
  }
}

