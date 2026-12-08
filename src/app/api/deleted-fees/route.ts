import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { billingEntries, isBalanced, text, round2 } from "@/lib/fee-rules";
import { campusScope } from "@/lib/campus-scope";
import { pickQuery, rawQuery } from "@/lib/query-params";
import { isoDate } from "@/lib/admission-inquiries";

/**
 * Deleted Fees (PRD: accounting > deleted fees).
 *
 *   "Filters: student, date, fee head, void/reversal actor > cancelled draft
 *    fees aur issued void/credit adjustments inspect > reason/history
 *    dekhein. Unpaid draft restore permissions ke saath possible; posted
 *    voided invoice restore ke bajaye controlled new adjustment/document
 *    banayein. Paid fee ko delete karke payment orphan na ho."
 *
 * What the route does, and refuses to do:
 *
 *   - It lists draft invoices, voided invoices, and credit adjustments.
 *     Drafts assigned to a billing run are inspected here and issued through billing.
 *     Archive records keep their reason and history:
 *     the void metadata on the invoice row, the adjustment's
 *     requested/approved/applied trail, and the fee_deleted_fee_actions
 *     audit rows this screen writes.
 *   - A DRAFT can be restored back to Issued - but only with admin
 *     permission, only while it is still unpaid. ANY payment row against it
 *     blocks the restore: money must never be orphaned by resurrecting a
 *     cancelled bill.
 *   - A POSTED (voided) invoice is never brought back. The controlled
 *     correction is a NEW replacement draft document: a fresh invoice in
 *     Draft status that copies the voided one's charge lines, references the
 *     voided number in its notes, and needs the normal issue flow from
 *     there. The voided invoice itself stays voided.
 *   - Nothing on this screen deletes anything, and a voided invoice with
 *     received money cannot even raise a replacement until that money has
 *     been corrected.
 */

const CREDIT_ADJUSTMENTS = "a.type IN ('Credit Adjustment', 'Reversal')";
const LISTED_FEE = "i.status IN ('Draft', 'Voided')";
const INSPECTABLE_FEE = `(${LISTED_FEE} OR EXISTS (
  SELECT 1 FROM fee_adjustments a WHERE a.invoice_id = i.id AND ${CREDIT_ADJUSTMENTS}
))`;
const ACTIONABLE_FEE = `(i.status = 'Voided' OR (
  i.status = 'Draft' AND i.issued_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM fee_billing_job_records r WHERE r.invoice_id = i.id
  )
))`;
const BILLING_JOB_ID = "(SELECT r.job_id FROM fee_billing_job_records r WHERE r.invoice_id = i.id ORDER BY r.id DESC LIMIT 1)";
const FEE_HEAD_MATCH = `(EXISTS (SELECT 1 FROM fee_charges c WHERE c.invoice_id = i.id AND c.fee_head = ?)
  OR EXISTS (SELECT 1 FROM fee_invoice_items l WHERE l.invoice_id = i.id AND l.fee_type = ?))`;

function feeActionGuards(invoice: {
  status: unknown; paid: unknown; admissionNo: unknown; reviewJobId?: unknown; issuedAt?: unknown;
}, role: string, paymentCount: number, openPayments: number, hasReplacement: boolean) {
  const draft = invoice.status === "Draft";
  const voided = invoice.status === "Voided";
  const hasPaidBalance = Number(invoice.paid) > 0.005;
  const roleBlock = role === "admin" ? "" : "An administrator must perform this action.";
  const restoreBlock = draft ? (invoice.reviewJobId
    ? "This draft is part of a billing run. Open Billing Review to continue."
    : invoice.issuedAt ? "This draft has already been issued."
    : roleBlock || (paymentCount || hasPaidBalance
    ? "This draft has payment records or a paid balance and cannot be restored."
    : "")) : "";
  const redraftBlock = voided ? roleBlock || (hasReplacement
    ? "A replacement already exists for this invoice. Check the action history."
    : openPayments || hasPaidBalance ? "Settle the outstanding payment through a refund or adjustment before creating a replacement."
    : !invoice.admissionNo ? "A replacement requires an invoice linked to a student." : "") : "";
  return {
    isDraft: draft,
    canRestore: draft && !restoreBlock,
    restoreBlock,
    canRedraft: voided && !redraftBlock,
    redraftBlock,
  };
}

function addSearch(conditions: string[], values: (string | number)[], search: string, includeAdjustment = false) {
  const columns = ["i.admission_no", "i.student_name", "i.invoice_no"];
  if (includeAdjustment) columns.push("a.adjustment_no");
  for (const word of search.split(/\s+/).filter(Boolean)) {
    const match = `%${word.replace(/[!%_]/g, "!$&")}%`;
    conditions.push(`(${columns.map((column) => `${column} LIKE ? ESCAPE '!'`).join(" OR ")})`);
    values.push(...columns.map(() => match));
  }
}

async function recordBilling(connection: Awaited<ReturnType<typeof db.getConnection>>, invoice: {
  id: number; invoiceNo: string; admissionNo: string | null; total: number; tax_amount: number;
}, actor: string) {
  const entries = billingEntries(Number(invoice.total), Number(invoice.tax_amount));
  if (!isBalanced(entries)) throw new Error("Unbalanced invoice entries");
  for (const entry of entries) {
    await connection.query(
      `INSERT INTO fee_ledger_entries
        (txn_type, txn_ref, account_code, debit, credit, invoice_id, admission_no, description, created_by)
       VALUES ('Billing', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [invoice.invoiceNo, entry.accountCode, entry.debit, entry.credit, invoice.id, invoice.admissionNo, entry.description, actor],
    );
  }
}

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function loadDeadInvoices(request: Request, filters: { student: string; from: string | null; to: string | null; head: string; actor: string }) {
  const scope = campusScope(request, "i.campus");
  const conditions = [LISTED_FEE];
  const values: (string | number)[] = [];
  if (scope.sql) {
    conditions.push(scope.sql);
    values.push(...scope.values);
  }
  addSearch(conditions, values, filters.student);
  if (filters.from || filters.to) {
    /* Use the void date for voided invoices and the creation date for drafts. */
    conditions.push("DATE(COALESCE(i.voided_at, i.created_at)) >= ?");
    values.push(filters.from || "1970-01-01");
    conditions.push("DATE(COALESCE(i.voided_at, i.created_at)) <= ?");
    values.push(filters.to || "2999-12-31");
  }
  if (filters.head) {
    conditions.push(FEE_HEAD_MATCH);
    values.push(filters.head, filters.head);
  }
  if (filters.actor) {
    conditions.push("(i.created_by LIKE ? OR i.voided_by LIKE ? OR EXISTS (SELECT 1 FROM fee_adjustments a WHERE a.invoice_id = i.id AND (a.requested_by LIKE ? OR a.approved_by LIKE ?)))");
    const like = `%${filters.actor}%`;
    values.push(like, like, like, like);
  }
  const [rows] = await db.query(
    `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
            COALESCE(i.class_name, '') AS className, COALESCE(i.campus, '') AS campus,
            COALESCE(DATE_FORMAT(i.issue_date, '%Y-%m-%d'), '') AS issueDate,
            i.total, i.paid_amount AS paid, i.status,
            CASE WHEN i.status = 'Draft' THEN ${BILLING_JOB_ID} END AS reviewJobId,
            COALESCE(i.notes, '') AS notes, COALESCE(i.created_by, '') AS createdBy,
            DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i') AS createdAt,
            COALESCE(DATE_FORMAT(i.voided_at, '%Y-%m-%d %H:%i'), '') AS voidedAt,
            COALESCE(i.voided_by, '') AS voidedBy, COALESCE(i.void_reason, '') AS voidReason,
            (SELECT COALESCE(SUM(c.net_amount), 0) FROM fee_charges c WHERE c.invoice_id = i.id) AS chargesTotal,
            (SELECT COUNT(*) FROM fee_payments p WHERE p.invoice_id = i.id) AS paymentRows,
            (SELECT COALESCE(SUM(p.amount), 0) FROM fee_payments p WHERE p.invoice_id = i.id AND p.status = 'Posted') AS postedAmount
       FROM fee_invoices i
      WHERE ${conditions.join(" AND ")}
      ORDER BY COALESCE(i.voided_at, i.created_at) DESC
      LIMIT 200`,
    values,
  );
  return rows as Record<string, unknown>[];
}

/** a dead invoice's charges, so the reason/history panel can show the heads */
async function loadCharges(invoiceId: number) {
  const [rows] = await db.query(
    `SELECT fee_head, charge_type AS chargeType, amount, discount_amount AS discount, net_amount AS net,
            COALESCE(service_month, '') AS serviceMonth, created_by AS createdBy
       FROM fee_charges WHERE invoice_id = ? ORDER BY id`,
    [invoiceId],
  );
  if ((rows as unknown[]).length) return rows;
  const [legacy] = await db.query(
    `SELECT fee_type AS fee_head, 'Invoice item' AS chargeType, amount, 0 AS discount, amount AS net,
            '' AS serviceMonth FROM fee_invoice_items WHERE invoice_id = ? ORDER BY id`,
    [invoiceId],
  );
  return legacy;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const query = rawQuery(request);
  const scope = campusScope(request, "i.campus");

  /* -------- the inspect detail for one dead fee -------- */
  if (pickQuery(query, "view") === "detail") {
    const id = Number(pickQuery(query, "id"));
    if (!Number.isSafeInteger(id) || id < 1) return NextResponse.json({ error: "Choose an archived invoice." }, { status: 400 });
    const [invoiceRows] = await db.query(
      `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
              COALESCE(i.class_name, '') AS className, COALESCE(i.campus, '') AS campus,
              COALESCE(DATE_FORMAT(i.issue_date, '%Y-%m-%d'), '') AS issueDate,
              i.total, i.paid_amount AS paid, i.status, i.issued_at AS issuedAt, COALESCE(i.notes, '') AS notes,
              CASE WHEN i.status = 'Draft' THEN ${BILLING_JOB_ID} END AS reviewJobId,
              COALESCE(i.created_by, '') AS createdBy, DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i') AS createdAt,
              COALESCE(DATE_FORMAT(i.voided_at, '%Y-%m-%d %H:%i'), '') AS voidedAt,
              COALESCE(i.voided_by, '') AS voidedBy, COALESCE(i.void_reason, '') AS voidReason
         FROM fee_invoices i
        WHERE i.id = ? AND ${INSPECTABLE_FEE}${scope.sql ? ` AND ${scope.sql}` : ""}`,
      [id, ...scope.values],
    );
    const invoice = (invoiceRows as Record<string, unknown>[])[0];
    if (!invoice) return NextResponse.json({ error: "That invoice is outside the selected campus or the searchable records." }, { status: 404 });

    const charges = await loadCharges(id);
    const [paymentRows] = await db.query(
      `SELECT reference, amount, method, status,
              COALESCE(DATE_FORMAT(received_at, '%Y-%m-%d'), '') AS receivedAt
         FROM fee_payments WHERE invoice_id = ? ORDER BY id`,
      [id],
    );
    const [adjustmentRows] = await db.query(
      `SELECT adjustment_no AS adjustmentNo, type, amount, reason, status,
              COALESCE(requested_by, '') AS requestedBy, COALESCE(DATE_FORMAT(requested_at, '%Y-%m-%d %H:%i'), '') AS requestedAt,
              COALESCE(approved_by, '') AS approvedBy, COALESCE(DATE_FORMAT(applied_at, '%Y-%m-%d %H:%i'), '') AS appliedAt
         FROM fee_adjustments WHERE invoice_id = ? ORDER BY id`,
      [id],
    );
    const [actionRows] = await db.query(
      `SELECT action, reason, COALESCE(result_invoice_no, '') AS resultInvoiceNo, actor,
              DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i') AS createdAt,
              COALESCE(r.status, '') AS resultStatus,
              (SELECT jr.job_id FROM fee_billing_job_records jr WHERE jr.invoice_id = r.id ORDER BY jr.id DESC LIMIT 1) AS resultJobId
         FROM fee_deleted_fee_actions a LEFT JOIN fee_invoices r ON r.invoice_no = a.result_invoice_no
        WHERE a.invoice_id = ? ORDER BY a.id DESC`,
      [id],
    );

    const payments = paymentRows as Record<string, unknown>[];
    const openPayments = payments.filter((row) => row.status === "Posted" || row.status === "Pending Verification");
    const hasReplacement = (actionRows as { action: string; resultStatus: string }[]).some(
      (row) => row.action === "Redrafted" && row.resultStatus !== "" && row.resultStatus !== "Voided",
    );
    return NextResponse.json({
      invoice,
      charges,
      payments,
      adjustments: adjustmentRows,
      history: actionRows,
      guards: feeActionGuards({
        status: invoice.status, paid: invoice.paid, admissionNo: invoice.admissionNo,
        reviewJobId: invoice.reviewJobId, issuedAt: invoice.issuedAt,
      }, user.role, payments.length, openPayments.length, hasReplacement),
    });
  }

  /* -------- the filtered list of dead fees + adjustments -------- */
  const filters = {
    student: text(pickQuery(query, "student"), 60),
    from: isoDate(pickQuery(query, "from")),
    to: isoDate(pickQuery(query, "to")),
    head: text(pickQuery(query, "head"), 120),
    actor: text(pickQuery(query, "actor"), 100),
  };
  if (filters.from && filters.to && filters.from > filters.to) {
    return NextResponse.json({ error: "The end date must be on or after the start date." }, { status: 400 });
  }
  const invoiceRows = await loadDeadInvoices(request, filters);

  /* credit adjustments answering dead/posted invoices */
  const adjustmentConditions = [CREDIT_ADJUSTMENTS];
  const adjustmentValues: (string | number)[] = [...scope.values];
  if (scope.sql) adjustmentConditions.push(scope.sql);
  addSearch(adjustmentConditions, adjustmentValues, filters.student, true);
  if (filters.from || filters.to) {
    adjustmentConditions.push("DATE(COALESCE(a.applied_at, a.requested_at)) >= ?");
    adjustmentValues.push(filters.from || "1970-01-01");
    adjustmentConditions.push("DATE(COALESCE(a.applied_at, a.requested_at)) <= ?");
    adjustmentValues.push(filters.to || "2999-12-31");
  }
  if (filters.head) {
    adjustmentConditions.push(FEE_HEAD_MATCH);
    adjustmentValues.push(filters.head, filters.head);
  }
  if (filters.actor) {
    adjustmentConditions.push("(a.requested_by LIKE ? OR a.approved_by LIKE ?)");
    const like = `%${filters.actor}%`;
    adjustmentValues.push(like, like);
  }
  const [adjustmentRows] = await db.query(
    `SELECT a.id, a.adjustment_no AS adjustmentNo, a.type, a.status, a.amount, a.reason,
            i.id AS invoiceId, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo,
            i.student_name AS studentName, i.status AS invoiceStatus,
            COALESCE(a.requested_by, '') AS requestedBy,
            COALESCE(DATE_FORMAT(a.requested_at, '%Y-%m-%d %H:%i'), '') AS requestedAt,
            COALESCE(a.approved_by, '') AS approvedBy,
            COALESCE(DATE_FORMAT(a.applied_at, '%Y-%m-%d %H:%i'), '') AS appliedAt
       FROM fee_adjustments a
       JOIN fee_invoices i ON i.id = a.invoice_id
      WHERE ${adjustmentConditions.join(" AND ")}
      ORDER BY COALESCE(a.applied_at, a.requested_at) DESC
      LIMIT 200`,
    adjustmentValues,
  );

  /* the filter-option sets, drawn from the dead fees themselves */
  const archiveWhere = `${INSPECTABLE_FEE}${scope.sql ? ` AND ${scope.sql}` : ""}`;
  const [[headRows], [actorRows]] = await Promise.all([
    db.query(
      `SELECT c.fee_head AS name FROM fee_charges c JOIN fee_invoices i ON i.id = c.invoice_id WHERE ${archiveWhere}
       UNION SELECT l.fee_type FROM fee_invoice_items l JOIN fee_invoices i ON i.id = l.invoice_id WHERE ${archiveWhere}
       ORDER BY name`,
      [...scope.values, ...scope.values],
    ),
    db.query(
      `SELECT DISTINCT i.created_by, i.voided_by, a.requested_by, a.approved_by
         FROM fee_invoices i LEFT JOIN fee_adjustments a ON a.invoice_id = i.id AND ${CREDIT_ADJUSTMENTS}
        WHERE ${archiveWhere}`,
      scope.values,
    ),
  ]);
  const actors = new Set((actorRows as Record<string, string | null>[]).flatMap((row) =>
    Object.values(row).filter((actor): actor is string => Boolean(actor)),
  ));

  const invoices = invoiceRows as {
    id: number;
    invoiceNo: string;
    studentName: string;
    admissionNo: string;
    className: string;
    campus: string;
    status: string;
    total: number;
    paid: number;
    postedAmount: number;
    paymentRows: number;
    voidedAt: string;
    voidedBy: string;
    voidReason: string;
    createdAt: string;
    createdBy: string;
    notes: string;
    chargesTotal: number;
  }[];

  return NextResponse.json({
    drafts: invoices.filter((row) => row.status === "Draft"),
    voided: invoices.filter((row) => row.status === "Voided"),
    adjustments: adjustmentRows,
    options: {
      heads: (headRows as { name: string }[]).map((row) => row.name),
      actors: Array.from(actors).sort(),
    },
    counters: {
      drafts: invoices.filter((row) => row.status === "Draft").length,
      voided: invoices.filter((row) => row.status === "Voided").length,
      adjustments: (adjustmentRows as unknown[]).length,
      moneyOnDeadFees: round2(
        invoices.reduce((sum, row) => sum + Math.max(Number(row.paid), Number(row.postedAmount)), 0),
      ),
    },
    userRole: user.role,
    today: todayIso(),
  });
}

const REASON_MAX = 255;

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Restoring or replacing a fee requires administrator permission." }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const kind = body?.kind;
  const invoiceId = Number(body?.invoiceId);
  const reason = text(body?.reason, REASON_MAX);
  if (kind !== "restore" && kind !== "redraft") return NextResponse.json({ error: "Choose a valid action." }, { status: 400 });
  if (!Number.isSafeInteger(invoiceId) || invoiceId < 1) return NextResponse.json({ error: "Choose a fee to act on." }, { status: 400 });
  if (!reason) return NextResponse.json({ error: "Enter a reason for this action." }, { status: 400 });

  const actor = text(user.name || user.email || "admin", 100);
  const scope = campusScope(request, "i.campus");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [invoiceRows] = await connection.query(
      `SELECT i.id, i.invoice_no AS invoiceNo, i.admission_no AS admissionNo, i.student_name AS studentName,
              i.total, i.tax_amount, i.paid_amount AS paid, i.status
         FROM fee_invoices i WHERE i.id = ? AND ${ACTIONABLE_FEE}${scope.sql ? ` AND ${scope.sql}` : ""} FOR UPDATE`,
      [invoiceId, ...scope.values],
    );
    const invoice = (invoiceRows as {
      id: number; invoiceNo: string; admissionNo: string | null; studentName: string;
      total: number; tax_amount: number; paid: number; status: string;
    }[])[0];
    if (!invoice) {
      await connection.rollback();
      return NextResponse.json({ error: "That fee is outside the archive or the selected campus." }, { status: 404 });
    }

    const [payments] = await connection.query("SELECT status FROM fee_payments WHERE invoice_id = ? FOR UPDATE", [invoiceId]);
    const paymentRows = payments as { status: string }[];
    const openPayments = paymentRows.filter((row) => row.status === "Posted" || row.status === "Pending Verification").length;
    const [replacements] = await connection.query(
      `SELECT r.id FROM fee_deleted_fee_actions a JOIN fee_invoices r ON r.invoice_no = a.result_invoice_no
        WHERE a.invoice_id = ? AND a.action = 'Redrafted' AND r.status <> 'Voided' LIMIT 1`,
      [invoiceId],
    );
    const guards = feeActionGuards(invoice, user.role, paymentRows.length, openPayments, (replacements as unknown[]).length > 0);

    if (kind === "restore") {
      if (!guards.canRestore) {
        await connection.rollback();
        return NextResponse.json({ error: guards.isDraft ? guards.restoreBlock : "Restoration is only available for a recoverable draft." }, { status: 409 });
      }
      await connection.query(
        `UPDATE fee_invoices SET status = 'Issued', issued_at = NOW(), issued_by = ?,
                due_date = COALESCE(due_date, issue_date) WHERE id = ?`,
        [actor, invoiceId],
      );
      const [ledger] = await connection.query(
        "SELECT id FROM fee_ledger_entries WHERE invoice_id = ? AND txn_type = 'Billing' LIMIT 1",
        [invoiceId],
      );
      if (!(ledger as unknown[]).length) await recordBilling(connection, invoice, actor);
      await connection.query(
        "INSERT INTO fee_deleted_fee_actions (invoice_id, invoice_no, action, reason, actor) VALUES (?, ?, 'Restored', ?, ?)",
        [invoiceId, invoice.invoiceNo, reason, actor],
      );
      await connection.commit();
      return NextResponse.json({ message: `Draft ${invoice.invoiceNo} restored to Issued.` });
    }

    if (!guards.canRedraft) {
      await connection.rollback();
      return NextResponse.json({ error: guards.isDraft ? "Choose a voided invoice to create a replacement." : guards.redraftBlock }, { status: 409 });
    }

    const [created] = await connection.query(
      `INSERT INTO fee_invoices
         (invoice_no, admission_no, student_name, class_name, campus, session_name,
          issue_date, due_date, subtotal, discount, tax_amount, total, paid_amount, status, notes, created_by)
       SELECT ?, admission_no, student_name, class_name, campus, session_name,
              CURDATE(), GREATEST(COALESCE(due_date, CURDATE()), CURDATE()),
              subtotal, discount, tax_amount, total, 0, 'Draft', ?, ?
         FROM fee_invoices WHERE id = ?`,
      [
        `TMP-${randomUUID().replace(/-/g, "").slice(0, 24)}`,
        `Replacement draft for voided ${invoice.invoiceNo} - ${reason}`.slice(0, 255),
        actor,
        invoiceId,
      ],
    );
    const replacementId = Number((created as { insertId: number }).insertId);
    const replacementNo = `INV-RPL-${String(replacementId).padStart(5, "0")}`;
    await connection.query("UPDATE fee_invoices SET invoice_no = ? WHERE id = ?", [replacementNo, replacementId]);

    await connection.query(
      `INSERT INTO fee_charges
         (invoice_id, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
          fee_head, charge_type, service_period_start, service_period_end, service_month, due_date,
          quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount,
          dup_key, unique_reference, head_code, is_opening, migration_reference, concession_id, created_by)
       SELECT ?, admission_no, student_name, class_name, section_name, campus, session_name, enrollment_id,
              fee_head, charge_type, service_period_start, service_period_end, service_month, GREATEST(due_date, CURDATE()),
              quantity, unit_amount, amount, discount_amount, tax_name, tax_rate, tax_amount, net_amount,
              dup_key, CONCAT('RPL-', ?, '-', id), head_code, is_opening, migration_reference, concession_id, ?
         FROM fee_charges WHERE invoice_id = ?`,
      [replacementId, replacementId, actor, invoiceId],
    );
    await connection.query(
      `INSERT INTO fee_invoice_items (invoice_id, fee_type, description, amount, refundable)
       SELECT ?, fee_type, description, amount, refundable FROM fee_invoice_items WHERE invoice_id = ?`,
      [replacementId, invoiceId],
    );

    const [job] = await connection.query(
      `INSERT INTO fee_billing_jobs
         (campus, session_name, billing_month, issue_date, due_date, class_name, job_kind,
          reference, status, total_records, success_count, notes, created_by)
       SELECT COALESCE(campus, ''), COALESCE(session_name, ''), DATE_FORMAT(issue_date, '%Y-%m'), issue_date,
              due_date, class_name, 'Custom', ?, 'Review', 1, 1, notes, created_by
         FROM fee_invoices WHERE id = ?`,
      [invoice.invoiceNo, replacementId],
    );
    const jobId = Number((job as { insertId: number }).insertId);
    await connection.query(
      `INSERT INTO fee_billing_job_records (job_id, admission_no, student_name, status, invoice_id, invoice_no)
       VALUES (?, ?, ?, 'Success', ?, ?)`,
      [jobId, invoice.admissionNo, invoice.studentName, replacementId, replacementNo],
    );
    await recordBilling(connection, { ...invoice, id: replacementId, invoiceNo: replacementNo }, actor);
    await connection.query(
      `INSERT INTO fee_deleted_fee_actions (invoice_id, invoice_no, action, reason, result_invoice_no, actor)
       VALUES (?, ?, 'Redrafted', ?, ?, ?)`,
      [invoiceId, invoice.invoiceNo, reason, replacementNo, actor],
    );
    await connection.commit();
    return NextResponse.json({
      message: `Replacement draft ${replacementNo} is ready for billing review (job #${jobId}).`,
      replacementNo,
      jobId,
    });
  } catch (error) {
    await connection.rollback();
    console.error("Deleted fees action failed:", error);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  } finally {
    connection.release();
  }
}
