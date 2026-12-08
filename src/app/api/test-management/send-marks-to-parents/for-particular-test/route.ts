import { randomBytes } from "node:crypto";
import type { ResultSetHeader } from "mysql2";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { markPercentage, testGradeLookup } from "@/lib/test-grading";
import { specialMarkStatuses } from "@/lib/test-marks-entry";
import { renderResultSms, resultSmsDefaults, validateResultSmsTemplate, type ResultSmsKind } from "@/lib/result-sms-template";
import { dispatchResultSms, publicResultOrigin, resultSmsGateway, resultSmsUsage, resultSmsDispatchLock } from "@/lib/test-result-sms-gateway";
import { readSentTestResult, resultLinkHeaders } from "@/lib/test-result-link";

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
const query: Query = (sql, params = []) => db.query(sql, params).then(([rows]) => rows as Row[]);
const sendable = ["Published", "Locked"];
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });
const missing = (error: string) => NextResponse.json({ error }, { status: 404 });
const lockPrefix = (suffix: string) => `${process.env.DB_NAME?.slice(0, 42)}:${suffix}`;

const schoolClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.has("token")) {
    const result = await readSentTestResult(url.searchParams.get("token") ?? "");
    return NextResponse.json(result ? { result } : { error: "This result link is unavailable." },
      { status: result ? 200 : 404, headers: resultLinkHeaders });
  }

  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  try {
    const testId = Number(url.searchParams.get("testId"));
    const batchId = Number(url.searchParams.get("batchId"));
    const isAdmin = user.role === "admin";
    const campus = campusFromCookie(request);
    const campusSql = campus ? " AND t.campus = ?" : "";
    const campusParams = campus ? [campus] : [];
    const testScope = isAdmin ? "" : " AND t.created_by_id = ?";
    const batchScope = isAdmin ? "" : " AND b.created_by_id = ?";
    const ownerParams = isAdmin ? [] : [user.id];

    if (batchId) {
      const [batch] = await query("SELECT b.*, t.campus FROM test_mark_sms_batches b JOIN tests t ON t.id = b.test_id WHERE b.id = ?", [batchId]);
      if (!batch || (campus && batch.campus !== campus)) return missing("That batch is unavailable in this campus.");
      if (!isAdmin && Number(batch.created_by_id) !== user.id) return forbidden("This batch belongs to another staff member.");
      const messages = await query("SELECT * FROM test_mark_sms_messages WHERE batch_id = ? ORDER BY full_name, id", [batchId]);
      return NextResponse.json({
        batch: mapBatch(batch),
        messages: messages.map((message) => ({
          id: Number(message.id), fullName: String(message.full_name), admissionNo: String(message.admission_no),
          guardianName: String(message.guardian_name), guardianMobile: String(message.guardian_mobile),
          entryStatus: String(message.entry_status || ""), obtained: message.obtained == null ? null : Number(message.obtained),
          percentage: message.percentage == null ? null : Number(message.percentage), grade: String(message.grade),
          body: String(message.body || ""), status: String(message.status), skipReason: String(message.skip_reason || ""),
          error: String(message.error || ""), sentAt: formatDateTime(message.sent_at),
        })),
      });
    }

    if (testId) {
      const [test] = await query("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId]);
      if (!test || (campus && test.campus !== campus)) return missing("That test is unavailable in this campus.");
      if (!isAdmin && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
      if (!sendable.includes(String(test.status))) return bad("Only published or locked results can be sent.");
      const [recipients, school] = await Promise.all([loadRecipients(query, test), schoolName(query)]);
      return NextResponse.json({ test: mapTest(test), recipients, school, linkReady: Boolean(publicResultOrigin(request)) });
    }

    const batchFrom = "test_mark_sms_batches b JOIN tests t ON t.id = b.test_id";
    const [tests, batches, [totals], [testCount], channel] = await Promise.all([
      query(`SELECT t.* FROM tests t WHERE t.is_archived = 0 AND t.status IN (?)${testScope}${campusSql} ORDER BY t.assessment_date DESC, t.id DESC LIMIT 200`, [sendable, ...ownerParams, ...campusParams]),
      query(`SELECT b.* FROM ${batchFrom} WHERE 1=1${batchScope}${campusSql} ORDER BY b.id DESC LIMIT 50`, [...ownerParams, ...campusParams]),
      query(`SELECT COUNT(*) AS batches, COALESCE(SUM(b.sent_count),0) AS sent, COALESCE(SUM(b.skipped_count),0) AS skipped
        FROM ${batchFrom} WHERE 1=1${batchScope}${campusSql}`, [...ownerParams, ...campusParams]),
      query(`SELECT COUNT(*) AS total FROM tests t WHERE t.is_archived = 0 AND t.status IN (?)${testScope}${campusSql}`, [sendable, ...ownerParams, ...campusParams]),
      resultSmsGateway(),
    ]);
    return NextResponse.json({
      tests: tests.map(mapTest), batches: batches.map(mapBatch),
      summary: { published: Number(testCount.total), batches: Number(totals.batches), sent: Number(totals.sent), skipped: Number(totals.skipped) },
      provider: channel.provider, providerReady: Boolean(channel.gateway), providerNote: channel.providerNote, userRole: user.role,
    });
  } catch (error) {
    console.error("Result SMS GET failed", error);
    return NextResponse.json({ error: "Result SMS data could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return forbidden("Staff access required.");

  const body = await request.json().catch(() => null);
  if (!body || !["send", "retry"].includes(body.kind)) return bad("Choose a valid SMS action.");
  const actor = user.name || user.email || "office";
  const campus = campusFromCookie(request);

  try {
    if (body.kind === "retry") {
      if (user.role !== "admin") return forbidden("Only administrators can retry SMS batches.");
      const batchId = Number(body.batchId);
      if (!Number.isSafeInteger(batchId) || batchId < 1) return bad("Choose a batch.");
      const [batch] = await query("SELECT b.*, t.campus FROM test_mark_sms_batches b JOIN tests t ON t.id = b.test_id WHERE b.id = ?", [batchId]);
      if (!batch || (campus && batch.campus !== campus)) return missing("That batch is unavailable in this campus.");
      const counts = await dispatchBatch(batchId, Number(batch.test_id), actor, true);
      return NextResponse.json({ batchId, counts, message: batchStatus(String(batch.batch_no), counts) });
    }

    const testId = Number(body.testId);
    if (!Number.isSafeInteger(testId) || testId < 1) return bad("Select a published test.");
    const [test] = await query("SELECT * FROM tests WHERE id = ? AND is_archived = 0", [testId]);
    if (!test || (campus && test.campus !== campus)) return missing("That test is unavailable in this campus.");
    if (user.role !== "admin" && Number(test.created_by_id) !== user.id) return forbidden("This test belongs to another teacher.");
    if (!sendable.includes(String(test.status))) return bad("Only published or locked results can be sent.");
    if (body.messageKind !== "Summary" && body.messageKind !== "Secure link") return bad("Choose a message format.");
    const kind: ResultSmsKind = body.messageKind;
    const template = typeof body.body === "string" ? body.body.trim() : resultSmsDefaults[kind];
    const invalid = validateResultSmsTemplate(template, kind);
    if (invalid) return bad(invalid);
    const origin = kind === "Secure link" ? publicResultOrigin(request) : null;
    if (kind === "Secure link" && !origin) return bad("Set the public school URL before sending links.");
    if (!Array.isArray(body.studentIds) || !body.studentIds.length
      || body.studentIds.some((id: unknown) => typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)) {
      return bad("Select at least one guardian with an eligible result.");
    }

    const wanted = new Set<number>(body.studentIds);
    const [recipients, school, channel] = await Promise.all([loadRecipients(query, test), schoolName(query), resultSmsGateway()]);
    const selected = recipients.filter((recipient) => recipient.eligible && wanted.has(recipient.studentId));
    if (selected.length !== wanted.size) return bad("One or more selected results changed. Refresh and check your selection.");
    const skipped = recipients.filter((recipient) => !recipient.eligible);
    const date = formatDateTime(test.assessment_date).slice(0, 10);
    const connection = await db.getConnection();
    const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Row[]);
    const sequenceLock = lockPrefix("result-sms-no");
    let acquired = false;
    let batchId: number;
    let batchNo: string;
    try {
      const [lock] = await select("SELECT GET_LOCK(?, 5) AS acquired", [sequenceLock]);
      acquired = Number(lock.acquired) === 1;
      if (!acquired) return NextResponse.json({ error: "Another SMS batch is being created. Try again shortly." }, { status: 409 });
      await connection.beginTransaction();
      const yearPrefix = `MPS-${schoolClock.format(new Date()).slice(0, 4)}-`;
      const [last] = await select("SELECT batch_no FROM test_mark_sms_batches WHERE batch_no LIKE ? ORDER BY id DESC LIMIT 1", [yearPrefix + "%"]);
      const sequence = Number(String(last?.batch_no ?? "").match(/(\d+)$/)?.[1] ?? 0) + 1;
      batchNo = yearPrefix + String(sequence).padStart(6, "0");
      const [inserted] = await connection.query<ResultSetHeader>(
        `INSERT INTO test_mark_sms_batches (batch_no, test_id, test_no, test_name, class_name, subject_name, assessment_date,
          message_kind, template_body, recipient_count, skipped_count, queued_count, provider, created_by, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [batchNo, testId, test.test_no, test.name, test.class_name, test.subject_name, date || null, kind, template,
          selected.length, skipped.length, selected.length, channel.provider, actor, user.id],
      );
      batchId = inserted.insertId;
      const rows = [...selected, ...skipped].map((recipient) => {
        const token = recipient.eligible && kind === "Secure link" ? randomBytes(16).toString("hex") : null;
        const rendered = recipient.eligible ? renderResultSms(template, {
          guardian_name: recipient.guardianName || "Guardian", student_name: recipient.fullName,
          test: String(test.name), subject: String(test.subject_name), date, obtained: String(recipient.obtained ?? "—"),
          max: String(Number(test.max_marks)), percent: String(recipient.percentage ?? "—"), grade: recipient.grade,
          link: token ? `${origin}/results/test/${token}` : "", school,
        }) : null;
        return [batchId, batchNo, testId, test.name, recipient.studentId, recipient.admissionNo, recipient.fullName, recipient.section,
          recipient.rollNumber, recipient.guardianName, recipient.guardianMobile, recipient.entryStatus, recipient.obtained,
          Number(test.max_marks), recipient.percentage, recipient.grade, rendered, token, recipient.eligible ? "Queued" : "Skipped", recipient.reason];
      });
      await connection.query(
        `INSERT INTO test_mark_sms_messages (batch_id, batch_no, test_id, test_name, student_id, admission_no, full_name, section, roll_number,
          guardian_name, guardian_mobile, entry_status, obtained, max_marks, percentage, grade, body, result_token, status, skip_reason) VALUES ?`, [rows],
      );
      await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, 'Result SMS batch created', ?, ?)",
        [testId, actor, `${batchNo} · ${selected.length} queued · ${skipped.length} ineligible`]);
      await connection.commit();
    } finally {
      try {
        await connection.rollback();
        if (acquired) await select("SELECT RELEASE_LOCK(?)", [sequenceLock]);
        connection.release();
      } catch {
        connection.destroy();
      }
    }

    const counts = await dispatchBatch(batchId, testId, actor, false);
    return NextResponse.json({ batchId, counts, message: batchStatus(batchNo, counts) });
  } catch (error) {
    console.error("Result SMS POST failed", error);
    return NextResponse.json({ error: "The SMS action could not be completed. Check delivery history for an existing batch before sending again." }, { status: 500 });
  }
}

async function dispatchBatch(batchId: number, testId: number, actor: string, retry: boolean) {
  const connection = await db.getConnection();
  const select: Query = (sql, params = []) => connection.query(sql, params).then(([rows]) => rows as Row[]);
  const dispatchLock = resultSmsDispatchLock();
  let acquired = false;
  try {
    const [lock] = await select("SELECT GET_LOCK(?, 2) AS acquired", [dispatchLock]);
    acquired = Number(lock.acquired) === 1;
    if (!acquired) return await refreshCounts(select, batchId, false);
    const [channel, [test], messages] = await Promise.all([
      resultSmsGateway(),
      select("SELECT * FROM tests WHERE id = ? AND is_archived = 0 AND status IN (?)", [testId, sendable]),
      select("SELECT * FROM test_mark_sms_messages WHERE batch_id = ? AND status IN (?) ORDER BY id", [batchId, retry ? ["Queued", "Failed"] : ["Queued"]]),
    ]);
    const current = new Map(test ? (await loadRecipients(select, test)).map((recipient) => [recipient.studentId, recipient]) : []);
    let { daily, monthly } = channel.gateway ? await resultSmsUsage(select, "particular") : { daily: 0, monthly: 0 };
    for (const message of messages) {
      const recipient = current.get(Number(message.student_id));
      if (!recipient?.eligible || recipient.guardianMobile !== message.guardian_mobile || recipient.obtained !== Number(message.obtained)
        || recipient.percentage !== Number(message.percentage) || recipient.grade !== message.grade) {
        await connection.query("UPDATE test_mark_sms_messages SET status = 'Skipped', skip_reason = ?, error = NULL WHERE id = ?",
          ["Result or guardian contact changed. Review the test and create a new batch.", message.id]);
        continue;
      }
      let failure = channel.providerNote;
      if (channel.gateway) {
        failure = daily >= channel.gateway.dailyLimit || monthly >= channel.gateway.monthlyLimit
          ? "The configured result SMS sending limit has been reached."
          : await dispatchResultSms(channel.gateway, recipient.guardianMobile, String(message.body), `${message.batch_no}-${message.id}`);
      }
      if (failure) {
        await connection.query("UPDATE test_mark_sms_messages SET status = 'Failed', error = ? WHERE id = ?", [failure, message.id]);
      } else {
        daily += 1;
        monthly += 1;
        await connection.query("UPDATE test_mark_sms_messages SET status = 'Sent', sent_at = ?, error = NULL WHERE id = ?", [schoolClock.format(new Date()), message.id]);
      }
    }
    await connection.query("UPDATE test_mark_sms_batches SET provider = ? WHERE id = ?", [channel.provider, batchId]);
    if (messages.length) await connection.query("INSERT INTO test_events (test_id, event, actor, note) VALUES (?, ?, ?, ?)",
      [testId, retry ? "Result SMS retried" : "Result SMS dispatched", actor, `Batch ${batchId} · ${messages.length} processed`]);
    return await refreshCounts(select, batchId);
  } finally {
    try {
      if (acquired) await select("SELECT RELEASE_LOCK(?)", [dispatchLock]);
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

async function refreshCounts(select: Query, batchId: number, persist = true) {
  const [row] = await select(`SELECT COUNT(CASE WHEN status = 'Queued' THEN 1 END) AS queued,
    COUNT(CASE WHEN status = 'Sent' THEN 1 END) AS sent, COUNT(CASE WHEN status = 'Failed' THEN 1 END) AS failed,
    COUNT(CASE WHEN status = 'Skipped' THEN 1 END) AS skipped FROM test_mark_sms_messages WHERE batch_id = ?`, [batchId]);
  const counts = { queued: Number(row.queued), sent: Number(row.sent), failed: Number(row.failed), skipped: Number(row.skipped) };
  if (persist) await select("UPDATE test_mark_sms_batches SET queued_count = ?, sent_count = ?, failed_count = ?, skipped_count = ? WHERE id = ?",
    [counts.queued, counts.sent, counts.failed, counts.skipped, batchId]);
  return counts;
}

function batchStatus(batchNo: string, counts: Awaited<ReturnType<typeof refreshCounts>>) {
  return `${batchNo} · ${counts.sent} sent · ${counts.failed} failed · ${counts.skipped} skipped${counts.queued ? ` · ${counts.queued} queued` : ""}.`;
}

async function schoolName(select: Query) {
  const [profile] = await select("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1");
  return String(profile?.school_name || "EduFusion School");
}

async function loadRecipients(select: Query, test: Row) {
  const sections = String(test.section_names || "").split(",").map((section) => section.trim()).filter(Boolean);
  const campus = String(test.campus || "");
  const id = Number(test.id);
  const max = Number(test.max_marks);
  const [roster, marks, { gradeOf }] = await Promise.all([
    sections.length ? select(`SELECT id, admission_no, full_name, roll_number, section, guardian_name, guardian_mobile FROM students
      WHERE status = 'Active' AND grade = ? AND section IN (?) AND (? = '' OR campus = ?)
      ORDER BY COALESCE(NULLIF(roll_number, ''), 'zz'), full_name, id`, [test.class_name, sections, campus, campus]) : [],
    select("SELECT student_id, obtained, entry_status FROM test_marks WHERE test_id = ?", [id]),
    testGradeLookup(select, id),
  ]);
  const byStudent = new Map(marks.map((mark) => [Number(mark.student_id), mark]));
  return roster.map((student) => {
    const studentId = Number(student.id);
    const mark = byStudent.get(studentId);
    const special = specialMarkStatuses.find((status) => status === mark?.entry_status);
    const obtained = special || mark?.obtained == null ? null : Number(mark.obtained);
    const percentage = obtained !== null && max > 0 ? markPercentage(obtained, max) : null;
    const guardianMobile = String(student.guardian_mobile || "").trim();
    let reason = "";
    if (special) reason = special === "Withheld" ? "Withheld result" : special;
    else if (obtained === null) reason = "Marks not entered";
    else if (percentage === null) reason = "Test has no valid maximum marks";
    else if (!guardianMobile) reason = "Guardian mobile missing";
    return {
      studentId, admissionNo: String(student.admission_no || ""), fullName: String(student.full_name || ""),
      rollNumber: String(student.roll_number || ""), section: String(student.section || ""),
      guardianName: String(student.guardian_name || ""), guardianMobile, entryStatus: special ?? (obtained === null ? "" : "Entered"),
      obtained, percentage, grade: gradeOf(percentage, studentId), eligible: !reason, reason,
    };
  });
}

function mapTest(test: Row) {
  return {
    id: Number(test.id), testNo: String(test.test_no || ""), name: String(test.name || ""), className: String(test.class_name || ""),
    sectionNames: String(test.section_names || ""), subjectName: String(test.subject_name || ""), maxMarks: Number(test.max_marks || 0),
    assessmentDate: formatDateTime(test.assessment_date).slice(0, 10), status: String(test.status || ""),
  };
}

function mapBatch(batch: Row) {
  return {
    id: Number(batch.id), batchNo: String(batch.batch_no || ""), testId: Number(batch.test_id), testName: String(batch.test_name || ""),
    className: String(batch.class_name || ""), messageKind: String(batch.message_kind || ""), recipientCount: Number(batch.recipient_count || 0),
    skippedCount: Number(batch.skipped_count || 0), queuedCount: Number(batch.queued_count || 0), sentCount: Number(batch.sent_count || 0),
    failedCount: Number(batch.failed_count || 0), provider: String(batch.provider || ""), createdBy: String(batch.created_by || ""),
    createdAt: formatDateTime(batch.created_at),
  };
}

function formatDateTime(value: unknown) {
  if (!value) return "";
  if (!(value instanceof Date)) return String(value).slice(0, 19);
  const part = (number: number) => String(number).padStart(2, "0");
  return `${value.getFullYear()}-${part(value.getMonth() + 1)}-${part(value.getDate())} ${part(value.getHours())}:${part(value.getMinutes())}:${part(value.getSeconds())}`;
}
