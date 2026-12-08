import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { db } from "@/lib/db";
import {
  diarySmsDefaults, validateDiarySmsTemplate, type DiaryRecipient, type DiarySmsKind,
} from "@/lib/diary-sms";
import type { ExamRow } from "@/lib/exam-workflow";
import type { SessionUser } from "@/lib/session";
import { dispatchResultSms, publicResultOrigin, resultSmsGateway } from "@/lib/test-result-sms-gateway";

type Query = (sql: string, params?: unknown[]) => Promise<ExamRow[]>;
const query: Query = (sql, values = []) => db.query(sql, values).then(([rows]) => rows as ExamRow[]);

const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" });
const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Karachi" });
const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const date = (value: unknown) => (value instanceof Date ? day.format(value) : String(value || "").slice(0, 10));
const stamp = (value: unknown) => (value instanceof Date ? clock.format(value) : String(value || ""));
const admin = (user: SessionUser) => user.role === "admin";
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

class DiaryError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
  if (error instanceof DiaryError) return json({ error: error.message }, error.status);
  console.error("Diary SMS operation failed", error instanceof Error ? `${error.name}: ${error.message} ${error.stack ?? ""}` : "Unknown error");
  return json({ error: "The diary SMS operation could not be completed." }, 500);
}

function batchSummary(row: ExamRow) {
  return {
    id: Number(row.id),
    batchNo: String(row.batch_no),
    diaryId: Number(row.diary_id),
    diaryNo: String(row.diary_no),
    scopeName: String(row.scope_name),
    messageKind: row.message_kind as DiarySmsKind,
    templateBody: String(row.template_body),
    delivery: row.delivery as "Now" | "Scheduled",
    scheduledFor: stamp(row.scheduled_for),
    provider: String(row.provider || ""),
    createdBy: String(row.created_by || ""),
    createdAt: stamp(row.created_at),
    recipientCount: Number(row.recipient_count ?? 0),
    sentCount: Number(row.sent_count),
    failedCount: Number(row.failed_count),
    skippedCount: Number(row.skipped_count),
    revokedCount: Number(row.revoked_count),
  };
}

async function recipients(q: Query, diary: ExamRow) {
  const rows = await q(
    `SELECT s.id, s.admission_no, s.full_name, s.father_name, s.guardian_mobile
     FROM student_enrollments e JOIN students s ON s.admission_no = e.admission_no
     WHERE e.class_name = ? AND e.section_name = ? AND e.status = 'Active'
       AND e.id = (SELECT MAX(x.id) FROM student_enrollments x WHERE x.admission_no = e.admission_no)
     ORDER BY s.full_name`, [String(diary.class_name), String(diary.section_name)]);
  const optOuts = await q("SELECT mobile FROM sms_opt_outs");
  const optedOut = new Set(optOuts.map((row) => String(row.mobile || "").trim()).filter(Boolean));
  const grouped = new Map<string, DiaryRecipient & { children: string[] }>();
  for (const row of rows) {
    const mobile = String(row.guardian_mobile || "").trim();
    const key = mobile || `student:${row.id}`;
    const existing = grouped.get(key);
    const name = String(row.full_name || "");
    if (existing) { existing.children.push(name); continue; }
    grouped.set(key, {
      studentId: Number(row.id),
      admissionNo: String(row.admission_no || ""),
      fullName: name,
      guardianName: String(row.father_name || "") || "Guardian",
      guardianMobile: mobile,
      eligible: false,
      reason: "",
      children: [name],
    });
  }
  return { list: [...grouped.values()], optedOut };
}

const guardianKey = (recipient: { studentId: number; guardianMobile: string }) =>
  recipient.guardianMobile || `student:${recipient.studentId}`;

function eligibility(recipient: DiaryRecipient, optedOut: Set<string>) {
  if (!recipient.guardianMobile) return { eligible: false, reason: "No guardian mobile on record" };
  if (optedOut.has(recipient.guardianMobile)) return { eligible: false, reason: "Guardian opted out of SMS" };
  return { eligible: true, reason: "" };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const campus = campusFromCookie(request);
  const params = new URL(request.url).searchParams;

  // Public secure link resolution — no session needed beyond a valid token.
  if (params.has("token")) {
    const token = clean(params.get("token")).toUpperCase();
    if (!/^[0-9A-F]{32}$/.test(token)) return json({ error: "This diary link is not valid." }, 404);
    const [row] = await query(
      `SELECT m.token, m.body, m.guardian_name, m.children, m.status, m.link_expires_at, d.diary_no, d.diary_date,
        d.class_name, d.section_name, d.subject_name, d.topic, d.classwork, d.homework, d.due_date, d.instructions
       FROM homework_diary_sms_messages m JOIN homework_diaries d ON d.id = m.diary_id
       WHERE m.token = ? LIMIT 1`, [token]);
    if (!row) return json({ error: "This diary link is not valid." }, 404);
    if (String(row.status) !== "Sent") return json({ error: "This diary link is not active." }, 403);
    if (row.link_expires_at instanceof Date && row.link_expires_at.getTime() < Date.now()) {
      return json({ error: "This diary link has expired." }, 410);
    }
    return json({
      diary: {
        diaryNo: String(row.diary_no), diaryDate: date(row.diary_date), className: String(row.class_name),
        sectionName: String(row.section_name), subjectName: String(row.subject_name), topic: String(row.topic),
        classwork: String(row.classwork || ""), homework: String(row.homework || ""), dueDate: date(row.due_date),
        instructions: String(row.instructions || ""),
      },
      guardian: String(row.guardian_name || ""), children: String(row.children || ""),
    });
  }

  try {
    if (params.has("batchId")) {
      const id = Number(params.get("batchId"));
      if (!validId(id)) throw new DiaryError("Choose a batch.");
      const [batch] = await query(
        "SELECT b.*, (SELECT COUNT(*) FROM homework_diary_sms_messages m WHERE m.batch_id = b.id) AS recipient_count" +
        " FROM homework_diary_sms_batches b WHERE b.id = ?", [id]);
      if (!batch) throw new DiaryError("The batch is unavailable.", 404);
      const messages = await query(
        "SELECT id, full_name, admission_no, children, guardian_name, guardian_mobile, body, status, skip_reason," +
        " error, token, link_expires_at, sent_at FROM homework_diary_sms_messages WHERE batch_id = ? ORDER BY id", [id]);
      return json({
        batch: batchSummary(batch),
        messages: messages.map((row) => ({
          id: Number(row.id), fullName: String(row.full_name || ""), admissionNo: String(row.admission_no || ""),
          children: String(row.children || ""), guardianName: String(row.guardian_name || ""),
          guardianMobile: String(row.guardian_mobile || ""), body: String(row.body || ""),
          status: String(row.status || ""), skipReason: String(row.skip_reason || ""), error: String(row.error || ""),
          token: String(row.token || ""), linkExpiresAt: stamp(row.link_expires_at), sentAt: stamp(row.sent_at),
        })),
      });
    }
    const gateway = await resultSmsGateway();
    const providerNote = gateway.gateway
      ? "Gateway ready"
      : gateway.provider ? `${gateway.provider} is active in SMS Settings. Diary SMS requires a connected Custom HTTP gateway.` : "No active SMS settings.";
    if (params.has("diaryId")) {
      const id = Number(params.get("diaryId"));
      if (!validId(id)) throw new DiaryError("Choose a published diary.");
      const [diary] = await query("SELECT * FROM homework_diaries WHERE id = ?", [id]);
      if (!diary) throw new DiaryError("The diary is unavailable.", 404);
      if (String(diary.status) !== "Published") throw new DiaryError("Only a published diary can be sent.", 409);
      const { list, optedOut } = await recipients(query, diary);
      const withState = list.map((recipient) => {
        const state = eligibility(recipient, optedOut);
        return { ...recipient, children: recipient.children.join(", "), eligible: state.eligible, reason: state.reason };
      });
      const batches = await query(
        "SELECT b.*, (SELECT COUNT(*) FROM homework_diary_sms_messages m WHERE m.batch_id = b.id) AS recipient_count" +
        " FROM homework_diary_sms_batches b WHERE b.diary_id = ? ORDER BY b.id DESC", [id]);
      return json({
        diary: {
          id: Number(diary.id), diaryNo: String(diary.diary_no), diaryDate: date(diary.diary_date),
          className: String(diary.class_name), sectionName: String(diary.section_name), subjectName: String(diary.subject_name),
          topic: String(diary.topic), classwork: String(diary.classwork || ""), homework: String(diary.homework || ""),
          dueDate: date(diary.due_date), instructions: String(diary.instructions || ""),
          publishedAt: stamp(diary.published_at), revisedAt: stamp(diary.revised_at), createdBy: String(diary.created_by || ""),
        },
        recipients: withState,
        batches: batches.map(batchSummary),
        provider: gateway.provider, providerReady: Boolean(gateway.gateway), providerNote,
        templateDefaults: diarySmsDefaults,
        userRole: user.role,
      });
    }
    const diaries = await query("SELECT * FROM homework_diaries WHERE status = 'Published' ORDER BY diary_date DESC, id DESC LIMIT 60");
    const batches = await query(
      "SELECT b.*, (SELECT COUNT(*) FROM homework_diary_sms_messages m WHERE m.batch_id = b.id) AS recipient_count" +
      " FROM homework_diary_sms_batches b ORDER BY b.id DESC LIMIT 50");
    const summaryRows = await query(
      "SELECT COUNT(*) AS batches, COALESCE(SUM(sent_count),0) AS sent, COALESCE(SUM(skipped_count),0) AS skipped," +
      " COALESCE(SUM(failed_count),0) AS failed, COALESCE(SUM(revoked_count),0) AS revoked FROM homework_diary_sms_batches");
    const [summary] = summaryRows;
    return json({
      diaries: diaries.map((row) => ({
        id: Number(row.id), diaryNo: String(row.diary_no), diaryDate: date(row.diary_date),
        className: String(row.class_name), sectionName: String(row.section_name), subjectName: String(row.subject_name),
        topic: String(row.topic), dueDate: date(row.due_date), publishedAt: stamp(row.published_at),
        revisedAt: stamp(row.revised_at), createdBy: String(row.created_by || ""),
      })),
      batches: batches.map(batchSummary),
      summary: {
        published: diaries.length, batches: Number(summary?.batches || 0), sent: Number(summary?.sent || 0),
        skipped: Number(summary?.skipped || 0), failed: Number(summary?.failed || 0), revoked: Number(summary?.revoked || 0),
      },
      provider: gateway.provider, providerReady: Boolean(gateway.gateway), providerNote,
      templateDefaults: diarySmsDefaults,
      userRole: user.role,
      campus: campus || "All Campuses",
    });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Enter a valid diary SMS action." }, 400);
  const action = clean(body.action);
  if (!["send", "retry", "revoke"].includes(action)) return json({ error: "Choose a valid diary SMS action." }, 400);
  if ((action === "retry" || action === "revoke") && !admin(user)) return json({ error: "This action requires an administrator." }, 403);

  try {
    if (action === "send") {
      const diaryId = Number(body.diaryId);
      const kind = clean(body.messageKind) as DiarySmsKind;
      const template = clean(body.templateBody);
      const expiryDays = Math.min(90, Math.max(1, Number(body.expiryDays) || 14));
      if (!validId(diaryId)) throw new DiaryError("Choose a published diary.");
      if (!["Summary", "Secure link"].includes(kind)) throw new DiaryError("Choose a message type.");
      const problem = validateDiarySmsTemplate(template, kind);
      if (problem) throw new DiaryError(problem);
      const wanted = Array.isArray(body.guardianKeys) ? body.guardianKeys.map((value) => String(value)) : [];
      if (!wanted.length) throw new DiaryError("Select at least one guardian.");

      const [diary] = await query("SELECT * FROM homework_diaries WHERE id = ?", [diaryId]);
      if (!diary) throw new DiaryError("The diary is unavailable.", 404);
      if (String(diary.status) !== "Published") throw new DiaryError("Only a published diary can be sent.", 409);

      const { list, optedOut } = await recipients(query, diary);
      const gateway = await resultSmsGateway();
      const origin = publicResultOrigin(request);
      if (kind === "Secure link" && !origin) throw new DiaryError("A public APP_PUBLIC_URL is required for secure diary links.", 409);

      const mobiles = list.filter((recipient) => wanted.includes(guardianKey(recipient)) && recipient.guardianMobile)
        .map((recipient) => recipient.guardianMobile);
      const duplicates = mobiles.length ? await query(
        `SELECT m.guardian_mobile FROM homework_diary_sms_messages m
         JOIN homework_diary_sms_batches b ON b.id = m.batch_id
         WHERE m.status = 'Sent' AND m.guardian_mobile IN (${mobiles.map(() => "?").join(",")})
         GROUP BY m.guardian_mobile`, [...mobiles]) : [];
      const duplicateGuardians = new Set(duplicates.map((row) => String(row.guardian_mobile || "")));

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const q: Query = (sql, values) => connection.query(sql, values).then(([rows]) => rows as ExamRow[]);
        const year = date(diary.diary_date).slice(0, 4);
        const batchNo = `HDS-${year}-${String(Date.now()).slice(-6)}`;
        const [result] = await connection.query(
          "INSERT INTO homework_diary_sms_batches SET batch_no=?, diary_id=?, diary_no=?, scope_name=?, message_kind=?, template_body=?, delivery='Now', provider=?, created_by=?",
          [batchNo, diaryId, String(diary.diary_no), `${diary.class_name} · ${diary.section_name} · ${diary.subject_name} · ${date(diary.diary_date)}`,
            kind, template, gateway.provider, user.name || user.email]);
        const batchId = (result as { insertId: number }).insertId;

        let school = "EduFusion School";
        const schoolRow = (await q("SELECT school_name FROM general_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1"))[0];
        if (schoolRow?.school_name) school = String(schoolRow.school_name);

        let sent = 0; let failed = 0; let skipped = 0;
        for (const recipient of list) {
          const key = recipient.guardianMobile || `student:${recipient.studentId}`;
          if (!wanted.includes(key)) continue;
          const state = eligibility(recipient, optedOut);
          const children = recipient.children.join(", ");
          if (!state.eligible) {
            skipped += 1;
            await q("INSERT INTO homework_diary_sms_messages SET batch_id=?, diary_id=?, student_id=?, admission_no=?, full_name=?, children=?, guardian_name=?, guardian_mobile=?, status='Skipped', skip_reason=?",
              [batchId, diaryId, recipient.studentId, recipient.admissionNo, recipient.fullName, children, recipient.guardianName, recipient.guardianMobile, state.reason]);
            continue;
          }
          if (duplicateGuardians.has(recipient.guardianMobile)) {
            skipped += 1;
            await q("INSERT INTO homework_diary_sms_messages SET batch_id=?, diary_id=?, student_id=?, admission_no=?, full_name=?, children=?, guardian_name=?, guardian_mobile=?, status='Skipped', skip_reason=?",
              [batchId, diaryId, recipient.studentId, recipient.admissionNo, recipient.fullName, children, recipient.guardianName, recipient.guardianMobile, "Already received this diary"]);
            continue;
          }
          const token = kind === "Secure link" ? randomBytes(16).toString("hex").toUpperCase() : "";
          const link = kind === "Secure link" ? `${origin}/daily-homework-diary/send-diary-via-sms?token=${token}` : "";
          const bodyText = template
            .replace(/\{guardian_name\}/g, recipient.guardianName || "Guardian")
            .replace(/\{student_name\}/g, children)
            .replace(/\{class\}/g, String(diary.class_name))
            .replace(/\{section\}/g, String(diary.section_name))
            .replace(/\{subject\}/g, String(diary.subject_name))
            .replace(/\{date\}/g, date(diary.diary_date))
            .replace(/\{topic\}/g, String(diary.topic))
            .replace(/\{homework\}/g, String(diary.homework || ""))
            .replace(/\{due_date\}/g, date(diary.due_date))
            .replace(/\{link\}/g, link)
            .replace(/\{school\}/g, school);
          const expires = new Date(Date.now() + expiryDays * 86400000).toISOString().slice(0, 19).replace("T", " ");
          const [inserted] = await connection.query("INSERT INTO homework_diary_sms_messages SET batch_id=?, diary_id=?, student_id=?, admission_no=?, full_name=?, children=?, guardian_name=?, guardian_mobile=?, body=?, status='Queued', token=?, link_expires_at=?",
            [batchId, diaryId, recipient.studentId, recipient.admissionNo, recipient.fullName, children, recipient.guardianName, recipient.guardianMobile, bodyText, token, expires]);
          const messageId = Number((inserted as { insertId?: number }).insertId ?? 0);
          const failure_reason = gateway.gateway ? await dispatchResultSms(gateway.gateway, recipient.guardianMobile, bodyText, `${batchNo}:${messageId}`) :
            "No SMS gateway connected (Settings → SMS Settings → Custom HTTP).";
          if (failure_reason) {
            failed += 1;
            await q("UPDATE homework_diary_sms_messages SET status='Failed', error=? WHERE id=?", [failure_reason, messageId]);
          } else {
            sent += 1;
            await q("UPDATE homework_diary_sms_messages SET status='Sent', sent_at=NOW() WHERE id=?", [messageId]);
          }
        }
        await q("UPDATE homework_diary_sms_batches SET sent_count=?, failed_count=?, skipped_count=? WHERE id=?", [sent, failed, skipped, batchId]);
        await connection.commit();
        return json({
          batchId, batchNo, counts: { sent, failed, skipped },
          message: `${batchNo} created — sent ${sent}, failed ${failed}, skipped ${skipped} (reasons recorded).`,
          provider: gateway.provider,
        });
      } finally {
        try { await connection.rollback(); connection.release(); } catch { connection.destroy(); }
      }
    }

    const batchId = Number(body.batchId);
    if (!validId(batchId)) throw new DiaryError("Choose a batch.");
    const [batch] = await query("SELECT * FROM homework_diary_sms_batches WHERE id = ?", [batchId]);
    if (!batch) throw new DiaryError("The batch is unavailable.", 404);
    if (action === "revoke") {
      const [changed] = await db.query(
        "UPDATE homework_diary_sms_messages SET status='Revoked' WHERE batch_id = ? AND status IN ('Sent','Failed','Queued')", [batchId]);
      const affected = Number((changed as { affectedRows?: number } | undefined)?.affectedRows || 0);
      await db.query("UPDATE homework_diary_sms_batches SET revoked_count = revoked_count + ? WHERE id = ?", [affected, batchId]);
      return json({ message: `${affected} diary link(s) revoked — they now resolve as revoked.` });
    }
    // retry: only failed messages, re-dispatch through the gateway
    const gateway = await resultSmsGateway();
    const failed = await query("SELECT id, guardian_mobile, body FROM homework_diary_sms_messages WHERE batch_id = ? AND status = 'Failed'", [batchId]);
    let sent = 0; let stillFailed = 0;
    for (const message of failed) {
      const reason = gateway.gateway
        ? await dispatchResultSms(gateway.gateway, String(message.guardian_mobile), String(message.body || ""), `${batch.batch_no}:${message.id}:retry`)
        : "No SMS gateway connected (Settings → SMS Settings → Custom HTTP).";
      if (reason) {
        stillFailed += 1;
        await query("UPDATE homework_diary_sms_messages SET error = ? WHERE id = ?", [reason, message.id]);
      } else {
        sent += 1;
        await query("UPDATE homework_diary_sms_messages SET status='Sent', sent_at=NOW(), error=NULL WHERE id = ?", [message.id]);
      }
    }
    await query("UPDATE homework_diary_sms_batches SET sent_count = sent_count + ?, failed_count = failed_count - ? WHERE id = ?", [sent, sent, batchId]);
    return json({ message: `Retry finished — sent ${sent}, still failing ${stillFailed}.` });
  } catch (error) { return failure(error); }
}
