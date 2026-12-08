import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text, round2, isBalanced, advanceAppliedEntries, type LedgerEntry } from "@/lib/fee-rules";
import { buildReceiptNo } from "@/lib/fee-payments";

/**
 * Accounts Settlement (PRD: accounting > accounts settlement).
 *
 *   "Student/family/staff ya cashier account*, cutoff*, reason* choose >
 *    ledger reconcile > unmatched items, advance, refundable deposit aur
 *    balance inspect > proposed allocation/credit/write-off/refund/cash
 *    handover lines prepare > approver authorize > post linked entries >
 *    settlement statement. Balanced offset account required; write-off
 *    ko cash payment na dikhayein. Closed-period changes next open
 *    period mein linked adjustment se hon."
 *
 * The flow, exactly as the screen stages it:
 *
 *   1. RECONCILE: pick the account (Student / Family / Staff / Cashier),
 *      a cutoff date and a reason; the ledger answers with open items,
 *      the unspent advance, the refundable deposit and the balance -
 *      including where the documents and the ledger disagree.
 *   2. PROPOSE: allocation / credit / write-off / refund / cash-handover
 *      lines are prepared as a Draft. Every line is validated against
 *      the live books BEFORE an approver ever sees it.
 *   3. AUTHORIZE (admin): one transaction posts every line's LINKED
 *      entries under one settlement reference, each set balanced - the
 *      REQUIRED offset account carries the cash side. An allocation and
 *      a write-off never touch the cash accounts: an allocation rides
 *      the advance that was already received, and a write-off debits
 *      'Write-Off Expense', so no statement can dress it as a payment.
 *   4. STATEMENT: the header, its lines and every posted entry remain
 *      one auditable document - reversed never, amended only in period.
 *
 * Closed periods: a cutoff that falls in a closed month still posts here,
 * in the open period, with every entry described as a linked settlement
 * adjustment back to that cutoff.
 */

const DECIDER_ROLES = ["admin"];

const OFFSET_ACCOUNTS = ["Main Bank Account", "Cash Counter", "Suspense Adjustment", "Scholarship Fund"];

const ALL_SETTLEMENT_TYPES = ["Allocation", "Credit", "Write-Off", "Refund", "Cash Handover"];

/* ------------------------------ helpers -------------------------------- */

/* ================================ GET ===================================== */

const SETTLEMENT_SELECT = `
  SELECT s.id, s.settlement_no AS settlementNo, s.account_type AS accountType, s.account_ref AS accountRef,
         s.account_name AS accountName, s.campus, DATE_FORMAT(s.cutoff_date, '%Y-%m-%d') AS cutoff,
         s.offset_account AS offsetAccount, s.reason, s.status, s.total_amount AS totalAmount,
         COALESCE(s.notes, '') AS notes, COALESCE(s.requested_by, '') AS requestedBy,
         COALESCE(DATE_FORMAT(s.submitted_at, '%Y-%m-%d %H:%i'), '') AS submittedAt,
         COALESCE(s.authorized_by, '') AS authorizedBy,
         COALESCE(DATE_FORMAT(s.authorized_at, '%Y-%m-%d %H:%i'), '') AS authorizedAt,
         COALESCE(s.decision_reason, '') AS decisionReason,
         COALESCE(DATE_FORMAT(s.created_at, '%Y-%m-%d %H:%i'), '') AS createdAt
    FROM fee_settlements s`;

async function linesOf(settlementId: number) {
  const [rows] = await db.query(
    `SELECT id, line_no AS lineNo, line_type AS lineType, target_invoice_id AS targetInvoiceId,
            COALESCE(target_invoice_no, '') AS targetInvoiceNo, target_advance_id AS targetAdvanceId,
            COALESCE(target_advance_no, '') AS targetAdvanceNo, COALESCE(target_ref, '') AS targetRef,
            amount, COALESCE(DATE_FORMAT(posted_at, '%Y-%m-%d %H:%i'), '') AS postedAt,
            COALESCE(posted_result, '') AS postedResult
       FROM fee_settlement_lines WHERE settlement_id = ? ORDER BY line_no`,
    [settlementId],
  );
  return rows as Record<string, unknown>[];
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const action = (url.searchParams.get("action") || "").trim();

  /* ---------------- reconcile: the ledger inspects an account ------------- */
  if (action === "reconcile") {
    const accountType = (url.searchParams.get("accountType") || "").trim();
    const accountRef = (url.searchParams.get("accountRef") || "").trim();
    const cutoff = (url.searchParams.get("cutoff") || "").trim();
    if (!["Student", "Family", "Staff", "Cashier"].includes(accountType)) {
      return NextResponse.json({ error: "The account must be a Student, Family, Staff or Cashier account." }, { status: 400 });
    }
    if (!accountRef) return NextResponse.json({ error: "Choose the account to reconcile." }, { status: 400 });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) return NextResponse.json({ error: "A cutoff date (YYYY-MM-DD) is required." }, { status: 400 });

    /* a cutoff that falls in a month already past is a closed period -
       entries still post HERE, described as linked adjustments for that cutoff */
    const today = new Date().toISOString().slice(0, 10);
    const closedPeriod = cutoff.slice(0, 7) < today.slice(0, 7);

    if (accountType === "Cashier") {
      const [collectedRows, handoverRows, ledgerRows] = await Promise.all([
        db.query(
          `SELECT COALESCE(SUM(p.amount), 0) AS collected FROM fee_direct_payments p
            WHERE p.method = 'Cash' AND p.status = 'Posted' AND DATE(p.received_at) <= ?`,
          [cutoff],
        ),
        db.query(
          `SELECT COALESCE(SUM(l.amount), 0) AS handed FROM fee_settlement_lines l
             JOIN fee_settlements s ON s.id = l.settlement_id
            WHERE s.account_type = 'Cashier' AND s.status = 'Posted' AND l.line_type = 'Cash Handover'
              AND s.cutoff_date <= ?`,
          [cutoff],
        ),
        db.query(
          `SELECT COALESCE(SUM(e.debit), 0) AS d, COALESCE(SUM(e.credit), 0) AS c
             FROM fee_ledger_entries e WHERE e.account_code = 'Cash' AND DATE(e.created_at) <= ?`,
          [cutoff],
        ),
      ]);
      const collected = round2(Number((collectedRows as unknown as { collected: string }[])[0].collected));
      const handed = round2(Number((handoverRows as unknown as { handed: string }[])[0].handed));
      const ledgerNet = round2(
        Number((ledgerRows as unknown as { d: string; c: string }[])[0].d) -
          Number((ledgerRows as unknown as { d: string; c: string }[])[0].c),
      );
      return NextResponse.json({
        accountKey: `Cashier · ${accountRef}`,
        cutoff, closedPeriod,
        balance: round2(collected - handed),
        items: [],
        advance: { unspent: 0, refundable: 0, rows: [] },
        ledger: { position: ledgerNet, difference: round2(collected - handed - ledgerNet) },
        note:
          ledgerNet === round2(collected - handed)
            ? "Cash collections on record and the ledger agree."
            : `The cash ledger (PKR ${ledgerNet.toFixed(2)}) differs from collections minus handovers (PKR ${(collected - handed).toFixed(2)}) - the unmatched difference is PKR ${round2(collected - handed - ledgerNet).toFixed(2)}.`,
      });
    }

    /* Student / Family / Staff resolve to children (student accounts) */
    let children: { admissionNo: string; fullName: string; grade: string; campus: string }[] = [];
    let displayName = accountRef;
    if (accountType === "Staff") {
      const [staffRows] = await db.query("SELECT name, email FROM users WHERE email = ? LIMIT 1", [accountRef]);
      const staff = (staffRows as { name: string; email: string }[])[0];
      displayName = staff ? `${staff.name} (${accountRef})` : `${accountRef} (unverified staff email)`;
    } else {
      const where = accountType === "Family" ? "family_code = ?" : "admission_no = ?";
      const [studentRows] = await db.query(
        `SELECT admission_no AS admissionNo, full_name AS fullName, grade, campus FROM students WHERE ${where} AND status = 'Active'`,
        [accountRef],
      );
      children = (studentRows as { admissionNo: string; fullName: string; grade: string; campus: string }[]).map((row) => ({
        admissionNo: row.admissionNo,
        fullName: row.fullName,
        grade: row.grade,
        campus: row.campus || "Main Campus",
      }));
      if (accountType === "Student" && !children.length) {
        return NextResponse.json({ error: `No active student carries "${accountRef}".` }, { status: 404 });
      }
      if (accountType === "Family" && !children.length) {
        return NextResponse.json({ error: `No active students found under family "${accountRef}".` }, { status: 404 });
      }
      if (accountType === "Student") displayName = `${children[0].fullName} · ${children[0].grade} · ${accountRef}`;
      if (accountType === "Family") displayName = `Family ${accountRef} · ${children.length} student(s)`;
    }

    const refs = accountType === "Student" ? [accountRef] : accountType === "Family" ? children.map((c) => c.admissionNo) : ["—"];
    const placeholders = refs.map(() => "?").join(",");

    const q = (sql: string, params: unknown[]) => db.query(sql, params).then(([r]) => r as unknown[]);
    const [invoiceRows, advanceRows, ledgerRows] = await Promise.all([
      refs.length
        ? q(
            `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
                    i.total, i.paid_amount AS paid, i.status,
                    COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                               WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits
               FROM fee_invoices i
              WHERE i.admission_no IN (${placeholders}) AND DATE(i.issue_date) <= ?
              ORDER BY i.issue_date, i.id`,
            [...refs, cutoff],
          )
        : Promise.resolve([] as unknown[]),
      refs.length
        ? q(
            `SELECT ad.id, ad.advance_no, ad.admission_no, COALESCE(ad.student_name, '') AS studentName, ad.amount,
                    COALESCE(ad.refunded_amount, 0) AS refunded, ad.status,
                    COALESCE((SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = ad.id), 0) AS allocated
               FROM fee_advances ad
              WHERE ad.admission_no IN (${placeholders}) AND ad.status = 'Active'
              ORDER BY ad.id`,
            refs,
          )
        : Promise.resolve([] as unknown[]),
      refs.length
        ? q(
            `SELECT COALESCE(SUM(CASE WHEN account_code = 'Fee Receivable' THEN debit - credit END), 0) AS receivable,
                    COALESCE(SUM(CASE WHEN account_code = 'Advance Liability' THEN credit - debit END), 0) AS advanceHeld
               FROM fee_ledger_entries WHERE admission_no IN (${placeholders})`,
            refs,
          )
        : Promise.resolve([] as unknown[]),
    ]) as unknown as [unknown[], unknown[], unknown[]];

    /* open items: unsettled positions the settlement can touch */
    const allInvoices = (invoiceRows as { id: number; invoiceNo: string; admissionNo: string; studentName: string; total: string; paid: string; status: string; credits: string }[]).map((row) => ({
      invoiceId: row.id,
      invoiceNo: row.invoiceNo,
      admissionNo: row.admissionNo,
      studentName: row.studentName,
      total: round2(Number(row.total)),
      paid: round2(Number(row.paid)),
      credits: round2(Number(row.credits)),
      outstanding: round2(Math.max(0, round2(Number(row.total) - Number(row.paid) - Number(row.credits)))),
      status: row.status,
    }));
    const openItems = allInvoices.filter((row) => ["Issued", "Partially Paid", "Overdue"].includes(row.status) && row.outstanding > 0.005);
    const settled = allInvoices.filter((row) => row.outstanding <= 0.005 && row.status === "Paid");

    const advanceRowsList = (advanceRows as { id: number; advance_no: string; admission_no: string; studentName: string; amount: string; refunded: string; status: string; allocated: string }[]).map((row) => ({
      advanceId: row.id,
      advanceNo: row.advance_no || `ADV-${row.id}`,
      studentName: row.studentName || row.admission_no,
      raw: round2(Number(row.amount)),
      unspent: round2(Math.max(0, round2(Number(row.amount)) - round2(Number(row.allocated)) - round2(Number(row.refunded)))),
    }));
    const unspentTotal = round2(advanceRowsList.reduce((sum, row) => sum + row.unspent, 0));

    const ledgerRow = (ledgerRows as { receivable: string; advanceHeld: string }[])[0];
    const receivableLedger = round2(Number(ledgerRow?.receivable) || 0);
    const advanceHeld = round2(Number(ledgerRow?.advanceHeld) || 0);

    return NextResponse.json({
      accountType,
      accountRef,
      accountKey: displayName,
      cutoff,
      closedPeriod,
      balance: round2(openItems.reduce((sum, row) => sum + row.outstanding, 0)),
      items: openItems.map((row) => ({
        invoiceId: row.invoiceId,
        invoiceNo: row.invoiceNo,
        studentName: row.studentName,
        total: row.total,
        paid: row.paid,
        credits: row.credits,
        outstanding: row.outstanding,
      })),
      settledCount: settled.length,
      unmatched: allInvoices.filter((row) => row.outstanding > 0.005 && !["Issued", "Partially Paid", "Overdue"].includes(row.status)),
      advance: { unspent: unspentTotal, refundable: unspentTotal, rows: advanceRowsList },
      ledger: {
        position: receivableLedger,
        advanceHeld,
        difference: accountType === "Staff" ? 0 : round2(receivableLedger - allInvoices.reduce((sum, row) => sum + row.total - row.paid - row.credits, 0)),
      },
    });
  }

  /* ---------------- the settlement register ---------------- */
  const nowMonth = new Date().toISOString().slice(0, 7);
  const [settlements, counterRows] = await Promise.all([
    db.query(`${SETTLEMENT_SELECT} ORDER BY s.id DESC LIMIT 50`).then(([r]) => r as Record<string, unknown>[]),
    db.query(
      `SELECT
         (SELECT COUNT(*) FROM fee_settlements) AS total,
         (SELECT COUNT(*) FROM fee_settlements WHERE status = 'Pending Approval') AS pending,
         (SELECT COUNT(*) FROM fee_settlements WHERE status = 'Posted') AS posted,
         (SELECT COALESCE(SUM(total_amount), 0) FROM fee_settlements WHERE status = 'Posted') AS postedAmount`,
    ).then(([r]) => (r as unknown as Record<string, string | number>[])[0]),
  ]);

  const rows = [];
  let closedPeriodPosted = 0;
  for (const settlement of settlements) {
    const lines = await linesOf(Number(settlement.id));
    const [entries] = await db.query(
      `SELECT txn_type AS txnType, account_code AS accountCode, debit, credit, invoice_id AS invoiceId,
              admission_no AS admissionNo, description
         FROM fee_ledger_entries WHERE txn_ref = ? ORDER BY id`,
      [settlement.settlementNo],
    );
    /* a cutoff in a month already past was posted as a linked adjustment
       into the open period - the statement carries the stamp */
    const settlementCutoff = String(settlement.cutoff);
    const closedPeriod = /^\d{4}-\d{2}/.test(settlementCutoff) ? settlementCutoff.slice(0, 7) < nowMonth : false;
    if (closedPeriod && settlement.status === "Posted") closedPeriodPosted += 1;
    rows.push({
      ...settlement,
      lines,
      entries: entries as Record<string, unknown>[],
      closedPeriod,
    });
  }

  const [campusList, studentList, familyList, staffList] = await Promise.all([
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => (r as { name: string }[]).map((x) => x.name)),
    db.query("SELECT admission_no AS admissionNo, full_name AS fullName, grade, campus FROM students WHERE status = 'Active' ORDER BY full_name LIMIT 500").then(([r]) => r as Record<string, unknown>[]),
    db.query("SELECT DISTINCT family_code AS familyCode, COUNT(*) AS members FROM students WHERE status = 'Active' AND family_code <> '' GROUP BY family_code ORDER BY familyCode LIMIT 300").then(([r]) => r as Record<string, unknown>[]),
    db.query("SELECT email, name, role FROM users WHERE role <> 'parent' ORDER BY name LIMIT 300").then(([r]) => r as Record<string, unknown>[]),
  ]);

  return NextResponse.json({
    options: {
      campuses: campusList,
      students: studentList,
      families: familyList,
      staff: staffList,
      offsetAccounts: OFFSET_ACCOUNTS,
      lineTypes: ALL_SETTLEMENT_TYPES,
    },
    rows,
    counters: {
      total: Number(counterRows.total),
      pending: Number(counterRows.pending),
      posted: Number(counterRows.posted),
      postedAmount: round2(Number(counterRows.postedAmount)),
      closedPeriodPosted,
    },
    userRole: user.role,
  });
}

/* ================================ POST ==================================== */

type Executor = { query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]> };

type LineInput = {
  lineType: string;
  targetInvoiceId: number;
  targetAdvanceId: number;
  targetRef: string;
  amount: number;
};

type PreparedLine = LineInput & {
  lineNo: number;
  invoiceNo: string;
  admissionNo: string;
  advanceNo: string;
};

/** Resolves the account picker to the students whose books move. */
async function resolveAccount(accountType: string, accountRef: string): Promise<{ error: string; displayName: string; refs: string[]; campus: string }> {
  if (accountType === "Cashier") {
    if (!accountRef) return { error: "Name the cashier account (counter label or the cashier's email).", displayName: "", refs: [], campus: "" };
    return { error: "", displayName: `Cashier · ${accountRef}`, refs: [], campus: "Main Campus" };
  }
  if (accountType === "Staff") {
    const [rows] = await db.query("SELECT name, email, role FROM users WHERE email = ?", [accountRef]);
    const staff = (rows as { name: string; email: string; role: string }[])[0];
    if (!staff) return { error: `No staff account carries "${accountRef}".`, displayName: "", refs: [], campus: "" };
    return { error: "", displayName: `${staff.name} · ${staff.role}`, refs: [], campus: "Main Campus" };
  }
  const column = accountType === "Family" ? "family_code" : "admission_no";
  const [rows] = await db.query(
    `SELECT admission_no AS admissionNo, full_name AS fullName, grade, campus FROM students
      WHERE ${column} = ? AND status = 'Active' ORDER BY grade, full_name`,
    [accountRef],
  );
  const children = rows as { admissionNo: string; fullName: string; grade: string; campus: string }[];
  if (!children.length) {
    return {
      error:
        accountType === "Family"
          ? `No active students sit under family "${accountRef}".`
          : `No active student carries "${accountRef}".`,
      displayName: "",
      refs: [],
      campus: "",
    };
  }
  return {
    error: "",
    displayName:
      accountType === "Family"
        ? `Family ${accountRef} · ${children.length} student(s)`
        : `${children[0].fullName} · ${children[0].grade}`,
    refs: children.map((c) => c.admissionNo),
    campus: children[0].campus || "Main Campus",
  };
}

function readLines(raw: unknown): LineInput[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[])
    .map((line) => ({
      lineType: text(line?.lineType, 20),
      targetInvoiceId: Number(line?.targetInvoiceId) || 0,
      targetAdvanceId: Number(line?.targetAdvanceId) || 0,
      targetRef: text(line?.targetRef, 80),
      amount: round2(Number(line?.amount) || 0),
    }))
    .filter((line) => ALL_SETTLEMENT_TYPES.includes(line.lineType) && line.amount > 0.005);
}

/** The cash a cashier collected by the cutoff, minus handovers already posted. */
async function cashierCollectible(executor: Executor, cutoff: string) {
  const [collectedRows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS collected FROM fee_direct_payments
      WHERE method = 'Cash' AND status = 'Posted' AND DATE(received_at) <= ?`,
    [cutoff],
  );
  const [handedRows] = await executor.query(
    `SELECT COALESCE(SUM(l.amount), 0) AS handed
       FROM fee_settlement_lines l JOIN fee_settlements s ON s.id = l.settlement_id
      WHERE s.account_type = 'Cashier' AND s.status = 'Posted' AND l.line_type = 'Cash Handover'
        AND s.cutoff_date <= ?`,
    [cutoff],
  );
  return round2(
    Number((collectedRows as { collected: string }[])[0].collected) -
      Number((handedRows as { handed: string }[])[0].handed),
  );
}

type Validation = { error: string; prepared: PreparedLine[] | null; total: number };

/**
 * Validates every line against the LIVE books and resolves each line's
 * targets. Runs on the pool for create/edit and on the authorizing
 * transaction for authorize - so an approver never posts what a stale
 * preview promised.
 */
async function validateAndPrepare(
  executor: Executor,
  inputs: LineInput[],
  accountType: string,
  refs: string[],
  cutoff: string,
): Promise<Validation> {
  const fail = (error: string): Validation => ({ error, prepared: null, total: 0 });
  if (!inputs.length) return fail("Prepare at least one settlement line before saving.");
  const placeholders = refs.length ? refs.map(() => "?").join(",") : null;
  const remaining = new Map<number, number>();
  const prepared: PreparedLine[] = [];
  let total = 0;

  for (const [index, input] of inputs.entries()) {
    const lineNo = index + 1;
    const amount = round2(input.amount);
    const type = input.lineType;

    if (type === "Cash Handover") {
      if (accountType !== "Cashier") {
        return fail(`Line ${lineNo}: a cash handover belongs to a CASHIER account only.`);
      }
      const collectible = await cashierCollectible(executor, cutoff);
      if (amount > collectible + 0.005) {
        return fail(`Line ${lineNo}: only PKR ${collectible.toFixed(2)} of collected cash is still in hand to hand over.`);
      }
      prepared.push({
        ...input,
        amount,
        lineNo,
        invoiceNo: "",
        admissionNo: null as unknown as string,
        advanceNo: "",
      });
      total = round2(total + amount);
      continue;
    }

    if (!refs.length) {
      return fail(`Line ${lineNo}: a ${type.toLowerCase()} line needs a Student, Family or Staff account with students on it.`);
    }

    if (type === "Allocation" || type === "Refund") {
      const [advanceRows] = await executor.query(
        `SELECT ad.id, ad.advance_no, ad.admission_no, ad.amount, ad.status, COALESCE(ad.refunded_amount, 0) AS refunded,
                COALESCE((SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = ad.id), 0) AS allocated
           FROM fee_advances ad
          WHERE ad.id = ?${placeholders ? ` AND ad.admission_no IN (${placeholders})` : ""} FOR UPDATE`,
        [input.targetAdvanceId, ...refs],
      );
      const advance = (advanceRows as { id: number; advance_no: string; admission_no: string; amount: string; status: string; refunded: string; allocated: string }[])[0];
      if (!advance || advance.status !== "Active") {
        return fail(`Line ${lineNo}: that advance is not an ACTIVE advance of this account.`);
      }
      const unspent = round2(Math.max(0, round2(Number(advance.amount)) - round2(Number(advance.allocated)) - round2(Number(advance.refunded))));
      if (amount > unspent + 0.005) {
        return fail(`Line ${lineNo}: the advance holds only PKR ${unspent.toFixed(2)} unspent.`);
      }
      if (type === "Refund") {
        prepared.push({ ...input, amount, lineNo, invoiceNo: "", admissionNo: advance.admission_no, advanceNo: advance.advance_no || `ADV-${advance.id}` });
        total = round2(total + amount);
        continue;
      }
      const invoice = await loadOpenInvoice(executor, refs, input.targetInvoiceId, remaining);
      if (typeof invoice === "string") return fail(`Line ${lineNo}: ${invoice}`);
      if (amount > invoice.outstanding + 0.005) {
        return fail(`Line ${lineNo}: ${invoice.invoiceNo} owes only PKR ${invoice.outstanding.toFixed(2)}.`);
      }
      remaining.set(invoice.id, round2(invoice.outstanding - amount));
      prepared.push({ ...input, amount, lineNo, invoiceNo: invoice.invoiceNo, admissionNo: invoice.admissionNo, advanceNo: advance.advance_no || `ADV-${advance.id}` });
      total = round2(total + amount);
      continue;
    }

    /* Credit / Write-Off: an open invoice the account owes */
    if (type === "Credit" || type === "Write-Off") {
      const invoice = await loadOpenInvoice(executor, refs, input.targetInvoiceId, remaining);
      if (typeof invoice === "string") return fail(`Line ${lineNo}: ${invoice}`);
      if (amount > invoice.outstanding + 0.005) {
        return fail(`Line ${lineNo}: ${invoice.invoiceNo} owes only PKR ${invoice.outstanding.toFixed(2)}.`);
      }
      remaining.set(invoice.id, round2(invoice.outstanding - amount));
      prepared.push({ ...input, amount, lineNo, invoiceNo: invoice.invoiceNo, admissionNo: invoice.admissionNo, advanceNo: "" });
      total = round2(total + amount);
      continue;
    }

    return fail(`Line ${lineNo}: unknown line type ${type}.`);
  }

  return { error: "", prepared, total };
}

/** An open, account-owned invoice, with the settlement's own earlier lines already netted. */
async function loadOpenInvoice(
  executor: Executor,
  refs: string[],
  invoiceId: number,
  remaining: Map<number, number>,
): Promise<{ id: number; invoiceNo: string; admissionNo: string; outstanding: number } | string> {
  const placeholders = refs.map(() => "?").join(",");
  const [rows] = await executor.query(
    `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.total, i.paid_amount AS paid, i.status,
            COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a
                       WHERE a.invoice_id = i.id AND a.status = 'Applied' AND a.type = 'Credit Adjustment'), 0) AS credits
       FROM fee_invoices i
      WHERE i.id = ? AND i.admission_no IN (${placeholders}) AND i.status IN ('Issued', 'Partially Paid', 'Overdue')`,
    [invoiceId, ...refs],
  );
  const invoice = (rows as { id: number; invoiceNo: string; admissionNo: string; total: string; paid: string; status: string; credits: string }[])[0];
  if (!invoice) {
    const exists = await executor.query(
      "SELECT admission_no, status FROM fee_invoices WHERE id = ?",
      [invoiceId],
    );
    const found = (exists[0] as { admission_no: string; status: string }[])[0];
    if (!found) return "the invoice does not exist.";
    if (!refs.includes(found.admission_no)) return "that invoice belongs to another account.";
    return `${found.admission_no}'s invoice is ${found.status} - not open to settle.`;
  }
  const outstanding = round2(
    Math.max(0, round2(Number(invoice.total) - Number(invoice.paid) - Number(invoice.credits))),
  );
  const already = remaining.get(invoice.id);
  return { id: invoice.id, invoiceNo: invoice.invoiceNo, admissionNo: invoice.admissionNo, outstanding: already !== undefined ? Math.min(outstanding, already) : outstanding };
}

/** The settlement ledger write, always txn_type = 'Settlement'. */
async function writeSettlementLedger(
  executor: Executor,
  entries: LedgerEntry[],
  settlementNo: string,
  options: { invoiceId?: number | null; admissionNo?: string | null; actor: string; stamp: string },
) {
  if (!isBalanced(entries)) return false;
  for (const entry of entries) {
    await executor.query(
      `INSERT INTO fee_ledger_entries
         (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
       VALUES ('Settlement', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        settlementNo,
        entry.accountCode,
        entry.debit,
        entry.credit,
        options.invoiceId ?? null,
        options.admissionNo ?? null,
        `${entry.description}${options.stamp}`,
        options.actor,
      ],
    );
  }
  return true;
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "admin";
  const today = new Date().toISOString().slice(0, 10);

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 12);

    /* ---------------- create / edit: the Draft ---------------- */
    if (kind === "create" || kind === "edit") {
      const accountType = text(body.accountType, 10);
      const accountRef = text(body.accountRef, 64);
      const cutoff = text(body.cutoff, 10);
      const offsetAccount = text(body.offsetAccount, 60);
      const reason = text(body.reason, 255);
      const notes = text(body.notes, 255);
      const lines = readLines(body.lines);

      if (!["Student", "Family", "Staff", "Cashier"].includes(accountType)) {
        return NextResponse.json({ error: "The account must be a Student, Family, Staff or Cashier account." }, { status: 400 });
      }
      if (!accountRef) return NextResponse.json({ error: "Choose the account being settled." }, { status: 400 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) return NextResponse.json({ error: "A cutoff date (YYYY-MM-DD) is required." }, { status: 400 });
      if (cutoff > today) return NextResponse.json({ error: "The cutoff cannot sit in the future." }, { status: 400 });
      if (!OFFSET_ACCOUNTS.includes(offsetAccount)) {
        return NextResponse.json({ error: `The offset account must be one of: ${OFFSET_ACCOUNTS.join(", ")}.` }, { status: 400 });
      }
      if (!reason) return NextResponse.json({ error: "Write the reason - every settlement carries one." }, { status: 400 });

      const account = await resolveAccount(accountType, accountRef);
      if (account.error) return NextResponse.json({ error: account.error }, { status: 400 });
      const validation = await validateAndPrepare(db, lines, accountType, account.refs, cutoff);
      if (validation.error || !validation.prepared) return NextResponse.json({ error: validation.error }, { status: 400 });

      if (kind === "edit") {
        const id = Number(body.id) || 0;
        const [existingRows] = await db.query("SELECT id, status FROM fee_settlements WHERE id = ?", [id]);
        const existing = (existingRows as { id: number; status: string }[])[0];
        if (!existing) return NextResponse.json({ error: "That settlement does not exist." }, { status: 404 });
        if (existing.status !== "Draft") {
          return NextResponse.json({ error: `A ${existing.status.toLowerCase()} settlement cannot be edited - discard or reject it first.` }, { status: 409 });
        }
        await db.query(
          `UPDATE fee_settlements SET account_ref = ?, account_name = ?, campus = ?, cutoff_date = ?,
                  offset_account = ?, reason = ?, notes = ?, total_amount = ? WHERE id = ?`,
          [accountRef, account.displayName, account.campus, cutoff, offsetAccount, reason, notes || null, validation.total, id],
        );
        await db.query("DELETE FROM fee_settlement_lines WHERE settlement_id = ?", [id]);
        for (const line of validation.prepared!) {
          await db.query(
            `INSERT INTO fee_settlement_lines
               (settlement_id, line_no, line_type, target_invoice_id, target_invoice_no, target_advance_id, target_advance_no, target_ref, amount)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, line.lineNo, line.lineType, line.targetInvoiceId || null, line.invoiceNo || null, line.targetAdvanceId || null, line.advanceNo || null, line.targetRef || null, line.amount],
          );
        }
        return NextResponse.json({ message: `Settlement draft updated - ${validation.prepared!.length} line(s), PKR ${validation.total.toFixed(2)}.` });
      }

      const [res] = await db.query(
        `INSERT INTO fee_settlements
           (account_type, account_ref, account_name, campus, cutoff_date, offset_account, reason, status, notes, requested_by, total_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?)`,
        [accountType, accountRef, account.displayName, account.campus, cutoff, offsetAccount, reason, notes || null, actor, validation.total],
      );
      const id = Number((res as { insertId: number }).insertId);
      const settlementNo = buildReceiptNo("SET", id, cutoff);
      await db.query("UPDATE fee_settlements SET settlement_no = ? WHERE id = ?", [settlementNo, id]);
      for (const line of validation.prepared!) {
        await db.query(
          `INSERT INTO fee_settlement_lines
             (settlement_id, line_no, line_type, target_invoice_id, target_invoice_no, target_advance_id, target_advance_no, target_ref, amount)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, line.lineNo, line.lineType, line.targetInvoiceId || null, line.invoiceNo || null, line.targetAdvanceId || null, line.advanceNo || null, line.targetRef || null, line.amount],
        );
      }
      return NextResponse.json({
        message: `Settlement ${settlementNo} saved as Draft - ${validation.prepared!.length} line(s) worth PKR ${validation.total.toFixed(2)}. Submit it to the approver.`,
        id,
        settlementNo,
      });
    }

    const id = Number(body.id) || 0;
    if (!id) return NextResponse.json({ error: "Choose a settlement to act on." }, { status: 400 });
    const [settleRows] = await db.query(
      `SELECT id, settlement_no AS settlementNo, account_type AS accountType, account_ref AS accountRef,
              account_name AS accountName, DATE_FORMAT(cutoff_date, '%Y-%m-%d') AS cutoff, offset_account AS offsetAccount,
              reason, status
         FROM fee_settlements WHERE id = ?`,
      [id],
    );
    const settlement = (settleRows as {
      id: number; settlementNo: string; accountType: string; accountRef: string; accountName: string;
      cutoff: string; offsetAccount: string; reason: string; status: string;
    }[])[0];
    if (!settlement) return NextResponse.json({ error: "That settlement does not exist." }, { status: 404 });
    const status = settlement.status;

    /* ---------------- submit ---------------- */
    if (kind === "submit") {
      if (status !== "Draft") return NextResponse.json({ error: "Only a Draft settlement can be submitted." }, { status: 409 });
      await db.query("UPDATE fee_settlements SET status = 'Pending Approval', submitted_at = NOW() WHERE id = ?", [id]);
      return NextResponse.json({ message: `${settlement.settlementNo} submitted - the approver authorizes or rejects next.` });
    }

    /* ---------------- decisions ---------------- */
    if (kind === "authorize" || kind === "reject" || kind === "discard") {
      if (!DECIDER_ROLES.includes(user.role)) {
        return NextResponse.json({ error: "Authorize / reject / discard needs admin permission." }, { status: 403 });
      }

      if (kind === "discard") {
        if (status !== "Draft" && status !== "Pending Approval") {
          return NextResponse.json({ error: "A posted settlement never leaves the books - it is part of the statement history." }, { status: 409 });
        }
        await db.query("DELETE FROM fee_settlement_lines WHERE settlement_id = ?", [id]);
        await db.query("DELETE FROM fee_settlements WHERE id = ?", [id]);
        return NextResponse.json({ message: `${settlement.settlementNo} discarded - nothing was ever posted.` });
      }

      if (kind === "reject") {
        if (status !== "Pending Approval") return NextResponse.json({ error: "Only a submitted settlement can be rejected." }, { status: 409 });
        const reason = text(body.reason, 255);
        if (!reason) return NextResponse.json({ error: "Write the rejection reason - the preparer reads it." }, { status: 400 });
        await db.query(
          "UPDATE fee_settlements SET status = 'Rejected', decided_at = NOW(), decision_reason = ? WHERE id = ?",
          [reason, id],
        );
        return NextResponse.json({ message: `${settlement.settlementNo} rejected: ${reason}` });
      }

      /* ------ authorize: one transaction, every line's linked postings ------ */
      if (status !== "Pending Approval") return NextResponse.json({ error: "Only a submitted settlement can be authorized." }, { status: 409 });

      const account = await resolveAccount(settlement.accountType, settlement.accountRef);
      if (account.error) return NextResponse.json({ error: account.error }, { status: 400 });

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        const [locked] = await connection.query("SELECT status FROM fee_settlements WHERE id = ? FOR UPDATE", [id]);
        if ((locked as { status: string }[])[0]?.status !== "Pending Approval") {
          await connection.rollback();
          return NextResponse.json({ error: "The settlement changed while it was being re-checked." }, { status: 409 });
        }

        const [dbLines] = await connection.query(
          `SELECT id, line_no AS lineNo, line_type AS lineType, target_invoice_id AS targetInvoiceId,
                  target_advance_id AS targetAdvanceId, COALESCE(target_ref, '') AS targetRef, amount
             FROM fee_settlement_lines WHERE settlement_id = ? ORDER BY line_no`,
          [id],
        );
        const inputs: LineInput[] = (dbLines as Record<string, unknown>[]).map((line) => ({
          lineType: String(line.lineType),
          targetInvoiceId: Number(line.targetInvoiceId) || 0,
          targetAdvanceId: Number(line.targetAdvanceId) || 0,
          targetRef: String(line.targetRef || ""),
          amount: round2(Number(line.amount) || 0),
        }));
        const lineIds = (dbLines as { id: number }[]).map((line) => line.id);

        const validation = await validateAndPrepare(connection, inputs, settlement.accountType, account.refs, settlement.cutoff);
        if (validation.error || !validation.prepared) {
          await connection.rollback();
          return NextResponse.json({ error: validation.error }, { status: 409 });
        }

        /* closed-period stamp: a cutoff in a month already past posts here,
           described as a linked adjustment carried back to that cutoff */
        const nowMonth = today.slice(0, 7);
        const closedPeriod = settlement.cutoff.slice(0, 7) < nowMonth;
        const stamp = closedPeriod
          ? ` | Closed-period change for cutoff ${settlement.cutoff}: carried as a linked settlement adjustment into open period ${nowMonth}.`
          : "";
        const settlementNo = settlement.settlementNo || buildReceiptNo("SET", id, settlement.cutoff);

        for (const [index, line] of (validation.prepared ?? []).entries()) {
          const dbLineId = lineIds[index];
          if (line.lineType === "Allocation") {
            await connection.query(
              `INSERT INTO fee_advance_allocations (advance_id, invoice_id, amount, allocated_by, allocated_at)
               VALUES (?, ?, ?, ?, NOW())`,
              [line.targetAdvanceId, line.targetInvoiceId, line.amount, actor],
            );
            /* no cash receipt: the cash arrived when the advance did - this
               row only marks the settlement on the invoice's payment ledger */
            await connection.query(
              `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, status, posted_at, posted_by)
               VALUES (?, ?, 'Advance', ?, ?, 'Posted', NOW(), ?)`,
              [line.targetInvoiceId, line.amount, `${settlementNo} / ${line.advanceNo}`, actor, actor],
            );
            await refreshInvoice(connection, line.targetInvoiceId);
            await writeSettlementLedger(connection, advanceAppliedEntries(line.amount), settlementNo, {
              invoiceId: line.targetInvoiceId,
              admissionNo: line.admissionNo,
              actor,
              stamp,
            });
          } else if (line.lineType === "Credit") {
            await connection.query(
              `INSERT INTO fee_adjustments
                 (adjustment_no, type, target_type, invoice_id, amount, reason, status,
                  requested_by, requested_at, approved_by, approved_at, applied_at, ledger_ref)
               VALUES (?, 'Credit Adjustment', 'Invoice', ?, ?, ?, 'Applied', ?, NOW(), ?, NOW(), NOW(), ?)`,
              [
                `${settlementNo}-CR${line.lineNo}`.slice(0, 32),
                line.targetInvoiceId,
                line.amount,
                `Settlement credit from ${settlementNo}:${line.lineNo} - ${settlement.reason}`,
                actor,
                actor,
                `${settlementNo}-C${line.lineNo}`,
              ],
            );
            await writeSettlementLedger(
              connection,
              [
                { accountCode: settlement.offsetAccount, debit: line.amount, credit: 0, description: "Settlement credit posted" },
                { accountCode: "Fee Receivable", debit: 0, credit: line.amount, description: `Fee reduced by settlement credit (${line.invoiceNo})` },
              ],
              settlementNo,
              { invoiceId: line.targetInvoiceId, admissionNo: line.admissionNo, actor, stamp },
            );
          } else if (line.lineType === "Write-Off") {
            await connection.query(
              `INSERT INTO fee_adjustments
                 (adjustment_no, type, target_type, invoice_id, amount, reason, status,
                  requested_by, requested_at, approved_by, approved_at, applied_at, ledger_ref)
               VALUES (?, 'Credit Adjustment', 'Invoice', ?, ?, ?, 'Applied', ?, NOW(), ?, NOW(), NOW(), ?)`,
              [
                `${settlementNo}-WO${line.lineNo}`.slice(0, 32),
                line.targetInvoiceId,
                line.amount,
                `WRITE-OFF (not a cash payment) from ${settlementNo}:${line.lineNo} - ${settlement.reason}`,
                actor,
                actor,
                `${settlementNo}-W${line.lineNo}`,
              ],
            );
            /* the expense, never a cash leg: even a Cash Counter offset
               does not make this look like money that moved as payment */
            await writeSettlementLedger(
              connection,
              [
                { accountCode: "Write-Off Expense", debit: line.amount, credit: 0, description: "Fee written off" },
                { accountCode: "Fee Receivable", debit: 0, credit: line.amount, description: `Fee written off (${line.invoiceNo})` },
              ],
              settlementNo,
              { invoiceId: line.targetInvoiceId, admissionNo: line.admissionNo, actor, stamp },
            );
          } else if (line.lineType === "Refund") {
            const [fresh] = await connection.query(
              `SELECT ad.amount, COALESCE(ad.refunded_amount, 0) AS refunded, COALESCE((
                  SELECT SUM(al.amount) FROM fee_advance_allocations al WHERE al.advance_id = ad.id), 0) AS allocated
                 FROM fee_advances ad WHERE ad.id = ? FOR UPDATE`,
              [line.targetAdvanceId],
            );
            const advance = (fresh as { amount: string; refunded: string; allocated: string }[])[0];
            const unspent = round2(Math.max(0, round2(Number(advance.amount)) - round2(Number(advance.allocated)) - round2(Number(advance.refunded))));
            if (line.amount > unspent + 0.005) {
              await connection.rollback();
              return NextResponse.json({ error: `${line.advanceNo} no longer holds PKR ${line.amount.toFixed(2)} unspent.` }, { status: 409 });
            }
            const leftAfter = round2(unspent - line.amount);
            await connection.query(
              `UPDATE fee_advances
                  SET refunded_amount = refunded_amount + ?, status = ?, refund_amount = ?, refund_channel = ?,
                      refund_reason = ?, refund_status = 'Approved', refund_decided_by = ?, refund_decided_at = NOW()
                WHERE id = ?`,
              [line.amount, leftAfter <= 0.005 ? "Refunded" : "Active", line.amount, settlement.offsetAccount, `Settlement ${settlementNo}: ${settlement.reason}`, actor, line.targetAdvanceId],
            );
            await writeSettlementLedger(
              connection,
              [
                { accountCode: "Advance Liability", debit: line.amount, credit: 0, description: "Advance liability settled out by refund" },
                { accountCode: settlement.offsetAccount, debit: 0, credit: line.amount, description: "Refund paid out" },
              ],
              settlementNo,
              { admissionNo: line.admissionNo, actor, stamp },
            );
          } else if (line.lineType === "Cash Handover") {
            await writeSettlementLedger(
              connection,
              [
                { accountCode: settlement.offsetAccount, debit: line.amount, credit: 0, description: "Cash handed over" },
                { accountCode: "Cash", debit: 0, credit: line.amount, description: `Cash handed over${line.targetRef ? ` (${line.targetRef})` : ""}` },
              ],
              settlementNo,
              { admissionNo: null, actor, stamp },
            );
          }

          await connection.query(
            "UPDATE fee_settlement_lines SET posted_at = NOW(), posted_result = ? WHERE id = ?",
            [`Posted under ${settlementNo}`, dbLineId],
          );
        }

        const total = round2(validation.prepared!.reduce((sum, line) => sum + line.amount, 0));
        await connection.query(
          `UPDATE fee_settlements SET status = 'Posted', total_amount = ?, authorized_by = ?, authorized_at = NOW(), decided_at = NOW(),
                  notes = TRIM(BOTH ' ' FROM CONCAT(COALESCE(notes, ''), ${closedPeriod ? "' Linked closed-period adjustment.'" : "''"}))
            WHERE id = ?`,
          [total, actor, id],
        );
        await connection.commit();

        return NextResponse.json({
          message: `${settlementNo} authorized: ${(validation.prepared ?? []).length} line(s), PKR ${total.toFixed(2)} posted with linked ledger entries${closedPeriod ? " (closed-period change, carried into the open period)" : ""}.`,
          settlementNo,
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
    console.error("Accounts settlement action failed:", error);
    return NextResponse.json(
      { error: `The action could not be completed${error instanceof Error ? `: ${error.message}` : "."}` },
      { status: 500 },
    );
  }
}

/** The invoice status, recalculated from the payments actually posted for it. */
async function refreshInvoice(executor: Executor, invoiceId: number) {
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
