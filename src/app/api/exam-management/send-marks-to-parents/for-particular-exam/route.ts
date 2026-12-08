import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { activeExamOverride, evaluateExamMark, recordedMark, type GradeBand } from "@/lib/exam-grades";
import { loadExamRoster } from "@/lib/exam-workflow";
import { renderResultSms } from "@/lib/result-sms-template";
import { dispatchResultSms, publicResultOrigin, resultSmsGateway } from "@/lib/test-result-sms-gateway";

/**
 * Exam Management > Send Marks To Parents (For Particular Exam) (PRD).
 *
 *   "Published exam choose > students/parents select > name/percent/
 *    grade or secure result-link template preview > SMS channel send >
 *    delivery history. Unpublished/withheld result skip aur reason show."
 *
 * Contract (aligned with the Test Management and Final Result workflows so
 * every result-SMS screen in the suite behaves the same):
 *  - Only Published / Locked exams are sendable (everything else 400).
 *  - Recipient preview explains every row: eligible, or Skipped with an
 *    explicit reason (result withheld, absent, exempt, not entered, guardian
 *    mobile missing). Every ineligible guardian is stored in the batch as a
 *    Skipped row with its reason — the history keeps the whole picture.
 *  - Templates are validated before anything sends: a secure link must carry
 *    {link}, a summary must not, unknown placeholders are rejected.
 *  - Two template natures: a summary body (name/percent/grade placeholders)
 *    or a secure result link whose token is stored per message, built on the
 *    public school origin and only resolvable while delivery status is Sent.
 *  - Dispatch is honest: no connected gateway -> rows stay Failed with the
 *    real error, never a fake "Sent". A connected Custom HTTP gateway is
 *    called with an idempotency key inside the configured limits. Retry
 *    re-dispatches Failed / Queued rows only.
 *  - Campus scope, exam ownership, admin-only retry and an audit trail via
 *    exam_events.
 */

type Rows = Record<string, unknown>[];

const DEFAULT_BODY = {
  Summary: "Dear {guardian_name}, {student_name} scored {obtained}/{max} ({percent}%) Grade {grade} in {subject} ({exam}, {date}). - {school}",
  "Secure link": "Dear {guardian_name}, {student_name}'s result for {exam} ({subject}, {date}) is ready: {link} - {school}",
};

const TEMPLATE_TOKENS = ["guardian_name", "student_name", "exam", "subject", "date", "obtained", "max", "percent", "grade", "link", "school"];
const BODY_LIMIT = 600;

function templateProblem(body: string, kind: string) {
  if (!body.trim()) return "Enter the SMS message.";
  if (body.length > BODY_LIMIT) return `Use no more than ${BODY_LIMIT} characters.`;
  const tokens = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const unknown = tokens.find((token) => !TEMPLATE_TOKENS.includes(token));
  if (unknown) return `Unknown placeholder {${unknown}}.`;
  if (kind === "Secure link" && !tokens.includes("link")) return "Include {link} in the secure result link message.";
  if (kind === "Summary" && tokens.includes("link")) return "Remove {link} — links belong to the secure result link format.";
  return "";
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const examId = Number(url.searchParams.get("examId")) || 0;
    const batchId = Number(url.searchParams.get("batchId")) || 0;
    const token = text(url.searchParams.get("token"), 64).trim();
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const campus = campusFromCookie(request);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const channel = await resultSmsGateway();
    const provider = channel.provider;
    const providerNote = channel.providerNote;

    /* ============ secure result-link resolution (no session) ============ */
    if (token) {
      const rows = (await q(
        `SELECT m.status, m.full_name AS student_name, m.obtained, m.percentage, m.grade, m.exam_name, m.exam_id
           FROM exam_mark_sms_messages m WHERE m.result_token = ? LIMIT 1`,
        [token],
      )) as Rows;
      const msg = rows[0] as Record<string, unknown> | undefined;
      if (!msg) return NextResponse.json({ error: "This result link is not valid." }, { status: 404 });
      if (String(msg.status) !== "Sent") return NextResponse.json({ error: "Result link is not active yet." }, { status: 403 });
      return NextResponse.json({
        result: {
          studentName: String(msg.student_name),
          exam: String(msg.exam_name),
          examId: Number(msg.exam_id),
          obtained: msg.obtained === null ? null : Number(msg.obtained),
          percentage: msg.percentage === null ? null : Number(msg.percentage),
          grade: String(msg.grade),
        },
      });
    }

    /* ============ batch history ============ */
    if (batchId) {
      const bRows = (await q(
        `SELECT b.*, e.campus AS exam_campus FROM exam_mark_sms_batches b
           LEFT JOIN exams e ON e.id = b.exam_id WHERE b.id = ?`,
        [batchId],
      )) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      if (campus && String(b.exam_campus || "") !== campus) {
        return NextResponse.json({ error: "This batch is unavailable in the selected campus." }, { status: 404 });
      }
      if (!isAdmin && Number(b.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This batch belongs to another staff member." }, { status: 403 });
      }
      const messages = (await q("SELECT * FROM exam_mark_sms_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
      return NextResponse.json({
        batch: mapBatch(b),
        messages: messages.map((m) => ({
          id: Number(m.id),
          fullName: String(m.full_name),
          admissionNo: String(m.admission_no),
          guardianName: String(m.guardian_name),
          guardianMobile: String(m.guardian_mobile),
          entryStatus: m.entry_status ? String(m.entry_status) : "",
          obtained: m.obtained === null ? null : Number(m.obtained),
          percentage: m.percentage === null ? null : Number(m.percentage),
          grade: String(m.grade),
          body: String(m.body || ""),
          resultToken: String(m.result_token || ""),
          status: String(m.status),
          skipReason: String(m.skip_reason || ""),
          error: String(m.error || ""),
          sentAt: m.sent_at ? fmtDateTime(m.sent_at) : "",
        })),
        provider,
        providerReady: Boolean(channel.gateway),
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
        return NextResponse.json({ error: `Exam is ${String(t.status)} — results can be sent for Published or Locked exams only.` }, { status: 400 });
      }
      if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This exam belongs to another teacher." }, { status: 403 });
      }
      const recipients = await loadRecipients(q, t);
      const batches = (await q(
        `SELECT * FROM exam_mark_sms_batches WHERE exam_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [examId, ...mineParams],
      )) as Rows;
      return NextResponse.json({
        exam: mapExam(t),
        recipients,
        templateDefaults: DEFAULT_BODY,
        skipDefaults: DEFAULT_BODY,
        batches: batches.map(mapBatch),
        provider,
        providerReady: Boolean(channel.gateway),
        providerNote,
        linkReady: Boolean(publicResultOrigin(request)),
        school: await schoolName(q),
        userRole: user.role,
      });
    }

    /* ============ list ============ */
    const exams = (await q(
      `SELECT * FROM exams WHERE is_archived = 0${mineSql} AND status IN ('Published','Locked')
        ORDER BY assessment_date DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const batches = (await q(`SELECT * FROM exam_mark_sms_batches WHERE 1=1${mineSql} ORDER BY id DESC LIMIT 50`, mineParams)) as Rows;
    return NextResponse.json({
      exams: exams.map(mapExam),
      batches: batches.map(mapBatch),
      summary: {
        published: exams.length,
        batches: batches.length,
        sent: batches.reduce((a, b) => a + Number(b.sent_count || 0), 0),
        skipped: batches.reduce((a, b) => a + Number(b.skipped_count || 0), 0),
      },
      templateDefaults: DEFAULT_BODY,
      skipDefaults: DEFAULT_BODY,
      provider,
      providerReady: Boolean(channel.gateway),
      providerNote,
      linkReady: Boolean(publicResultOrigin(request)),
      school: await schoolName(q),
      userRole: user.role,
    });
  } catch (err) {
    console.error("send-marks GET failed", err);
    return NextResponse.json({ error: "Results could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const mode = text(body.kind, 20) || "send";
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    /* ============ retry (failed / queued rows only) ============ */
    if (mode === "retry") {
      if (!isAdmin) return NextResponse.json({ error: "Only administrators can retry SMS batches." }, { status: 403 });
      const batchId = Number(body.batchId) || 0;
      if (!Number.isSafeInteger(batchId) || batchId < 1) return bad("Choose a batch.");
      const bRows = (await q(
        `SELECT b.*, e.campus AS exam_campus FROM exam_mark_sms_batches b
           LEFT JOIN exams e ON e.id = b.exam_id WHERE b.id = ?`,
        [batchId],
      )) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return bad("That batch no longer exists.");
      if (campus && String(b.exam_campus || "") !== campus) return bad("This batch is unavailable in the selected campus.");
      const counts = await dispatchBatch(q, batchId, Number(b.exam_id), actor, true);
      await q("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, 'Result SMS retried', ?, ?)",
        [Number(b.exam_id), actor, `${String(b.batch_no)} · ${counts.queued + counts.failed} retried, ${counts.sent} sent`]);
      return NextResponse.json({ message: `Retry: ${counts.sent}/${counts.queued + counts.failed} sent.`, counts });
    }

    /* ============ send ============ */
    const examId = Number(body.examId) || 0;
    if (!examId) return bad("Select the published exam.");
    const tRows = (await q("SELECT * FROM exams WHERE id = ? AND is_archived = 0", [examId])) as Rows;
    const t = tRows[0] as Record<string, unknown> | undefined;
    if (!t) return bad("That exam no longer exists.");
    if (campus && String(t.campus || "") !== campus) return bad("This exam is unavailable in the selected campus.");
    /* PRD: unpublished exam skip — refuse the whole batch */
    if (!["Published", "Locked"].includes(String(t.status))) {
      return bad(`Exam is ${String(t.status)} — only Published / Locked exams can be sent.`);
    }
    if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the assigned teacher or an administrator may send this exam's results." }, { status: 403 });
    }

    const messageKind = ["Summary", "Secure link"].includes(String(body.messageKind)) ? String(body.messageKind) : "Summary";
    const template = text(String(body.body ?? ""), BODY_LIMIT).trim() || DEFAULT_BODY[messageKind as "Summary" | "Secure link"];
    const problem = templateProblem(template, messageKind);
    if (problem) return bad(problem);

    const origin = messageKind === "Secure link" ? publicResultOrigin(request) : null;
    if (messageKind === "Secure link" && !origin) return bad("Set the public school URL before sending links.");

    /* students/parents select: subset of the eligible roster */
    const wanted = Array.isArray(body.studentIds) ? (body.studentIds as unknown[]).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
    if (!wanted.length) return bad("Select at least one guardian with an eligible result.");

    const recipients = await loadRecipients(q, t);
    const eligible = recipients.filter((r) => r.eligible);
    const chosen = eligible.filter((r) => wanted.includes(r.studentId));
    if (chosen.length !== wanted.length) return bad("One or more selected results changed. Refresh and check your selection.");
    if (!chosen.length) return bad("No eligible recipients for this selection.");
    /* every ineligible guardian of this exam is kept in the batch with the reason */
    const skipped = recipients.filter((r) => !r.eligible);

    const alreadySent = (await q(
      "SELECT full_name FROM exam_mark_sms_messages WHERE exam_id = ? AND student_id IN (?) AND status = 'Sent' GROUP BY student_id, full_name",
      [examId, chosen.map((r) => r.studentId)],
    )) as Rows;
    if (alreadySent.length) {
      return NextResponse.json({ error: `Duplicate send warning: ${alreadySent.length} selected recipient(s) already received this exam result. Review delivery history before sending again.` }, { status: 409 });
    }

    const school = await schoolName(q);
    const batchNo = await nextBatchNo(q);
    const ins = (await q(
      `INSERT INTO exam_mark_sms_batches
         (batch_no, exam_id, exam_no, exam_name, class_name, subject_name, assessment_date, message_kind, template_body,
          recipient_count, skipped_count, queued_count, created_by, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, examId, String(t.exam_no), String(t.name), String(t.class_name), String(t.subject_name), fmtDate(t.assessment_date),
       messageKind, template, chosen.length, skipped.length, chosen.length, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    for (const r of chosen) {
      const resultToken = messageKind === "Secure link" ? randomBytes(16).toString("hex") : null;
      const bodyFill = renderResultSms(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        exam: String(t.name),
        subject: String(t.subject_name),
        date: fmtDate(t.assessment_date),
        obtained: String(r.obtained ?? "-"),
        max: String(Number(t.max_marks)),
        percent: r.percentage === null ? "-" : String(r.percentage),
        grade: r.grade,
        link: resultToken ? `${origin}/api/exam-management/send-marks-to-parents/for-particular-exam?token=${resultToken}` : "",
        school,
      });
      await q(
        `INSERT INTO exam_mark_sms_messages
           (batch_id, batch_no, exam_id, exam_name, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, entry_status, obtained, max_marks, percentage, grade, body, result_token, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued')`,
        [batchId, batchNo, examId, String(t.name), r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.entryStatus, r.obtained, Number(t.max_marks), r.percentage, r.grade, bodyFill, resultToken],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO exam_mark_sms_messages
           (batch_id, batch_no, exam_id, student_id, admission_no, full_name, guardian_name, guardian_mobile, entry_status, status, skip_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, examId, r.studentId, r.admissionNo, r.fullName, r.guardianName, r.guardianMobile, r.entryStatus, r.reason],
      );
    }

    const counts = await dispatchBatch(q, batchId, examId, actor, false);
    await q(
      "INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, 'Result SMS sent to parents', ?, ?)",
      [examId, actor, `${batchNo} · ${messageKind} · elig ${chosen.length}, sent ${counts.sent}, failed ${counts.failed}, skipped ${counts.skipped}`],
    );
    return NextResponse.json({
      message: `${batchNo} created — sent ${counts.sent}, failed ${counts.failed} (honest provider state), skipped ${counts.skipped} (reasons recorded).`,
      batchId,
      batchNo,
      counts,
      provider: (await resultSmsGateway()).provider,
    });
  } catch (err) {
    console.error("send-marks POST failed", err);
    return NextResponse.json({ error: "The send could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * Dispatch a batch honestly: re-check the live marks before sending (a changed
 * result or guardian mobile turns the row into a Skipped row), use a connected
 * Custom HTTP gateway with an idempotency key, respect the configured daily /
 * monthly limits and record the real failure otherwise.
 */
async function dispatchBatch(
  q: (sql: string, params?: unknown[]) => Promise<unknown[]>,
  batchId: number,
  examId: number,
  actor: string,
  retry: boolean,
) {
  const channel = await resultSmsGateway();
  const tRows = (await q("SELECT * FROM exams WHERE id = ?", [examId])) as Rows;
  const t = tRows[0] as Record<string, unknown> | undefined;
  const live = new Map(t ? (await loadRecipients(q, t)).map((recipient) => [recipient.studentId, recipient]) : []);

  const rows = (await q(
    "SELECT id, student_id, guardian_mobile, body, batch_no, obtained, percentage, grade, entry_status FROM exam_mark_sms_messages WHERE batch_id = ? AND status IN (?) ORDER BY id",
    [batchId, retry ? ["Queued", "Failed"] : ["Queued"]],
  )) as Rows;

  let { daily, monthly } = channel.gateway ? await usage(q) : { daily: 0, monthly: 0 };
  for (const row of rows as Rows[number][]) {
    const recipient = live.get(Number(row.student_id));
    const obtained = row.obtained === null ? null : Number(row.obtained);
    const percentage = row.percentage === null ? null : Number(row.percentage);
    if (!recipient || !recipient.eligible || recipient.guardianMobile !== String(row.guardian_mobile) ||
        recipient.entryStatus !== String(row.entry_status || "") ||
        (recipient.obtained ?? null) !== obtained || (recipient.percentage ?? null) !== percentage ||
        recipient.grade !== String(row.grade || "")) {
      await q("UPDATE exam_mark_sms_messages SET status = 'Skipped', skip_reason = ?, error = NULL WHERE id = ?",
        ["Result or guardian contact changed. Review the exam and create a new batch.", Number(row.id)]);
      continue;
    }
    let failure = channel.providerNote;
    if (channel.gateway) {
      if (daily >= channel.gateway.dailyLimit || monthly >= channel.gateway.monthlyLimit) {
        failure = "The configured result SMS sending limit has been reached.";
      } else {
        failure = await dispatchResultSms(channel.gateway, recipient.guardianMobile, String(row.body), `${String(row.batch_no)}-${Number(row.id)}`);
      }
    }
    if (failure) {
      await q("UPDATE exam_mark_sms_messages SET status = 'Failed', error = ? WHERE id = ?", [failure, Number(row.id)]);
    } else {
      daily += 1;
      monthly += 1;
      await q("UPDATE exam_mark_sms_messages SET status = 'Sent', sent_at = NOW(), error = NULL WHERE id = ?", [Number(row.id)]);
    }
  }
  await q("UPDATE exam_mark_sms_batches SET provider = ? WHERE id = ?", [channel.provider, batchId]);
  if (rows.length) {
    await q("INSERT INTO exam_events (exam_id, event, actor, note) VALUES (?, ?, ?, ?)",
      [examId, retry ? "Result SMS retried" : "Result SMS dispatched", actor, `Batch ${batchId} · ${rows.length} processed`]);
  }
  return refreshCounts(q, batchId);
}

async function usage(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
  const month = `${today.slice(0, 7)}-01`;
  const rows = (await q(
    `SELECT SUM(sent_at >= ?) AS daily, COUNT(*) AS monthly FROM exam_mark_sms_messages
      WHERE status = 'Sent' AND sent_at >= ?`,
    [today, month],
  )) as Rows;
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  return { daily: Number(row.daily) || 0, monthly: Number(row.monthly) || 0 };
}

async function refreshCounts(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number) {
  await q(
    `UPDATE exam_mark_sms_batches
        SET queued_count = (SELECT SUM(status = 'Queued') FROM exam_mark_sms_messages WHERE batch_id = ?),
            sent_count = (SELECT SUM(status = 'Sent') FROM exam_mark_sms_messages WHERE batch_id = ?),
            failed_count = (SELECT SUM(status = 'Failed') FROM exam_mark_sms_messages WHERE batch_id = ?),
            skipped_count = (SELECT SUM(status = 'Skipped') FROM exam_mark_sms_messages WHERE batch_id = ?)
      WHERE id = ?`,
    [batchId, batchId, batchId, batchId, batchId],
  );
  const rows = (await q("SELECT queued_count, sent_count, failed_count, skipped_count FROM exam_mark_sms_batches WHERE id = ?", [batchId])) as Rows;
  const c = (rows[0] ?? {}) as Record<string, unknown>;
  return {
    queued: Number(c.queued_count) || 0,
    sent: Number(c.sent_count) || 0,
    failed: Number(c.failed_count) || 0,
    skipped: Number(c.skipped_count) || 0,
  };
}

async function nextBatchNo(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const rows = (await q("SELECT batch_no FROM exam_mark_sms_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [`MPS-${new Date().getFullYear()}-%`])) as Rows;
  const lastNo = String((rows as Rows[number][])[0]?.batch_no ?? "").match(/(\d+)$/)?.[1];
  return `MPS-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}

async function schoolName(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  try {
    const rows = (await q("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1")) as Rows;
    return String((rows[0] as Record<string, unknown> | undefined)?.school_name || "EduFusion School");
  } catch {
    return "EduFusion School";
  }
}

/* every student of the exam's roster with an explicit eligibility verdict */
async function loadRecipients(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, t: Record<string, unknown>) {
  const roster = await loadExamRoster(q, t);
  const marks = (await q("SELECT * FROM exam_marks WHERE exam_id = ?", [Number(t.id)])) as Rows;
  const scaleRow = (await q("SELECT scale_id FROM exam_grade_scales WHERE exam_id = ? AND approved = 1", [Number(t.id)])) as Rows;
  const scaleId = scaleRow[0] ? Number((scaleRow[0] as Record<string, unknown>).scale_id) : 0;
  const bands: GradeBand[] = scaleId ? (await q("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY min_pct, max_pct, id", [scaleId]) as Rows)
    .map((band) => ({ grade: String(band.grade), minPct: Number(band.min_pct), maxPct: Number(band.max_pct), label: "", isPass: Number(band.is_pass) === 1 })) : [];
  const saved = bands.length ? await q("SELECT student_id, marks, max_marks, final_grade, override_reason FROM exam_student_grades WHERE exam_id = ? AND override_reason <> ''", [Number(t.id)]) as Rows : [];
  const overrides = new Map(saved.map((record) => [Number(record.student_id), record]));
  const marksByStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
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
    /* withheld / absent / exempt / not entered results are skipped with reasons */
    if (status === "Withheld") {
      eligible = false;
      reason = "Withheld — result withheld";
    } else if (status === "Absent") {
      eligible = false;
      reason = "Absent — no marks";
    } else if (status === "Exempt") {
      eligible = false;
      reason = "Exempt — result not applicable";
    } else if (obtained === null) {
      eligible = false;
      reason = "Not Entered";
    } else if (!guardianMobile) {
      eligible = false;
      reason = "Guardian mobile missing";
    }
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
      percentage: evaluated.percentage,
      grade: activeExamOverride(overrides.get(studentId), obtained, max, bands) || evaluated.grade,
      eligible,
      reason,
    };
  });
}

function mapExam(t: Record<string, unknown>) {
  return {
    id: Number(t.id),
    examNo: String(t.exam_no || ""),
    name: String(t.name || ""),
    className: String(t.class_name || ""),
    sectionNames: String(t.section_names || ""),
    subjectName: String(t.subject_name || ""),
    maxMarks: Number(t.max_marks) || 0,
    passMarks: Number(t.pass_marks) || 0,
    assessmentDate: fmtDate(t.assessment_date),
    status: String(t.status || ""),
  };
}

function mapBatch(b: Record<string, unknown>) {
  return {
    id: Number(b.id),
    batchNo: String(b.batch_no || ""),
    examId: Number(b.exam_id),
    examNo: String(b.exam_no || ""),
    examName: String(b.exam_name || ""),
    className: String(b.class_name || ""),
    subjectName: String(b.subject_name || ""),
    assessmentDate: b.assessment_date ? fmtDate(b.assessment_date) : "",
    messageKind: String(b.message_kind || ""),
    templateBody: String(b.template_body || ""),
    recipientCount: Number(b.recipient_count) || 0,
    skippedCount: Number(b.skipped_count) || 0,
    queuedCount: Number(b.queued_count) || 0,
    sentCount: Number(b.sent_count) || 0,
    failedCount: Number(b.failed_count) || 0,
    provider: String(b.provider || ""),
    createdBy: String(b.created_by || ""),
    createdAt: fmtDateTime(b.created_at),
  };
}

function fmtDate(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
