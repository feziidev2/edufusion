import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { campusFromCookie } from "@/lib/campus-scope";
import { calculateFinalResults } from "@/lib/final-exam-results";
import { renderResultSms } from "@/lib/result-sms-template";
import { dispatchResultSms, publicResultOrigin, resultSmsGateway } from "@/lib/test-result-sms-gateway";

/**
 * Exam Management > Send Marks To Parents (Final Result) (PRD).
 *
 *   "Published final scheme > recipients verify > final
 *    summary/link preview > send > history."
 *
 * Contract (aligned with the Test Management result-SMS workflow so both
 * modules speak the same channel language):
 *  - Only Published final schemes are sendable.
 *  - Every ineligible recipient (withheld, excluded, not entered, guardian
 *    mobile missing) is stored in the batch as a Skipped row with its real
 *    reason — nothing is hidden and the reasons survive in the history.
 *  - Templates are validated: a secure link must carry {link}, a summary
 *    must not, and unknown placeholders are rejected before anything sends.
 *  - Secure links use the public school origin (APP_PUBLIC_URL), never the
 *    internal request origin, and only resolve while their delivery is Sent.
 *  - Dispatch is honest: no connected gateway -> rows stay Failed with the
 *    real reason. A connected Custom HTTP gateway is called with an
 *    idempotency key and inside the configured daily / monthly limits.
 *  - Campus scope, scheme ownership, admin-only retry and an audit trail in
 *    exam_final_position_events.
 */

type Rows = Record<string, unknown>[];

const DEFAULT_BODY = {
  Summary: "Dear {guardian_name}, {student_name} scored {percent}% (Grade {grade}) in final result {scheme} ({term}). - {school}",
  "Secure link": "Dear {guardian_name}, {student_name}'s final result for {scheme} ({term}) is ready: {link} - {school}",
};

const TEMPLATE_TOKENS = ["guardian_name", "student_name", "scheme", "class", "term", "percent", "grade", "link", "school"];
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
    const schemeId = Number(url.searchParams.get("schemeId")) || 0;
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
        `SELECT m.status, m.full_name AS student_name, m.final_percentage, m.grade, m.scheme_name, m.scheme_id
           FROM exam_final_sms_messages m WHERE m.result_token = ? LIMIT 1`,
        [token],
      )) as Rows;
      const msg = rows[0] as Record<string, unknown> | undefined;
      if (!msg) return NextResponse.json({ error: "This result link is not valid." }, { status: 404 });
      if (String(msg.status) !== "Sent") return NextResponse.json({ error: "Result link is not active yet." }, { status: 403 });
      return NextResponse.json({
        result: {
          studentName: String(msg.student_name),
          scheme: String(msg.scheme_name),
          schemeId: Number(msg.scheme_id),
          percentage: msg.final_percentage === null ? null : Number(msg.final_percentage),
          grade: String(msg.grade),
        },
      });
    }

    /* ============ batch history ============ */
    if (batchId) {
      const bRows = (await q(
        `SELECT b.*, s.campus AS scheme_campus FROM exam_final_sms_batches b
           LEFT JOIN exam_final_schemes s ON s.id = b.scheme_id WHERE b.id = ?`,
        [batchId],
      )) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      if (campus && String(b.scheme_campus || "") !== campus) {
        return NextResponse.json({ error: "This batch is unavailable in the selected campus." }, { status: 404 });
      }
      if (!isAdmin && Number(b.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This batch belongs to another staff member." }, { status: 403 });
      }
      const messages = (await q("SELECT * FROM exam_final_sms_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
      return NextResponse.json({
        batch: mapBatch(b),
        messages: messages.map((m) => ({
          id: Number(m.id),
          fullName: String(m.full_name),
          admissionNo: String(m.admission_no),
          guardianName: String(m.guardian_name),
          guardianMobile: String(m.guardian_mobile),
          result: String(m.result || ""),
          finalPercentage: m.final_percentage === null ? null : Number(m.final_percentage),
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

    /* ============ recipient preview per scheme ============ */
    if (schemeId) {
      const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
      const sc = scRows[0] as Record<string, unknown> | undefined;
      if (!sc) return NextResponse.json({ error: "That scheme no longer exists." }, { status: 404 });
      if (campus && String(sc.campus || "") !== campus) {
        return NextResponse.json({ error: "This scheme is unavailable in the selected campus." }, { status: 404 });
      }
      if (String(sc.status) !== "Published") {
        return NextResponse.json({ error: `Scheme is ${String(sc.status)} — results can be sent for Published schemes only.` }, { status: 400 });
      }
      if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This scheme belongs to another teacher." }, { status: 403 });
      }
      const recipients = await loadRecipients(q, sc);
      const batches = (await q(
        `SELECT * FROM exam_final_sms_batches WHERE scheme_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [schemeId, ...mineParams],
      )) as Rows;
      return NextResponse.json({
        scheme: mapScheme(sc),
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
    const schemes = (await q(
      `SELECT * FROM exam_final_schemes WHERE 1=1${mineSql} AND status = 'Published'
        ORDER BY updated_at DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const batches = (await q(`SELECT * FROM exam_final_sms_batches WHERE 1=1${mineSql} ORDER BY id DESC LIMIT 50`, mineParams)) as Rows;
    return NextResponse.json({
      schemes: schemes.map(mapScheme),
      batches: batches.map(mapBatch),
      summary: {
        published: schemes.length,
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
    console.error("send-marks-final GET failed", err);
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
        `SELECT b.*, s.campus AS scheme_campus FROM exam_final_sms_batches b
           LEFT JOIN exam_final_schemes s ON s.id = b.scheme_id WHERE b.id = ?`,
        [batchId],
      )) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return bad("That batch no longer exists.");
      if (campus && String(b.scheme_campus || "") !== campus) return bad("This batch is unavailable in the selected campus.");
      const counts = await dispatchBatch(q, batchId, Number(b.scheme_id), actor, true);
      await q("INSERT INTO exam_final_position_events (scheme_id, event, actor, note) VALUES (?, 'Result SMS retried', ?, ?)",
        [Number(b.scheme_id), actor, `${String(b.batch_no)} · ${counts.queued + counts.failed} retried, ${counts.sent} sent`]);
      return NextResponse.json({ message: `Retry: ${counts.sent}/${counts.queued + counts.failed} sent.`, counts });
    }

    /* ============ send ============ */
    const schemeId = Number(body.schemeId) || 0;
    if (!Number.isSafeInteger(schemeId) || schemeId < 1) return bad("Select the published scheme.");
    const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
    const sc = scRows[0] as Record<string, unknown> | undefined;
    if (!sc) return bad("That scheme no longer exists.");
    if (campus && String(sc.campus || "") !== campus) return bad("This scheme is unavailable in the selected campus.");
    if (String(sc.status) !== "Published") {
      return bad(`Scheme is ${String(sc.status)} — only Published schemes can be sent.`);
    }
    if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the assigned teacher or an administrator may send this scheme's results." }, { status: 403 });
    }

    const messageKind = ["Summary", "Secure link"].includes(String(body.messageKind)) ? String(body.messageKind) : "Summary";
    const template = text(String(body.body ?? ""), BODY_LIMIT).trim() || DEFAULT_BODY[messageKind as "Summary" | "Secure link"];
    const problem = templateProblem(template, messageKind);
    if (problem) return bad(problem);

    const origin = messageKind === "Secure link" ? publicResultOrigin(request) : null;
    if (messageKind === "Secure link" && !origin) return bad("Set the public school URL before sending links.");

    const wanted = Array.isArray(body.studentIds) ? (body.studentIds as unknown[]).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
    if (!wanted.length) return bad("Select at least one guardian with an eligible result.");

    const recipients = await loadRecipients(q, sc);
    const eligible = recipients.filter((r) => r.eligible);
    const chosen = eligible.filter((r) => wanted.includes(r.studentId));
    if (chosen.length !== wanted.length) return bad("One or more selected results changed. Refresh and check your selection.");
    if (!chosen.length) return bad("No eligible recipients for this selection.");
    /* every ineligible guardian of this scheme is kept in the batch with the reason */
    const skipped = recipients.filter((r) => !r.eligible);

    const alreadySent = (await q(
      `SELECT full_name FROM exam_final_sms_messages WHERE scheme_id = ? AND student_id IN (?) AND status = 'Sent'
         GROUP BY student_id, full_name`,
      [schemeId, chosen.map((r) => r.studentId)],
    )) as Rows;
    if (alreadySent.length) {
      return NextResponse.json({
        error: `Duplicate send warning: ${alreadySent.length} selected recipient(s) already received this final result. Review delivery history before sending again.`,
      }, { status: 409 });
    }

    const school = await schoolName(q);
    const batchNo = await nextBatchNo(q);
    const ins = (await q(
      `INSERT INTO exam_final_sms_batches
         (batch_no, scheme_id, scheme_no, scheme_name, class_name, term, message_kind, template_body,
          recipient_count, skipped_count, queued_count, created_by, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, schemeId, String(sc.scheme_no), String(sc.name), String(sc.class_name), String(sc.term),
       messageKind, template, chosen.length, skipped.length, chosen.length, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    for (const r of chosen) {
      const resultToken = messageKind === "Secure link" ? randomBytes(16).toString("hex") : null;
      const bodyFill = renderResultSms(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        scheme: String(sc.name),
        class: String(sc.class_name),
        term: String(sc.term),
        percent: r.finalPercentage === null ? "-" : String(r.finalPercentage),
        grade: r.grade,
        link: resultToken ? `${origin}/api/exam-management/send-marks-to-parents/for-final-result?token=${resultToken}` : "",
        school,
      });
      await q(
        `INSERT INTO exam_final_sms_messages
           (batch_id, batch_no, scheme_id, scheme_name, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, result, final_percentage, grade, body, result_token, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued')`,
        [batchId, batchNo, schemeId, String(sc.name), r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.result, r.finalPercentage, r.grade, bodyFill, resultToken],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO exam_final_sms_messages
           (batch_id, batch_no, scheme_id, student_id, admission_no, full_name, guardian_name, guardian_mobile, result, final_percentage, grade, status, skip_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, schemeId, r.studentId, r.admissionNo, r.fullName, r.guardianName, r.guardianMobile, r.result, r.finalPercentage, r.grade, r.reason],
      );
    }

    const counts = await dispatchBatch(q, batchId, schemeId, actor, false);
    await q(
      "INSERT INTO exam_final_position_events (scheme_id, event, actor, note) VALUES (?, 'Result SMS sent to parents', ?, ?)",
      [schemeId, actor, `${batchNo} · ${messageKind} · elig ${chosen.length}, sent ${counts.sent}, failed ${counts.failed}, skipped ${counts.skipped}`],
    );
    return NextResponse.json({
      message: `${batchNo} created — sent ${counts.sent}, failed ${counts.failed} (honest provider state), skipped ${counts.skipped} (reasons recorded).`,
      batchId,
      batchNo,
      counts,
      provider: (await resultSmsGateway()).provider,
    });
  } catch (err) {
    console.error("send-marks-final POST failed", err);
    return NextResponse.json({ error: "The send could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * Dispatch a batch honestly.
 *  - queued rows are re-checked against the live result (a changed marks or
 *    guardian mobile turns the row into a Skipped row, never a wrong SMS),
 *  - a connected Custom HTTP gateway is used with an idempotency key,
 *  - without a gateway every row fails with the real reason, and the daily /
 *    monthly limits of the active SMS settings are respected.
 */
async function dispatchBatch(
  q: (sql: string, params?: unknown[]) => Promise<unknown[]>,
  batchId: number,
  schemeId: number,
  actor: string,
  retry: boolean,
) {
  const channel = await resultSmsGateway();
  const scRows = (await q("SELECT * FROM exam_final_schemes WHERE id = ?", [schemeId])) as Rows;
  const sc = scRows[0] as Record<string, unknown> | undefined;
  const live = new Map(sc ? (await loadRecipients(q, sc)).map((recipient) => [recipient.studentId, recipient]) : []);

  const rows = (await q(
    "SELECT id, student_id, guardian_mobile, body, batch_no, result, final_percentage, grade FROM exam_final_sms_messages WHERE batch_id = ? AND status IN (?) ORDER BY id",
    [batchId, retry ? ["Queued", "Failed"] : ["Queued"]],
  )) as Rows;

  let { daily, monthly } = channel.gateway ? await usage(q) : { daily: 0, monthly: 0 };
  for (const row of rows as Rows[number][]) {
    const recipient = live.get(Number(row.student_id));
    if (!recipient || !recipient.eligible || recipient.guardianMobile !== String(row.guardian_mobile) ||
        String(recipient.result) !== String(row.result || "") ||
        (recipient.finalPercentage ?? null) !== (row.final_percentage === null ? null : Number(row.final_percentage)) ||
        recipient.grade !== String(row.grade || "")) {
      await q("UPDATE exam_final_sms_messages SET status = 'Skipped', skip_reason = ?, error = NULL WHERE id = ?",
        ["Result or guardian contact changed. Review the scheme and create a new batch.", Number(row.id)]);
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
      await q("UPDATE exam_final_sms_messages SET status = 'Failed', error = ? WHERE id = ?", [failure, Number(row.id)]);
    } else {
      daily += 1;
      monthly += 1;
      await q("UPDATE exam_final_sms_messages SET status = 'Sent', sent_at = NOW(), error = NULL WHERE id = ?", [Number(row.id)]);
    }
  }
  await q("UPDATE exam_final_sms_batches SET provider = ? WHERE id = ?", [channel.provider, batchId]);
  if (rows.length) {
    await q("INSERT INTO exam_final_position_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
      [schemeId, retry ? "Result SMS retried" : "Result SMS dispatched", actor, `Batch ${batchId} · ${rows.length} processed`]);
  }
  return refreshCounts(q, batchId);
}

async function usage(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
  const month = `${today.slice(0, 7)}-01`;
  const rows = (await q(
    `SELECT SUM(sent_at >= ?) AS daily, COUNT(*) AS monthly FROM exam_final_sms_messages
      WHERE status = 'Sent' AND sent_at >= ?`,
    [today, month],
  )) as Rows;
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  return { daily: Number(row.daily) || 0, monthly: Number(row.monthly) || 0 };
}

async function refreshCounts(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number) {
  await q(
    `UPDATE exam_final_sms_batches
        SET queued_count = (SELECT SUM(status = 'Queued') FROM exam_final_sms_messages WHERE batch_id = ?),
            sent_count = (SELECT SUM(status = 'Sent') FROM exam_final_sms_messages WHERE batch_id = ?),
            failed_count = (SELECT SUM(status = 'Failed') FROM exam_final_sms_messages WHERE batch_id = ?),
            skipped_count = (SELECT SUM(status = 'Skipped') FROM exam_final_sms_messages WHERE batch_id = ?)
      WHERE id = ?`,
    [batchId, batchId, batchId, batchId, batchId],
  );
  const rows = (await q("SELECT queued_count, sent_count, failed_count, skipped_count FROM exam_final_sms_batches WHERE id = ?", [batchId])) as Rows;
  const c = (rows[0] ?? {}) as Record<string, unknown>;
  return {
    queued: Number(c.queued_count) || 0,
    sent: Number(c.sent_count) || 0,
    failed: Number(c.failed_count) || 0,
    skipped: Number(c.skipped_count) || 0,
  };
}

async function nextBatchNo(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const rows = (await q("SELECT batch_no FROM exam_final_sms_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [`CRMS-${new Date().getFullYear()}-%`])) as Rows;
  const lastNo = String((rows as Rows[number][])[0]?.batch_no ?? "").match(/(\d+)$/)?.[1];
  return `CRMS-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}

async function schoolName(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  try {
    const rows = (await q("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1")) as Rows;
    return String((rows[0] as Record<string, unknown> | undefined)?.school_name || "EduFusion School");
  } catch {
    return "EduFusion School";
  }
}

/** Every student of the scheme roster with an explicit eligibility verdict. */
async function loadRecipients(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, sc: Record<string, unknown>) {
  const { rows } = await calculateFinalResults(q, sc, { releasedOnly: true });
  return rows.map(({ studentId, admissionNo, fullName, rollNumber, section, guardianName, guardianMobile, result, finalPercentage, grade }) => {
    const reason = result === "Withheld" ? "Withheld — final result withheld"
      : result === "Excluded" ? "Excluded — final result excluded"
      : result === "Not Entered" ? "Not Entered"
      : !guardianMobile ? "Guardian mobile missing" : "";
    return {
      studentId, admissionNo, fullName, rollNumber, section, guardianName, guardianMobile,
      result, finalPercentage, grade, eligible: !reason, reason,
    };
  });
}

function mapScheme(s: Record<string, unknown>) {
  return {
    id: Number(s.id),
    schemeNo: String(s.scheme_no || ""),
    name: String(s.name || ""),
    className: String(s.class_name || ""),
    term: String(s.term || ""),
    campus: String(s.campus || ""),
    status: String(s.status || ""),
    createdAt: s.created_at ? fmtDateTime(s.created_at) : "",
  };
}

function mapBatch(b: Record<string, unknown>) {
  return {
    id: Number(b.id),
    batchNo: String(b.batch_no || ""),
    schemeId: Number(b.scheme_id),
    schemeNo: String(b.scheme_no || ""),
    schemeName: String(b.scheme_name || ""),
    className: String(b.class_name || ""),
    term: String(b.term || ""),
    messageKind: String(b.message_kind || ""),
    templateBody: String(b.template_body || ""),
    recipientCount: Number(b.recipient_count) || 0,
    skippedCount: Number(b.skipped_count) || 0,
    queuedCount: Number(b.queued_count) || 0,
    sentCount: Number(b.sent_count) || 0,
    failedCount: Number(b.failed_count) || 0,
    provider: String(b.provider || ""),
    createdBy: String(b.created_by || ""),
    createdAt: b.created_at ? fmtDateTime(b.created_at) : "",
  };
}

function fmtDateTime(value: unknown) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
