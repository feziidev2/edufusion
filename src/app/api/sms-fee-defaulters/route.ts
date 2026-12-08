import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { money } from "@/lib/fee-payments";
import { campusScope } from "@/lib/campus-scope";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { mobileKey, smsSegments, fillTemplate, isoDate } from "@/lib/admission-inquiries";
import { configuredProvider, sendSms } from "@/lib/sms-provider";

/**
 * SMS to Fee Defaulters (PRD: accounting > sms to fee defaulters).
 *
 *   "Cutoff date, campus/class, minimum overdue aur aging choose > verified
 *    outstanding recipients load > paidtoday/exempt/opt-out exclude >
 *    family-wise dedup > preview name, amount and payment link > send/
 *    schedule. Send se just pehle balance recheck; paid family ko stale
 *    reminder na jaye. Delivery history invoice/family se link ho."
 *
 * How the route keeps the reminders honest:
 *
 *   - A recipient only ever enters a batch from a fresh walk of the ledger:
 *     invoice balance = total - paid_amount, due strictly before the cutoff,
 *     grouped per family (family-wise dedup is the storage shape, one row in
 *     fee_sms_messages per family).
 *   - The preview never writes anything. The send re-derives every family
 *     from the same walk, so a family that paid between preview and send is
 *     no longer overdue and never receives a stale reminder - the screen's
 *     family codes only pick who was approved; every amount, body and
 *     exclusion is re-derived fresh at send time.
 *   - Opt-outs are re-read at send instant, mobile-less families skip with a
 *     reason, preview-marked exemptions skip with one, and the delivery
 *     history links back to the invoices and the family.
 *   - Nothing is ever faked as Sent: a message is Sent only when a real
 *     provider accepts it; otherwise it stays Queued (scheduled batches) or
 *     turns Failed with the honest provider error.
 */

const BATCH_PREFIX = "FDS";
const DEFAULT_TEMPLATE_CODE = "fee-defaulter-reminder";

type Aging = { key: string; min: number; max: number | null; label: string };

const AGINGS: Aging[] = [
  { key: "any", min: 1, max: null, label: "Any aging" },
  { key: "1-30", min: 1, max: 30, label: "1-30 days late" },
  { key: "31-60", min: 31, max: 60, label: "31-60 days late" },
  { key: "61-90", min: 61, max: 90, label: "61-90 days late" },
  { key: "90+", min: 91, max: null, label: "90+ days late" },
];

function parseAging(key: string): Aging {
  return AGINGS.find((entry) => entry.key === key) ?? AGINGS[0];
}

function daysLate(dueDate: string, cutoff: string): number {
  const due = Date.parse(`${dueDate}T00:00:00Z`);
  const cut = Date.parse(`${cutoff}T00:00:00Z`);
  if (Number.isNaN(due) || Number.isNaN(cut)) return 0;
  return Math.round((cut - due) / 86_400_000);
}

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type FreshInvoice = {
  invoiceNo: string;
  studentName: string;
  dueDate: string;
  balance: number;
  daysOver: number;
};

type Recipient = {
  familyCode: string;
  guardianName: string;
  guardianMobile: string;
  campus: string;
  className: string;
  studentNames: string[];
  invoices: FreshInvoice[];
  overdueTotal: number;
  maxDaysOver: number;
  agingLabel: string;
  link: string;
  included: boolean;
  reason: string;
};

type Filters = {
  cutoff: string;
  campus: string;
  className: string;
  minOverdue: number;
  aging: Aging;
};

type Build = {
  filters: Filters;
  provider: string;
  providerReady: boolean;
  template: { code: string; name: string; body: string };
  options: { campuses: string[]; classes: string[] };
  counters: { families: number; included: number; familiesOverdue: number; overdueAmount: number };
  recipients: Recipient[];
};

/**
 * The verified walk: every invoice whose balance (total - paid_amount) is
 * positive, whose due date lies strictly before the cutoff, still not
 * Paid/Void - grouped family-wise, one recipient per family. Exclusions are
 * attached with a reason, so the preview shows exactly who dropped out and
 * why. Nothing is written.
 */
async function buildRecipients(request: Request, filters: Filters): Promise<Build> {
  const scope = campusScope(request, "i.campus");

  const conditions = [
    "i.total - i.paid_amount > 0.005",
    "i.status NOT IN ('Paid', 'Void')",
    "i.due_date IS NOT NULL",
    "DATE(i.due_date) < ?",
  ];
  const values: (string | number)[] = [filters.cutoff];
  if (scope.sql) {
    conditions.push(scope.sql);
    values.push(...scope.values);
  }
  if (filters.campus) {
    conditions.push("i.campus = ?");
    values.push(filters.campus);
  }
  if (filters.className) {
    conditions.push("i.class_name = ?");
    values.push(filters.className);
  }

  const [invoiceRows] = await db.query(
    `SELECT i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
            COALESCE(i.class_name, '') AS className, COALESCE(i.campus, '') AS campus,
            DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate, i.total, i.paid_amount AS paidAmount,
            COALESCE(s.family_code, '') AS familyCode, COALESCE(s.guardian_name, '') AS guardianName,
            COALESCE(s.guardian_mobile, '') AS guardianMobile
       FROM fee_invoices i
       LEFT JOIN students s ON s.admission_no = i.admission_no
      WHERE ${conditions.join(" AND ")}
      ORDER BY i.due_date, i.invoice_no`,
    values,
  );

  const optOutRows = (await db.query(`SELECT mobile FROM sms_opt_outs`).catch(() => [[]]))[0] as { mobile: string }[];
  const optOuts = new Set(optOutRows.map((row) => mobileKey(row.mobile)));

  /* family-wise dedup: one recipient per family (or per admission when the
     family code is missing - the dedup key is what keeps it to one message) */
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const row of invoiceRows as Record<string, unknown>[]) {
    row.balance = round2(Number(row.total) - Number(row.paidAmount));
    row.daysOver = daysLate(String(row.dueDate), filters.cutoff);
    const family = String(row.familyCode || "").trim();
    const key = family || `ADM:${String(row.admissionNo)}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  const origin = new URL(request.url).origin;
  const campusesSet = new Set<string>();
  const classesSet = new Set<string>();
  const recipients: Recipient[] = [];
  let overdueAmount = 0;

  for (const rows of groups.values()) {
    const first = rows[0];
    const familyCode = String(first.familyCode || "").trim();
    const guardianName = String(first.guardianName || "").trim();
    const guardianMobile = String(first.guardianMobile || "").trim();
    const invoices: FreshInvoice[] = rows.map((row) => ({
      invoiceNo: String(row.invoiceNo),
      studentName: String(row.studentName),
      dueDate: String(row.dueDate),
      balance: round2(Number(row.balance)),
      daysOver: Number(row.daysOver),
    }));
    const overdueTotal = round2(invoices.reduce((sum, invoice) => sum + invoice.balance, 0));
    const maxDaysOver = invoices.reduce((max, invoice) => Math.max(max, invoice.daysOver), 0);
    if (first.campus) campusesSet.add(String(first.campus));
    if (first.className) classesSet.add(String(first.className));

    let reason = "";
    if (!mobileKey(guardianMobile)) reason = "No guardian mobile on file";
    else if (optOuts.has(mobileKey(guardianMobile))) reason = "Guardian opted out of SMS";
    else if (overdueTotal + 0.005 < filters.minOverdue) reason = "Overdue below the minimum";
    else if (maxDaysOver < filters.aging.min || (filters.aging.max !== null && maxDaysOver > filters.aging.max)) {
      reason = `Aging outside ${filters.aging.label}`;
    }
    const included = !reason;

    recipients.push({
      familyCode: familyCode || `ADM:${String(first.admissionNo)}`,
      guardianName,
      guardianMobile,
      campus: String(first.campus || ""),
      className: String(first.className || ""),
      studentNames: Array.from(new Set(rows.map((row) => String(row.studentName)))),
      invoices,
      overdueTotal,
      maxDaysOver,
      agingLabel: filters.aging.label,
      link: `${origin}/finance?family=${encodeURIComponent(familyCode || String(first.admissionNo))}&due=${filters.cutoff}`,
      included,
      reason,
    });
    if (included) overdueAmount = round2(overdueAmount + overdueTotal);
  }

  recipients.sort((a, b) => b.overdueTotal - a.overdueTotal);

  const [templateRows] = await db.query(
    `SELECT code, name, body FROM sms_templates WHERE code = ? AND is_active = 1 LIMIT 1`,
    [DEFAULT_TEMPLATE_CODE],
  );
  const templateRow = (templateRows as { code: string; name: string; body: string }[])[0];
  const template = templateRow
    ? { code: templateRow.code, name: templateRow.name, body: templateRow.body }
    : {
        code: "",
        name: "Plain reminder",
        body: "Outstanding fee {amount} at {school} for {students} against invoice(s) {invoices}. Pay online: {link} - {school}",
      };

  const provider = await configuredProvider();

  return {
    filters,
    provider,
    providerReady: Boolean(provider),
    template,
    options: {
      campuses: Array.from(campusesSet).filter(Boolean).sort(),
      classes: Array.from(classesSet).filter(Boolean).sort(),
    },
    counters: {
      families: recipients.length,
      included: recipients.filter((recipient) => recipient.included).length,
      familiesOverdue: recipients.length,
      overdueAmount,
    },
    recipients,
  };
}

function parseFilters(request: Request): Filters {
  const query = rawQuery(request);
  const cutoff = isoDate(pickQuery(query, "cutoff")) || todayIso();
  const campus = text(pickQuery(query, "campus"), 100);
  const className = text(pickQuery(query, "className"), 60);
  const rawMin = Number(pickQuery(query, "min")) || 0;
  const minOverdue = round2(Math.max(0, rawMin));
  const aging = parseAging(text(pickQuery(query, "aging"), 8));
  return { cutoff, campus, className, minOverdue, aging };
}

/** The template placeholders the message is built from, per family. */
async function messageContext(recipient: Recipient): Promise<Record<string, string>> {
  const [rows] = await db.query(
    "SELECT setting_value FROM school_settings WHERE setting_key = 'school_name' LIMIT 1",
  ).catch(() => [[]]);
  const school = String(((rows ?? []) as { setting_value: string }[])[0]?.setting_value ?? "") || "EduFusion School";
  return {
    guardian_name: recipient.guardianName || "Parent",
    students: recipient.studentNames.join(", "),
    amount: money(recipient.overdueTotal),
    invoices: recipient.invoices.map((invoice) => invoice.invoiceNo).join(", "),
    due: recipient.invoices[0]?.dueDate ?? "",
    aging: recipient.agingLabel,
    school,
    link: recipient.link,
  };
}

type Conn = {
  query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>;
};

async function nextBatchNo(connection: Conn): Promise<string> {
  const [rows] = await connection.query(
    `SELECT batch_no AS no FROM fee_sms_batches WHERE batch_no LIKE ? ORDER BY batch_no DESC LIMIT 1`,
    [`${BATCH_PREFIX}-${new Date().getFullYear()}-%`],
  );
  const current = String((rows as { no: string }[])[0]?.no ?? "").match(/(\d+)$/)?.[1];
  return `${BATCH_PREFIX}-${new Date().getFullYear()}-${String(Number(current ?? 0) + 1).padStart(4, "0")}`;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const query = rawQuery(request);

  /* ---------------- the verified recipient preview ---------------- */
  if (pickQuery(query, "view") !== "history") {
    const build = await buildRecipients(request, parseFilters(request));
    const [paidTodayRows] = await db.query(
      `SELECT COUNT(DISTINCT COALESCE(s.family_code, i.admission_no)) AS n
         FROM fee_payments p
         JOIN fee_invoices i ON i.id = p.invoice_id
         LEFT JOIN students s ON s.admission_no = i.admission_no
        WHERE p.status = 'Posted' AND DATE(p.received_at) = CURDATE()`,
    );
    return NextResponse.json({
      ...build,
      settledToday: Number((paidTodayRows as { n: number }[])[0]?.n) || 0,
      today: todayIso(),
    });
  }

  /* -------- delivery history, linked back to invoices / families -------- */
  const family = text(pickQuery(query, "family"), 32);
  const invoiceNo = text(pickQuery(query, "invoice"), 32);
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (family) {
    conditions.push("m.family_code = ?");
    values.push(family);
  }
  if (invoiceNo) {
    conditions.push("m.invoice_nos LIKE ?");
    values.push(`%${invoiceNo}%`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const [messageRows] = await db.query(
    `SELECT m.id, m.batch_id, m.batch_no, m.family_code AS familyCode,
            COALESCE(m.guardian_name, '') AS guardianName, m.mobile,
            COALESCE(m.student_names, '') AS studentNames, COALESCE(m.invoice_nos, '') AS invoiceNos,
            m.overdue_total AS overdueTotal, m.aging_days AS agingDays, m.body, m.segments,
            COALESCE(m.link, '') AS link, m.status,
            COALESCE(m.skip_reason, '') AS skipReason, COALESCE(m.error, '') AS error,
            COALESCE(DATE_FORMAT(m.sent_at, '%Y-%m-%d %H:%i'), '') AS sentAt,
            DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i') AS createdAt,
            b.action, DATE_FORMAT(b.cutoff, '%Y-%m-%d') AS cutoff
       FROM fee_sms_messages m
       JOIN fee_sms_batches b ON b.id = m.batch_id
       ${where}
      ORDER BY m.id DESC
      LIMIT 300`,
    values,
  );
  const [batchRows] = await db.query(
    `SELECT id, batch_no AS batchNo, action, DATE_FORMAT(cutoff, '%Y-%m-%d') AS cutoff, campus,
            COALESCE(class_name, '') AS className, min_overdue AS minOverdue, aging,
            recipient_count AS recipientCount, skipped_count AS skippedCount, total_amount AS totalAmount,
            COALESCE(DATE_FORMAT(scheduled_at, '%Y-%m-%d %H:%i'), '') AS scheduledAt,
            COALESCE(created_by, '') AS createdBy, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt,
            (SELECT COUNT(*) FROM fee_sms_messages m2 WHERE m2.batch_id = fee_sms_batches.id AND m2.status = 'Sent') AS sentCount,
            (SELECT COUNT(*) FROM fee_sms_messages m2 WHERE m2.batch_id = fee_sms_batches.id AND m2.status = 'Queued') AS queuedCount,
            (SELECT COUNT(*) FROM fee_sms_messages m2 WHERE m2.batch_id = fee_sms_batches.id AND m2.status = 'Failed') AS failedCount,
            (SELECT COUNT(*) FROM fee_sms_messages m2 WHERE m2.batch_id = fee_sms_batches.id AND m2.status = 'Skipped') AS skippedCount
       FROM fee_sms_batches
      ORDER BY id DESC
      LIMIT 30`,
  );
  const [statusRows] = await db.query(
    `SELECT SUM(status = 'Sent') AS sentCount, SUM(status = 'Queued') AS queuedCount,
            SUM(status = 'Failed') AS failedCount, SUM(status = 'Skipped') AS skippedCount, COUNT(*) AS totalCount
       FROM fee_sms_messages`,
  );
  const counts = (statusRows as { sentCount: number; queuedCount: number; failedCount: number; skippedCount: number; totalCount: number }[])[0];
  return NextResponse.json({
    messages: messageRows,
    batches: batchRows,
    counts: {
      sent: Number(counts?.sentCount) || 0,
      queued: Number(counts?.queuedCount) || 0,
      failed: Number(counts?.failedCount) || 0,
      skipped: Number(counts?.skippedCount) || 0,
      total: Number(counts?.totalCount) || 0,
    },
  });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;

    /* ---------------- retry the failed rows of one batch ---------------- */
    if (body.kind === "retry") {
      const batchId = Number(body.batchId) || 0;
      if (!batchId) return NextResponse.json({ error: "Choose a batch to retry." }, { status: 400 });
      const [batchRows] = await db.query(`SELECT id, batch_no AS batchNo FROM fee_sms_batches WHERE id = ?`, [batchId]);
      const batch = (batchRows as { id: number; batchNo: string }[])[0];
      if (!batch) return NextResponse.json({ error: "That batch does not exist." }, { status: 404 });

      const [failedRows] = await db.query(
        `SELECT id, mobile, body FROM fee_sms_messages WHERE batch_id = ? AND status = 'Failed' ORDER BY id`,
        [batchId],
      );
      let delivered = 0;
      for (const message of failedRows as { id: number; mobile: string; body: string }[]) {
        const result = await sendSms(message.mobile, message.body);
        if (result.ok) {
          await db.query(
            `UPDATE fee_sms_messages SET status = 'Sent', error = NULL, sent_at = NOW() WHERE id = ?`,
            [message.id],
          );
          delivered += 1;
        } else {
          await db.query(`UPDATE fee_sms_messages SET status = 'Failed', error = ? WHERE id = ?`, [result.error, message.id]);
        }
      }
      return NextResponse.json({ message: `Retry finished: ${delivered} message(s) now delivered.` });
    }

    /* ---------------- send now / schedule for later ---------------- */
    if (body.kind === "send" || body.kind === "schedule") {
      if (body.kind === "schedule" && !text(body.scheduledAt, 19)) {
        return NextResponse.json({ error: "Pick a date and time to schedule the batch." }, { status: 400 });
      }

      const filters = parseFilters(request);
      const build = await buildRecipients(request, filters);
      const requested = Array.isArray(body.families) ? (body.families as unknown[]).map((entry) => String(entry)) : [];
      const exempt = new Set((Array.isArray(body.exempt) ? (body.exempt as unknown[]) : []).map((entry) => String(entry)));
      const wanted = requested.length ? new Set(requested) : null;

      const usable = build.recipients.filter(
        (recipient) => recipient.included && (!wanted || wanted.has(recipient.familyCode)) && !exempt.has(recipient.familyCode),
      );
      if (!usable.length) {
        return NextResponse.json(
          { error: "Nothing was sent: every family in the preview has either settled its balance since - the recheck caught it - or fallen outside the filters." },
          { status: 400 },
        );
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const batchNo = await nextBatchNo(connection);
        let skippedCount = 0;

        const [insertBatch] = await connection.query(
          `INSERT INTO fee_sms_batches
             (batch_no, action, cutoff, campus, class_name, min_overdue, aging,
              recipient_count, skipped_count, total_amount, scheduled_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            batchNo,
            body.kind === "schedule" ? "Scheduled" : "Sent",
            filters.cutoff,
            filters.campus || null,
            filters.className || null,
            filters.minOverdue,
            filters.aging.key,
            usable.length,
            0,
            round2(usable.reduce((sum, recipient) => sum + recipient.overdueTotal, 0)),
            body.kind === "schedule" ? text(body.scheduledAt, 19).replace("T", " ") : null,
            actor,
          ],
        );
        const batchId = Number((insertBatch as { insertId: number }).insertId);

        for (const recipient of usable) {
          /* the body is rebuilt from the FRESH walk - a family whose balance
             changed since the preview receives its new figure, never the
             stale one; a family now fully paid is skipped below */
          const filled = fillTemplate(build.template.body, await messageContext(recipient));
          await connection.query(
            `INSERT INTO fee_sms_messages
               (batch_id, batch_no, family_code, guardian_name, mobile, student_names, invoice_nos,
                overdue_total, aging_days, body, segments, link, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued')`,
            [
              batchId,
              batchNo,
              recipient.familyCode,
              recipient.guardianName || null,
              recipient.guardianMobile,
              recipient.studentNames.join(", "),
              recipient.invoices.map((invoice) => invoice.invoiceNo).join(", "),
              recipient.overdueTotal,
              recipient.maxDaysOver,
              filled,
              smsSegments(filled),
              recipient.link,
            ],
          );
        }

        /* skipped families are recorded too, so the batch explains itself:
           the fresh walk drops paid-today families on its own, and anyone the
           client marked exempt is skipped here with its reason */
        for (const gone of build.recipients.filter(
          (recipient) => recipient.included && (!wanted || wanted.has(recipient.familyCode)) && exempt.has(recipient.familyCode),
        )) {
          await connection.query(
            `INSERT INTO fee_sms_messages
               (batch_id, batch_no, family_code, guardian_name, mobile, student_names, invoice_nos,
                overdue_total, aging_days, body, segments, link, status, skip_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, NULL, 'Skipped', 'Marked exempt on the preview')`,
            [
              batchId,
              batchNo,
              gone.familyCode,
              gone.guardianName || null,
              gone.guardianMobile,
              gone.studentNames.join(", "),
              gone.invoices.map((invoice) => invoice.invoiceNo).join(", "),
              gone.overdueTotal,
              gone.maxDaysOver,
            ],
          );
          skippedCount += 1;
        }
        for (const gone of build.recipients.filter((recipient) => !recipient.included && (!wanted || wanted.has(recipient.familyCode)))) {
          await connection.query(
            `INSERT INTO fee_sms_messages
               (batch_id, batch_no, family_code, guardian_name, mobile, student_names, invoice_nos,
                overdue_total, aging_days, body, segments, link, status, skip_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, NULL, 'Skipped', ?)`,
            [
              batchId,
              batchNo,
              gone.familyCode,
              gone.guardianName || null,
              gone.guardianMobile,
              gone.studentNames.join(", "),
              gone.invoices.map((invoice) => invoice.invoiceNo).join(", "),
              gone.overdueTotal,
              gone.maxDaysOver,
              gone.reason,
            ],
          );
          skippedCount += 1;
        }
        await connection.query(
          `UPDATE fee_sms_batches
              SET skipped_count = ?,
                  total_amount = (SELECT COALESCE(SUM(overdue_total), 0) FROM fee_sms_messages WHERE batch_id = ? AND status <> 'Skipped'),
                  recipient_count = (SELECT COUNT(*) FROM fee_sms_messages WHERE batch_id = ? AND status <> 'Skipped')
            WHERE id = ?`,
          [skippedCount, batchId, batchId, batchId],
        );
        await connection.commit();

        /* an immediate batch attempts dispatch right now; a scheduled one
           stays Queued until its time arrives */
        if (body.kind === "send") {
          const [queuedRows] = await db.query(
            `SELECT id, mobile, body FROM fee_sms_messages WHERE batch_id = ? AND status = 'Queued' ORDER BY id`,
            [batchId],
          );
          for (const message of queuedRows as { id: number; mobile: string; body: string }[]) {
            const result = await sendSms(message.mobile, message.body);
            if (result.ok) {
              await db.query(`UPDATE fee_sms_messages SET status = 'Sent', error = NULL, sent_at = NOW() WHERE id = ?`, [message.id]);
            } else {
              await db.query(`UPDATE fee_sms_messages SET status = 'Failed', error = ? WHERE id = ?`, [result.error, message.id]);
            }
          }
        }

        const [totalsRows] = await db.query(
          `SELECT SUM(status = 'Sent') AS sent, SUM(status = 'Queued') AS queued, SUM(status = 'Failed') AS failed
             FROM fee_sms_messages WHERE batch_id = ?`,
          [batchId],
        );
        const totals = (totalsRows as { sent: number; queued: number; failed: number }[])[0];
        const sentCount = Number(totals?.sent) || 0;
        const queuedCount = Number(totals?.queued) || 0;
        const failedCount = Number(totals?.failed) || 0;
        return NextResponse.json({
          batchId,
          batchNo,
          message:
            body.kind === "schedule"
              ? `Batch ${batchNo} scheduled for ${text(body.scheduledAt, 19).replace("T", " ")}: ${sentCount + queuedCount} family SMS queued.`
              : `Batch ${batchNo} dispatched: ${sentCount} delivered, ${queuedCount} queued, ${failedCount} failed.`,
          counts: { sent: sentCount, queued: queuedCount, failed: failedCount, skipped: skippedCount },
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("SMS to fee defaulters failed:", error);
    return NextResponse.json({ error: "The reminder batch could not be built." }, { status: 500 });
  }
}
