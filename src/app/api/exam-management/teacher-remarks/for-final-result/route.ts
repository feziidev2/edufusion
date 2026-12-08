import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import { examError, examRows, type ExamRow } from "@/lib/exam-workflow";
import { text } from "@/lib/fee-rules";
import { calculateFinalResults, loadFinalRoster } from "@/lib/final-exam-results";
import { promotionRecommendations, type FinalRemarkNotes } from "@/lib/final-exam-remarks";
import type { SessionUser } from "@/lib/session";

const query = (sql: string, params: unknown[] = []) => db.query(sql, params).then(([rows]) => rows as ExamRow[]);
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const editActions = ["save-remark", "submit-remark"];
const reviewActions = ["approve-remarks", "return-remarks"];
const fields = ["overallProgress", "finalComment", "internalNotes", "marksheetRef"] as const;

function schemeScopeError(scheme: ExamRow | undefined, user: SessionUser, campus: string) {
  if (!scheme || (campus && scheme.campus !== campus)) return examError("This scheme is unavailable in the selected campus.", 404);
  if (user.role !== "admin" && Number(scheme.created_by_id) !== user.id) return examError("This scheme belongs to another teacher.", 403);
  return null;
}

function contents(row?: ExamRow): FinalRemarkNotes {
  return {
    overallProgress: String(row?.overall_progress || ""), finalComment: String(row?.final_comment || ""),
    internalNotes: String(row?.internal_notes || ""), marksheetRef: String(row?.marksheet_ref || ""),
    promotionRecommendation: String(row?.promotion_recommendation || "Not Applicable"),
  };
}

function revision(row?: ExamRow) {
  return row ? createHash("sha256").update(JSON.stringify([row.id, row.status, row.updated_at, row.review_note, contents(row)])).digest("base64url") : "";
}

function schemeDetails(scheme: ExamRow) {
  return {
    id: Number(scheme.id), schemeNo: String(scheme.scheme_no || ""), name: String(scheme.name || ""),
    className: String(scheme.class_name || ""), term: String(scheme.term || ""), campus: String(scheme.campus || ""),
    status: String(scheme.status || ""), session: String(scheme.academic_year_name || ""),
  };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const campus = campusFromCookie(request);
  const { searchParams } = new URL(request.url);
  const id = Number(searchParams.get("schemeId"));
  if (searchParams.has("schemeId") && !validId(id)) return examError("Choose a valid scheme.");

  try {
    if (id) {
      const [scheme] = await query("SELECT * FROM exam_final_schemes WHERE id = ?", [id]);
      const scopeError = schemeScopeError(scheme, user, campus);
      if (scopeError) return scopeError;
      const [{ rows: roster }, remarks, sheets] = await Promise.all([
        calculateFinalResults(query, scheme), query("SELECT * FROM exam_final_remarks WHERE scheme_id = ?", [id]),
        query(`SELECT sheet_no FROM exam_final_tabulation_sheets WHERE scheme_id = ? AND scheme_version = ?
          AND status IN ('Official','Published') ORDER BY version DESC, id DESC`, [id, scheme.version]),
      ]);
      const byStudent = new Map(remarks.map((row) => [Number(row.student_id), row]));
      return NextResponse.json({
        scheme: schemeDetails(scheme), userRole: user.role, marksheetRefs: sheets.map((sheet) => String(sheet.sheet_no)),
        roster: roster.map((student) => {
          const remark = byStudent.get(student.studentId);
          return {
            studentId: student.studentId, admissionNo: student.admissionNo, fullName: student.fullName,
            rollNumber: student.rollNumber, section: student.section,
            finalPercentage: student.finalPercentage, grade: student.grade, result: student.result, promotionEligible: student.promotionEligible,
            ...contents(remark), revision: revision(remark), status: String(remark?.status || "Not Entered"),
            remarkId: remark ? Number(remark.id) : null, reviewNote: String(remark?.review_note || ""),
          };
        }),
      });
    }

    const scope = (user.role === "admin" ? "" : " AND created_by_id = ?") + (campus ? " AND campus = ?" : "");
    const params = [...(user.role === "admin" ? [] : [user.id]), ...(campus ? [campus] : [])];
    const schemes = await query("SELECT * FROM exam_final_schemes WHERE 1=1" + scope + " ORDER BY updated_at DESC, id DESC LIMIT 200", params);
    const counts = schemes.length ? await query(`SELECT scheme_id, COUNT(*) AS total, SUM(status = 'Draft') AS drafts,
      SUM(status = 'Submitted') AS pending, SUM(status = 'Approved') AS approved
      FROM exam_final_remarks WHERE scheme_id IN (?) GROUP BY scheme_id`, [schemes.map((scheme) => scheme.id)]) : [];
    const byScheme = new Map(counts.map((row) => [Number(row.scheme_id), row]));
    const mapped = schemes.map((scheme) => {
      const count = byScheme.get(Number(scheme.id));
      return { ...schemeDetails(scheme), remarkCount: Number(count?.total || 0), draftCount: Number(count?.drafts || 0),
        pendingCount: Number(count?.pending || 0), approvedCount: Number(count?.approved || 0) };
    });
    return NextResponse.json({
      schemes: mapped, userRole: user.role,
      summary: {
        total: mapped.length,
        toWrite: mapped.filter((scheme) => scheme.remarkCount === 0).length,
        pendingReview: mapped.reduce((total, scheme) => total + scheme.pendingCount, 0),
        approved: mapped.reduce((total, scheme) => total + scheme.approvedCount, 0),
      },
    });
  } catch (error) {
    console.error("Exam remarks lookup failed", error);
    return examError("Remarks could not be loaded.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return examError("Unauthorized", 401);
  if (!["admin", "staff"].includes(user.role)) return examError("Staff access required.", 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return examError("Enter a valid remarks action.");
  const kind = text(body.kind, 20);
  if (![...editActions, ...reviewActions].includes(kind)) return examError("Choose a supported remarks action.");
  if (reviewActions.includes(kind) && user.role !== "admin") return examError("Only an administrator can review remarks.", 403);
  const schemeId = Number(body.schemeId);
  if (!validId(schemeId)) return examError("Choose a valid scheme.");

  try {
    const connection = await db.getConnection();
    const select = (sql: string, params?: unknown[]) => examRows(connection, sql, params);
    const actor = user.name || user.email || "office";

    try {
      await connection.beginTransaction();
      const [scheme] = await select("SELECT * FROM exam_final_schemes WHERE id = ? FOR UPDATE", [schemeId]);
      const scopeError = schemeScopeError(scheme, user, campusFromCookie(request));
      if (scopeError) return scopeError;

      if (editActions.includes(kind)) {
        const studentId = Number(body.studentId);
        if (!validId(studentId)) return examError("Choose a valid student.");
        const [student] = await loadFinalRoster(select, scheme, [studentId]);
        if (!student) return examError("This student is outside the selected final-result roster.", 404);
        const [existing] = await select("SELECT * FROM exam_final_remarks WHERE scheme_id = ? AND student_id = ?", [schemeId, studentId]);
        if (existing && existing.status !== "Draft") return examError("Submitted or approved remarks are read-only.", 409);
        if (body.revision !== undefined && body.revision !== revision(existing)) return examError("This remark changed elsewhere. Reload the scheme before saving.", 409);
        const raw = fields.map((field) => body[field] ?? "");
        if (raw.some((value, index) => typeof value !== "string" || value.length > (index === 3 ? 255 : 2000))) {
          return examError("Use up to 2,000 characters for each note and 255 for the marksheet reference.");
        }
        const [progress, comment, internal, reference] = (raw as string[]).map((value) => value.trim());
        const recommendation = body.promotionRecommendation ?? "Not Applicable";
        if (!promotionRecommendations.some((option) => option === recommendation)) return examError("Choose a valid promotion recommendation.");
        const hasPublic = Boolean(progress || comment || recommendation !== "Not Applicable");
        if (kind === "submit-remark" && !hasPublic) return examError("Add family feedback or a promotion recommendation before submitting.");
        if (!hasPublic && !internal && !reference) return examError("Write a remark or choose a recommendation before saving.");
        const status = kind === "submit-remark" ? "Submitted" : "Draft";
        const values = [progress, recommendation, comment, internal, reference, status, actor, user.id];
        if (existing) {
          await connection.query(`UPDATE exam_final_remarks SET overall_progress = ?, promotion_recommendation = ?, final_comment = ?, internal_notes = ?,
            marksheet_ref = ?, status = ?, entered_by = ?, entered_by_id = ?, updated_at = NOW() WHERE id = ?`, [...values, existing.id]);
        } else {
          await connection.query(`INSERT INTO exam_final_remarks
            (overall_progress, promotion_recommendation, final_comment, internal_notes, marksheet_ref, status, entered_by, entered_by_id, scheme_id, student_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...values, schemeId, studentId]);
        }
        await connection.query("INSERT INTO exam_final_tabulation_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [schemeId, status === "Draft" ? "Final remark saved as draft" : "Final remark submitted for review", actor, String(student.full_name)]);
        await connection.commit();
        return NextResponse.json({ message: `Remark ${status === "Draft" ? "saved as draft" : "submitted for review"} for ${student.full_name}.` });
      }

      const returning = kind === "return-remarks";
      const note = returning ? text(body.note, 255).trim() : "";
      if (returning && note.length < 5) return examError("Enter a review note with at least five characters.");
      const requested = body.remarkIds ?? [];
      if (!Array.isArray(requested) || requested.some((id) => typeof id !== "number" || !validId(id))) return examError("Choose valid remarks to review.");
      const pending = await select("SELECT id, student_id FROM exam_final_remarks WHERE scheme_id = ? AND status = 'Submitted'", [schemeId]);
      const roster = pending.length ? await loadFinalRoster(select, scheme, pending.map((row) => Number(row.student_id))) : [];
      const eligibleStudents = new Set(roster.map((student) => Number(student.id)));
      const ids = pending.filter((row) => eligibleStudents.has(Number(row.student_id)) && (!requested.length || requested.includes(Number(row.id))))
        .map((row) => Number(row.id));
      if (!ids.length || (requested.length && ids.length !== new Set(requested).size)) return examError("No matching submitted remarks are available for review.", 409);
      await connection.query("UPDATE exam_final_remarks SET status = ?, approved_by = ?, approved_at = IF(?, NULL, NOW()), review_note = ? WHERE id IN (?)",
        [returning ? "Draft" : "Approved", returning ? "" : actor, returning, note, ids]);
      await connection.query("INSERT INTO exam_final_tabulation_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [schemeId, returning ? "Final remarks returned" : "Final remarks approved", actor, returning ? `${ids.length} returned · ${note}`.slice(0, 255) : `${ids.length} remark(s) approved`]);
      await connection.commit();
      return NextResponse.json({ message: `${ids.length} remark(s) ${returning ? "returned for corrections" : "approved"}.` });
    } finally {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        connection.destroy();
      }
    }
  } catch (error) {
    console.error("Exam remarks action failed", error);
    return examError("The remarks action could not be completed.", 500);
  }
}
