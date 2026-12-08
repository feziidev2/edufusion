import { randomBytes } from "node:crypto";
import type { ResultSetHeader } from "mysql2";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { combineRecordedTests } from "@/lib/combined-test-result";
import { db } from "@/lib/db";
import { combinedResultSmsDefaults, combinedResultSmsTokens, renderResultSms, validateResultSmsTemplate } from "@/lib/result-sms-template";
import { readSentCombinedResult, resultLinkHeaders } from "@/lib/test-result-link";
import { dispatchResultSms, publicResultOrigin, resultSmsGateway, resultSmsUsage, resultSmsClock, resultSmsDispatchLock } from "@/lib/test-result-sms-gateway";

type Rows = Record<string, unknown>[];
type Query = (sql: string, params?: unknown[]) => Promise<Rows>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Rows);
const batchSource = "combined_result_sms_batches b JOIN combined_result_schemes s ON s.id = b.scheme_id";
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });
const missing = (error: string) => NextResponse.json({ error }, { status: 404 });

async function schoolName() {
  const [profile] = await query("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1");
  return String(profile?.school_name || "EduFusion School");
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.has("token")) {
    const result = await readSentCombinedResult(url.searchParams.get("token") ?? "");
    return NextResponse.json(result ? { result } : { error: "This result link is unavailable." },
      { status: result ? 200 : 404, headers: resultLinkHeaders });
  }

  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  try {
    const schemeId = Number(url.searchParams.get("schemeId"));
    const batchId = Number(url.searchParams.get("batchId"));
    const campus = campusFromCookie(request);
    const isAdmin = user.role === "admin";
    const campusSql = campus ? " AND s.campus = ?" : "";
    const schemeOwner = isAdmin ? "" : " AND s.created_by_id = ?";
    const batchOwner = isAdmin ? "" : " AND b.created_by_id = ?";
    const scope = [...(isAdmin ? [] : [user.id]), ...(campus ? [campus] : [])];

    if (batchId) {
      const [batch] = await query("SELECT b.*, s.campus FROM " + batchSource + " WHERE b.id = ?", [batchId]);
      if (!batch || (campus && batch.campus !== campus)) return missing("That batch is unavailable in this campus.");
      if (!isAdmin && Number(batch.created_by_id) !== user.id) return forbidden("This batch belongs to another staff member.");
      const messages = await query("SELECT * FROM combined_result_sms_messages WHERE batch_id = ? ORDER BY status, full_name, id", [batchId]);
      return NextResponse.json({
        batch: mapBatch(batch),
        messages: messages.map((m) => ({
          id: Number(m.id), fullName: String(m.full_name), admissionNo: String(m.admission_no),
          guardianName: String(m.guardian_name), guardianMobile: String(m.guardian_mobile), result: String(m.result || ""),
          combinedPercentage: m.combined_percentage === null ? null : Number(m.combined_percentage),
          grade: String(m.grade), body: String(m.body || ""), status: String(m.status),
          skipReason: String(m.skip_reason || ""), error: String(m.error || ""), sentAt: fmtDateTime(m.sent_at),
        })),
      });
    }

    if (schemeId) {
      const [scheme] = await query("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId]);
      if (!scheme || (campus && scheme.campus !== campus)) return missing("That scheme is unavailable in this campus.");
      if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
      if (scheme.status !== "Published") return bad("Only published combined results can be sent.");
      const [recipients, school] = await Promise.all([loadRecipients(query, scheme), schoolName()]);
      return NextResponse.json({ scheme: mapScheme(scheme), recipients, school, linkReady: Boolean(publicResultOrigin(request)) });
    }

    const schemeWhere = " FROM combined_result_schemes s WHERE s.status = 'Published'" + schemeOwner + campusSql;
    const batchWhere = " FROM " + batchSource + " WHERE 1=1" + batchOwner + campusSql;
    const [schemes, batches, [published], [totals], channel] = await Promise.all([
      query("SELECT s.*" + schemeWhere + " ORDER BY s.updated_at DESC, s.id DESC LIMIT 200", scope),
      query("SELECT b.*" + batchWhere + " ORDER BY b.id DESC LIMIT 50", scope),
      query("SELECT COUNT(*) AS total" + schemeWhere, scope),
      query("SELECT COUNT(*) AS total, COALESCE(SUM(b.sent_count), 0) AS sent, COALESCE(SUM(b.skipped_count), 0) AS skipped" + batchWhere, scope),
      resultSmsGateway(),
    ]);
    return NextResponse.json({
      schemes: schemes.map(mapScheme), batches: batches.map(mapBatch),
      summary: { published: Number(published.total), batches: Number(totals.total), sent: Number(totals.sent), skipped: Number(totals.skipped) },
      provider: channel.provider, providerReady: Boolean(channel.gateway), providerNote: channel.providerNote,
      userRole: user.role, userId: user.id,
    });
  } catch (error) {
    console.error("Combined result SMS GET failed", error);
    return NextResponse.json({ error: "Results could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  const body = await request.json().catch(() => null);
  if (!body || !["send", "retry"].includes(body.kind)) return bad("Choose a valid SMS action.");
  const isAdmin = user.role === "admin";
  const campus = campusFromCookie(request);
  const actor = user.name || user.email || "office";

  try {
    if (body.kind === "retry") {
      const [batch] = await query("SELECT b.*, s.campus FROM " + batchSource + " WHERE b.id = ?", [Number(body.batchId) || 0]);
      if (!batch || (campus && batch.campus !== campus)) return missing("That batch is unavailable in this campus.");
      if (!isAdmin && Number(batch.created_by_id) !== user.id) return forbidden("Only the batch owner or an administrator may retry this batch.");
      return await dispatchBatch(Number(batch.id), Number(batch.scheme_id), String(batch.batch_no), actor, true);
    }

    const schemeId = Number(body.schemeId);
    if (!Number.isSafeInteger(schemeId) || schemeId < 1) return bad("Select a published scheme.");
    const [scheme] = await query("SELECT * FROM combined_result_schemes WHERE id = ?", [schemeId]);
    if (!scheme || (campus && scheme.campus !== campus)) return missing("That scheme is unavailable in this campus.");
    if (!isAdmin && Number(scheme.created_by_id) !== user.id) return forbidden("This scheme belongs to another teacher.");
    if (scheme.status !== "Published") return bad("Only published combined results can be sent.");
    if (body.messageKind !== "Summary" && body.messageKind !== "Secure link") return bad("Choose a message format.");
    const kind = body.messageKind as keyof typeof combinedResultSmsDefaults;
    const template = typeof body.body === "string" ? body.body.trim() : combinedResultSmsDefaults[kind];
    const invalid = validateResultSmsTemplate(template, kind, combinedResultSmsTokens);
    if (invalid) return bad(invalid);
    const origin = kind === "Secure link" ? publicResultOrigin(request) : null;
    if (kind === "Secure link" && !origin) return bad("Set the public school URL before sending links.");
    if (!Array.isArray(body.studentIds) || !body.studentIds.length || body.studentIds.some(
      (id: unknown) => typeof id !== "number" || !Number.isSafeInteger(id) || id < 1,
    )) return bad("Select at least one eligible recipient.");

    const wanted = new Set<number>(body.studentIds);
    const [recipients, school] = await Promise.all([loadRecipients(query, scheme), schoolName()]);
    const selected = recipients.filter((r) => r.eligible && wanted.has(r.studentId));
    if (selected.length !== wanted.size) return bad("One or more selected results changed. Refresh and review your selection.");
    const skipped = recipients.filter((r) => !r.eligible);
    const connection = await db.getConnection();
    const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Rows);
    const sequenceLock = String(process.env.DB_NAME).slice(0, 38) + ":combined-result-sms-no";
    let locked = false;
    let batchId: number;
    let batchNo: string;
    try {
      const [lock] = await select("SELECT GET_LOCK(?, 5) AS acquired", [sequenceLock]);
      locked = Number(lock.acquired) === 1;
      if (!locked) return NextResponse.json({ error: "Another batch is being created. Try again shortly." }, { status: 409 });
      await connection.beginTransaction();
      const prefix = "CRMS-" + resultSmsClock.format(new Date()).slice(0, 4) + "-";
      const [previous] = await select("SELECT batch_no FROM combined_result_sms_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [prefix + "%"]);
      batchNo = prefix + String(Number(String(previous?.batch_no ?? "").match(/(\d+)$/)?.[1] ?? 0) + 1).padStart(6, "0");

      const [inserted] = await connection.query<ResultSetHeader>(
        "INSERT INTO combined_result_sms_batches (batch_no, scheme_id, scheme_no, scheme_name, class_name, term, message_kind, template_body, recipient_count, skipped_count, queued_count, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [batchNo, schemeId, scheme.scheme_no, scheme.name, scheme.class_name, scheme.term, kind, template, selected.length, skipped.length, selected.length, actor, user.id],
      );
      batchId = inserted.insertId;

      const rows = [...selected, ...skipped].map((r) => {
        const token = r.eligible && origin ? randomBytes(16).toString("hex") : null;
        const rendered = r.eligible ? renderResultSms(template, {
          guardian_name: r.guardianName || "Guardian", student_name: r.fullName, percent: String(r.combinedPercentage ?? "-"),
          grade: r.grade, scheme: String(scheme.name), class: String(scheme.class_name), term: String(scheme.term), school,
          link: token ? origin + "/results/combined/" + token : "",
        }) : null;
        return [batchId, batchNo, schemeId, scheme.name, r.studentId, r.admissionNo, r.fullName, r.section, r.rollNumber,
          r.guardianName, r.guardianMobile, r.result, r.combinedPercentage, r.grade, rendered, token, r.eligible ? "Queued" : "Skipped", r.reason];
      });
      await connection.query(
        "INSERT INTO combined_result_sms_messages (batch_id, batch_no, scheme_id, scheme_name, student_id, admission_no, full_name, section, roll_number, guardian_name, guardian_mobile, result, combined_percentage, grade, body, result_token, status, skip_reason) VALUES ?",
        [rows],
      );
      await connection.query("INSERT INTO combined_position_events (scheme_id, event, actor, note) VALUES (?, 'Result SMS batch created', ?, ?)",
        [schemeId, actor, batchNo + " · " + selected.length + " queued · " + skipped.length + " skipped"]);
      await connection.commit();
    } finally {
      try {
        await connection.rollback();
        if (locked) await select("SELECT RELEASE_LOCK(?)", [sequenceLock]);
        connection.release();
      } catch {
        connection.destroy();
      }
    }

    return await dispatchBatch(batchId, schemeId, batchNo, actor, false);
  } catch (error) {
    console.error("Combined result SMS POST failed", error);
    return NextResponse.json({ error: "The SMS action could not be completed. Check delivery history before trying again." }, { status: 500 });
  }
}

async function dispatchBatch(batchId: number, schemeId: number, batchNo: string, actor: string, retry: boolean) {
  const connection = await db.getConnection();
  const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Rows);
  const lockName = resultSmsDispatchLock();
  let locked = false;
  try {
    const [lock] = await select("SELECT GET_LOCK(?, 2) AS acquired", [lockName]);
    locked = Number(lock.acquired) === 1;
    if (locked) {
      const [channel, [scheme], messages] = await Promise.all([
        resultSmsGateway(),
        select("SELECT * FROM combined_result_schemes WHERE id = ? AND status = 'Published'", [schemeId]),
        select("SELECT * FROM combined_result_sms_messages WHERE batch_id = ? AND status IN (?) ORDER BY id",
          [batchId, retry ? ["Queued", "Failed"] : ["Queued"]]),
      ]);
      const current = new Map(scheme ? (await loadRecipients(select, scheme)).map((r) => [r.studentId, r]) : []);
      const usage = channel.gateway ? await resultSmsUsage(select, "combined") : { daily: 0, monthly: 0 };
      for (const m of messages) {
        const r = current.get(Number(m.student_id));
        if (!r?.eligible || r.guardianMobile !== m.guardian_mobile || r.fullName !== m.full_name || r.guardianName !== m.guardian_name
          || r.combinedPercentage !== (m.combined_percentage === null ? null : Number(m.combined_percentage)) || r.grade !== m.grade || r.result !== m.result) {
          await select("UPDATE combined_result_sms_messages SET status = 'Skipped', skip_reason = ?, error = NULL WHERE id = ?",
            ["Result or guardian details changed. Review the scheme and create a new batch.", m.id]);
          continue;
        }
        let error = channel.providerNote;
        if (channel.gateway) {
          error = usage.daily >= channel.gateway.dailyLimit || usage.monthly >= channel.gateway.monthlyLimit
            ? "The configured result SMS sending limit has been reached."
            : await dispatchResultSms(channel.gateway, r.guardianMobile, String(m.body), batchNo + "-" + String(m.id));
        }
        if (error) {
          await select("UPDATE combined_result_sms_messages SET status = 'Failed', error = ? WHERE id = ?", [error, m.id]);
        } else {
          usage.daily++;
          usage.monthly++;
          await select("UPDATE combined_result_sms_messages SET status = 'Sent', sent_at = ?, error = NULL WHERE id = ?",
            [resultSmsClock.format(new Date()), m.id]);
        }
      }
      await select("UPDATE combined_result_sms_batches SET provider = ? WHERE id = ?", [channel.provider, batchId]);
      if (messages.length) await select("INSERT INTO combined_position_events (scheme_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [schemeId, retry ? "Result SMS retried" : "Result SMS dispatched", actor, batchNo + " · " + messages.length + " processed"]);
    }

    const [row] = await select("SELECT COUNT(CASE WHEN status = 'Queued' THEN 1 END) AS queued, COUNT(CASE WHEN status = 'Sent' THEN 1 END) AS sent, COUNT(CASE WHEN status = 'Failed' THEN 1 END) AS failed, COUNT(CASE WHEN status = 'Skipped' THEN 1 END) AS skipped FROM combined_result_sms_messages WHERE batch_id = ?", [batchId]);
    const counts = { queued: Number(row.queued), sent: Number(row.sent), failed: Number(row.failed), skipped: Number(row.skipped) };
    if (locked) await select("UPDATE combined_result_sms_batches SET queued_count = ?, sent_count = ?, failed_count = ?, skipped_count = ? WHERE id = ?",
      [counts.queued, counts.sent, counts.failed, counts.skipped, batchId]);
    return NextResponse.json({ batchId, counts, message: batchNo + " · " + counts.sent + " sent · " + counts.failed + " failed · " + counts.skipped + " skipped · " + counts.queued + " queued" });
  } finally {
    try {
      if (locked) await select("SELECT RELEASE_LOCK(?)", [lockName]);
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}
async function loadRecipients(q: Query, sc: Record<string, unknown>) {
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

    const result = combined.status === "Computed" ? scaleId ? Number(band?.is_pass) === 1 ? "Pass" : "Fail" : "Computed" : combined.status;

    let eligible = true;
    let reason = "";
    if (result === "Withheld") { eligible = false; reason = "Withheld — combined result withheld"; }
    else if (result === "Excluded") { eligible = false; reason = "Excluded — combined result excluded"; }
    else if (result === "Absent") { eligible = false; reason = "Absent under the scheme rule"; }
    else if (result === "Not Entered") { eligible = false; reason = "Not Entered"; }
    else if (!guardianMobile) { eligible = false; reason = "Guardian mobile missing"; }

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
