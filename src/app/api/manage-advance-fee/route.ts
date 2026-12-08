import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2, isBalanced, type LedgerEntry, advanceEntry, advanceAppliedEntries, advanceRefundEntries } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";

/**
 * Manage Advance Fee (PRD: accounting > manage advance fee).
 *
 *   "Family/student*, amount*, date*, payment method*, account*,
 *    reference aur purpose enter > actual receipt verify > post
 *    advance receipt. Unapplied credit show > eligible invoice select
 *    > allocation preview > Apply. Same advance twice use na ho.
 *    Refund unused advance approval aur bank/cash outflow ke saath ho;
 *    application of advance nayi cash receipt nahi."
 *
 * How the route keeps the books straight:
 *
 *   - A receipt is entered for a student of a family and parks as
 *     Pending Verification. Verifying the actual receipt posts it:
 *     cash or bank is debited, the Advance Liability is credited, and
 *     the credit sits unapplied.
 *   - Applying the credit to an invoice writes an allocation row, a
 *     settlement payment marked 'Advance', and moves Advance Liability
 *     into Fee Receivable. It touches no cash: the cash was received
 *     when the advance posted, so no new cash receipt is made.
 *   - The unapplied balance is never a counter: it is always the
 *     amount the advance carried, minus its allocations, minus its
 *     refunds. Neither half can be spent twice.
 *   - A refund waits for approval; the approval posts the bank or cash
 *     outflow, once, and only from what is still unapplied.
 *
 * The dues report records and allocates through the same two tables,
 * so this route speaks that shape: fee_advances rows are Active once
 * verified, and every spent rupee lives in fee_advance_allocations.
 */

const RECEIPT_METHODS = ["Cash", "Bank Transfer", "Cheque", "Card", "Online"];
const REFUND_METHODS = ["Cash", "Bank Transfer", "Cheque"];

type SqlExecutor = {
  query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>;
};

type EligibleInvoice = {
  id: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sessionName: string;
  issueDate: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
};

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The ledger write: balanced entries under one transaction reference. */
async function writeLedger(
  executor: SqlExecutor,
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

/** The family's active students, grouped for the family / student pick. */
async function loadFamilies() {
  const [students] = await db.query(
    `SELECT s.family_code AS familyCode, s.admission_no AS admissionNo, s.full_name AS studentName,
            s.grade AS className, s.section AS sectionName, s.campus
       FROM students s WHERE s.status = 'Active' AND s.family_code <> ''
      ORDER BY s.family_code, s.grade, s.full_name`,
  );
  const rows = students as {
    familyCode: string;
    admissionNo: string;
    studentName: string;
    className: string;
    sectionName: string;
    campus: string;
  }[];
  const families = new Map<string, { familyCode: string; campus: string; students: typeof rows }>();
  for (const row of rows) {
    const family = families.get(row.familyCode) ?? { familyCode: row.familyCode, campus: row.campus, students: [] };
    family.students.push(row);
    families.set(row.familyCode, family);
  }
  return Array.from(families.values());
}

/** What is still unapplied: amount, minus allocations, minus refunds. */
async function allocatedOf(executor: SqlExecutor, advanceId: number) {
  const [rows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS allocated FROM fee_advance_allocations WHERE advance_id = ?`,
    [advanceId],
  );
  return round2(Number((rows as { allocated: number }[])[0]?.allocated) || 0);
}

async function loadAdvances() {
  const [rows] = await db.query(
    `SELECT ad.id, ad.advance_no AS advanceNo, ad.family_code AS familyCode, ad.admission_no AS admissionNo,
            COALESCE(ad.student_name, s.full_name, '') AS studentName, ad.campus, ad.session_name AS sessionName,
            ad.amount, ad.refunded_amount AS refunded, ad.method,
            COALESCE(ad.bank_account, '') AS bankAccount, COALESCE(ad.reference, '') AS reference,
            COALESCE(ad.purpose, '') AS purpose, COALESCE(ad.notes, '') AS notes, ad.status,
            COALESCE(ad.received_by, '') AS receivedBy,
            COALESCE(DATE_FORMAT(ad.received_at, '%Y-%m-%d'), '') AS receivedAt,
            COALESCE(DATE_FORMAT(ad.posted_at, '%Y-%m-%d %H:%i'), '') AS postedAt,
            COALESCE(ad.posted_by, '') AS postedBy,
            COALESCE((
              SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = ad.id
            ), 0) AS allocated,
            COALESCE(ad.refund_status, '') AS refundStatus,
            COALESCE(ad.refund_amount, 0) AS refundAmount,
            COALESCE(ad.refund_method, '') AS refundMethod,
            COALESCE(ad.refund_channel, '') AS refundChannel,
            COALESCE(ad.refund_reason, '') AS refundReason,
            COALESCE(ad.refund_requested_by, '') AS refundRequestedBy,
            COALESCE(DATE_FORMAT(ad.refund_requested_at, '%Y-%m-%d %H:%i'), '') AS refundRequestedAt,
            COALESCE(DATE_FORMAT(ad.refund_decided_at, '%Y-%m-%d %H:%i'), '') AS refundDecidedAt,
            COALESCE(ad.refund_decided_by, '') AS refundDecidedBy
       FROM fee_advances ad
       LEFT JOIN students s ON s.admission_no = ad.admission_no
      ORDER BY (ad.status = 'Pending Verification') DESC, (ad.refund_status = 'Requested') DESC, ad.id DESC`,
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const amount = round2(Number(row.amount));
    const allocated = round2(Number(row.allocated));
    const refunded = round2(Number(row.refunded));
    return {
      ...row,
      amount,
      allocated,
      refunded,
      unapplied: round2(Math.max(0, amount - allocated - refunded)),
      refundAmount: Number(row.refundAmount),
    };
  });
}

async function loadApplications() {
  const [rows] = await db.query(
    `SELECT a.id, a.advance_id AS advanceId, a.invoice_id AS invoiceId, i.invoice_no AS invoiceNo,
            i.admission_no AS admissionNo, a.amount,
            DATE_FORMAT(a.allocated_at, '%Y-%m-%d %H:%i') AS appliedAt, COALESCE(a.allocated_by, '') AS appliedBy,
            ad.advance_no AS advanceNo, ad.family_code AS familyCode
       FROM fee_advance_allocations a
       JOIN fee_advances ad ON ad.id = a.advance_id
       JOIN fee_invoices i ON i.id = a.invoice_id
      ORDER BY a.id DESC`,
  );
  return (rows as Record<string, unknown>[]).map((row) => ({ ...row, amount: Number(row.amount) }));
}

async function loadAdvanceLedger() {
  const [rows] = await db.query(
    `SELECT l.id, l.txn_type AS txnType, l.txn_ref AS txnRef, l.account_code AS accountCode, l.debit, l.credit,
            l.invoice_id AS invoiceId, l.admission_no AS admissionNo, l.description,
            DATE_FORMAT(l.created_at, '%Y-%m-%d %H:%i') AS createdAt, l.created_by AS createdBy
       FROM fee_ledger_entries l
      WHERE l.txn_type IN ('Advance Received', 'Advance Applied', 'Advance Refund')
      ORDER BY l.id DESC
      LIMIT 40`,
  );
  return (rows as Record<string, unknown>[]).map((row) => ({
    ...row,
    debit: Number(row.debit),
    credit: Number(row.credit),
  }));
}

/**
 * The invoices the advance may settle: the open bills of the child the
 * advance stands on, with a balance left.
 */
async function loadEligibleInvoices(admissionNo: string): Promise<EligibleInvoice[]> {
  const [rows] = await db.query(
    `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo,
            i.student_name AS studentName, i.class_name AS className, i.session_name AS sessionName,
            DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate,
            DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
            i.total, i.paid_amount AS paid, i.status
       FROM fee_invoices i
      WHERE i.admission_no = ? AND i.status IN ('Issued', 'Partially Paid', 'Overdue')
        AND i.total - i.paid_amount > 0.005
      ORDER BY i.due_date, i.id`,
    [admissionNo],
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const total = round2(Number(row.total));
    const paid = round2(Number(row.paid));
    return {
      id: Number(row.id),
      invoiceNo: String(row.invoiceNo),
      admissionNo: String(row.admissionNo),
      studentName: String(row.studentName),
      className: String(row.className),
      sessionName: String(row.sessionName),
      issueDate: String(row.issueDate),
      dueDate: String(row.dueDate),
      total,
      paid,
      outstanding: round2(total - paid),
      status: String(row.status),
    };
  });
}

/**
 * The allocation, before anything is written: the credit walks the
 * selected invoices in their order until it runs out; the leftover
 * stays unapplied.
 */
function buildAllocation(unapplied: number, invoices: { id: number; invoiceNo: string; outstanding: number }[]) {
  let remaining = round2(unapplied);
  const lines = invoices.map((invoice) => {
    const allocated = round2(Math.min(Math.max(remaining, 0), invoice.outstanding));
    remaining = round2(remaining - allocated);
    return { invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, outstanding: invoice.outstanding, allocated };
  });
  const used = lines.filter((line) => line.allocated > 0.005);
  const total = round2(used.reduce((sum, line) => sum + line.allocated, 0));
  return { lines: used, total, leftover: round2(unapplied - total) };
}

/** The invoice status, recalculated from the payments actually posted for it. */
async function refreshInvoice(executor: SqlExecutor, invoiceId: number) {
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

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [families, advances, applications, ledger] = await Promise.all([
    loadFamilies(),
    loadAdvances(),
    loadApplications(),
    loadAdvanceLedger(),
  ]);
  return NextResponse.json({ families, advances, applications, ledger });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 30);

    /* ---------------- enter the advance receipt ---------------- */
    if (kind === "receipt") {
      const admissionNo = text(body.admissionNo, 32);
      const amount = round2(Number(body.amount) || 0);
      const receivedAt = text(body.receivedAt, 10) || todayIso();
      const method = text(body.method, 30);
      const bankAccount = text(body.bankAccount, 80);
      const reference = text(body.reference, 80);
      const purpose = text(body.purpose, 255);
      const notes = text(body.notes, 255);

      if (!admissionNo) return NextResponse.json({ error: "Choose the family and the student the money is taken for." }, { status: 400 });
      if (amount <= 0) return NextResponse.json({ error: "The amount must be a positive number." }, { status: 400 });
      if (!RECEIPT_METHODS.includes(method)) {
        return NextResponse.json({ error: `The method must be one of: ${RECEIPT_METHODS.join(", ")}.` }, { status: 400 });
      }
      if (method !== "Cash" && !bankAccount) {
        return NextResponse.json({ error: `Name the account the ${method.toLowerCase()} went into.` }, { status: 400 });
      }

      const [studentRows] = await db.query(
        `SELECT s.admission_no, s.full_name, s.family_code, s.campus
           FROM students s WHERE s.admission_no = ? AND s.status = 'Active'`,
        [admissionNo],
      );
      const student = (studentRows as { admission_no: string; full_name: string; family_code: string; campus: string }[])[0];
      if (!student) return NextResponse.json({ error: "That student is not an active member of the chosen family." }, { status: 404 });

      const [inserted] = await db.query(
        `INSERT INTO fee_advances
           (advance_no, admission_no, family_code, student_name, campus, session_name, amount,
            method, bank_account, reference, purpose, notes, status, received_by, received_at)
         VALUES ('PENDING', ?, ?, ?, ?, '2026 - 2027', ?, ?, ?, ?, ?, ?, 'Pending Verification', ?, ?)`,
        [
          admissionNo,
          student.family_code,
          student.full_name,
          student.campus || "Main Campus",
          amount,
          method,
          method === "Cash" ? null : bankAccount,
          reference || null,
          purpose || null,
          notes || null,
          actor,
          receivedAt,
        ],
      );
      const advanceId = Number((inserted as { insertId: number }).insertId);
      const advanceNo = buildReceiptNo("ADV", advanceId, receivedAt);
      await db.query(`UPDATE fee_advances SET advance_no = ? WHERE id = ?`, [advanceNo, advanceId]);

      return NextResponse.json({
        id: advanceId,
        advanceNo,
        message: `Advance ${advanceNo} of ${amount.toFixed(2)} held as Pending Verification. Verify the actual receipt to post it.`,
      });
    }

    /* ---------------- which invoices the advance may settle ---------------- */
    if (kind === "eligible-invoices") {
      const advanceId = Number(body.advanceId);
      const [rows] = await db.query(`SELECT admission_no, status FROM fee_advances WHERE id = ?`, [advanceId]);
      const advance = (rows as { admission_no: string; status: string }[])[0];
      if (!advance) return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
      if (advance.status !== "Active") {
        return NextResponse.json({ error: "Only a verified, posted advance carries credit to apply." }, { status: 400 });
      }
      const invoices = await loadEligibleInvoices(advance.admission_no);
      return NextResponse.json({ invoices });
    }

    /* ---------------- the allocation preview, read-only ---------------- */
    if (kind === "apply-preview") {
      const advanceId = Number(body.advanceId);
      const invoiceIds = (Array.isArray(body.invoiceIds) ? (body.invoiceIds as unknown[]) : []).map(Number).filter(Boolean);
      if (!invoiceIds.length) {
        return NextResponse.json({ error: "Select the invoices the credit should settle." }, { status: 400 });
      }
      const [adRows] = await db.query(
        `SELECT admission_no, amount, refunded_amount, status FROM fee_advances WHERE id = ?`,
        [advanceId],
      );
      const advance = (adRows as { admission_no: string; amount: string; refunded_amount: string; status: string }[])[0];
      if (!advance) return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
      if (advance.status !== "Active") {
        return NextResponse.json({ error: "Verify the actual receipt before applying its credit." }, { status: 400 });
      }
      const allocatedSum = await allocatedOf(db, advanceId);
      const refunded = round2(Number(advance.refunded_amount) || 0);
      const unapplied = round2(Math.max(0, round2(Number(advance.amount)) - allocatedSum - refunded));
      const eligible = await loadEligibleInvoices(advance.admission_no);
      const wanted = eligible
        .filter((invoice) => invoiceIds.includes(invoice.id))
        .sort((a, b) => invoiceIds.indexOf(a.id) - invoiceIds.indexOf(b.id));
      const allocatable = wanted.map((invoice) => ({ id: invoice.id, invoiceNo: invoice.invoiceNo, outstanding: invoice.outstanding }));
      const allocation = buildAllocation(unapplied, allocatable);
      return NextResponse.json({ allocation, note: "A preview only - nothing moves until you press Apply." });
    }

    /* ---------------- apply: the credit moves, the cash does not ---------------- */
    if (kind === "apply") {
      const advanceId = Number(body.advanceId);
      const invoiceIds = (Array.isArray(body.invoiceIds) ? (body.invoiceIds as unknown[]) : []).map(Number).filter(Boolean);
      if (!invoiceIds.length) {
        return NextResponse.json({ error: "Select the invoices the credit should settle." }, { status: 400 });
      }
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [lockedRows] = await connection.query(
          `SELECT id, advance_no, admission_no, amount, refunded_amount, status
             FROM fee_advances WHERE id = ? FOR UPDATE`,
          [advanceId],
        );
        const advance = (lockedRows as {
          id: number;
          advance_no: string;
          admission_no: string;
          amount: string;
          refunded_amount: string;
          status: string;
        }[])[0];
        if (!advance) {
          await connection.rollback();
          return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
        }
        if (advance.status !== "Active") {
          await connection.rollback();
          return NextResponse.json({ error: "Verify the actual receipt before applying its credit." }, { status: 400 });
        }
        const allocatedSum = await allocatedOf(connection, advance.id);
        const refunded = round2(Number(advance.refunded_amount) || 0);
        const remaining = round2(Math.max(0, round2(Number(advance.amount)) - allocatedSum - refunded));
        if (remaining <= 0.005) {
          await connection.rollback();
          return NextResponse.json({ error: "This advance carries no unapplied credit - it is fully spent." }, { status: 409 });
        }

        // an advance never settles the same invoice twice
        const [appliedRows] = await connection.query(
          `SELECT invoice_id FROM fee_advance_allocations WHERE advance_id = ? AND invoice_id IN (${invoiceIds.map(() => "?").join(",")})`,
          [advanceId, ...invoiceIds],
        );
        const already = new Set((appliedRows as { invoice_id: number }[]).map((row) => Number(row.invoice_id)));

        const placeholders = invoiceIds.map(() => "?").join(",");
        const [openRows] = await connection.query(
          `SELECT id, invoice_no, admission_no, total - paid_amount AS outstanding
             FROM fee_invoices
            WHERE id IN (${placeholders}) AND admission_no = ?
              AND status IN ('Issued', 'Partially Paid', 'Overdue')
              AND total - paid_amount > 0.005
            ORDER BY due_date, id`,
          [...invoiceIds, advance.admission_no],
        );
        const open = (openRows as { id: number; invoice_no: string; admission_no: string; outstanding: string }[]).map((row) => ({
          id: Number(row.id),
          invoiceNo: row.invoice_no,
          admissionNo: row.admission_no,
          outstanding: round2(Number(row.outstanding)),
        }));
        const order = new Map(invoiceIds.map((id, index) => [id, index]));
        open.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));

        let pool = remaining;
        const fresh = open.filter((invoice) => !already.has(invoice.id));
        const applied: { invoiceId: number; invoiceNo: string; amount: number }[] = [];
        for (const invoice of fresh) {
          if (pool <= 0.005) break;
          const amount = round2(Math.min(pool, invoice.outstanding));
          pool = round2(pool - amount);
          if (amount <= 0.005) continue;
          applied.push({ invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, amount });
        }
        if (!applied.length) {
          await connection.rollback();
          return NextResponse.json(
            { error: "Those invoices are outside this advance's child, no longer open, or already settled by this advance." },
            { status: 409 },
          );
        }
        const totalApplied = round2(applied.reduce((sum, row) => sum + row.amount, 0));

        for (const row of applied) {
          await connection.query(
            `INSERT INTO fee_advance_allocations (advance_id, invoice_id, amount, allocated_by, allocated_at)
             VALUES (?, ?, ?, ?, NOW())`,
            [advanceId, row.invoiceId, row.amount, actor],
          );
          // No new cash receipt: the cash was received when the advance
          // posted. This payment row is only the settlement marker, so the
          // invoice stays derived from the payments ledger everywhere else.
          await connection.query(
            `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, status, posted_at, posted_by)
             VALUES (?, ?, 'Advance', ?, ?, 'Posted', NOW(), ?)`,
            [row.invoiceId, row.amount, advance.advance_no || `ADV-${advanceId}`, actor, actor],
          );
          await refreshInvoice(connection, row.invoiceId);
          await writeLedger(
            connection,
            advanceAppliedEntries(row.amount),
            "Advance Applied",
            advance.advance_no || `ADV-${advanceId}`,
            {
              invoiceId: row.invoiceId,
              admissionNo: advance.admission_no,
              description: `Advance ${advance.advance_no || `ADV-${advanceId}`} applied to ${row.invoiceNo}`,
              actor,
            },
          );
        }

        await connection.commit();

        return NextResponse.json({
          applied,
          totalApplied,
          message: `Advance ${advance.advance_no || `ADV-${advanceId}`}: ${totalApplied.toFixed(2)} applied across ${applied.length} invoice(s) - no new cash receipt was made.`,
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    /* ---------------- refund request: waits for approval ---------------- */
    if (kind === "refund-request") {
      const advanceId = Number(body.advanceId);
      const reason = text(body.reason, 255);
      const refundMethod = text(body.refundMethod, 30) || "Bank Transfer";
      const refundChannel = text(body.refundChannel, 80);
      if (!reason) return NextResponse.json({ error: "Say why the unused advance is being refunded." }, { status: 400 });
      if (!REFUND_METHODS.includes(refundMethod)) {
        return NextResponse.json({ error: `The refund must go by one of: ${REFUND_METHODS.join(", ")}.` }, { status: 400 });
      }
      if (refundMethod !== "Cash" && !refundChannel) {
        return NextResponse.json({ error: "Name the account or cheque the refund goes out by." }, { status: 400 });
      }
      const amount = body.amount === undefined || body.amount === null ? null : round2(Number(body.amount) || 0);
      const [rows] = await db.query(
        `SELECT advance_no, amount, refunded_amount, status, refund_status, COALESCE((
            SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = fee_advances.id
          ), 0) AS allocated
           FROM fee_advances WHERE id = ?`,
        [advanceId],
      );
      const advance = (rows as { advance_no: string; amount: string; refunded_amount: string; status: string; refund_status: string; allocated: string }[])[0];
      if (!advance) return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
      if (advance.status !== "Active") {
        return NextResponse.json({ error: "Only a posted advance can be refunded." }, { status: 400 });
      }
      if (advance.refund_status === "Requested") {
        return NextResponse.json({ error: "A refund is already waiting for approval on this advance." }, { status: 409 });
      }
      const unapplied = round2(Math.max(0, round2(Number(advance.amount)) - round2(Number(advance.allocated)) - round2(Number(advance.refunded_amount))));
      const refundAmount = amount ?? unapplied;
      if (refundAmount <= 0.005) {
        return NextResponse.json({ error: "The refund amount must be positive." }, { status: 400 });
      }
      if (refundAmount > unapplied + 0.005) {
        return NextResponse.json(
          { error: `The unapplied credit is ${unapplied.toFixed(2)} - a refund of ${refundAmount.toFixed(2)} would pay it twice.` },
          { status: 409 },
        );
      }
      await db.query(
        `UPDATE fee_advances
            SET refund_status = 'Requested', refund_amount = ?, refund_method = ?, refund_channel = ?,
                refund_reason = ?, refund_requested_by = ?, refund_requested_at = NOW()
          WHERE id = ?`,
        [refundAmount, refundMethod, refundMethod === "Cash" ? null : refundChannel, reason, actor, advanceId],
      );
      return NextResponse.json({
        message: `Refund of ${refundAmount.toFixed(2)} from ${advance.advance_no} requested. It pays out only on approval.`,
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (error) {
    console.error("Advance fee failed:", error);
    return NextResponse.json({ error: "The request could not be saved." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 30);
    const id = Number(body.id);
    if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });

    /* ---------------- verify the actual receipt, then it posts ---------------- */
    if (kind === "verify") {
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [lockedRows] = await connection.query(
          `SELECT id, advance_no, admission_no, amount, status, method,
                  COALESCE(DATE_FORMAT(received_at, '%Y-%m-%d'), '') AS receivedDate
             FROM fee_advances WHERE id = ? FOR UPDATE`,
          [id],
        );
        const advance = (lockedRows as {
          id: number;
          advance_no: string;
          admission_no: string;
          amount: string;
          status: string;
          method: string;
          receivedDate: string;
        }[])[0];
        if (!advance) {
          await connection.rollback();
          return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
        }
        if (advance.status !== "Pending Verification") {
          await connection.rollback();
          return NextResponse.json({ error: "Only a receipt waiting for verification can be posted." }, { status: 409 });
        }
        const amount = round2(Number(advance.amount));
        const advanceNo = advance.advance_no && advance.advance_no !== "PENDING" && advance.advance_no.startsWith("ADV-")
          ? advance.advance_no
          : buildReceiptNo("ADV", advance.id, advance.receivedDate || todayIso());
        await connection.query(`UPDATE fee_advances SET advance_no = ? WHERE id = ?`, [advanceNo, advance.id]);
        const posted = await writeLedger(
          connection,
          advanceEntry(amount, advance.method),
          "Advance Received",
          advanceNo,
          { admissionNo: advance.admission_no, description: `Advance ${advanceNo} received`, actor },
        );
        if (!posted) {
          await connection.rollback();
          return NextResponse.json({ error: "The ledger entries would not balance - the receipt was not posted." }, { status: 400 });
        }
        await connection.query(
          `UPDATE fee_advances SET status = 'Active', posted_at = NOW(), posted_by = ? WHERE id = ?`,
          [actor, advance.id],
        );
        await connection.commit();
        return NextResponse.json({
          message: `Advance ${advanceNo} posted: ${advance.method === "Cash" ? "cash" : "bank"} in, the credit sits unapplied.`,
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    /* ---------------- refund approval: the outflow, once ---------------- */
    if (kind === "refund-approve") {
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query(
          `SELECT id, advance_no, admission_no, amount, refunded_amount, status,
                  refund_status, refund_amount, refund_method
             FROM fee_advances WHERE id = ? FOR UPDATE`,
          [id],
        );
        const advance = (rows as {
          id: number;
          advance_no: string;
          admission_no: string;
          amount: string;
          refunded_amount: string;
          status: string;
          refund_status: string;
          refund_amount: string;
          refund_method: string;
        }[])[0];
        if (!advance) {
          await connection.rollback();
          return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
        }
        if (advance.refund_status !== "Requested") {
          await connection.rollback();
          return NextResponse.json({ error: "There is no refund request waiting on this advance." }, { status: 409 });
        }
        const allocatedSum = await allocatedOf(connection, advance.id);
        const refunded = round2(Number(advance.refunded_amount) || 0);
        const unapplied = round2(Math.max(0, round2(Number(advance.amount)) - allocatedSum - refunded));
        const refundAmount = round2(Number(advance.refund_amount) || 0);
        if (refundAmount > unapplied + 0.005) {
          await connection.rollback();
          return NextResponse.json(
            { error: `The unapplied credit fell to ${unapplied.toFixed(2)} since the request - reject it and request again for what remains.` },
            { status: 409 },
          );
        }
        const posted = await writeLedger(
          connection,
          advanceRefundEntries(refundAmount, advance.refund_method),
          "Advance Refund",
          advance.advance_no || `ADV-${advance.id}`,
          { admissionNo: advance.admission_no, description: `Unused advance ${advance.advance_no || `ADV-${advance.id}`} refunded`, actor },
        );
        if (!posted) {
          await connection.rollback();
          return NextResponse.json({ error: "The ledger entries would not balance - the refund was not paid." }, { status: 400 });
        }
        const leftAfter = round2(unapplied - refundAmount);
        await connection.query(
          `UPDATE fee_advances
              SET refunded_amount = refunded_amount + ?, status = ?,
                  refund_status = 'Approved', refund_decided_by = ?, refund_decided_at = NOW()
            WHERE id = ?`,
          [refundAmount, leftAfter <= 0.005 ? "Refunded" : "Active", actor, advance.id],
        );
        await connection.commit();
        return NextResponse.json({
          message: `Refund of ${refundAmount.toFixed(2)} approved for ${advance.advance_no}: ${advance.refund_method === "Cash" ? "cash" : "bank"} outflow posted.`,
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    if (kind === "refund-reject") {
      const [rows] = await db.query("SELECT advance_no, refund_status FROM fee_advances WHERE id = ?", [id]);
      const advance = (rows as { advance_no: string; refund_status: string }[])[0];
      if (!advance) return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
      if (advance.refund_status !== "Requested") {
        return NextResponse.json({ error: "There is no refund request waiting on this advance." }, { status: 409 });
      }
      await db.query(
        `UPDATE fee_advances SET refund_status = 'Rejected', refund_decided_by = ?, refund_decided_at = NOW() WHERE id = ?`,
        [actor, id],
      );
      return NextResponse.json({ message: `Refund request on ${advance.advance_no} rejected. The credit stays with the student.` });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (error) {
    console.error("Advance fee update failed:", error);
    return NextResponse.json({ error: "The request could not be saved." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!id) return NextResponse.json({ error: "Nothing selected." }, { status: 400 });
    const [rows] = await db.query("SELECT advance_no, status FROM fee_advances WHERE id = ?", [id]);
    const advance = (rows as { advance_no: string; status: string }[])[0];
    if (!advance) return NextResponse.json({ error: "That advance no longer exists." }, { status: 404 });
    if (advance.status !== "Pending Verification") {
      return NextResponse.json(
        { error: "A posted advance is part of the books - refund it through approval instead." },
        { status: 409 },
      );
    }
    await db.query("DELETE FROM fee_advances WHERE id = ?", [id]);
    return NextResponse.json({ message: `Receipt ${advance.advance_no} discarded - it was never posted.` });
  } catch (error) {
    console.error("Advance fee delete failed:", error);
    return NextResponse.json({ error: "The advance could not be deleted." }, { status: 500 });
  }
}
