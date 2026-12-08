import { combineRecordedTests } from "@/lib/combined-test-result";
import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { configuredProvider, sendWhatsApp } from "@/lib/whatsapp-provider";

/**
 * Test Management > Send Marks Via WhatsApp (Combined Test Result) (PRD).
 *
 *   "Published combined result choose > parent-child mapping aur combined
 *    PDF/link preview > WhatsApp queue > failed-only retry. Provider
 *    configuration/template availability ke mutabiq send; send failure
 *    result publication rollback na kare."
 *
 * Send failure only marks the message Failed; the published scheme/result
 * is never rolled back.
 */

type Rows = Record<string, unknown>[];

const DEFAULT_BODY = {
  Message: "Dear {guardian_name}, {student_name} scored {percent}% (Grade {grade}) in combined result {scheme} ({term}). - {school}",
  Document: "Dear {guardian_name}, {student_name}'s combined marksheet for {scheme} ({term}) is ready: {link} - {school}",
};

function fill(body: string, ctx: Record<string, string>) {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => ctx[key] ?? `{${key}}`);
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
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const provider = await configuredProvider();

    if (token) {
      const rows = (await q(
        `SELECT m.status, m.full_name AS student_name, m.combined_percentage, m.grade, m.scheme_name, m.scheme_id
           FROM wa_combined_messages m WHERE m.result_token = ? LIMIT 1`,
        [token],
      )) as Rows;
      const msg = rows[0] as Record<string, unknown> | undefined;
      if (!msg) return NextResponse.json({ error: "This marksheet link is not valid." }, { status: 404 });
      if (String(msg.status) !== "Sent") return NextResponse.json({ error: "Marksheet link is not active yet." }, { status: 403 });
      return NextResponse.json({
        result: {
          studentName: String(msg.student_name),
          scheme: String(msg.scheme_name),
          schemeId: Number(msg.scheme_id),
          percentage: msg.combined_percentage === null ? null : Number(msg.combined_percentage),
          grade: String(msg.grade),
        },
      });
    }

    if (batchId) {
      const bRows = (await q("SELECT * FROM wa_combined_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
      const messages = (await q("SELECT * FROM wa_combined_messages WHERE batch_id = ? ORDER BY status, full_name", [batchId])) as Rows;
      return NextResponse.json({
        batch: mapBatch(b),
        messages: messages.map((m) => ({
          id: Number(m.id),
          fullName: String(m.full_name),
          admissionNo: String(m.admission_no),
          guardianName: String(m.guardian_name),
          guardianMobile: String(m.guardian_mobile),
          result: String(m.result || ""),
          combinedPercentage: m.combined_percentage === null ? null : Number(m.combined_percentage),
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

    if (schemeId) {
      const scRows = (await q("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId])) as Rows;
      const sc = scRows[0] as Record<string, unknown> | undefined;
      if (!sc) return NextResponse.json({ error: "That scheme no longer exists." }, { status: 404 });
      if (String(sc.status) !== "Published") {
        return NextResponse.json({ error: `Scheme is ${String(sc.status)} — results can be sent for Published schemes only.` }, { status: 400 });
      }
      if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "This scheme belongs to another teacher." }, { status: 403 });
      }
      const recipients = await loadRecipients(q, sc);
      const batches = (await q(
        `SELECT * FROM wa_combined_batches WHERE scheme_id = ?${mineSql} ORDER BY id DESC LIMIT 50`,
        [schemeId, ...mineParams],
      )) as Rows;
      return NextResponse.json({
        scheme: mapScheme(sc),
        recipients,
        skipDefaults: DEFAULT_BODY,
        batches: batches.map(mapBatch),
        provider,
        providerReady: Boolean(provider),
        userRole: user.role,
        userId: Number(user.id),
      });
    }

    const schemes = (await q(
      `SELECT * FROM combined_result_schemes WHERE 1=1${mineSql} AND status = 'Published'
        ORDER BY updated_at DESC, id DESC LIMIT 200`,
      mineParams,
    )) as Rows;
    const batches = (await q(`SELECT * FROM wa_combined_batches WHERE 1=1${mineSql} ORDER BY id DESC LIMIT 50`, mineParams)) as Rows;
    return NextResponse.json({
      schemes: schemes.map(mapScheme),
      batches: batches.map(mapBatch),
      summary: { published: schemes.length, batches: batches.length, sent: batches.reduce((a, b) => a + Number(b.sent_count || 0), 0), skipped: batches.reduce((a, b) => a + Number(b.skipped_count || 0), 0) },
      skipDefaults: DEFAULT_BODY,
      provider,
      providerReady: Boolean(provider),
      userRole: user.role,
      userId: Number(user.id),
    });
  } catch (err) {
    console.error("send-marks-wa-combined GET failed", err);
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
      const bRows = (await q("SELECT * FROM wa_combined_batches WHERE id = ?", [batchId])) as Rows;
      const b = bRows[0] as Record<string, unknown> | undefined;
      if (!b) return bad("That batch no longer exists.");
      if (!isAdmin && Number(b.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "Only the batch owner or an administrator may retry this batch." }, { status: 403 });
      }
      const failed = (await q("SELECT id, guardian_mobile, body FROM wa_combined_messages WHERE batch_id = ? AND status = 'Failed'", [batchId])) as Rows;
      let sent = 0;
      for (const m of failed as Rows[number][]) {
        const result = await sendWhatsApp(String(m.guardian_mobile), String(m.body));
        if (result.ok) {
          sent++;
          await q("UPDATE wa_combined_messages SET status = 'Sent', sent_at = NOW(), error = NULL, provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [result.providerRef, Number(m.id)]);
        } else {
          await q("UPDATE wa_combined_messages SET error = ? WHERE id = ?", [result.error, Number(m.id)]);
        }
      }
      await refreshCounts(q, batchId);
      await q("INSERT INTO combined_position_events (scheme_id, event, actor, note) VALUES (?, 'Result WhatsApp retried', ?, ?)", [Number(b.scheme_id), actor, `${String(b.batch_no)} · ${failed.length} failed retried, ${sent} sent`]);
      return NextResponse.json({ message: `Retry: ${sent}/${failed.length} sent.` });
    }

    const schemeId = Number(body.schemeId) || 0;
    if (!schemeId) return bad("Select the published scheme.");
    const scRows = (await q("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId])) as Rows;
    const sc = scRows[0] as Record<string, unknown> | undefined;
    if (!sc) return bad("That scheme no longer exists.");
    if (String(sc.status) !== "Published") {
      return bad(`Scheme is ${String(sc.status)} — only Published schemes can be sent.`);
    }
    if (!isAdmin && Number(sc.created_by_id) !== Number(user.id)) {
      return NextResponse.json({ error: "Only the assigned teacher or an administrator may send this scheme's results." }, { status: 403 });
    }

    const messageKind = ["Message", "Document"].includes(String(body.messageKind)) ? String(body.messageKind) : "Message";
    const template = text(String(body.body ?? ""), 600).trim() || DEFAULT_BODY[messageKind as "Message" | "Document"];
    const wanted = ((body.studentIds as number[] | undefined) ?? []).map(Number).filter(Boolean);

    const recipients = await loadRecipients(q, sc);
    const chosen = recipients.filter((r) => r.eligible && (!wanted.length || wanted.includes(r.studentId)));
    const skipped = recipients.filter((r) => !r.eligible && (!wanted.length || wanted.includes(r.studentId)));
    if (!chosen.length) return bad("No eligible recipients for this selection.");

    const batchNo = await nextBatchNo(q);
    const ins = (await q(
      `INSERT INTO wa_combined_batches
         (batch_no, scheme_id, scheme_no, scheme_name, class_name, term, message_kind, template_body, recipient_count, created_by, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [batchNo, schemeId, String(sc.scheme_no), String(sc.name), String(sc.class_name), String(sc.term),
       messageKind, template, chosen.length, actor, user.id],
    )) as unknown as { insertId: number };
    const batchId = Number(ins.insertId);

    for (const r of chosen) {
      const resultToken = messageKind === "Document" ? randomBytes(16).toString("hex") : null;
      const bodyFill = fill(template, {
        guardian_name: r.guardianName || "Guardian",
        student_name: r.fullName,
        scheme: String(sc.name),
        class: String(sc.class_name),
        term: String(sc.term),
        percent: r.combinedPercentage === null ? "-" : String(r.combinedPercentage),
        grade: r.grade,
        link: resultToken ? `${new URL(request.url).origin}/api/test-management/send-marksmarks-via-wa/combined-test-result?token=${resultToken}` : "",
        school: "EduFusion School",
      });
      await q(
        `INSERT INTO wa_combined_messages
           (batch_id, batch_no, scheme_id, scheme_name, student_id, admission_no, full_name, section, roll_number,
            guardian_name, guardian_mobile, result, combined_percentage, grade, body, result_token, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued')`,
        [batchId, batchNo, schemeId, String(sc.name), r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
         r.guardianName, r.guardianMobile, r.result, r.combinedPercentage, r.grade, bodyFill, resultToken],
      );
    }
    for (const r of skipped) {
      await q(
        `INSERT INTO wa_combined_messages
           (batch_id, batch_no, scheme_id, student_id, admission_no, full_name, guardian_name, guardian_mobile, result, combined_percentage, grade, status, skip_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Skipped', ?)`,
        [batchId, batchNo, schemeId, r.studentId, r.admissionNo, r.fullName, r.guardianName, r.guardianMobile, r.result, r.combinedPercentage, r.grade, r.reason],
      );
    }

    const queued = (await q("SELECT id, guardian_mobile, body FROM wa_combined_messages WHERE batch_id = ? AND status = 'Queued' ORDER BY id", [batchId])) as Rows;
    for (const m of queued as Rows[number][]) {
      const result = await sendWhatsApp(String(m.guardian_mobile), String(m.body));
      if (result.ok) {
        await q("UPDATE wa_combined_messages SET status = 'Sent', sent_at = NOW(), provider_ref = ?, delivery_status = 'sent', delivery_at = NOW() WHERE id = ?", [result.providerRef, Number(m.id)]);
      } else {
        await q("UPDATE wa_combined_messages SET status = 'Failed', error = ? WHERE id = ?", [result.error, Number(m.id)]);
      }
    }
    const counts = await refreshCounts(q, batchId);
    const usedProvider = await configuredProvider();
    await q("UPDATE wa_combined_batches SET provider = ? WHERE id = ?", [usedProvider || "not configured", batchId]);
    await q(
      "INSERT INTO combined_position_events (scheme_id, event, actor, note) VALUES (?, 'Result WhatsApp sent to parents', ?, ?)",
      [schemeId, actor, `${batchNo} · ${messageKind} · elig ${chosen.length}, sent ${counts.sent}, failed ${counts.failed}, skipped ${counts.skipped}`],
    );
    return NextResponse.json({
      message: `${batchNo} created — sent ${counts.sent}, failed ${counts.failed} (honest provider state), skipped ${counts.skipped} (reasons recorded).`,
      batchId,
      batchNo,
      counts,
      provider: await configuredProvider(),
    });
  } catch (err) {
    console.error("send-marks-wa-combined POST failed", err);
    return NextResponse.json({ error: "The send could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

async function nextBatchNo(q: (sql: string, params?: unknown[]) => Promise<unknown[]>) {
  const rows = (await q("SELECT batch_no FROM wa_combined_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [`WAC-${new Date().getFullYear()}-%`])) as Rows;
  const lastNo = String((rows as Rows[number][])[0]?.batch_no ?? "").match(/(\d+)$/)?.[1];
  return `WAC-${new Date().getFullYear()}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
}

async function refreshCounts(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, batchId: number) {
  await q(
    `UPDATE wa_combined_batches
        SET queued_count = (SELECT SUM(status = 'Queued') FROM wa_combined_messages WHERE batch_id = ?),
            sent_count = (SELECT SUM(status = 'Sent') FROM wa_combined_messages WHERE batch_id = ?),
            failed_count = (SELECT SUM(status = 'Failed') FROM wa_combined_messages WHERE batch_id = ?),
            skipped_count = (SELECT SUM(status = 'Skipped') FROM wa_combined_messages WHERE batch_id = ?)
      WHERE id = ?`,
    [batchId, batchId, batchId, batchId, batchId],
  );
  const rows = (await q("SELECT queued_count, sent_count, failed_count, skipped_count FROM wa_combined_batches WHERE id = ?", [batchId])) as Rows;
  const c = rows[0] as Record<string, unknown>;
  return { queued: Number(c.queued_count) || 0, sent: Number(c.sent_count) || 0, failed: Number(c.failed_count) || 0, skipped: Number(c.skipped_count) || 0 };
}

async function loadRecipients(q: (sql: string, params?: unknown[]) => Promise<unknown[]>, sc: Record<string, unknown>) {
  const campusSql = sc.campus ? " AND campus = ?" : "";
  const rosterParams: unknown[] = [String(sc.class_name)];
  if (sc.campus) rosterParams.push(String(sc.campus));
  const roster = (await q(
    `SELECT id, admission_no, full_name, roll_number, section, guardian_name, guardian_mobile FROM students
      WHERE status = 'Active' AND grade = ?${campusSql}
      ORDER BY COALESCE(NULLIF(roll_number,''), 'zz'), full_name`,
    rosterParams,
  )) as Rows;
  const schemeTests = (await q(
    `SELECT st.test_id, st.test_name, st.weight, t.max_marks FROM combined_result_scheme_tests st
      LEFT JOIN tests t ON t.id = st.test_id WHERE st.scheme_id = ? ORDER BY st.sort_order, st.id`,
    [Number(sc.id)],
  )) as Rows;
  const marks = (await q(
    `SELECT tm.test_id, tm.student_id, tm.obtained, tm.entry_status FROM test_marks tm
      JOIN combined_result_scheme_tests st ON st.test_id = tm.test_id AND st.scheme_id = ?
      WHERE tm.student_id IN (?)`,
    [Number(sc.id), roster.length ? roster.map((r) => Number(r.id)) : [0]],
  )) as Rows;
  const rulesRows = (await q("SELECT * FROM combined_result_scheme_rules WHERE scheme_id = ?", [Number(sc.id)])) as Rows;
  const rulesSc = rulesRows[0] as Record<string, unknown> | undefined;
  const scaleId = rulesSc && rulesSc.combined_scale_id ? Number(rulesSc.combined_scale_id) : 0;
  const bands = scaleId ? ((await q("SELECT grade, min_pct, max_pct, is_pass FROM grading_scale_bands WHERE scale_id = ? ORDER BY sort_order", [scaleId])) as Rows) : [];
  const bandOf = (pct: number | null) => (pct === null ? undefined : (bands as Rows[number][]).find((b) => pct >= Number(b.min_pct) && pct <= Number(b.max_pct)));

  return (roster as Rows[number][]).map((r) => {
    const combined = combineRecordedTests(schemeTests, marks, Number(r.id), rulesSc);
    const combinedPercentage = combined.percentage;
    const band = bandOf(combinedPercentage);
    const grade = band ? String(band.grade) : "—";
    const guardianMobile = String(r.guardian_mobile ?? "").trim();
    const consented = Boolean(guardianMobile);

    const result = combined.status === "Computed" ? scaleId ? Number(band?.is_pass) === 1 ? "Pass" : "Fail" : "Computed" : combined.status;

    let eligible = true;
    let reason = "";
    if (result === "Withheld") { eligible = false; reason = "Withheld — combined result withheld"; }
    else if (result === "Excluded") { eligible = false; reason = "Excluded — combined result excluded"; }
    else if (result === "Absent") { eligible = false; reason = "Absent under the scheme rule"; }
    else if (result === "Not Entered") { eligible = false; reason = "Not Entered"; }
    else if (!consented) { eligible = false; reason = "No WhatsApp consent / mobile missing"; }

    return {
      studentId: Number(r.id),
      admissionNo: String(r.admission_no || ""),
      fullName: String(r.full_name || ""),
      rollNumber: String(r.roll_number || ""),
      section: String(r.section || ""),
      guardianName: String(r.guardian_name || ""),
      guardianMobile,
      result,
      combinedPercentage,
      grade,
      eligible,
      reason,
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
    createdById: Number(b.created_by_id) || 0,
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
