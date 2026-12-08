import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2 } from "@/lib/fee-rules";
import { money } from "@/lib/fee-payments";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

/**
 * Fee Installments (PRD: accounting > fee installments).
 *
 *   "Issued unpaid invoice select > installment count*, dates* aur
 *    amounts* enter > sum remaining balance se match > authorized
 *    approval > schedule save. Original total unchanged; installment
 *    reminders apni due dates par. Paid installments edit na hon;
 *    schedule revision history ho. Overdue reporting installment due
 *    dates follow kare, poore future balance ko overdue na bole."
 *
 * How the route keeps the books straight:
 *
 *   - A schedule always plans the REMAINING balance: the lines must sum
 *     to exactly what is unpaid on the invoice the moment it is saved.
 *     The invoice's own total is never touched.
 *   - Money walks the lines in sequence: a line is paid when the posted
 *     payments cover it, so the paid prefix exists as derived truth.
 *     A revision must repeat the paid prefix line for line - dates and
 *     amounts locked - and plans only the leftover.
 *   - Every save is a new version; approval is a separate, admin-only
 *     step. On approval the previous live version turns 'Superseded'",
 *     which is the revision history itself.
 *   - On approval the invoice due date re-points at the earliest unpaid
 *     installment, so overdue reporting follows the installment dates
 *     and never shouts the whole future balance overdue.
 */

const DECIDER_ROLES = ["admin"];

type CandidateInvoice = {
  id: number;
  invoiceNo: string;
  studentName: string;
  className: string;
  campus: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
  scheduleVersion: number | null;
  scheduleStatus: string | null;
};

type ScheduleLine = { id: number; seq: number; dueDate: string; amount: number; paid: number; status: string };

type TrackerLine = ScheduleLine & {
  scheduleId: number;
  invoiceId: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
};

type ScheduleVersion = RowDataPacket & {
  id: number;
  invoice_id: number;
  version: number;
  status: string;
  line_count: number;
};

async function withInstallmentTransaction(work: (connection: PoolConnection) => Promise<NextResponse>) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const response = await work(connection);
    await connection.commit();
    return response;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01") return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The money actually posted against the invoice. */
async function postedTotal(executor: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, invoiceId: number) {
  const [rows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'`,
    [invoiceId],
  );
  return round2(Number((rows as { paid: number }[])[0]?.paid) || 0);
}

/**
 * The paid share of each line of one schedule: the invoice's posted payments
 * walk the lines in sequence. Returns the lines with their paid portion and
 * the derived Paid / Partial / Pending status.
 */
async function allocateLines(
  executor: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> },
  scheduleId: number,
  invoiceId: number,
): Promise<ScheduleLine[]> {
  const [rows] = await executor.query(
    `SELECT id, seq, DATE_FORMAT(due_date, '%Y-%m-%d') AS dueDate, amount
       FROM fee_installments WHERE schedule_id = ? ORDER BY seq`,
    [scheduleId],
  );
  let left = await postedTotal(executor, invoiceId);
  return (rows as Record<string, unknown>[]).map((row) => {
    const amount = round2(Number(row.amount));
    const paid = round2(Math.min(Math.max(0, left), amount));
    left = round2(left - paid);
    const status = paid + 0.001 >= amount ? "Paid" : paid > 0.005 ? "Partial" : "Pending";
    return { id: Number(row.id), seq: Number(row.seq), dueDate: String(row.dueDate), amount, paid, status };
  });
}

/** The invoice whose due date will be re-pointed at the earliest unpaid line. */
async function refreshScheduledDueDate(executor: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, invoiceId: number) {
  const [scheduleRows] = await executor.query(
    `SELECT id FROM fee_installment_schedules WHERE invoice_id = ? AND status = 'Approved' ORDER BY version DESC LIMIT 1`,
    [invoiceId],
  );
  const schedule = (scheduleRows as { id: number }[])[0];
  if (!schedule) return;
  const lines = await allocateLines(executor, schedule.id, invoiceId);
  const firstUnpaid = lines.find((line) => line.status !== "Paid");
  const dueDate = (firstUnpaid ?? lines.at(-1))?.dueDate;
  if (dueDate) {
    await executor.query(
      `UPDATE fee_invoices SET due_date = ? WHERE id = ?
         AND EXISTS (SELECT 1 FROM fee_installment_schedules WHERE id = ? AND status = 'Approved')`,
      [dueDate, invoiceId, schedule.id],
    );
  }
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);

  /* ---------------- candidates: issued, unpaid invoices ---------------- */
  const search = text(url.searchParams.get("search") || "", 120);
  if (search) {
    const like = `%${search}%`;
    const [rows] = await db.query(
      `SELECT i.id, i.invoice_no AS invoiceNo, i.student_name AS studentName, i.class_name AS className,
              i.campus, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
              i.total, i.paid_amount AS paid, i.status
         FROM fee_invoices i
        WHERE i.total - i.paid_amount > 0.005
          AND i.status NOT IN ('Draft', 'Paid', 'Voided', 'Void')
          AND (i.invoice_no LIKE ? OR i.admission_no LIKE ? OR i.student_name LIKE ?)
        ORDER BY i.due_date, i.id
        LIMIT 20`,
      [like, like, like],
    );
    const candidates: CandidateInvoice[] = [];
    for (const row of rows as Record<string, unknown>[]) {
      const paid = round2(Number(row.paid));
      candidates.push({
        id: Number(row.id),
        invoiceNo: String(row.invoiceNo),
        studentName: String(row.studentName),
        className: String(row.className),
        campus: String(row.campus || ""),
        dueDate: String(row.dueDate),
        total: round2(Number(row.total)),
        paid,
        outstanding: round2(round2(Number(row.total)) - paid),
        status: String(row.status),
        scheduleVersion: null,
        scheduleStatus: null,
      });
    }
    // the schedule each candidate already carries, if any
    for (const candidate of candidates) {
      const [scheduleRows] = await db.query(
        `SELECT status, version FROM fee_installment_schedules
          WHERE invoice_id = ? AND status IN ('Pending Approval', 'Approved')
          ORDER BY version DESC LIMIT 1`,
        [candidate.id],
      );
      const schedule = (scheduleRows as { status: string; version: number }[])[0];
      if (schedule) {
        candidate.scheduleVersion = schedule.version;
        candidate.scheduleStatus = schedule.status;
      }
    }
    return NextResponse.json({ candidates });
  }

  /* ---------------- one invoice's schedule with history ---------------- */
  const invoiceParam = Number(url.searchParams.get("invoice") || 0);
  if (invoiceParam) {
    const [invoiceRows] = await db.query(
      `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
              i.class_name AS className, COALESCE(s.family_code, '') AS familyCode, i.campus, i.session_name AS sessionName,
              DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate, DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
              DATE_FORMAT(i.installment_base_due_date, '%Y-%m-%d') AS baseDueDate,
              i.total, i.paid_amount AS paid, i.status
         FROM fee_invoices i
         LEFT JOIN students s ON s.admission_no = i.admission_no
        WHERE i.id = ?`,
      [invoiceParam],
    );
    const invoice = (invoiceRows as Record<string, unknown>[])[0];
    if (!invoice) return NextResponse.json({ error: "That invoice does not exist." }, { status: 404 });
    const paid = await postedTotal(db, Number(invoice.id));
    const total = round2(Number(invoice.total));

    const [historyRows] = await db.query(
      `SELECT s.id, s.version, s.status, s.line_count AS lineCount, s.original_total AS originalTotal,
              s.balance_total AS balanceTotal,
              COALESCE(s.approved_by, '') AS approvedBy,
              COALESCE(DATE_FORMAT(s.approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
              COALESCE(s.note, '') AS note,
              COALESCE(s.created_by, '') AS createdBy,
              DATE_FORMAT(s.created_at, '%Y-%m-%d %H:%i') AS createdAt
         FROM fee_installment_schedules s
        WHERE s.invoice_id = ? AND s.status <> 'Deleted'
        ORDER BY s.version DESC`,
      [invoiceParam],
    );
    const history: Record<string, unknown>[] = [];
    const hasPayments = Math.max(paid, Number(invoice.paid)) > 0.005;
    const canDecide = DECIDER_ROLES.includes(user.role);
    const previousApproved = (historyRows as Record<string, unknown>[]).find((row) => row.status === "Superseded");
    let lines: ScheduleLine[] = [];
    let activeSchedule: Record<string, unknown> | null = null;
    for (const row of historyRows as Record<string, unknown>[]) {
      const entry = {
        ...row,
        canDelete: canDecide && (!hasPayments || !["Approved", "Superseded"].includes(String(row.status))),
        restoresVersion: row.status === "Approved" ? previousApproved?.version ?? null : null,
        requiresDueDate: row.status === "Approved" && !previousApproved && !invoice.baseDueDate,
      };
      const rowLines = await allocateLines(db, Number(row.id), Number(invoice.id));
      (entry as { lines?: ScheduleLine[] }).lines = rowLines;
      history.push(entry);
      if (!activeSchedule && (row.status === "Approved" || row.status === "Pending Approval")) {
        activeSchedule = entry;
        lines = rowLines;
      }
    }

    return NextResponse.json({
      invoice: { ...invoice, total, paid, outstanding: round2(total - paid) },
      schedule: activeSchedule,
      lines,
      history,
      canDecide,
      today: todayIso(),
    });
  }

  /* ---------------- the installment tracker ---------------- */
  const date = text(url.searchParams.get("date") || "", 10) || todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "The tracker date must be YYYY-MM-DD." }, { status: 400 });
  }
  const [scheduleRows] = await db.query(
    `SELECT s.id, s.invoice_id AS invoiceId, s.invoice_no AS invoiceNo, s.admission_no AS admissionNo,
            s.student_name AS studentName, s.class_name AS className, s.version
       FROM fee_installment_schedules s
      WHERE s.status = 'Approved'
      ORDER BY s.admission_no, s.invoice_no`,
  );
  const schedules = scheduleRows as Record<string, unknown>[];

  // reconcile: as money lands the earliest unpaid line moves forward, so the
  // invoice's due date keeps following the plan (dues reporting stays on the
  // installment dates, never on the whole future balance at once)
  const invoiceIds = Array.from(new Set(schedules.map((schedule) => Number(schedule.invoiceId))));
  for (const invoiceId of invoiceIds) {
    await refreshScheduledDueDate(db, invoiceId);
  }
  const groups: { overdue: TrackerLine[]; dueToday: TrackerLine[]; thisWeek: TrackerLine[]; later: TrackerLine[] } = {
    overdue: [],
    dueToday: [],
    thisWeek: [],
    later: [],
  };
  for (const schedule of schedules) {
    const lines = await allocateLines(db, Number(schedule.id), Number(schedule.invoiceId));
    for (const line of lines) {
      if (line.status === "Paid") continue;
      const decorate: TrackerLine = {
        ...line,
        scheduleId: Number(schedule.id),
        invoiceId: Number(schedule.invoiceId),
        invoiceNo: String(schedule.invoiceNo),
        admissionNo: String(schedule.admissionNo),
        studentName: String(schedule.studentName),
        className: String(schedule.className),
      };
      if (line.dueDate < date) groups.overdue.push(decorate);
      else if (line.dueDate === date) groups.dueToday.push(decorate);
      else {
        // a pure date walk, no timezone drift
        const [y, m, d] = date.split("-").map(Number);
        const plus = new Date(Date.UTC(y, m - 1, d + 7));
        const limitIso = `${plus.getUTCFullYear()}-${String(plus.getUTCMonth() + 1).padStart(2, "0")}-${String(plus.getUTCDate()).padStart(2, "0")}`;
        if (line.dueDate <= limitIso) groups.thisWeek.push(decorate);
        else groups.later.push(decorate);
      }
    }
  }
  const [reminderRows] = await db.query(
    `SELECT COUNT(*) AS n FROM fee_payment_notifications
      WHERE message LIKE '%installment%' AND DATE(created_at) = ?`,
    [date],
  );
  const remindersToday = Number((reminderRows as { n: number }[])[0]?.n) || 0;
  return NextResponse.json({
    date,
    today: todayIso(),
    canDecide: DECIDER_ROLES.includes(user.role),
    groups,
    counts: {
      schedules: schedules.length,
      overdue: groups.overdue.length,
      dueToday: groups.dueToday.length,
      thisWeek: groups.thisWeek.length,
      later: groups.later.length,
      remindersToday,
    },
  });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;

    /* ---------------- save a schedule (new version, pending approval) ---------------- */
    if (body.kind === "draft") {
      const invoiceId = Number(body.invoiceId);
      const rawLines = Array.isArray(body.lines) ? body.lines : [];
      const note = text(body.note, 255);
      if (!invoiceId) return NextResponse.json({ error: "Select the invoice first." }, { status: 400 });
      const lines = rawLines.map((raw: Record<string, unknown>, index: number) => ({
        seq: index + 1,
        dueDate: text(raw.dueDate, 10),
        amount: round2(Number(raw.amount) || 0),
      }));
      if (lines.length < 1) return NextResponse.json({ error: "The schedule needs at least one installment." }, { status: 400 });
      if (lines.length > 36) return NextResponse.json({ error: "36 installments is as far as a schedule can go." }, { status: 400 });
      for (const line of lines) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(line.dueDate)) {
          return NextResponse.json({ error: `Installment ${line.seq} needs a date.` }, { status: 400 });
        }
        if (line.amount <= 0) return NextResponse.json({ error: `Installment ${line.seq} needs an amount.` }, { status: 400 });
      }
      for (let i = 1; i < lines.length; i += 1) {
        if (lines[i].dueDate <= lines[i - 1].dueDate) {
          return NextResponse.json({ error: `Installment ${i + 1}'s date must come after installment ${i}'s.` }, { status: 400 });
        }
      }

      return await withInstallmentTransaction(async (connection) => {
        const [invoiceRows] = await connection.query(
          `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                  i.class_name AS className, COALESCE(s.family_code, '') AS familyCode, i.campus, i.total, i.status
             FROM fee_invoices i
             LEFT JOIN students s ON s.admission_no = i.admission_no
            WHERE i.id = ? FOR UPDATE`,
          [invoiceId],
        );
        const invoice = (invoiceRows as Record<string, unknown>[])[0];
        if (!invoice) return NextResponse.json({ error: "That invoice does not exist." }, { status: 404 });
        if (String(invoice.status) === "Paid") return NextResponse.json({ error: "That invoice is already fully paid." }, { status: 400 });

        const posted = await postedTotal(connection, invoiceId);
        const total = round2(Number(invoice.total));
        const outstanding = round2(total - posted);
        const lineSum = round2(lines.reduce((sum, line) => sum + line.amount, 0));
        // the plan walks the whole bill: with the paid prefix repeated, the
        // lines reconstruct paid + remaining, which is the invoice total
        if (Math.abs(lineSum - total) > 0.005) {
          return NextResponse.json(
            { error: `The installments add up to ${money(lineSum)} but the invoice total is ${money(total)} (${money(posted)} received + ${money(outstanding)} remaining) - the plan has to walk the whole bill.` },
            { status: 400 },
          );
        }

        const [versions] = await connection.query<ScheduleVersion[]>(
          "SELECT id, version, status FROM fee_installment_schedules WHERE invoice_id = ? ORDER BY version DESC",
          [invoiceId],
        );
        const existing = versions.find((version) => version.status === "Approved") ??
          versions.find((version) => version.status === "Pending Approval");

        // Validate against the live plan even when the highest version was deleted.
        if (existing) {
          const oldLines = await allocateLines(connection, existing.id, invoiceId);
          for (const oldLine of oldLines.filter((line) => line.paid > 0.005)) {
            const mine = lines[oldLine.seq - 1];
            if (!mine) {
              return NextResponse.json({ error: `Installment ${oldLine.seq} carries money - it cannot be dropped from the plan.` }, { status: 400 });
            }
            if (mine.dueDate !== oldLine.dueDate) {
              return NextResponse.json({ error: `Installment ${oldLine.seq} has already received money - its date stays ${oldLine.dueDate}.` }, { status: 400 });
            }
            if (mine.amount + 0.005 < (oldLine.status === "Partial" ? oldLine.paid : oldLine.amount)) {
              return NextResponse.json(
                { error: `Installment ${oldLine.seq} has ${money(oldLine.paid)} on it - the plan line cannot drop below that.` },
                { status: 400 },
              );
            }
          }
        }

        // earlier pending versions (never approved) step aside for the newer draft
        await connection.query(
          `UPDATE fee_installment_schedules SET status = 'Cancelled' WHERE invoice_id = ? AND status = 'Pending Approval'`,
          [invoiceId],
        );
        const version = (versions[0]?.version ?? 0) + 1;
        const [insertSchedule] = await connection.query(
          `INSERT INTO fee_installment_schedules
             (invoice_id, invoice_no, admission_no, student_name, class_name, family_code, campus,
              original_total, balance_total, line_count, version, status, note, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval', ?, ?)`,
          [
            invoiceId,
            String(invoice.invoiceNo),
            String(invoice.admissionNo),
            String(invoice.studentName),
            String(invoice.className || ""),
            String(invoice.familyCode || ""),
            String(invoice.campus || ""),
            total,
            lineSum,
            lines.length,
            version,
            note || null,
            actor,
          ],
        );
        const scheduleId = Number((insertSchedule as { insertId: number }).insertId);
        for (const line of lines) {
          await connection.query(
            `INSERT INTO fee_installments (schedule_id, invoice_id, seq, due_date, amount)
             VALUES (?, ?, ?, ?, ?)`,
            [scheduleId, invoiceId, line.seq, line.dueDate, line.amount],
          );
        }
        return NextResponse.json({
          scheduleId,
          version,
          message: `Schedule v${version} of ${money(lineSum)} saved for approval: ${lines.length} installment(s).`,
        });
      });
    }

    /* ---------------- the authorized approval ---------------- */
    if (body.kind === "approve") {
      if (!DECIDER_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "The approval needs the admin permission." }, { status: 403 });
      }
      const scheduleId = Number(body.scheduleId);
      if (!scheduleId) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });

      const [matches] = await db.query<ScheduleVersion[]>(
        "SELECT invoice_id FROM fee_installment_schedules WHERE id = ?",
        [scheduleId],
      );
      if (!matches.length) return NextResponse.json({ error: "That schedule does not exist." }, { status: 404 });

      return await withInstallmentTransaction(async (connection) => {
        await connection.query("SELECT id FROM fee_invoices WHERE id = ? FOR UPDATE", [matches[0].invoice_id]);
        const [rows] = await connection.query(
          `SELECT id, invoice_id, version, status, line_count FROM fee_installment_schedules WHERE id = ? FOR UPDATE`,
          [scheduleId],
        );
        const schedule = (rows as { id: number; invoice_id: number; version: number; status: string; line_count: number }[])[0];
        if (!schedule) {
          return NextResponse.json({ error: "That schedule does not exist." }, { status: 404 });
        }
        if (schedule.status !== "Pending Approval") {
          return NextResponse.json({ error: `Schedule v${schedule.version} is already ${schedule.status.toLowerCase()}.` }, { status: 409 });
        }
        await connection.query(
          `UPDATE fee_invoices SET installment_base_due_date = due_date
            WHERE id = ? AND installment_base_due_date IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM fee_installment_schedules WHERE invoice_id = ? AND status = 'Approved'
              )`,
          [schedule.invoice_id, schedule.invoice_id],
        );
        // the live version steps aside; this one takes its place
        await connection.query(
          `UPDATE fee_installment_schedules SET status = 'Superseded'
            WHERE invoice_id = ? AND status = 'Approved' AND id <> ?`,
          [schedule.invoice_id, scheduleId],
        );
        await connection.query(
          `UPDATE fee_installment_schedules SET status = 'Approved', approved_by = ?, approved_at = NOW() WHERE id = ?`,
          [actor, scheduleId],
        );
        await refreshScheduledDueDate(connection, schedule.invoice_id);
        return NextResponse.json({
          message: `Schedule v${schedule.version} approved: ${schedule.line_count} installment(s); the due date now follows the plan.`,
        });
      });
    }

    /* ---------------- a reminder straight off the installment's due date ---------------- */
    if (body.kind === "remind") {
      const installmentId = Number(body.installmentId);
      if (!installmentId) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
      const [rows] = await db.query(
        `SELECT fi.id, fi.schedule_id, fi.seq, DATE_FORMAT(fi.due_date, '%Y-%m-%d') AS dueDate, fi.amount, fi.invoice_id,
                s.invoice_no, s.admission_no, s.student_name, s.status
           FROM fee_installments fi
           JOIN fee_installment_schedules s ON s.id = fi.schedule_id
          WHERE fi.id = ?`,
        [installmentId],
      );
      const line = (rows as Record<string, unknown>[])[0];
      if (!line) return NextResponse.json({ error: "That installment does not exist." }, { status: 404 });
      if (String(line.status) !== "Approved") {
        return NextResponse.json({ error: "Reminders go out only from approved schedules." }, { status: 400 });
      }
      // the reminder follows the line's own share of the money, not the whole sum
      const lines = await allocateLines(db, Number(line.schedule_id), Number(line.invoice_id));
      const own = lines.find((entry) => entry.id === installmentId);
      if (own && own.status === "Paid") {
        return NextResponse.json({ error: "That installment is already covered - no reminder." }, { status: 400 });
      }
      const ownPaid = own ? own.paid : 0;
      await db.query(
        `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
         VALUES (?, NULL, 'App', ?, 'Queued')`,
        [
          Number(line.invoice_id),
          `Installment ${line.seq} of ${String(line.student_name)} (${String(line.invoice_no)}): ${money(round2(Number(line.amount)) - ownPaid)} due on ${line.dueDate}.`,
        ],
      );
      return NextResponse.json({ message: `Reminder queued for installment ${line.seq} (due ${line.dueDate}).` });
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Fee installments failed:", error);
    return NextResponse.json({ error: "The schedule could not be saved." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!DECIDER_ROLES.includes(user.role)) {
    return NextResponse.json({ error: "Deleting a schedule needs admin permission." }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  const invoiceId = Number(body?.invoiceId);
  const scheduleId = Number(body?.scheduleId);
  const reason = text(body?.reason, 255);
  if (![invoiceId, scheduleId].every((id) => Number.isSafeInteger(id) && id > 0) || !reason) {
    return NextResponse.json({ error: "Select a schedule version and enter a reason for deleting it." }, { status: 400 });
  }

  try {
    return await withInstallmentTransaction(async (connection) => {
      const [invoices] = await connection.query<(RowDataPacket & { baseDueDate: string | null; paid_amount: string })[]>(
        `SELECT DATE_FORMAT(installment_base_due_date, '%Y-%m-%d') AS baseDueDate, paid_amount
           FROM fee_invoices WHERE id = ? FOR UPDATE`,
        [invoiceId],
      );
      const invoice = invoices[0];
      if (!invoice) return NextResponse.json({ error: "That invoice does not exist." }, { status: 404 });
      const [versions] = await connection.query<ScheduleVersion[]>(
        "SELECT id, version, status FROM fee_installment_schedules WHERE invoice_id = ? ORDER BY version DESC FOR UPDATE",
        [invoiceId],
      );
      const version = versions.find((entry) => entry.id === scheduleId);
      if (!version) return NextResponse.json({ error: "That schedule does not exist." }, { status: 404 });
      if (version.status === "Deleted") {
        return NextResponse.json({ message: `Schedule v${version.version} is already deleted.` });
      }
      if (["Approved", "Superseded"].includes(version.status) &&
          Math.max(Number(invoice.paid_amount), await postedTotal(connection, invoiceId)) > 0.005) {
        return NextResponse.json({ error: "Payments have been recorded for this invoice. Revise the schedule to correct its remaining installments." }, { status: 409 });
      }

      const isActive = version.status === "Approved";
      const previous = isActive ? versions.find((entry) => entry.status === "Superseded") : undefined;
      const restoreDate = invoice.baseDueDate ?? body.originalDueDate;
      if (isActive && !previous && (typeof restoreDate !== "string" || !validDate(restoreDate))) {
        return NextResponse.json({ error: "Enter the invoice's original due date to remove its last approved schedule." }, { status: 400 });
      }

      await connection.query(
        "UPDATE fee_installment_schedules SET status = 'Deleted', deleted_by = ?, deleted_at = NOW(), deletion_note = ? WHERE id = ?",
        [user.name || user.email, reason, scheduleId],
      );
      if (previous) {
        await connection.query("UPDATE fee_installment_schedules SET status = 'Approved' WHERE id = ?", [previous.id]);
        await refreshScheduledDueDate(connection, invoiceId);
        return NextResponse.json({ message: `Schedule v${version.version} deleted. Schedule v${previous.version} is active again.` });
      }
      if (isActive) {
        await connection.query(
          "UPDATE fee_invoices SET due_date = ?, installment_base_due_date = NULL WHERE id = ?",
          [restoreDate, invoiceId],
        );
      }
      return NextResponse.json({
        message: `Schedule v${version.version} deleted.${isActive ? ` Invoice due date restored to ${restoreDate}.` : ""}`,
      });
    });
  } catch (error) {
    console.error("Installment schedule deletion failed:", error);
    return NextResponse.json({ error: "The schedule could not be deleted." }, { status: 500 });
  }
}
