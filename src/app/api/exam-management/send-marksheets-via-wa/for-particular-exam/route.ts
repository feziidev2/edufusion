import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { activeExamOverride, evaluateExamMark, recordedMark, type GradeBand } from "@/lib/exam-grades";
import { examRows, loadExamRoster } from "@/lib/exam-workflow";
import { openPublicMarksheet } from "@/lib/marksheet-wa-link";
import {
  dispatchMarksheetBatch, mapMarksheetBatch, mapMarksheetMessage, marksheetDefaults,
  marksheetTemplateProblem, nextMarksheetBatchNo, optedOutMobiles, refreshMarksheetCounts,
  renderMarksheet, waChannel, waProviderNote, type MarksheetRecipient,
} from "@/lib/marksheet-wa";

/**
 * Exam Management > Send Marksheets Via WhatsApp (For Particular Exam).
 *
 *   "Published exam marksheets > verify correct child/document > WhatsApp
 *    template preview > queue > provider status track. Secure
 *    recipient-specific link; bulk archive with all children na bhejein."
 *
 * Contract:
 *  - Only Published / Locked exams are sendable.
 *  - Recipients come from the exam roster with marks; consent = guardian
 *    mobile present AND not opted out. Every ineligible child is stored in
 *    the batch as a Skipped row with its reason.
 *  - "Document" nature issues a per-child secure marksheet link (one child,
 *    one link — family-wide archives are never sent) with a 1-90 day expiry;
 *    it resolves only while the delivery is Sent.
 *  - Dispatch is honest: without a connected WhatsApp gateway rows fail with
 *    the real reason; retry (admin only) re-dispatches Failed / Queued rows.
 *  - Campus scope, exam ownership, duplicate-send warning and audit via
 *    exam_events.
 */

type Rows = Record<string, unknown>[];

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.has("token")) return openPublicMarksheet(request, url.searchParams.get("token") || "", "Exam");
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!["admin", "staff"].includes(user.role)) return bad("Staff access is required.", 403);

  try {
    const examId = Number(url.searchParams.get("examId")) || 0;
    const batchId = Number(url.searchParams.get("batchId")) || 0;
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const campus = campusFromCookie(request);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const channel = await waChannel(q);

    /* ============ batch history ============ */
    if (batchId) {
      const bRows = (await q(
        `SELECT b.*, e.campus AS scope_campus FROM wa_marksheet_batches b
           LEFT JOIN exams e ON e.id = b.scope_id AND b.scope_type = 'Exam' WHERE b.id = ?`,
        [batchId],
      )) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      if (String(b.scope_type) !== "Exam") return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      if (campus && String(b.scope_campus || "") !== campus) {
        return NextResponse.json({ error: "This batch is unavailable in the selected campus." }, { status: 404 });
      }
      if (!isAdmin && Number(b.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This batch belongs to another staff member." }, { status: 403 });
      }
      const messages = (await q("SELECT * FROM wa_marksheet_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
      return NextResponse.json({
        batch: mapMarksheetBatch(b),
        messages: messages.map(mapMarksheetMessage),
        provider: channel.provider,
        providerReady: channel.ready,
        providerNote: waProviderNote(channel),
        userRole: user.role,
      });
    }

    /* ============ recipient preview per exam ============ */
    if (examId) {
      const tRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
      const t = tRows[0] as Record<string, unknown> | undefined;
      if (!t) return NextResponse.json({ error: "That exam no longer exists." }, { status: 404 });
      if (campus && String(t.campus || "") !== campus) {
        return NextResponse.json({ error: "This exam is unavailable in the selected campus." }, { status: 404 });
      }
      if (!["Published", "Locked"].includes(String(t.status))) {
        return NextResponse.json({ error: `Exam is ${String(t.status)} — marksheet WhatsApp delivery needs a Published or Locked exam.` }, { status: 400 });
      }
      if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam belongs to another teacher." }, { status: 403 });
      }
      const recipients = await loadRecipients(q, t);
      const batches = (await q(
        `SELECT * FROM wa_marksheet_batches WHERE scope_type = 'Exam' AND scope_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [examId, ...mineParams],
      )) as Rows;
      return NextResponse.json({
        exam: {
          id: Number(t.id),
          examNo: String(t.exam_no || ""),
          name: String(t.name || ""),
          className: String(t.class_name || ""),
          sectionNames: String(t.section_names || ""),
          subjectName: String(t.subject_name || ""),
          schoolName: await schoolName(q),
          maxMarks: Number(t.max_marks) || 0,
          assessmentDate: fmtDate(t.assessment_date),
          status: String(t.status || ""),
        },
        recipients,
        templateDefaults: marksheetDefaults.Exam,
        batches: batches.map(mapMarksheetBatch),
        provider: channel.provider,
        providerReady: channel.ready,
        providerNote: waProviderNote(channel),
        userRole: user.role,
      });
    }

    /* ============ list ============ */
    const campusParams = campus ? [campus] : [];
    const exams = await q(
      `SELECT e.* FROM exams e WHERE e.is_archived = 0${mineSql} AND e.status IN ('Published','Locked')
        ${campus ? "AND e.campus = ?" : ""} ORDER BY e.assessment_date DESC, e.id DESC LIMIT 200`,
      [...mineParams, ...campusParams],
    );
    const batches = await q(
      `SELECT b.* FROM wa_marksheet_batches b LEFT JOIN exams e ON e.id = b.scope_id
        WHERE b.scope_type = 'Exam'${isAdmin ? "" : " AND b.created_by_id = ?"}
        ${campus ? "AND e.campus = ?" : ""} ORDER BY b.id DESC LIMIT 50`,
      [...mineParams, ...campusParams],
    );
    return NextResponse.json({
      exams: exams.map((t) => ({
        id: Number(t.id),
        examNo: String(t.exam_no || ""),
        name: String(t.name || ""),
        className: String(t.class_name || ""),
        subjectName: String(t.subject_name || ""),
        campus: String(t.campus || ""),
        assessmentDate: fmtDate(t.assessment_date),
        status: String(t.status || ""),
      })),
      batches: batches.map(mapMarksheetBatch),
      summary: {
        published: exams.length,
        batches: batches.length,
        sent: batches.reduce((a, b) => a + Number(b.sent_count || 0), 0),
        skipped: batches.reduce((a, b) => a + Number(b.skipped_count || 0), 0),
      },
      templateDefaults: marksheetDefaults.Exam,
      provider: channel.provider,
      providerReady: channel.ready,
      providerNote: waProviderNote(channel),
      userRole: user.role,
    });
  } catch (err) {
    console.error("marksheet-wa exam GET failed", err);
    return NextResponse.json({ error: "Marksheets could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (!["admin", "staff"].includes(user.role)) return bad("Staff access is required.", 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || Array.isArray(body) || typeof body !== "object") return bad("Enter a valid request.");
  const mode = text(body.kind, 20) || "send";
  if (!["send", "retry", "revoke"].includes(mode)) return bad("Choose a supported delivery action.");
  const isAdmin = user.role === "admin";
  if (mode !== "send" && !isAdmin) return bad("Only administrators can manage existing WhatsApp batches.", 403);
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";
  const connection = await db.getConnection();
  const lock = `${process.env.DB_NAME?.slice(0, 42)}:exam-marksheet-wa`;
  const q = (sql: string, params: unknown[] = []) => examRows(connection, sql, params);
  let locked = false;
  let writing = false;

  try {
    const [state] = await q("SELECT GET_LOCK(?, 3) AS locked", [lock]);
    locked = Number(state?.locked) === 1;
    if (!locked) return bad("Another batch is being processed. Try again shortly.", 409);
    const logEvent = (examId: number) => (event: string, note: string) =>
      q("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)", [examId, event, actor, note]);

    if (mode !== "send") {
      const batchId = Number(body.batchId);
      if (!Number.isSafeInteger(batchId) || batchId < 1) return bad("Choose a batch.");
      const [batch] = await q(
        `SELECT b.*, e.campus AS scope_campus FROM wa_marksheet_batches b
          JOIN exams e ON e.id = b.scope_id WHERE b.id = ? AND b.scope_type = 'Exam'`, [batchId]);
      if (!batch || (campus && batch.scope_campus !== campus)) return bad("This batch is unavailable in the selected campus.", 404);
      const examId = Number(batch.scope_id);
      if (mode === "retry") {
        const { counts } = await dispatchMarksheetBatch(q, batchId, "Exam", examId, actor,
          () => loadRecipientsMap(q, examId), true, logEvent(examId));
        return NextResponse.json({ message: `Batch updated. ${counts.sent} sent, ${counts.failed} failed, ${counts.skipped} skipped.`, counts });
      }
      if (batch.message_kind !== "Document") return bad("This batch contains text summaries.");
      await connection.beginTransaction();
      writing = true;
      const [update] = await connection.query(
        "UPDATE wa_marksheet_messages SET status = 'Revoked', revoked_at = NOW(), error = NULL WHERE batch_id = ? AND result_token IS NOT NULL AND status IN ('Queued','Sent','Failed')",
        [batchId],
      );
      const revoked = Number((update as { affectedRows?: number }).affectedRows) || 0;
      const counts = await refreshMarksheetCounts(q, batchId);
      await logEvent(examId)("Marksheet WA links revoked", `${String(batch.batch_no)} · ${revoked} link(s) disabled`);
      await connection.commit();
      writing = false;
      return NextResponse.json({ message: `${revoked} marksheet link(s) revoked.`, counts });
    }

    /* ============ send ============ */
    const examId = Number(body.examId) || 0;
    if (!Number.isSafeInteger(examId) || examId < 1) return bad("Select the published exam.");
    const tRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
    const t = tRows[0] as Record<string, unknown> | undefined;
    if (!t) return bad("That exam no longer exists.");
    if (campus && String(t.campus || "") !== campus) return bad("This exam is unavailable in the selected campus.");
    if (!["Published", "Locked"].includes(String(t.status))) {
      return bad(`Exam is ${String(t.status)} — only Published / Locked exams can send marksheets.`);
    }
    if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the assigned teacher or an administrator may send this exam's marksheets." }, { status: 403 });
    }

    const messageKind = ["Message", "Document"].includes(String(body.messageKind)) ? String(body.messageKind) as "Message" | "Document" : "Document";
    const template = body.body === undefined ? marksheetDefaults.Exam[messageKind] : String(body.body ?? "").trim();
    const problem = marksheetTemplateProblem(template, messageKind, "Exam");
    if (problem) return bad(problem);

    const expiryDays = body.expiryDays === undefined || messageKind === "Message" ? 30 : Number(body.expiryDays);
    if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 90) return bad("Link expiry must be a whole number from 1 to 90 days.");
    const wanted = Array.isArray(body.studentIds) ? (body.studentIds as unknown[]).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
    if (!wanted.length) return bad("Select at least one guardian with an eligible marksheet.");

    const recipients = await loadRecipients(q, t);
    const eligible = recipients.filter((r) => r.eligible);
    const chosen = eligible.filter((r) => wanted.includes(r.studentId));
    if (chosen.length !== wanted.length) return bad("One or more selected results changed. Refresh and check your selection.");
    if (!chosen.length) return bad("No eligible recipients for this selection.");
    const skipped = recipients.filter((r) => !r.eligible);

    const alreadySent = (await q(
      `SELECT full_name FROM wa_marksheet_messages WHERE scope_type = 'Exam' AND scope_id = ? AND student_id IN (?) AND status IN ('Queued', 'Sent', 'Failed') AND revoked_at IS NULL
         GROUP BY student_id, full_name`,
      [examId, chosen.map((r) => r.studentId)],
    )) as Rows;
    if (alreadySent.length) {
      return NextResponse.json({ error: "One or more selected guardians are already in an active batch. Review delivery history or retry that batch." }, { status: 409 });
    }

    const channel = await waChannel(q);
    const school = await schoolName(q);
    await connection.beginTransaction();
    writing = true;
    const batchNo = await nextMarksheetBatchNo(q, "Exam");
    const ins = (await q(
      `INSERT INTO wa_marksheet_batches
         (batch_no, scope_type, scope_id, scope_no, scope_name, class_name, detail_label, assessment_date, message_kind, template_body,
          recipient_count, skipped_count, queued_count, created_by, created_by_id)
       VALUES (?, 'Exam', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, examId, String(t.exam_no), String(t.name), String(t.class_name), String(t.subject_name), fmtDate(t.assessment_date),
       messageKind, template, chosen.length, skipped.length, chosen.length, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    const origin = channel.publicOrigin || new URL(request.url).origin;
    for (const r of chosen) {
      const resultToken = messageKind === "Document" ? randomBytes(16).toString("hex") : null;
      const bodyFill = renderMarksheet(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        exam: String(t.name),
        subject: String(t.subject_name),
        date: fmtDate(t.assessment_date),
        obtained: String(r.obtained ?? "-"),
        max: String(Number(t.max_marks)),
        percent: r.percentage === null ? "-" : String(r.percentage),
        grade: r.grade,
        link: resultToken ? `${origin}/api/exam-management/send-marksheets-via-wa/for-particular-exam?token=${resultToken}` : "",
        school,
      });
      await q(
        `INSERT INTO wa_marksheet_messages
           (batch_id, batch_no, scope_type, scope_id, scope_name, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, entry_status, obtained, max_marks, percentage, grade, body, result_token, link_expires_at, status)
         VALUES (?, ?, 'Exam', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, DATE_ADD(NOW(), INTERVAL ? DAY)), 'Queued')`,
        [batchId, batchNo, examId, String(t.name), r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.entryStatus, r.obtained, Number(t.max_marks), r.percentage, r.grade, bodyFill, resultToken, resultToken, expiryDays],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO wa_marksheet_messages
           (batch_id, batch_no, scope_type, scope_id, scope_name, student_id, admission_no, full_name, guardian_name, guardian_mobile, entry_status, status, skip_reason)
         VALUES (?, ?, 'Exam', ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, examId, String(t.name), r.studentId, r.admissionNo, r.fullName, r.guardianName, r.guardianMobile, r.entryStatus, r.reason],
      );
    }

    await logEvent(examId)("Marksheet WA batch created", `${batchNo} · ${chosen.length} queued, ${skipped.length} skipped`);
    await connection.commit();
    writing = false;
    const { counts } = await dispatchMarksheetBatch(q, batchId, "Exam", examId, actor,
      () => loadRecipientsMap(q, examId), false, logEvent(examId));
    return NextResponse.json({
      message: `${batchNo} · ${counts.sent} sent, ${counts.failed} failed, ${counts.skipped} skipped.`,
      batchId, batchNo, counts,
      provider: channel.provider,
    });
  } catch (err) {
    if (writing) await connection.rollback();
    console.error("marksheet-wa exam POST failed", err);
    return NextResponse.json({ error: "The WhatsApp send could not be completed. Check delivery history before trying again." }, { status: 500 });
  } finally {
    try {
      if (locked) await q("DO RELEASE_LOCK(?)", [lock]);
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

async function loadRecipients(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, t: Record<string, unknown>): Promise<MarksheetRecipient[]> {
  const roster = await loadExamRoster(q, t);
  const marks = (await q("SELECT * FROM exam_marks WHERE exam_id = ?", [Number(t.id)])) as Rows;
  const scaleRow = (await q("SELECT scale_id FROM exam_grade_scales WHERE exam_id = ? AND approved = 1", [Number(t.id)])) as Rows;
  const scaleId = scaleRow[0] ? Number((scaleRow[0] as Record<string, unknown>).scale_id) : 0;
  const bands: GradeBand[] = scaleId ? (await q("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [scaleId]) as Rows)
    .map((band) => ({ grade: String(band.grade), minPct: Number(band.min_pct), maxPct: Number(band.max_pct), label: "", isPass: Number(band.is_pass) === 1 })) : [];
  const saved = bands.length ? await q("SELECT student_id, marks, max_marks, final_grade, override_reason FROM exam_student_grades WHERE exam_id = ? AND override_reason <> ''", [Number(t.id)]) as Rows : [];
  const overrides = new Map(saved.map((record) => [Number(record.student_id), record]));
  const marksByStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
  const optedOut = await optedOutMobiles(q);
  const max = Number(t.max_marks) || 0;

  return (roster as Rows[number][]).map((r) => {
    const studentId = Number(r.id);
    const mark = marksByStudent.get(studentId);
    const { marks: obtained } = recordedMark(mark);
    const status = String(mark?.entry_status || "");
    const evaluated = evaluateExamMark(obtained, max, Number(t.pass_marks), bands);
    const guardianMobile = String(r.guardian_mobile ?? "").trim();
    let eligible = true;
    let reason = "";
    if (status === "Withheld") { eligible = false; reason = "Withheld — result withheld"; }
    else if (status === "Absent") { eligible = false; reason = "Absent — no marks"; }
    else if (status === "Exempt") { eligible = false; reason = "Exempt — result not applicable"; }
    else if (obtained === null) { eligible = false; reason = "Not Entered"; }
    else if (!guardianMobile) { eligible = false; reason = "No WhatsApp consent / mobile missing"; }
    else if (optedOut.has(guardianMobile)) { eligible = false; reason = "Guardian opted out of messages"; }
    return {
      studentId,
      admissionNo: String(r.admission_no || ""),
      fullName: String(r.full_name || ""),
      rollNumber: String(r.roll_number || ""),
      section: String(r.section || ""),
      guardianName: String(r.guardian_name || ""),
      guardianMobile,
      entryStatus: status,
      obtained,
      maxMarks: max,
      percentage: evaluated.percentage,
      grade: activeExamOverride(overrides.get(studentId), obtained, max, bands) || evaluated.grade,
      eligible,
      reason,
    };
  });
}

async function loadRecipientsMap(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, examId: number) {
  const [t] = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
  if (!t || !["Published", "Locked"].includes(String(t.status))) return new Map<number, MarksheetRecipient>();
  return new Map((await loadRecipients(q, t)).map((r) => [r.studentId, r]));
}

async function schoolName(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  try {
    const rows = (await q("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1")) as Rows;
    return String((rows[0] as Record<string, unknown> | undefined)?.school_name || "EduFusion School");
  } catch {
    return "EduFusion School";
  }
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
