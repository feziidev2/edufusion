import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  ALL_INQUIRY_STATUSES,
  isInquiryStatus,
  isoDate,
  mobileKey,
  smsSegments,
  fillTemplate,
  text,
} from "@/lib/admission-inquiries";
import { campusScope } from "@/lib/campus-scope";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

type Conn = Awaited<ReturnType<typeof db.getConnection>>;

const year = () => new Date().getFullYear();

async function nextBatchNo(conn: Conn): Promise<string> {
  const rows = (await conn.query(
    "SELECT batch_no AS no FROM inquiry_sms_batches WHERE batch_no LIKE ? ORDER BY batch_no DESC LIMIT 1",
    [`SMS-${year()}-%`],
  ))[0] as { no: string }[];
  const current = rows[0]?.no?.match(/(\d+)$/)?.[1];
  return `SMS-${year()}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

type Filters = {
  campus: string;
  desiredClass: string;
  status: string;
  officer: string;
  followUpFrom: string;
  followUpTo: string;
  consent: string;
};

type CandidateRow = {
  id: number;
  inquiryNo: string;
  contactName: string;
  mobile: string;
  studentName: string | null;
  desiredClass: string;
  campus: string;
  smsConsent: number;
  smsOptOut: number;
};

/**
 * Builds the recipient set for a send. PRD 03.1: "Campus, desired class, stage,
 * follow-up date aur consent filters se recipients select > duplicate phone
 * numbers remove."
 *
 * Returns both the de-duplicated send list and the skipped rows, so the screen
 * can show exactly who was dropped and why before anything is sent.
 */
async function resolveRecipients(request: Request, filters: Filters) {
  const scope = campusScope(request, "i.campus");
  const conditions: string[] = [];
  const values: (string | number)[] = [];

  if (scope.sql) {
    conditions.push(scope.sql);
    values.push(...scope.values);
  }
  if (filters.campus) {
    conditions.push("i.campus = ?");
    values.push(filters.campus);
  }
  if (filters.desiredClass) {
    conditions.push("i.desired_class = ?");
    values.push(filters.desiredClass);
  }
  if (filters.status && isInquiryStatus(filters.status)) {
    conditions.push("i.status = ?");
    values.push(filters.status);
  }
  if (filters.officer) {
    conditions.push("i.assigned_officer = ?");
    values.push(filters.officer);
  }
  if (filters.followUpFrom) {
    conditions.push("i.next_follow_up_at >= ?");
    values.push(`${filters.followUpFrom} 00:00`);
  }
  if (filters.followUpTo) {
    conditions.push("i.next_follow_up_at <= ?");
    values.push(`${filters.followUpTo} 23:59`);
  }
  if (filters.consent === "consented") {
    conditions.push("i.sms_consent = 1 AND i.sms_opt_out = 0");
  } else if (filters.consent === "unconsented") {
    conditions.push("(i.sms_consent = 0 OR i.sms_opt_out = 1)");
  }

  const rows = (await db.query(
    `SELECT i.id, i.inquiry_no AS inquiryNo, i.contact_name AS contactName, i.mobile,
            i.student_name AS studentName, i.desired_class AS desiredClass, i.campus,
            i.sms_consent AS smsConsent, i.sms_opt_out AS smsOptOut
       FROM admission_inquiries i
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      ORDER BY i.id
      LIMIT 5000`,
    values,
  ))[0] as CandidateRow[];

  // Opt-out numbers are honoured even if a filter selected them anyway.
  const optOutRows = (await db.query(
    "SELECT mobile FROM sms_opt_outs WHERE mobile IN (?)",
    [rows.length ? rows.map((row) => row.mobile) : [""]],
  ).catch(() => [[]]))[0] as { mobile: string }[];
  const optOutKeys = new Set(optOutRows.map((row) => mobileKey(row.mobile)));

  const seen = new Map<string, CandidateRow>();
  const skipped: { inquiryId: number; inquiryNo: string; mobile: string; reason: string }[] = [];

  for (const row of rows) {
    const key = mobileKey(row.mobile);
    if (!key || key.length < 7) {
      skipped.push({ inquiryId: row.id, inquiryNo: row.inquiryNo, mobile: row.mobile, reason: "Invalid or missing mobile number" });
      continue;
    }
    if (!row.smsConsent) {
      skipped.push({ inquiryId: row.id, inquiryNo: row.inquiryNo, mobile: row.mobile, reason: "SMS consent not given" });
      continue;
    }
    if (row.smsOptOut || optOutKeys.has(key)) {
      skipped.push({ inquiryId: row.id, inquiryNo: row.inquiryNo, mobile: row.mobile, reason: "Opted out of SMS" });
      continue;
    }
    if (seen.has(key)) {
      skipped.push({ inquiryId: row.id, inquiryNo: row.inquiryNo, mobile: row.mobile, reason: "Duplicate of an earlier number in this batch" });
      continue;
    }
    seen.set(key, row);
  }

  return { recipients: [...seen.values()], skipped };
}

type CandidateRowWithOfficer = CandidateRow & { assignedOfficer?: string };

/** School / campus / contact values for the {placeholder} tokens (PRD 03.2). */
async function templateContext(row: CandidateRowWithOfficer) {
  const settings = (await db.query(
    "SELECT setting_value FROM school_settings WHERE setting_key = 'school_name' LIMIT 1",
  ).catch(() => [[]]))[0] as { setting_value: string }[];
  return {
    contact_name: row.contactName,
    student_name: row.studentName || "your child",
    class: row.desiredClass,
    campus: row.campus,
    school: settings[0]?.setting_value || "Our School",
    inquiry_no: row.inquiryNo,
    officer: row.assignedOfficer ?? "",
  };
}

/**
 * POST /api/admission-inquiries/sms
 *
 * mode: "preview" (default) — resolve recipients, segments and cost only.
 * mode: "send"              — persist the batch, queue rows, attempt dispatch.
 * mode: "retry"             — re-attempt only the Failed rows of one batch.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const mode = text(body.mode, 20) || "preview";
  const provider = await configuredProvider();

  const connection = await db.getConnection();
  try {
    // --- Retry an existing batch, failed rows only (PRD 03.3) -------------
    if (mode === "retry") {
      const batchId = Number(body.batchId ?? 0);
      if (!batchId) throw new Error("Choose a batch to retry.");

      const failed = (await connection.query(
        `SELECT m.id, m.mobile, m.body FROM inquiry_sms_messages m
          WHERE m.batch_id = :batchId AND m.status = 'Failed'
          ORDER BY m.id`,
        { batchId },
      ))[0] as { id: number; mobile: string; body: string }[];

      let sent = 0;
      let stillFailed = 0;
      for (const message of failed) {
        const result = await sendSms(message.mobile, message.body);
        if (result.ok) {
          sent += 1;
          await connection.query(
            `UPDATE inquiry_sms_messages SET status = 'Sent', sent_at = NOW(), error = NULL WHERE id = :id`,
            { id: message.id },
          );
        } else {
          stillFailed += 1;
          await connection.query(
            `UPDATE inquiry_sms_messages SET error = :error WHERE id = :id`,
            { id: message.id, error: result.error },
          );
        }
      }
      await connection.query(
        `UPDATE inquiry_sms_batches b
            SET b.sent_count = (SELECT COUNT(*) FROM inquiry_sms_messages WHERE batch_id = b.id AND status = 'Sent'),
                b.failed_count = (SELECT COUNT(*) FROM inquiry_sms_messages WHERE batch_id = b.id AND status = 'Failed')
          WHERE b.id = :batchId`,
        { batchId },
      );
      return NextResponse.json({ retried: failed.length, sent, failed: stillFailed, provider });
    }

    const filters: Filters = {
      campus: text(body.campus, 100),
      desiredClass: text(body.desiredClass, 60),
      status: text(body.status, 40),
      officer: text(body.officer, 100),
      followUpFrom: isoDate(body.followUpFrom) ?? "",
      followUpTo: isoDate(body.followUpTo) ?? "",
      consent: text(body.consent, 20),
    };

    const templateCode = text(body.templateCode, 60);
    const customBody = text(body.body, 1000);
    const scheduledAt = text(body.scheduledAt, 19) || null;

    let messageBody = customBody;
    let templateName = "Custom message";
    if (templateCode) {
      const templates = (await connection.query(
        "SELECT name, body FROM sms_templates WHERE code = :code AND is_active = 1 LIMIT 1",
        { code: templateCode },
      ))[0] as { name: string; body: string }[];
      if (!templates.length) throw new Error("That SMS template no longer exists.");
      templateName = templates[0].name;
      messageBody = templates[0].body;
    }
    if (!messageBody) throw new Error("Choose a template or type a message.");

    const { recipients, skipped } = await resolveRecipients(request, filters);

    // Per-recipient bodies differ by contact/student/class, so segments are
    // computed against the worst case before anything is committed.
    const rendered: { row: CandidateRowWithOfficer; body: string; segments: number }[] = [];
    for (const row of recipients) {
      const filled = fillTemplate(messageBody, await templateContext(row));
      rendered.push({ row: row as CandidateRowWithOfficer, body: filled, segments: smsSegments(filled) });
    }

    const totalSegments = rendered.reduce((sum, item) => sum + item.segments, 0);
    const rate = Number(process.env.SMS_RATE_PER_SEGMENT ?? 0);

    if (mode !== "send") {
      return NextResponse.json({
        mode: "preview",
        provider,
        providerReady: Boolean(provider),
        recipientCount: rendered.length,
        skippedCount: skipped.length,
        skipped,
        totalSegments,
        estimatedCost: rate ? Number((totalSegments * rate).toFixed(2)) : null,
        sample: rendered.slice(0, 5).map((item) => ({
          inquiryNo: item.row.inquiryNo,
          mobile: item.row.mobile,
          body: item.body,
          segments: item.segments,
        })),
      });
    }

    // --- Commit the batch, queue the rows, then attempt dispatch ----------
    const batchNo = await nextBatchNo(connection);
    const scheduled = scheduledAt ? new Date(scheduledAt.replace("T", " ")) : null;
    const isScheduled = Boolean(scheduled && scheduled.getTime() > Date.now());

    const batch = (await connection.query(
      `INSERT INTO inquiry_sms_batches
         (batch_no, template_code, template_name, body, filters, recipient_count, skipped_count,
          total_segments, scheduled_at, created_by)
       VALUES (:batchNo, :templateCode, :templateName, :body, :filters, :recipientCount, :skippedCount,
               :totalSegments, :scheduledAt, :createdBy)`,
      {
        batchNo,
        templateCode: templateCode || null,
        templateName,
        body: messageBody,
        filters: JSON.stringify(filters),
        recipientCount: rendered.length,
        skippedCount: skipped.length,
        totalSegments,
        scheduledAt: isScheduled ? scheduledAt!.replace("T", " ") : null,
        createdBy: user.name,
      },
    ))[0] as { insertId: number };

    for (const item of rendered) {
      // A scheduled batch is held as Queued until its time arrives; an immediate
      // one is dispatched straight after commit (below).
      await connection.query(
        `INSERT INTO inquiry_sms_messages (batch_id, inquiry_id, mobile, body, segments, status)
         VALUES (:batchId, :inquiryId, :mobile, :body, :segments, 'Queued')`,
        { batchId: batch.insertId, inquiryId: item.row.id, mobile: item.row.mobile, body: item.body, segments: item.segments },
      );
    }

    // Skipped recipients are still recorded, so the batch explains itself later.
    for (const item of skipped) {
      await connection.query(
        `INSERT INTO inquiry_sms_messages (batch_id, inquiry_id, mobile, body, segments, status, skip_reason)
         VALUES (:batchId, :inquiryId, :mobile, '', 0, 'Skipped', :reason)`,
        { batchId: batch.insertId, inquiryId: item.inquiryId, mobile: item.mobile, reason: item.reason },
      );
    }

    // Every queued message is also logged on its inquiry record (PRD 03.3:
    // "history inquiry record par visible ho").
    for (const item of rendered) {
      await connection.query(
        `INSERT INTO admission_inquiry_events (inquiry_id, event_type, outcome, note, actor, happened_at)
         VALUES (:inquiryId, 'SMS', :outcome, :note, :actor, NOW())`,
        {
          inquiryId: item.row.id,
          outcome: isScheduled ? "Scheduled" : "Queued",
          note: `${templateName}: ${item.body.slice(0, 200)}`,
          actor: user.name,
        },
      );
    }

    // A scheduled batch stays Queued until its time arrives. An immediate one
    // is dispatched right now — and honestly reported when no gateway exists.
    if (!isScheduled) {
      const queued = (await connection.query(
        `SELECT id, mobile, body FROM inquiry_sms_messages WHERE batch_id = :batchId AND status = 'Queued' ORDER BY id`,
        { batchId: batch.insertId },
      ))[0] as { id: number; mobile: string; body: string }[];

      for (const message of queued) {
        const result = await sendSms(message.mobile, message.body);
        if (result.ok) {
          await connection.query(
            `UPDATE inquiry_sms_messages SET status = 'Sent', sent_at = NOW() WHERE id = :id`,
            { id: message.id },
          );
        } else {
          await connection.query(
            `UPDATE inquiry_sms_messages SET status = 'Failed', error = :error WHERE id = :id`,
            { id: message.id, error: result.error },
          );
        }
      }
    }

    await connection.query(
      `UPDATE inquiry_sms_batches
          SET queued_count = (SELECT COUNT(*) FROM inquiry_sms_messages WHERE batch_id = :batchId AND status = 'Queued'),
              sent_count = (SELECT COUNT(*) FROM inquiry_sms_messages WHERE batch_id = :batchId AND status = 'Sent'),
              failed_count = (SELECT COUNT(*) FROM inquiry_sms_messages WHERE batch_id = :batchId AND status = 'Failed')
        WHERE id = :batchId`,
      { batchId: batch.insertId },
    );

    const totals = (await connection.query(
      `SELECT SUM(status = 'Queued') AS queued, SUM(status = 'Sent') AS sent,
              SUM(status = 'Failed') AS failed, SUM(status = 'Skipped') AS skipped
         FROM inquiry_sms_messages WHERE batch_id = :batchId`,
      { batchId: batch.insertId },
    ))[0] as { queued: number; sent: number; failed: number; skipped: number }[];

    return NextResponse.json({
      mode: "send",
      batchId: batch.insertId,
      batchNo,
      provider,
      scheduled: isScheduled,
      queued: Number(totals[0]?.queued ?? 0),
      sent: Number(totals[0]?.sent ?? 0),
      failed: Number(totals[0]?.failed ?? 0),
      skipped: Number(totals[0]?.skipped ?? 0),
      totalSegments,
      estimatedCost: rate ? Number((totalSegments * rate).toFixed(2)) : null,
    }, { status: 201 });
  } catch (error) {
    console.error("Inquiry SMS failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "The SMS batch could not be created." },
      { status: 400 },
    );
  } finally {
    connection.release();
  }
}

/** GET /api/admission-inquiries/sms — recent batches, for the SMS history panel. */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  try {
    if (params.get("statuses") === "1") {
      return NextResponse.json({ statuses: ALL_INQUIRY_STATUSES });
    }

    // Template picker for the compose screen (PRD 03.2 "Template choose").
    if (params.get("templates") === "1") {
      const rows = (await db.query(
        `SELECT code, name, body FROM sms_templates
          WHERE is_active = 1 AND scope = 'Inquiry'
          ORDER BY name`,
      ))[0] as { code: string; name: string; body: string }[];
      return NextResponse.json(
        rows.map((row) => ({ code: row.code, name: row.name, body: row.body })),
      );
    }

    const batchId = Number(params.get("batchId") ?? 0);
    if (batchId) {
      const batches = (await db.query(
        "SELECT id, batch_no AS batchNo FROM inquiry_sms_batches WHERE id = :id LIMIT 1",
        { id: batchId },
      ))[0] as { id: number; batchNo: string }[];
      if (!batches.length) return NextResponse.json({ error: "Batch not found." }, { status: 404 });

      const rows = (await db.query(
        `SELECT m.id, m.mobile, m.status, m.segments, m.skip_reason AS skipReason, m.error,
                m.body, DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i') AS createdAt,
                DATE_FORMAT(m.sent_at, '%Y-%m-%d %H:%i') AS sentAt,
                i.inquiry_no AS inquiryNo, i.contact_name AS contactName
           FROM inquiry_sms_messages m
           JOIN admission_inquiries i ON i.id = m.inquiry_id
          WHERE m.batch_id = :id
          ORDER BY m.id`,
        { id: batchId },
      ))[0] as Record<string, unknown>[];

      return NextResponse.json({
        batch: batches[0],
        messages: rows.map((row) => ({
          id: Number(row.id),
          mobile: String(row.mobile ?? ""),
          status: String(row.status ?? ""),
          segments: Number(row.segments ?? 0),
          skipReason: String(row.skipReason ?? ""),
          error: String(row.error ?? ""),
          body: String(row.body ?? ""),
          createdAt: String(row.createdAt ?? ""),
          sentAt: String(row.sentAt ?? ""),
          inquiryNo: String(row.inquiryNo ?? ""),
          contactName: String(row.contactName ?? ""),
        })),
      });
    }

    const rows = (await db.query(
      `SELECT id, batch_no AS batchNo, template_name AS templateName, recipient_count AS recipientCount,
              queued_count AS queuedCount, sent_count AS sentCount, failed_count AS failedCount,
              skipped_count AS skippedCount, total_segments AS totalSegments,
              DATE_FORMAT(scheduled_at, '%Y-%m-%dT%H:%i') AS scheduledAt,
              created_by AS createdBy, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
         FROM inquiry_sms_batches
        ORDER BY id DESC
        LIMIT 100`,
    ))[0] as Record<string, unknown>[];

    return NextResponse.json(rows.map((row) => ({
      id: Number(row.id),
      batchNo: String(row.batchNo ?? ""),
      templateName: String(row.templateName ?? ""),
      recipientCount: Number(row.recipientCount ?? 0),
      queuedCount: Number(row.queuedCount ?? 0),
      sentCount: Number(row.sentCount ?? 0),
      failedCount: Number(row.failedCount ?? 0),
      skippedCount: Number(row.skippedCount ?? 0),
      totalSegments: Number(row.totalSegments ?? 0),
      scheduledAt: String(row.scheduledAt ?? ""),
      createdBy: String(row.createdBy ?? ""),
      createdAt: String(row.createdAt ?? ""),
    })));
  } catch (error) {
    console.error("Inquiry SMS history failed:", error);
    return NextResponse.json({ error: "SMS history could not be loaded." }, { status: 500 });
  }
}
