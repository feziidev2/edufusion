import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2, isBalanced, type LedgerEntry } from "@/lib/fee-rules";
import { buildReceiptNo, type Settings, DEFAULT_SETTINGS } from "@/lib/fee-payments";

/**
 * Direct Payment - Student Payment (PRD: accounting > direct payment > student payment).
 *
 *   "Student/admission number search > open invoices/arrears load >
 *    allocation order preview > received amount*, date*,
 *    cash/bank/gateway method*, receiving account*, reference* for
 *    noncash enter > Confirm Collection. Underpayment allowed policy
 *    ke mutabiq; overpayment explicitly advance banaye. Unique receipt
 *    number > print/send > cashier collection report update.
 *    Refund/reversal separate permission aur reason ke saath."
 *
 * How the route keeps the books straight:
 *
 *   - One collection, one receipt number: the header lives in
 *     fee_direct_payments; every invoice it settles gets its own
 *     fee_payments row carrying that number as the reference, so each
 *     invoice stays derived from the posted payments.
 *   - The allocation walks the open bills in due order - oldest first -
 *     and the preview shows that order before anything is taken.
 *   - Underpayment follows the school's policy (fee_payment_settings);
 *     overpayment must be marked explicitly, and the extra becomes an
 *     advance the Manage Advance Fee screen then owns.
 *   - A refund or reversal is admin-only, carries a reason, posts the
 *     money out, and turns its settlement rows Refunded / Reversed -
 *     the invoices recalculate from the remaining Posted rows.
 */

const COLLECTION_METHODS: Record<string, string> = {
  Cash: "Cash",
  "Bank Transfer": "Bank Transfer",
  Card: "Card",
  Cheque: "Cheque",
  "Online Gateway": "Online",
};

const DECIDER_ROLES = ["admin"];

type OpenInvoice = {
  id: number;
  invoiceNo: string;
  studentName: string;
  className: string;
  dueDate: string;
  issueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
};

type StudentRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  familyCode: string;
};

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The school's payment policy for the campus the student studies on. */
async function loadPolicy(campus: string): Promise<Settings> {
  const [rows] = await db.query(
    `SELECT currency, allow_partial AS allowPartial, minimum_part_amount AS minimumPartAmount,
            receipt_prefix AS receiptPrefix
       FROM fee_payment_settings
      WHERE is_active = 1 AND (campus = ? OR campus IS NULL OR campus = '')
      ORDER BY campus DESC LIMIT 1`,
    [campus],
  );
  const row = (rows as { currency: string; allowPartial: number; minimumPartAmount: string; receiptPrefix: string }[])[0];
  if (!row) return DEFAULT_SETTINGS;
  return {
    ...DEFAULT_SETTINGS,
    currency: row.currency || "PKR",
    allowPartial: Number(row.allowPartial) === 1,
    minimumPartAmount: Number(row.minimumPartAmount) || 0,
    receiptPrefix: row.receiptPrefix || "RCP",
  };
}

/** The student behind a search, by admission number or by name. */
async function loadStudent(query: string): Promise<StudentRow | null> {
  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName,
            s.grade AS className, s.section AS sectionName, s.campus,
            COALESCE(s.family_code, '') AS familyCode
       FROM students s
      WHERE s.status = 'Active' AND s.admission_no = ?`,
    [query],
  );
  const found = (rows as StudentRow[])[0];
  if (found) return found;
  const [nameRows] = await db.query(
    `SELECT s.admission_no AS admissionNo, s.full_name AS studentName,
            s.grade AS className, s.section AS sectionName, s.campus,
            COALESCE(s.family_code, '') AS familyCode
       FROM students s
      WHERE s.status = 'Active' AND s.full_name LIKE ? LIMIT 8`,
    [`%${query}%`],
  );
  return (nameRows as StudentRow[])[0] ?? null;
}

/** The student's open bills with a balance left. */
async function loadOpenInvoices(admissionNo: string): Promise<OpenInvoice[]> {
  const [rows] = await db.query(
    `SELECT i.id, i.invoice_no AS invoiceNo, i.student_name AS studentName, i.class_name AS className,
            DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
            DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate,
            i.total, i.paid_amount AS paid, i.status
       FROM fee_invoices i
      WHERE i.admission_no = ? AND i.total - i.paid_amount > 0.005
        AND i.status NOT IN ('Draft', 'Paid', 'Voided', 'Void')
      ORDER BY i.due_date, i.id`,
    [admissionNo],
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const total = round2(Number(row.total));
    const paid = round2(Number(row.paid));
    return {
      id: Number(row.id),
      invoiceNo: String(row.invoiceNo),
      studentName: String(row.studentName),
      className: String(row.className),
      dueDate: String(row.dueDate),
      issueDate: String(row.issueDate),
      total,
      paid,
      outstanding: round2(total - paid),
      status: String(row.status),
    };
  });
}

/**
 * The allocation order: the money walks the open bills from the one
 * waiting longest, and the remainder spills to the next. Nothing here
 * writes - it is the preview the cashier confirms.
 */
function buildAllocation(invoices: OpenInvoice[], amount: number) {
  let left = round2(amount);
  const lines: { invoiceId: number; invoiceNo: string; dueDate: string; outstanding: number; allocated: number }[] = [];
  const ordered = invoices
    .filter((invoice) => invoice.outstanding > 0.005)
    .sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.id - b.id);
  for (const invoice of ordered) {
    if (left <= 0.005) break;
    const take = round2(Math.min(left, invoice.outstanding));
    left = round2(left - take);
    if (take <= 0.005) continue;
    lines.push({ invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, dueDate: invoice.dueDate, outstanding: invoice.outstanding, allocated: take });
  }
  const applied = round2(lines.reduce((sum, line) => sum + line.allocated, 0));
  return { lines, applied, extra: round2(Math.max(0, round2(amount) - applied)) };
}

/** The ledger write: balanced entries under one transaction reference. */
async function writeLedger(
  executor: {
    query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>;
  },
  entries: LedgerEntry[],
  txnType: string,
  txnRef: string,
  options: { invoiceId?: number; admissionNo?: string | null; description?: string; actor: string },
) {
  if (!isBalanced(entries)) return false;
  for (const entry of entries) {
    await executor.query(
      `INSERT INTO fee_ledger_entries
         (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        txnType,
        txnRef,
        entry.accountCode,
        entry.debit,
        entry.credit,
        options.invoiceId ?? null,
        options.admissionNo ?? null,
        options.description ?? entry.description,
        options.actor,
      ],
    );
  }
  return true;
}

/** The invoice status, recalculated from the payments actually posted for it. */
async function refreshInvoice(executor: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, invoiceId: number) {
  const [sumRows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'`,
    [invoiceId],
  );
  const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
  const [invoiceRows] = await executor.query(`SELECT total FROM fee_invoices WHERE id = ?`, [invoiceId]);
  const total = round2(Number((invoiceRows as { total: number }[])[0]?.total) || 0);
  const status = paid <= 0.001 ? "Issued" : paid + 0.001 >= total ? "Paid" : "Partially Paid";
  await executor.query(`UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ?`, [paid, status, invoiceId]);
  return { paid, total, status };
}

/** The unspent balance of an advance: allocations and refunds come out first. */
async function advanceUnspent(executor: { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> }, advanceId: number) {
  const [rows] = await executor.query(
    `SELECT ad.amount, COALESCE(ad.refunded_amount, 0) AS refunded,
            COALESCE((SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = ad.id), 0) AS allocated
       FROM fee_advances ad WHERE ad.id = ?`,
    [advanceId],
  );
  const row = (rows as { amount: string; refunded: string; allocated: string }[])[0];
  if (!row) return 0;
  return round2(Math.max(0, round2(Number(row.amount)) - round2(Number(row.allocated)) - round2(Number(row.refunded))));
}

async function loadReport(date: string) {
  const [rows] = await db.query(
    `SELECT p.id, p.payment_no AS paymentNo, p.admission_no AS admissionNo, p.student_name AS studentName,
            COALESCE(p.class_name, '') AS className, p.amount, p.applied_amount AS applied,
            COALESCE(p.advance_id, 0) AS advanceId, p.method,
            COALESCE(p.receiving_account, '') AS receivingAccount,
            COALESCE(p.reference, '') AS reference, COALESCE(p.breakdown, '') AS breakdown, p.status,
            COALESCE(p.reverse_reason, '') AS reverseReason,
            COALESCE(p.reversed_by, '') AS reversedBy,
            COALESCE(DATE_FORMAT(p.reversed_at, '%Y-%m-%d %H:%i'), '') AS reversedAt,
            COALESCE(p.received_by, '') AS receivedBy,
            COALESCE(DATE_FORMAT(p.received_at, '%Y-%m-%d'), '') AS receivedDate,
            COALESCE(p.note, '') AS note
       FROM fee_direct_payments p
      WHERE DATE(p.received_at) = ?
      ORDER BY p.id DESC`,
    [date],
  );
  const receipts = (rows as Record<string, unknown>[]).map((row) => {
    const amount = round2(Number(row.amount));
    const applied = round2(Number(row.applied));
    return {
      ...row,
      amount,
      applied,
      advance: round2(amount - applied),
    };
  });
  const [totalRows] = await db.query(
    `SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount
       FROM fee_direct_payments
      WHERE DATE(received_at) = ? AND status = 'Posted'
      GROUP BY method`,
    [date],
  );
  const totals = (totalRows as { method: string; count: number; amount: string }[]).map((row) => ({
    method: row.method,
    count: Number(row.count),
    amount: round2(Number(row.amount)),
  }));
  return { date, receipts, totals };
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);

  /* ---------------- the student search with arrears ---------------- */
  const search = text(url.searchParams.get("search") || "", 120);
  if (search) {
    const student = await loadStudent(search);
    if (!student) return NextResponse.json({ error: `No active student matches "${search}".` }, { status: 404 });
    const [invoices, policy, credits] = await Promise.all([
      loadOpenInvoices(student.admissionNo),
      loadPolicy(student.campus),
      db.query(
        `SELECT ad.advance_no AS advanceNo, ad.amount, ad.refunded_amount AS refunded,
                COALESCE((SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = ad.id), 0) AS allocated
           FROM fee_advances ad
          WHERE ad.admission_no = ? AND ad.status = 'Active'`,
        [student.admissionNo],
      ),
    ]);
    const creditsRows = (credits as unknown as [Record<string, unknown>[], unknown[]])[0] as Record<string, unknown>[];
    const unappliedCredits = creditsRows.map((row) => {
      const amount = round2(Number(row.amount));
      const allocated = round2(Number(row.allocated));
      const refunded = round2(Number(row.refunded));
      return { advanceNo: String(row.advanceNo || ""), unapplied: round2(Math.max(0, amount - allocated - refunded)) };
    }).filter((credit) => credit.unapplied > 0.005);
    const arrears = round2(invoices.reduce((sum, invoice) => sum + invoice.outstanding, 0));
    return NextResponse.json({
      student,
      invoices,
      arrears,
      unappliedCredits,
      policy: { allowPartial: policy.allowPartial, minimumPartAmount: policy.minimumPartAmount, receiptPrefix: policy.receiptPrefix },
    });
  }

  /* ---------------- the cashier collection report ---------------- */
  const date = text(url.searchParams.get("date") || "", 10) || todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "The report date must be YYYY-MM-DD." }, { status: 400 });
  }
  const report = await loadReport(date);
  return NextResponse.json({ canDecide: DECIDER_ROLES.includes(user.role), today: todayIso(), ...report });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;

    /* ---------------- the allocation order preview ---------------- */
    if (body.kind === "allocation-preview") {
      const admissionNo = text(body.admissionNo, 32);
      const amount = round2(Number(body.amount) || 0);
      if (!admissionNo) return NextResponse.json({ error: "Search the student first." }, { status: 400 });
      if (amount <= 0) return NextResponse.json({ error: "Enter the received amount." }, { status: 400 });
      const invoices = await loadOpenInvoices(admissionNo);
      const arrears = round2(invoices.reduce((sum, invoice) => sum + invoice.outstanding, 0));
      const allocation = buildAllocation(invoices, amount);
      return NextResponse.json({ arrears, allocation });
    }

    /* ---------------- confirm collection ---------------- */
    if (body.kind === "collect") {
      const admissionNo = text(body.admissionNo, 32);
      const amount = round2(Number(body.amount) || 0);
      const receivedAt = text(body.date, 10) || todayIso();
      const method = text(body.method, 40);
      const receivingAccount = text(body.receivingAccount, 80);
      const reference = text(body.reference, 80);
      const note = text(body.note, 255);
      const postExtra = body.postExtraAsAdvance === true;

      if (!admissionNo) return NextResponse.json({ error: "Search the student first." }, { status: 400 });
      if (amount <= 0) return NextResponse.json({ error: "Enter the received amount." }, { status: 400 });
      if (!COLLECTION_METHODS[method]) {
        return NextResponse.json({ error: `The method must be one of: ${Object.keys(COLLECTION_METHODS).join(", ")}.` }, { status: 400 });
      }
      if (method !== "Cash" && !receivingAccount) {
        return NextResponse.json({ error: `Name the account the ${method.toLowerCase()} was received into.` }, { status: 400 });
      }
      if (method !== "Cash" && !reference) {
        return NextResponse.json({ error: "A reference is required for a non-cash collection." }, { status: 400 });
      }
      if (receivedAt > todayIso()) {
        return NextResponse.json({ error: "The collection date cannot be in the future." }, { status: 400 });
      }

      const student = await loadStudent(admissionNo);
      if (!student) return NextResponse.json({ error: "That student could not be found." }, { status: 404 });
      const invoices = await loadOpenInvoices(student.admissionNo);
      const arrears = round2(invoices.reduce((sum, invoice) => sum + invoice.outstanding, 0));
      if (arrears <= 0.005 && !body.forceAdvanceOnly) {
        return NextResponse.json(
          { error: "This student carries no open invoice right now. An advance can be taken from Manage Advance Fee." },
          { status: 400 },
        );
      }

      const applied = round2(Math.min(amount, arrears));
      const extra = round2(Math.max(0, round2(amount) - applied));
      const isUnderpay = amount < arrears - 0.005;

      // underpayment follows the school's own policy
      if (isUnderpay) {
        const policy = await loadPolicy(student.campus);
        if (!policy.allowPartial) {
          return NextResponse.json({ error: "This school only accepts full payments." }, { status: 400 });
        }
        if (amount < Math.min(policy.minimumPartAmount, arrears) - 0.005) {
          return NextResponse.json(
            { error: `A part payment must be at least ${policy.minimumPartAmount.toFixed(2)}.` },
            { status: 400 },
          );
        }
      }
      // overpayment is only ever an advance by explicit choice
      if (extra > 0.005 && !postExtra) {
        return NextResponse.json(
          { error: `${extra.toFixed(2)} would overflow the arrears. Tick "post the extra as an advance" or lower the amount.` },
          { status: 400 },
        );
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        // the advance part lands in fee_advances with its own ledger names
        let advanceId: number | null = null;
        if (extra > 0.005) {
          const [insertAdvance] = await connection.query(
            `INSERT INTO fee_advances
               (advance_no, admission_no, family_code, student_name, campus, session_name, amount,
                method, bank_account, reference, purpose, notes, status, received_by, received_at)
             VALUES ('PENDING', ?, ?, ?, ?, '2026 - 2027', ?, ?, ?, 'overpayment', ?, 'Cashier advance at the counter', 'Active', ?, ?)`,
            [
              student.admissionNo,
              student.familyCode || "",
              student.studentName,
              student.campus || "Main Campus",
              extra,
              COLLECTION_METHODS[method],
              method === "Cash" ? null : receivingAccount,
              note || null,
              actor,
              receivedAt,
            ],
          );
          advanceId = Number((insertAdvance as { insertId: number }).insertId);
          const advanceNo = buildReceiptNo("ADV", advanceId, receivedAt);
          await connection.query(`UPDATE fee_advances SET advance_no = ? WHERE id = ?`, [advanceNo, advanceId]);
        }

        // the receipt header
        const [insertHeader] = await connection.query(
          `INSERT INTO fee_direct_payments
             (payment_no, admission_no, student_name, class_name, family_code, campus, amount, applied_amount,
              advance_id, method, receiving_account, reference, received_at, received_by, note)
           VALUES ('PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            student.admissionNo,
            student.studentName,
            student.className,
            student.familyCode || null,
            student.campus || null,
            amount,
            applied,
            advanceId,
            method,
            method === "Cash" ? null : receivingAccount,
            reference || null,
            receivedAt,
            actor,
            note || null,
          ],
        );
        const paymentId = Number((insertHeader as { insertId: number }).insertId);
        const [settingsRows] = await connection.query(
          `SELECT receipt_prefix AS receiptPrefix FROM fee_payment_settings WHERE is_active = 1 AND (campus = ? OR campus IS NULL OR campus = '') ORDER BY campus DESC LIMIT 1`,
          [student.campus || null],
        );
        const settingsRow = (settingsRows as { receiptPrefix: string }[])[0];
        const prefix = text(settingsRow?.receiptPrefix, 8) || "RCP";
        const paymentNo = buildReceiptNo(prefix === "RCP" ? "CCL" : `${prefix}-D`, paymentId, receivedAt);
        await connection.query(`UPDATE fee_direct_payments SET payment_no = ? WHERE id = ?`, [paymentNo, paymentId]);

        // the allocations: one fee_payments row per invoice the money settles
        const allocation = buildAllocation(invoices, applied);
        const breakdown = allocation.lines
          .map((line) => `${line.invoiceNo} ${line.allocated.toFixed(2)}`)
          .join(" | ");
        await connection.query(`UPDATE fee_direct_payments SET breakdown = ? WHERE id = ?`, [breakdown, paymentId]);

        for (const line of allocation.lines) {
          await connection.query(
            `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, received_at, status, posted_at, posted_by, notes)
             VALUES (?, ?, ?, ?, ?, ?, 'Posted', NOW(), ?, ?)`,
            [
              line.invoiceId,
              line.allocated,
              COLLECTION_METHODS[method],
              paymentNo,
              actor,
              receivedAt,
              actor,
              `Direct payment ${paymentNo}${extra > 0.005 ? "; extra posted as advance" : ""}`,
            ],
          );
          await refreshInvoice(connection, line.invoiceId);
        }

        // the ledger: cash or bank in, receivable out for the applied,
        // advance liability out for the extra
        const entries: LedgerEntry[] = [
          { accountCode: method === "Cash" ? "Cash" : "Bank", debit: amount, credit: 0, description: `Collection ${paymentNo} received` },
          ...(applied > 0.005 ? [{ accountCode: "Fee Receivable", debit: 0, credit: applied, description: `Collection ${paymentNo} settled fees` }] : []),
          ...(extra > 0.005 ? [{ accountCode: "Advance Liability", debit: 0, credit: extra, description: `Collection ${paymentNo} held as advance` }] : []),
        ];
        const posted = await writeLedger(connection, entries, "Collection", paymentNo, {
          admissionNo: student.admissionNo,
          description: `Collection ${paymentNo}${extra > 0.005 ? "; extra posted as advance" : ""}`,
          actor,
        });
        if (!posted) {
          await connection.rollback();
          return NextResponse.json({ error: "The ledger entries would not balance - the collection was not taken." }, { status: 400 });
        }

        // The guardian's app notification, queued like any other receipt.
        // Attribution is written directly so the unified inbox can show it;
        // every active linked guardian of the student is notified.
        {
          const message = `Payment of ${amount.toFixed(2)} received for ${student.studentName}. Receipt ${paymentNo}.`;
          const [linkRows] = await connection.query(
            "SELECT DISTINCT l.parent_id FROM parent_student_links l JOIN parent_accounts p ON p.id = l.parent_id AND p.status = 'Active' WHERE l.admission_no = ?",
            [student.admissionNo],
          );
          const parentIds = (linkRows as { parent_id: number }[]).map((l) => Number(l.parent_id));
          if (parentIds.length) {
            await connection.query(
              `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
               VALUES ${parentIds.map(() => "(?, ?, 'App', ?, 'Queued')").join(", ")}`,
              parentIds.flatMap((parentId) => [paymentId, parentId, message]),
            );
          } else {
            await connection.query(
              `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
               VALUES (?, NULL, 'App', ?, 'Queued')`,
              [paymentId, message],
            );
          }
        }

        await connection.commit();

        return NextResponse.json({
          receipt: {
            id: paymentId,
            paymentNo,
            amount,
            applied,
            advance: extra,
            method,
            receivingAccount: method === "Cash" ? "Cash counter" : receivingAccount,
            reference: reference || null,
            breakdown,
            studentName: student.studentName,
            admissionNo: student.admissionNo,
            className: student.className,
            receivedAt,
            advanceId,
          },
          message: `Collection ${paymentNo} of ${amount.toFixed(2)} confirmed${extra > 0.005 ? `; ${extra.toFixed(2)} posted as an advance.` : "."}`,
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    /* ---------------- the receipt queued to the parent's app ---------------- */
    if (body.kind === "send") {
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
      const [rows] = await db.query(
        `SELECT payment_no, student_name, amount, status FROM fee_direct_payments WHERE id = ?`,
        [id],
      );
      const payment = (rows as { payment_no: string; student_name: string; amount: string; status: string }[])[0];
      if (!payment) return NextResponse.json({ error: "That collection no longer exists." }, { status: 404 });
      if (payment.status !== "Posted") {
        return NextResponse.json({ error: `Receipt ${payment.payment_no} is ${payment.status.toLowerCase()} - it cannot be re-sent.` }, { status: 409 });
      }
      await db.query(
        `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
         VALUES (?, NULL, 'App', ?, 'Queued')`,
        [id, `Paying ${payment.student_name}: receipt ${payment.payment_no} of ${round2(Number(payment.amount)).toFixed(2)} was collected and stands posted.`],
      );
      return NextResponse.json({ message: `Receipt ${payment.payment_no} queued to the parent's app.` });
    }

    return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
  } catch (error) {
    console.error("Direct payment failed:", error);
    return NextResponse.json({ error: "The collection could not be saved." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";
  if (!DECIDER_ROLES.includes(user.role)) {
    return NextResponse.json({ error: "Refunds and reversals need the admin permission - this is a cashier terminal." }, { status: 403 });
  }

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const id = Number(body.id);
    const reason = text(body.reason, 255);
    if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
    if (!reason) return NextResponse.json({ error: "A reason is required." }, { status: 400 });
    if (kind !== "refund" && kind !== "reverse") {
      return NextResponse.json({ error: "Unknown request kind." }, { status: 400 });
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query(
        `SELECT id, payment_no, admission_no, student_name, amount, applied_amount, advance_id, status, method, receiving_account
           FROM fee_direct_payments WHERE id = ? FOR UPDATE`,
        [id],
      );
      const payment = (rows as {
        id: number;
        payment_no: string;
        admission_no: string;
        student_name: string;
        amount: string;
        applied_amount: string;
        advance_id: number | null;
        status: string;
        method: string;
        receiving_account: string | null;
      }[])[0];
      if (!payment) {
        await connection.rollback();
        return NextResponse.json({ error: "That collection no longer exists." }, { status: 404 });
      }
      if (payment.status !== "Posted") {
        await connection.rollback();
        return NextResponse.json({ error: `Receipt ${payment.payment_no} is already ${payment.status.toLowerCase()}.` }, { status: 409 });
      }

      // the advance the extra became: refundable only while untouched
      let advancePart = round2(Number(payment.amount) - Number(payment.applied_amount));
      if (payment.advance_id) {
        const unspent = await advanceUnspent(connection, payment.advance_id);
        if (unspent < advancePart - 0.005) {
          await connection.rollback();
          return NextResponse.json(
            { error: "The advance part of this receipt is already partly applied. Clear those applications on Manage Advance Fee first." },
            { status: 409 },
          );
        }
        if (advancePart <= 0.005) advancePart = 0;
        await connection.query(
          `UPDATE fee_advances
              SET status = 'Reversed', reversed_at = NOW(), reversed_by = ?, reversal_reason = ?
            WHERE id = ? AND status = 'Active'`,
          [actor, `${kind === "refund" ? "Refund" : "Reversal"} of receipt ${payment.payment_no}: ${reason}`, payment.advance_id],
        );
      } else {
        advancePart = 0;
      }

      const appliedPart = round2(Number(payment.applied_amount));
      const entries: LedgerEntry[] = [
        ...(appliedPart > 0.005 ? [{ accountCode: "Fee Receivable", debit: appliedPart, credit: 0, description: `${kind === "refund" ? "Refund" : "Reversal"} of ${payment.payment_no}` }] : []),
        ...(advancePart > 0.005 ? [{ accountCode: "Advance Liability", debit: advancePart, credit: 0, description: `${kind === "refund" ? "Refund" : "Reversal"} of ${payment.payment_no} advance` }] : []),
        ...(round2(appliedPart + advancePart) > 0.005
          ? [{ accountCode: payment.method === "Cash" ? "Cash" : "Bank", debit: 0, credit: round2(appliedPart + advancePart), description: `${kind === "refund" ? "Refund" : "Reversal"} of ${payment.payment_no}` }]
          : []),
      ];
      const posted = await writeLedger(connection, entries, kind === "refund" ? "Refund" : "Reversal", payment.payment_no, {
        admissionNo: payment.admission_no,
        description: `${kind === "refund" ? "Refund" : "Reversal"} of ${payment.payment_no}: ${reason}`,
        actor,
      });
      if (!posted) {
        await connection.rollback();
        return NextResponse.json({ error: "The ledger entries would not balance - nothing was posted." }, { status: 400 });
      }

      // the settlement rows leave the posted set on their own
      await connection.query(
        `UPDATE fee_payments SET status = ? WHERE reference = ? AND status = 'Posted'`,
        [kind === "refund" ? "Refunded" : "Reversed", payment.payment_no],
      );
      // the invoices recalculate from what is still Posted
      const [allocRows] = await connection.query(
        `SELECT DISTINCT invoice_id FROM fee_payments WHERE reference = ?`,
        [payment.payment_no],
      );
      for (const row of allocRows as { invoice_id: number }[]) {
        await refreshInvoice(connection, Number(row.invoice_id));
      }

      await connection.query(
        `UPDATE fee_direct_payments SET status = ?, reverse_reason = ?, reversed_by = ?, reversed_at = NOW() WHERE id = ?`,
        [kind === "refund" ? "Refunded" : "Reversed", reason, actor, id],
      );
      await connection.commit();

      return NextResponse.json({
        message: `Receipt ${payment.payment_no} ${kind === "refund" ? "refunded" : "reversed"}: ${round2(appliedPart + advancePart).toFixed(2)} leaves the books. ${reason}`,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Direct payment decision failed:", error);
    return NextResponse.json({ error: "The decision could not be saved." }, { status: 500 });
  }
}
