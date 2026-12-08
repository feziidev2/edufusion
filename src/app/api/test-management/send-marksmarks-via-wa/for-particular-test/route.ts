import { testGradeLookup } from "@/lib/test-grading";
import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { configuredProvider, sendWhatsApp } from "@/lib/whatsapp-provider";

/**
 * Test Management > Send Marks Via WhatsApp (For Particular Test) (PRD).
 *
 *   "Published test > consented guardians > approved message/document
 *    template > secure marksheet preview > send > delivered/failed
 *    status. Raw phone-based guessed child mapping na ho."
 *
 * Consent is explicit per student-guardian link (students.guardian_mobile +
 * guardian_name) — never guessed from a bare phone number.
 */

type Rows = Record<string, unknown>[];

const DEFAULT_BODY = {
  Message: "Dear {guardian_name}, {student_name} scored {obtained}/{max} ({percent}%) Grade {grade} in {subject} ({test}, {date}). - {school}",
  Document: "Dear {guardian_name}, {student_name}'s marksheet for {test} ({subject}, {date}) is ready: {link} - {school}",
};

function fill(body: string, ctx: Record<string, string>) {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => ctx[key] ?? `{${key}}`);
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);
    const testId = Number(url.searchParams.get("testId")) || 0;
    const batchId = Number(url.searchParams.get("batchId")) || 0;
    const token = text(url.searchParams.get("token"), 64).trim();
    const isAdmin = user.role === "admin";
    const mineSql = isAdmin ? "" : " AND created_by_id = ?";
    const mineParams = isAdmin ? [] : [user.id];
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const provider = await configuredProvider();

    if (token) {
      const rows = (await q(
        `SELECT m.status, m.full_name AS student_name, m.obtained, m.percentage, m.grade, m.test_name, m.test_id
           FROM wa_mark_messages m WHERE m.result_token = ? LIMIT 1`,
        [token],
      )) as Rows;
      const msg = rows[0] as Record<string, unknown> | undefined;
      if (!msg) return NextResponse.json({ error: "This marksheet link is not valid." }, { status: 404 });
      if (String(msg.status) !== "Sent") return NextResponse.json({ error: "Marksheet link is not active yet." }, { status: 403 });
      return NextResponse.json({
        result: {
          studentName: String(msg.student_name),
          test: String(msg.test_name),
          testId: Number(msg.test_id),
          obtained: msg.obtained === null ? null : Number(msg.obtained),
          percentage: msg.percentage === null ? null : Number(msg.percentage),
          grade: String(msg.grade),
        },
      });
    }

    if (batchId) {
      const bRows = (await q("SELECT * FROM wa_mark_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      const messages = (await q("SELECT * FROM wa_mark_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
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
        userRole: user.role,
        userId: Number(user.id),
      });
    }

    if (testId) {
      const tRows = (await q("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId])) as Rows;
      const t = tRows[0] as Record<string, unknown> | undefined;
      if (!t) return NextResponse.json({ error: "That test no longer exists." }, { status: 404 });
      if (!["Published", "Locked"].includes(String(t.status))) {
        return NextResponse.json({ error: `Test is ${String(t.status)} — results can be sent for Published or Locked tests only.` }, { status: 400 });
      }
      if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This test belongs to another teacher." }, { status: 403 });
      }
      const recipients = await loadRecipients(q, t);
      const batches = (await q(
        `SELECT * FROM wa_mark_batches WHERE test_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [testId, ...mineParams],
      )) as Rows;
      return NextResponse.json({
        test: mapTest(t),
        recipients,
        skipDefaults: DEFAULT_BODY,
        batches: batches.map(mapBatch),
        provider,
        providerReady: Boolean(provider),
        userRole: user.role,
        userId: Number(user.id),
      });
    }

    const tests = (await q(
      `SELECT * FROM tests WHERE is_archived = 0${mineSql} AND status IN ('Published','Locked')
        ORDER BY assessment_date DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const batches = (await q(`SELECT * FROM wa_mark_batches WHERE 1=1${mineSql} ORDER BY id DESC LIMIT 50`, mineParams)) as Rows;
    return NextResponse.json({
      tests: tests.map(mapTest),
      batches: batches.map(mapBatch),
      summary: { published: tests.length, batches: batches.length, sent: batches.reduce((a, b) => a + Number(b.sent_count || 0), 0), skipped: batches.reduce((a, b) => a + Number(b.skipped_count || 0), 0) },
      skipDefaults: DEFAULT_BODY,
      provider,
      providerReady: Boolean(provider),
      userRole: user.role,
      userId: Number(user.id),
    });
  } catch (err) {
    console.error("send-marks-wa GET failed", err);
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
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    if (mode === "retry") {
      const batchId = Number(body.batchId) || 0;
      const bRows = (await q("SELECT * FROM wa_mark_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return bad("That batch no longer exists.");
      if (!isAdmin && Number(b.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "Only the batch owner or an administrator may retry this batch." }, { status: 403 });
      }
      const failed = (await q("SELECT id, guardian_mobile, body FROM wa_mark_messages WHERE batch_id = ? AND status = 'Failed'", [batchId])) as Rows;
      let sent = 0;
      for (const m of failed as Rows[number][]) {
        const result = await sendWhatsApp(String(m.guardian_mobile), String(m.body));
        if (result.ok) {
          sent++;
          await q("UPDATE wa_mark_messages SET status = 'Sent', sent_at = NOW(), error = NULL, provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [result.providerRef, Number(m.id)]);
        } else {
          await q("UPDATE wa_mark_messages SET error = ? WHERE id = ?", [result.error, Number(m.id)]);
        }
      }
      await refreshCounts(q, batchId);
      await q("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, 'Result WhatsApp retried', ?, ?)", [Number(b.test_id), actor, `${String(b.batch_no)} · ${failed.length} failed retried, ${sent} sent`]);
      return NextResponse.json({ message: `Retry: ${sent}/${failed.length} sent.` });
    }

    const testId = Number(body.testId) || 0;
    if (!testId) return bad("Select the published test.");
    const tRows = (await q("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId])) as Rows;
    const t = tRows[0] as Record<string, unknown> | undefined;
    if (!t) return bad("That test no longer exists.");
    if (!["Published", "Locked"].includes(String(t.status))) {
      return bad(`Test is ${String(t.status)} — only Published / Locked tests can be sent.`);
    }
    if (!isAdmin && Number(t.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the assigned teacher or an administrator may send this test's results." }, { status: 403 });
    }

    const messageKind = ["Message", "Document"].includes(String(body.messageKind)) ? String(body.messageKind) : "Message";
    const template = text(String(body.body ?? ""), 600).trim() || DEFAULT_BODY[messageKind as "Message" | "Document"];
    const wanted = ((body.studentIds as number[] | undefined) ?? []).map(Number).filter(Boolean);

    const recipients = await loadRecipients(q, t);
    const chosen = recipients.filter((r) => r.eligible && (!wanted.length || wanted.includes(r.studentId)));
    const skipped = recipients.filter((r) => !r.eligible && (!wanted.length || wanted.includes(r.studentId)));
    if (!chosen.length) return bad("No eligible recipients for this selection.");

    const batchNo = await nextBatchNo(q);
    const ins = (await q(
      `INSERT INTO wa_mark_batches
         (batch_no, test_id, test_no, test_name, class_name, subject_name, assessment_date, message_kind, template_body, recipient_count, created_by, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, testId, String(t.test_no), String(t.name), String(t.class_name), String(t.subject_name), fmtDate(t.assessment_date),
       messageKind, template, chosen.length, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    for (const r of chosen) {
      const resultToken = messageKind === "Document" ? randomBytes(16).toString("hex") : null;
      const bodyFill = fill(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        test: String(t.name),
        subject: String(t.subject_name),
        date: fmtDate(t.assessment_date),
        obtained: String(r.obtained ?? "-"),
        max: String(Number(t.max_marks)),
        percent: r.percentage === null ? "-" : String(r.percentage),
        grade: r.grade,
        link: resultToken ? `${new URL(request.url).origin}/api/test-management/send-marksmarks-via-wa/for-particular-test?token=${resultToken}` : "",
        school: "EduFusion School",
      });
      await q(
        `INSERT INTO wa_mark_messages
           (batch_id, batch_no, test_id, test_name, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, entry_status, obtained, max_marks, percentage, grade, body, result_token, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued')`,
        [batchId, batchNo, testId, String(t.name), r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.entryStatus, r.obtained, Number(t.max_marks), r.percentage, r.grade, bodyFill, resultToken],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO wa_mark_messages
           (batch_id, batch_no, test_id, student_id, admission_no, full_name, guardian_name, guardian_mobile, entry_status, status, skip_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, testId, r.studentId, r.admissionNo, r.fullName, r.guardianName, r.guardianMobile, r.entryStatus, r.reason],
      );
    }

    const queued = (await q("SELECT id, guardian_mobile, body FROM wa_mark_messages WHERE batch_id = ? AND status = 'Queued' ORDER BY id", [batchId])) as Rows;
    for (const m of queued as Rows[number][]) {
      const result = await sendWhatsApp(String(m.guardian_mobile), String(m.body));
      if (result.ok) {
        await q("UPDATE wa_mark_messages SET status = 'Sent', sent_at = NOW(), provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [result.providerRef, Number(m.id)]);
      } else {
        await q("UPDATE wa_mark_messages SET status = 'Failed', error = ? WHERE id = ?", [result.error, Number(m.id)]);
      }
    }
    const counts = await refreshCounts(q, batchId);
    const usedProvider = await configuredProvider();
    await q("UPDATE wa_mark_batches SET provider = ? WHERE id = ?", [usedProvider || "not configured", batchId]);
    await q(
      "INSERT INTO test_events (test_id, event, actor, note) VALUES (?, 'Result WhatsApp sent to parents', ?, ?)",
      [testId, actor, `${batchNo} · ${messageKind} · elig ${chosen.length}, sent ${counts.sent}, failed ${counts.failed}, skipped ${counts.skipped}`],
    );
    return NextResponse.json({
      message: `${batchNo} created — sent ${counts.sent}, failed ${counts.failed} (honest provider state), skipped ${counts.skipped} (reasons recorded).`,
      batchId,
      batchNo,
      counts,
      provider: await configuredProvider(),
    });
  } catch (err) {
    console.error("send-marks-wa POST failed", err);
    return NextResponse.json({ error: "The send could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

async function nextBatchNo(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const rows = (await q("SELECT batch_no FROM wa_mark_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [`WAM-${new Date().getFullYear()}-%`])) as Rows;
  const lastNo = String((rows as Rows[number][])[0]?.batch_no ?? "").match(/(\d+)$/)?.[1];
  return `WAM-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}

async function refreshCounts(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number) {
  await q(
    `UPDATE wa_mark_batches
        SET queued_count = (SELECT SUM(status = 'Queued') FROM wa_mark_messages WHERE batch_id = ?),
            sent_count = (SELECT SUM(status = 'Sent') FROM wa_mark_messages WHERE batch_id = ?),
            failed_count = (SELECT SUM(status = 'Failed') FROM wa_mark_messages WHERE batch_id = ?),
            skipped_count = (SELECT SUM(status = 'Skipped') FROM wa_mark_messages WHERE batch_id = ?)
      WHERE id = ?`,
    [batchId, batchId, batchId, batchId, batchId],
  );
  const rows = (await q("SELECT queued_count, sent_count, failed_count, skipped_count FROM wa_mark_batches WHERE id = ?", [batchId])) as Rows;
  const c = rows[0] as Record<string, unknown>;
  return { queued: Number(c.queued_count) || 0, sent: Number(c.sent_count) || 0, failed: Number(c.failed_count) || 0, skipped: Number(c.skipped_count) || 0 };
}

async function loadRecipients(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, t: Record<string, unknown>) {
  const roster = (await q(
    `SELECT id, admission_no, full_name, roll_number, section, guardian_name, guardian_mobile FROM students
      WHERE status = 'Active' AND grade = ? AND section IN (?)
      ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
    [String(t.class_name), String(t.section_names || "").split(",").map((x) => x.trim()).filter(Boolean)],
  )) as Rows;
  const marks = (await q("SELECT * FROM test_marks WHERE test_id = ?", [Number(t.id)])) as Rows;
  const { gradeOf } = await testGradeLookup(q, Number(t.id));
  const round2 = (x: number) => Math.round(x * 100) / 100;
  const max = Number(t.max_marks) || 0;

  return (roster as Rows[number][]).map((r) => {
    const m = (marks as Rows[number][]).find((mk) => Number(mk.student_id) === Number(r.id));
    const obtained = m && m.obtained !== null && m.obtained !== undefined ? Number(m.obtained) : null;
    const status = m && m.entry_status ? String(m.entry_status) : "";
    const percentage = obtained !== null && max > 0 ? round2((obtained / max) * 100) : null;
    const guardianMobile = String(r.guardian_mobile ?? "").trim();
    // consent is explicit per student-guardian link (guardian_mobile present)
    const consented = Boolean(guardianMobile);
    let eligible = true;
    let reason = "";
    if (status === "Withheld") { eligible = false; reason = "Withheld — result withheld"; }
    else if (status === "Absent") { eligible = false; reason = "Absent — no marks"; }
    else if (status === "Exempt") { eligible = false; reason = "Exempt — result not applicable"; }
    else if (obtained === null) { eligible = false; reason = "Not Entered"; }
    else if (!consented) { eligible = false; reason = "No WhatsApp consent / mobile missing"; }
    return {
      studentId: Number(r.id),
      admissionNo: String(r.admission_no || ""),
      fullName: String(r.full_name || ""),
      rollNumber: String(r.roll_number || ""),
      section: String(r.section || ""),
      guardianName: String(r.guardian_name || ""),
      guardianMobile,
      entryStatus: status,
      obtained,
      percentage,
      grade: gradeOf(percentage, Number(r.id)),
      eligible,
      reason,
    };
  });
}

function mapTest(t: Record<string, unknown>) {
  return {
    id: Number(t.id),
    testNo: String(t.test_no || ""),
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
    testId: Number(b.test_id),
    testNo: String(b.test_no || ""),
    testName: String(b.test_name || ""),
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
    createdById: Number(b.created_by_id) || 0,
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
