import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { pickQuery, rawQuery } from "@/lib/query-params";
import {
  DEFAULT_SETTINGS,
  PAYMENT_METHODS,
  allocateAmount,
  allowedAmount,
  buildInvoice,
  buildReceiptNo,
  buildReference,
  effectiveStatus,
  money,
  round2,
  text,
  type FeeHead,
  type InvoiceView,
  type Settings,
} from "@/lib/fee-payments";
import { deriveInvoiceStatus } from "@/lib/fee-rules";

/**
 * Fee Payment (PRD modules 17-18, the parent facing half).
 *
 * The screen on the other side of this route is the parent's. The office
 * collects cash through Accounting > Direct Payment, and BOTH sides read
 * and write the same two tables:
 *
 *   fee_invoices   the bills
 *   fee_payments   the ledger
 *
 * so a payment made here is visible in the office ledger the moment it is
 * verified, and a payment made at the office shows up as a paid bill here.
 *
 * WHAT THIS ROUTE REFUSES TO DO
 *
 *   - It does not mark a request paid because a browser said so. Only a
 *     verified gateway callback or an accountant verification does that.
 *   - It does not let a payment be larger than the payable balance, or
 *     smaller than the school's minimum part payment.
 *   - It does not touch an invoice when a request fails.
 *   - It does not make a second receipt for the same provider event.
 */

type InvoiceRow = {
  id: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sessionName: string;
  campus: string;
  issueDate: string;
  dueDate: string;
  subtotal: number;
  discount: number;
  total: number;
  paidAmount: number;
  status: string;
  notes: string;
};

type RequestRow = {
  id: number;
  reference: string;
  familyCode: string;
  parentAccountId: number | null;
  admissionNo: string;
  studentName: string;
  className: string;
  campus: string;
  method: string;
  amount: number;
  status: string;
  provider: string;
  providerReference: string;
  bankReference: string;
  proofNote: string;
  officeNote: string;
  expiresAt: string;
  failureReason: string;
  createdBy: string;
  createdAt: string;
  submittedAt: string;
  verifiedAt: string;
  verifiedBy: string;
  receiptId: number | null;
};

const INVOICE_SELECT = `
  i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
  i.class_name AS className, i.session_name AS sessionName, i.campus,
  DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS issueDate,
  DATE_FORMAT(i.due_date, '%Y-%m-%d') AS dueDate,
  i.subtotal, i.discount, i.total, i.paid_amount AS paidAmount, i.status,
  COALESCE(i.notes, '') AS notes`;

const REQUEST_SELECT = `
  r.id, r.reference, COALESCE(r.family_code, '') AS familyCode, r.parent_account_id AS parentAccountId,
  r.admission_no AS admissionNo, r.student_name AS studentName, COALESCE(r.class_name, '') AS className,
  COALESCE(r.campus, '') AS campus, r.method, r.amount, r.status,
  COALESCE(r.provider, '') AS provider, COALESCE(r.provider_reference, '') AS providerReference,
  COALESCE(r.bank_reference, '') AS bankReference, COALESCE(r.proof_note, '') AS proofNote,
  COALESCE(r.office_note, '') AS officeNote,
  COALESCE(DATE_FORMAT(r.expires_at, '%Y-%m-%d %H:%i'), '') AS expiresAt,
  COALESCE(r.failure_reason, '') AS failureReason,
  COALESCE(r.created_by, '') AS createdBy,
  DATE_FORMAT(r.created_at, '%Y-%m-%d %H:%i') AS createdAt,
  COALESCE(DATE_FORMAT(r.submitted_at, '%Y-%m-%d %H:%i'), '') AS submittedAt,
  COALESCE(DATE_FORMAT(r.verified_at, '%Y-%m-%d %H:%i'), '') AS verifiedAt,
  COALESCE(r.verified_by, '') AS verifiedBy, r.receipt_id AS receiptId`;

function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function actorOf(user: { name?: string; email?: string } | null): string {
  return text(user?.name, 120) || text(user?.email, 120) || "unknown";
}

/** The school's payment policy. */
async function loadSettings(campus: string): Promise<Settings> {
  const [rows] = await db.query(
    `SELECT id, COALESCE(campus, '') AS campus, currency, allow_partial AS allowPartial,
            minimum_part_amount AS minimumPartAmount, late_fee_type AS lateFeeType,
            late_fee_value AS lateFeeValue, late_fee_grace_days AS lateFeeGraceDays,
            late_fee_label AS lateFeeLabel, online_request_expiry_hours AS onlineRequestExpiryHours,
            receipt_prefix AS receiptPrefix, request_prefix AS requestPrefix
       FROM fee_payment_settings
      WHERE is_active = 1 AND (campus = ? OR campus IS NULL OR campus = '')
      ORDER BY campus DESC LIMIT 1`,
    [campus],
  );
  const row = (rows as unknown as Settings[])[0];
  if (!row) return DEFAULT_SETTINGS;
  return {
    ...row,
    allowPartial: Number(row.allowPartial) === 1,
    minimumPartAmount: Number(row.minimumPartAmount) || 0,
    lateFeeValue: Number(row.lateFeeValue) || 0,
    lateFeeGraceDays: Number(row.lateFeeGraceDays) || 0,
    onlineRequestExpiryHours: Number(row.onlineRequestExpiryHours) || 48,
  };
}

/** The children of one guardian, with their invoices. */
async function loadChildren(parentId: number) {
  const [rows] = await db.query(
    `SELECT s.id, s.admission_no AS admissionNo, s.full_name AS name, s.grade AS className,
            s.section AS sectionName, s.roll_number AS rollNumber, s.campus
       FROM parent_student_links l
       JOIN students s ON s.admission_no = l.admission_no
      WHERE l.parent_id = ?
      ORDER BY s.full_name`,
    [parentId],
  );
  return rows as {
    id: number;
    admissionNo: string;
    name: string;
    className: string;
    sectionName: string;
    rollNumber: string;
    campus: string;
  }[];
}

/** Every child of a family, whatever the guardian. */
async function loadFamilyChildren(familyCode: string) {
  const [rows] = await db.query(
    `SELECT s.id, s.admission_no AS admissionNo, s.full_name AS name, s.grade AS className,
            s.section AS sectionName, s.roll_number AS rollNumber, s.campus, COALESCE(s.family_code, '') AS familyCode
       FROM students s
      WHERE s.family_code = ?
      ORDER BY s.full_name`,
    [familyCode],
  );
  return rows as {
    id: number;
    admissionNo: string;
    name: string;
    className: string;
    sectionName: string;
    rollNumber: string;
    campus: string;
    familyCode: string;
  }[];
}

async function loadInvoices(admissionNos: string[], settings: Settings, today: string): Promise<InvoiceView[]> {
  if (!admissionNos.length) return [];
  const [rows] = await db.query(
    `SELECT ${INVOICE_SELECT} FROM fee_invoices i
      WHERE i.admission_no IN (${admissionNos.map(() => "?").join(",")}) AND i.status <> 'Void'
      ORDER BY i.due_date, i.id`,
    admissionNos,
  );
  const invoices = rows as unknown as InvoiceRow[];

  const [items] = await db.query(
    `SELECT invoice_id AS invoiceId, fee_type AS feeType, COALESCE(description, '') AS description,
            amount, refundable
       FROM fee_invoice_items
      WHERE invoice_id IN (${invoices.length ? invoices.map(() => "?").join(",") : "0"})`,
    invoices.map((invoice) => Number(invoice.id)),
  );
  const headsByInvoice = new Map<number, FeeHead[]>();
  for (const row of items as {
    invoiceId: number;
    feeType: string;
    description: string;
    amount: number;
    refundable: number;
  }[]) {
    const list = headsByInvoice.get(Number(row.invoiceId)) ?? [];
    list.push({
      feeType: row.feeType,
      description: row.description,
      amount: round2(Number(row.amount) || 0),
      refundable: Number(row.refundable) === 1,
    });
    headsByInvoice.set(Number(row.invoiceId), list);
  }

  // The posted credit adjustments that reduce what a bill is worth.
  const [adjustments] = await db.query(
    `SELECT invoice_id AS invoiceId, COALESCE(SUM(amount), 0) AS credit
       FROM fee_adjustments
      WHERE invoice_id IN (${invoices.length ? invoices.map(() => "?").join(",") : "0"})
        AND status = 'Applied' AND type = 'Credit Adjustment'
      GROUP BY invoice_id`,
    invoices.map((invoice) => Number(invoice.id)),
  );
  const creditsByInvoice = new Map<number, number>();
  for (const row of adjustments as { invoiceId: number; credit: number }[]) {
    creditsByInvoice.set(Number(row.invoiceId), round2(Number(row.credit) || 0));
  }

  return invoices.map((invoice) => {
    const total = round2(Number(invoice.total) || 0);
    const paid = round2(Number(invoice.paidAmount) || 0);
    const credit = creditsByInvoice.get(Number(invoice.id)) ?? 0;
    // Overdue is DERIVED, never stored: a bill stops being overdue the
    // moment it is paid, with no job to run.
    const status = deriveInvoiceStatus({
      status: invoice.status,
      dueDate: invoice.dueDate,
      total,
      paidAmount: paid,
      creditAdjustments: credit,
      today,
    });
    return {
      ...buildInvoice(
        {
          id: Number(invoice.id),
          invoiceNo: invoice.invoiceNo,
          admissionNo: invoice.admissionNo,
          studentName: invoice.studentName,
          className: invoice.className,
          sessionName: invoice.sessionName,
          campus: invoice.campus,
          issueDate: invoice.issueDate,
          dueDate: invoice.dueDate,
          subtotal: Number(invoice.subtotal) || 0,
          discount: Number(invoice.discount) || 0,
          total,
          paidAmount: paid,
          status,
        },
        headsByInvoice.get(Number(invoice.id)) ?? [],
        settings,
        today,
      ),
      creditAdjustments: credit,
    };
  });
}

/* ------------------------------------------------------------------ *
 * GET
 * ------------------------------------------------------------------ */

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const query = rawQuery(request);
    const today = todayIso();
    const isParent = user.role === "parent";

    // The family in view. A parent is always their own family.
    let familyCode = pickQuery(query, "familyCode");
    const parentAccountId = isParent ? user.id : Number(pickQuery(query, "parentId")) || 0;

    if (isParent) {
      const [rows] = await db.query("SELECT COALESCE(family_code, '') AS familyCode FROM parent_accounts WHERE id = ? LIMIT 1", [user.id]);
      familyCode = (rows as { familyCode: string }[])[0]?.familyCode ?? "";
    }

    const children = familyCode
      ? await loadFamilyChildren(familyCode)
      : isParent
        ? await loadChildren(user.id)
        : [];

    const settings = await loadSettings(children[0]?.campus ?? "");
    const invoices = await loadInvoices(
      children.map((child) => child.admissionNo),
      settings,
      today,
    );

    // What the guardian has already asked for, and what has been received.
    const [requestRows] = await db.query(
      `SELECT ${REQUEST_SELECT} FROM fee_payment_requests r
        ${isParent ? "WHERE r.parent_account_id = ?" : familyCode ? "WHERE r.family_code = ?" : ""}
        ORDER BY r.id DESC LIMIT 40`,
      isParent ? [user.id] : familyCode ? [familyCode] : [],
    );
    const requests = (requestRows as unknown as RequestRow[]).map((row) => ({
      ...row,
      amount: round2(Number(row.amount) || 0),
      status: effectiveStatus({ status: row.status, expiresAt: row.expiresAt }),
    }));

    const [receiptRows] = await db.query(
      `SELECT id, receipt_no AS receiptNo, request_id AS requestId, request_reference AS requestReference,
              COALESCE(family_code, '') AS familyCode, parent_account_id AS parentAccountId,
              admission_no AS admissionNo, student_name AS studentName, amount, method,
              COALESCE(bank_reference, '') AS bankReference, COALESCE(breakdown, '') AS breakdown,
              DATE_FORMAT(issued_at, '%Y-%m-%d %H:%i') AS issuedAt, COALESCE(issued_by, '') AS issuedBy
         FROM fee_receipts
        ${isParent ? "WHERE parent_account_id = ?" : familyCode ? "WHERE family_code = ?" : ""}
        ORDER BY id DESC LIMIT 40`,
      isParent ? [user.id] : familyCode ? [familyCode] : [],
    );

    const [refundRows] = await db.query(
      `SELECT id, refund_no AS refundNo, receipt_id AS receiptId, invoice_id AS invoiceId,
              invoice_no AS invoiceNo, admission_no AS admissionNo, student_name AS studentName,
              amount, reason, status, COALESCE(requested_by, '') AS requestedBy,
              DATE_FORMAT(requested_at, '%Y-%m-%d %H:%i') AS requestedAt,
              COALESCE(approved_by, '') AS approvedBy,
              COALESCE(DATE_FORMAT(approved_at, '%Y-%m-%d %H:%i'), '') AS approvedAt,
              COALESCE(rejection_reason, '') AS rejectionReason
         FROM fee_refunds
        ${isParent ? "WHERE admission_no IN (SELECT admission_no FROM students WHERE family_code = ?)" : familyCode ? "WHERE admission_no IN (SELECT admission_no FROM students WHERE family_code = ?)" : ""}
        ORDER BY id DESC LIMIT 30`,
      familyCode ? [familyCode] : [],
    );

    // The verification desk: requests waiting for a human.
    const [pendingRows] = await db.query(
      `SELECT ${REQUEST_SELECT} FROM fee_payment_requests r
        WHERE r.status IN ('Pending', 'Pending Verification')
        ORDER BY r.id DESC LIMIT 40`,
    );

    // The families a staff member can bill, for the picker.
    let families: { familyCode: string; familyName: string; children: number }[] = [];
    if (!isParent) {
      const [rows] = await db.query(
        `SELECT f.family_code AS familyCode, f.family_name AS familyName,
                (SELECT COUNT(*) FROM students s WHERE s.family_code = f.family_code) AS children
           FROM families f ORDER BY f.family_name`,
      );
      families = rows as { familyCode: string; familyName: string; children: number }[];
    }

    const payable = invoices.reduce((sum, invoice) => sum + invoice.outstanding, 0);
    const overdue = invoices.filter((invoice) => invoice.daysOverdue > 0);

    return NextResponse.json({
      role: user.role,
      familyCode,
      parentAccountId,
      children,
      invoices,
      requests,
      receipts: receiptRows,
      refunds: refundRows,
      pending: (pendingRows as unknown as RequestRow[]).map((row) => ({
        ...row,
        amount: round2(Number(row.amount) || 0),
        status: effectiveStatus({ status: row.status, expiresAt: row.expiresAt }),
      })),
      families,
      settings,
      totals: {
        payable: round2(payable),
        overdue: round2(overdue.reduce((sum, invoice) => sum + invoice.outstanding, 0)),
        lateFee: round2(invoices.reduce((sum, invoice) => sum + invoice.lateFee, 0)),
        invoiceCount: invoices.length,
        overdueCount: overdue.length,
      },
      today,
    });
  } catch (error) {
    console.error("Fee payment load failed:", error);
    return NextResponse.json({ error: "The fee details could not be loaded." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ *
 * POST
 * ------------------------------------------------------------------ */

type Body = Record<string, unknown>;

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const action = text(body.action, 40);
    const actor = actorOf(user);
    const today = todayIso();

    /* ---------------- raise a request ---------------- */
    if (action === "create-request") {
      const method = PAYMENT_METHODS.includes(body.method as never) ? (body.method as (typeof PAYMENT_METHODS)[number]) : "Online Gateway";
      const admissionNo = text(body.admissionNo, 32);
      const amount = round2(Number(body.amount) || 0);
      const invoiceIds = (Array.isArray(body.invoiceIds) ? (body.invoiceIds as unknown[]) : []).map((value) => Number(value)).filter(Boolean);

      if (!admissionNo) return NextResponse.json({ error: "Choose the child to pay for." }, { status: 400 });
      if (!invoiceIds.length) return NextResponse.json({ error: "Choose at least one invoice to pay." }, { status: 400 });

      const [studentRows] = await db.query(
        "SELECT admission_no AS admissionNo, full_name AS name, grade AS className, campus, COALESCE(family_code, '') AS familyCode FROM students WHERE admission_no = ? LIMIT 1",
        [admissionNo],
      );
      const student = (studentRows as { admissionNo: string; name: string; className: string; campus: string; familyCode: string }[])[0];
      if (!student) return NextResponse.json({ error: "That student could not be found." }, { status: 404 });

      const settings = await loadSettings(student.campus);
      const invoices = await loadInvoices([admissionNo], settings, today);
      const selected = invoices.filter((invoice) => invoiceIds.includes(Number(invoice.id)));
      if (!selected.length) return NextResponse.json({ error: "Those invoices cannot be paid." }, { status: 400 });

      const selectedTotal = round2(selected.reduce((sum, invoice) => sum + invoice.outstanding, 0));
      const check = allowedAmount(selectedTotal, amount, settings);
      if (!check.allowed) return NextResponse.json({ error: check.message }, { status: 400 });

      // A guardian may only pay for their own family.
      if (user.role === "parent") {
        const [own] = await db.query(
          "SELECT COUNT(*) AS n FROM parent_student_links WHERE parent_id = ? AND admission_no = ?",
          [user.id, admissionNo],
        );
        if (!Number((own as { n: number }[])[0]?.n)) {
          return NextResponse.json({ error: "You can only pay for your own children." }, { status: 403 });
        }
      }

      const allocations = allocateAmount(selected, amount);
      const [inserted] = await db.query(
        `INSERT INTO fee_payment_requests
           (reference, family_code, parent_account_id, admission_no, student_name, class_name, campus,
            method, amount, status, provider, provider_reference, bank_reference, proof_note, office_note,
            expires_at, created_by, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          "PENDING",
          student.familyCode || null,
          user.role === "parent" ? user.id : body.parentAccountId ? Number(body.parentAccountId) : null,
          admissionNo,
          student.name,
          student.className,
          student.campus,
          method,
          amount,
          method === "Online Gateway" ? "Pending" : "Pending Verification",
          method === "Online Gateway" ? text(body.provider, 40) || "Gateway" : null,
          method === "Online Gateway" ? text(body.providerReference, 80) || null : null,
          method === "Bank Transfer" ? text(body.bankReference, 80) || null : null,
          method === "Bank Transfer" ? text(body.proofNote, 255) || null : null,
          method === "Office Instruction" ? text(body.officeNote, 255) || null : null,
          method === "Online Gateway"
            ? new Date(Date.now() + settings.onlineRequestExpiryHours * 3600000).toISOString().slice(0, 19).replace("T", " ")
            : null,
          actor,
        ],
      );
      const requestId = Number((inserted as { insertId: number }).insertId);
      const reference = buildReference(settings.requestPrefix, requestId, today);
      await db.query(`UPDATE fee_payment_requests SET reference = ? WHERE id = ?`, [reference, requestId]);

      for (const allocation of allocations) {
        await db.query(
          `INSERT INTO fee_payment_allocations (request_id, invoice_id, invoice_no, fee_type, amount) VALUES (?, ?, ?, ?, ?)`,
          [requestId, allocation.invoiceId, allocation.invoiceNo, allocation.feeType, allocation.amount],
        );
      }

      return NextResponse.json({
        requestId,
        reference,
        method,
        amount,
        status: method === "Online Gateway" ? "Pending" : "Pending Verification",
        message:
          method === "Online Gateway"
            ? "Request raised. The payment becomes payable once the provider confirms it."
            : "Request raised. The accountant will verify the transfer before the dues change.",
      });
    }

    /* ---------------- gateway callback / server verification ---------------- */
    if (action === "gateway-event" || action === "verify") {
      const requestId = Number(body.requestId);
      const eventKey = text(body.eventKey, 120) || `evt-${requestId}-${text(body.providerReference, 80)}`;
      const outcome = text(body.outcome, 20) || "success";
      if (!requestId) return NextResponse.json({ error: "No payment request selected." }, { status: 400 });

      const [rows] = await db.query(`SELECT ${REQUEST_SELECT} FROM fee_payment_requests r WHERE r.id = ? LIMIT 1`, [requestId]);
      const request = (rows as unknown as RequestRow[])[0];
      if (!request) return NextResponse.json({ error: "That payment request no longer exists." }, { status: 404 });

      // The same event twice must not make a second receipt.
      const [eventRows] = await db.query(`SELECT id, receipt_id AS receiptId FROM fee_payment_events WHERE event_key = ?`, [eventKey]);
      const seen = (eventRows as { id: number; receiptId: number | null }[])[0];
      if (seen) {
        const [receiptRows] = await db.query(`SELECT id, receipt_no AS receiptNo FROM fee_receipts WHERE request_id = ? LIMIT 1`, [requestId]);
        const receipt = (receiptRows as { id: number; receiptNo: string }[])[0];
        return NextResponse.json({
          message: "This payment event was already applied. The same receipt stands.",
          receipt: receipt ? { id: receipt.id, receiptNo: receipt.receiptNo } : null,
          duplicate: true,
        });
      }

      // A request that is already paid cannot be paid twice, whatever the
      // provider calls the event. The money moves once.
      if (request.status === "Paid") {
        const [receiptRows] = await db.query(`SELECT id, receipt_no AS receiptNo FROM fee_receipts WHERE request_id = ? LIMIT 1`, [requestId]);
        const receipt = (receiptRows as { id: number; receiptNo: string }[])[0];
        await db.query(
          `INSERT INTO fee_payment_events (event_key, request_id, receipt_id, source, outcome, amount, payload, actor)
           VALUES (?, ?, ?, ?, 'Duplicate', ?, ?, ?)
           ON DUPLICATE KEY UPDATE outcome = 'Duplicate'`,
          [
            eventKey,
            requestId,
            receipt?.id ?? null,
            action === "verify" ? "Bank Verification" : "Gateway",
            round2(Number(request.amount) || 0),
            text(body.payload, 500) || null,
            actor,
          ],
        );
        return NextResponse.json({
          message: "This request was already paid. The same receipt stands and the dues were not touched again.",
          receipt: receipt ? { id: receipt.id, receiptNo: receipt.receiptNo } : null,
          duplicate: true,
        });
      }

      if (outcome !== "success") {
        // A failed attempt clears nothing. The dues stay exactly as they were.
        await db.query(
          `UPDATE fee_payment_requests SET status = 'Failed', failure_reason = ? WHERE id = ?`,
          [text(body.reason, 255) || "The provider did not confirm the payment.", requestId],
        );
        await db.query(
          `INSERT INTO fee_payment_events (event_key, request_id, source, outcome, amount, payload, actor)
           VALUES (?, ?, ?, 'Failed', ?, ?, ?)`,
          [eventKey, requestId, action === "verify" ? "Bank Verification" : "Gateway", round2(Number(request.amount) || 0), text(body.payload, 500) || null, actor],
        );
        return NextResponse.json({ message: "The payment was not confirmed. The dues are unchanged." });
      }

      // Apply: allocate to the ledger, issue the receipt, notify the parent.
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        const [allocRows] = await connection.query(
          `SELECT invoice_id AS invoiceId, invoice_no AS invoiceNo, fee_type AS feeType, amount
             FROM fee_payment_allocations WHERE request_id = ? ORDER BY id`,
          [requestId],
        );
        const allocations = allocRows as { invoiceId: number; invoiceNo: string; feeType: string | null; amount: number }[];

        const [receiptResult] = await connection.query(
          `INSERT INTO fee_receipts
             (receipt_no, request_id, request_reference, family_code, parent_account_id, admission_no, student_name,
              amount, method, bank_reference, breakdown, issued_at, issued_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
          [
            "PENDING",
            requestId,
            request.reference,
            request.familyCode || null,
            request.parentAccountId,
            request.admissionNo,
            request.studentName,
            round2(Number(request.amount) || 0),
            request.method,
            request.bankReference || null,
            allocations.map((row) => `${row.invoiceNo} ${row.feeType ?? "invoice"} ${row.amount}`).join(" | "),
            actor,
          ],
        );
        const receiptId = Number((receiptResult as { insertId: number }).insertId);
        const receiptNo = buildReceiptNo("RCP", receiptId, today);
        await connection.query(`UPDATE fee_receipts SET receipt_no = ? WHERE id = ?`, [receiptNo, receiptId]);

        // The shared ledger: one payment row per invoice it settles.
        for (const allocation of allocations) {
          await connection.query(
            `INSERT INTO fee_payments (invoice_id, amount, method, reference, received_by, status, posted_at, posted_by) VALUES (?, ?, ?, ?, ?, 'Posted', NOW(), ?)`,
            [
              allocation.invoiceId,
              allocation.amount,
              request.method === "Online Gateway" ? "Online" : request.method === "Bank Transfer" ? "Bank Transfer" : "Cash",
              request.providerReference || request.bankReference || request.reference,
              actor,
              actor,
            ],
          );

          // The invoice is recalculated from the ledger, not from a guess.
          const [sumRows] = await connection.query(
            `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'`,
            [allocation.invoiceId],
          );
          const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
          const [invoiceRows] = await connection.query(`SELECT total FROM fee_invoices WHERE id = ?`, [allocation.invoiceId]);
          const total = round2(Number((invoiceRows as { total: number }[])[0]?.total) || 0);
          const status = paid <= 0.001 ? "Issued" : paid + 0.001 >= total ? "Paid" : "Partially Paid";
          await connection.query(`UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ?`, [paid, status, allocation.invoiceId]);
        }

        await connection.query(
          `UPDATE fee_payment_requests SET status = 'Paid', verified_at = NOW(), verified_by = ?, receipt_id = ? WHERE id = ?`,
          [actor, receiptId, requestId],
        );

        await connection.query(
          `INSERT INTO fee_payment_events (event_key, request_id, receipt_id, source, outcome, amount, payload, actor)
           VALUES (?, ?, ?, ?, 'Applied', ?, ?, ?)`,
          [
            eventKey,
            requestId,
            receiptId,
            action === "verify" ? (request.method === "Bank Transfer" ? "Bank Verification" : "Office Verification") : "Gateway",
            round2(Number(request.amount) || 0),
            text(body.payload, 500) || null,
            actor,
          ],
        );

        // The parent is told.
        await connection.query(
          `INSERT INTO fee_payment_notifications (receipt_id, parent_account_id, channel, message, status)
           VALUES (?, ?, 'App', ?, 'Queued')`,
          [
            receiptId,
            request.parentAccountId,
            `Payment of ${money(round2(Number(request.amount) || 0))} received for ${request.studentName}. Receipt ${receiptNo}.`,
          ],
        );

        await connection.commit();

        return NextResponse.json({
          message: `Payment verified. Receipt ${receiptNo} issued.`,
          receipt: { id: receiptId, receiptNo, amount: round2(Number(request.amount) || 0) },
        });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    /* ---------------- a refund is its own workflow ---------------- */
    if (action === "request-refund") {
      const receiptId = Number(body.receiptId);
      const amount = round2(Number(body.amount) || 0);
      const reason = text(body.reason, 255);
      if (!receiptId) return NextResponse.json({ error: "Choose the receipt to refund." }, { status: 400 });
      if (!reason) return NextResponse.json({ error: "A reason is required for a refund." }, { status: 400 });
      if (amount <= 0) return NextResponse.json({ error: "Enter the amount to refund." }, { status: 400 });

      const [receiptRows] = await db.query(
        `SELECT id, receipt_no AS receiptNo, request_id AS requestId, admission_no AS admissionNo,
                student_name AS studentName, amount FROM fee_receipts WHERE id = ? LIMIT 1`,
        [receiptId],
      );
      const receipt = (receiptRows as { id: number; receiptNo: string; requestId: number; admissionNo: string; studentName: string; amount: number }[])[0];
      if (!receipt) return NextResponse.json({ error: "That receipt could not be found." }, { status: 404 });
      if (amount > round2(Number(receipt.amount) || 0) + 0.001) {
        return NextResponse.json({ error: "A refund cannot be more than the receipt." }, { status: 400 });
      }

      const [allocRows] = await db.query(
        `SELECT invoice_id AS invoiceId, invoice_no AS invoiceNo FROM fee_payment_allocations WHERE request_id = ? LIMIT 1`,
        [receipt.requestId],
      );
      const allocation = (allocRows as { invoiceId: number; invoiceNo: string }[])[0];
      if (!allocation) return NextResponse.json({ error: "The receipt has no invoice behind it." }, { status: 400 });

      const [result] = await db.query(
        `INSERT INTO fee_refunds
           (refund_no, receipt_id, request_id, invoice_id, invoice_no, admission_no, student_name, amount, reason, status, requested_by, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Requested', ?, NOW())`,
        [
          "PENDING",
          receiptId,
          receipt.requestId,
          allocation.invoiceId,
          allocation.invoiceNo,
          receipt.admissionNo,
          receipt.studentName,
          amount,
          reason,
          actor,
        ],
      );
      const refundId = Number((result as { insertId: number }).insertId);
      const refundNo = `RFN-${today.slice(0, 4)}-${String(refundId).padStart(6, "0")}`;
      await db.query(`UPDATE fee_refunds SET refund_no = ? WHERE id = ?`, [refundNo, refundId]);

      return NextResponse.json({ message: `Refund ${refundNo} requested. It needs an approval before it is paid.`, refundId });
    }

    if (action === "approve-refund" || action === "pay-refund" || action === "reject-refund") {
      const refundId = Number(body.id);
      if (!refundId) return NextResponse.json({ error: "No refund selected." }, { status: 400 });
      const [rows] = await db.query(
        `SELECT id, refund_no AS refundNo, invoice_id AS invoiceId, amount, status FROM fee_refunds WHERE id = ? LIMIT 1`,
        [refundId],
      );
      const refund = (rows as { id: number; refundNo: string; invoiceId: number; amount: number; status: string }[])[0];
      if (!refund) return NextResponse.json({ error: "That refund could not be found." }, { status: 404 });

      if (action === "approve-refund") {
        if (refund.status !== "Requested") return NextResponse.json({ error: "Only a requested refund can be approved." }, { status: 409 });
        await db.query(`UPDATE fee_refunds SET status = 'Approved', approved_by = ?, approved_at = NOW() WHERE id = ?`, [actor, refundId]);
        return NextResponse.json({ message: `Refund ${refund.refundNo} approved. It can now be paid.` });
      }

      if (action === "reject-refund") {
        if (refund.status !== "Requested") return NextResponse.json({ error: "Only a requested refund can be rejected." }, { status: 409 });
        const reason = text(body.reason, 255);
        if (!reason) return NextResponse.json({ error: "A reason is required to reject a refund." }, { status: 400 });
        await db.query(`UPDATE fee_refunds SET status = 'Rejected', approved_by = ?, approved_at = NOW(), rejection_reason = ? WHERE id = ?`, [actor, reason, refundId]);
        return NextResponse.json({ message: `Refund ${refund.refundNo} rejected.` });
      }

      // pay
      if (refund.status !== "Approved") {
        return NextResponse.json({ error: "A refund has to be approved before it is paid." }, { status: 409 });
      }
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [sumRows] = await connection.query(
          `SELECT COALESCE(SUM(amount), 0) AS paid FROM fee_payments WHERE invoice_id = ? AND status = 'Posted'`,
          [refund.invoiceId],
        );
        const paid = round2(Number((sumRows as { paid: number }[])[0]?.paid) || 0);
        const [invoiceRows] = await connection.query(`SELECT total FROM fee_invoices WHERE id = ?`, [refund.invoiceId]);
        const total = round2(Number((invoiceRows as { total: number }[])[0]?.total) || 0);
        const after = round2(Math.max(0, paid - refund.amount));
        const status = after <= 0.001 ? "Issued" : after + 0.001 >= total ? "Paid" : "Partially Paid";
        await connection.query(`UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ?`, [after, status, refund.invoiceId]);
        await connection.query(`UPDATE fee_refunds SET status = 'Paid', paid_at = NOW(), paid_by = ? WHERE id = ?`, [actor, refundId]);
        await connection.commit();
        return NextResponse.json({ message: `Refund ${refund.refundNo} paid. The invoice balance is recalculated.` });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Fee payment action failed:", error);
    return NextResponse.json({ error: "The payment could not be processed." }, { status: 500 });
  }
}
