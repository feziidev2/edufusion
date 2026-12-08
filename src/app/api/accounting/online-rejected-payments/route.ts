import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-payments";

/**
 * Online Rejected Payments (PRD: Accounting > Online Rejected Payments).
 *
 * Two tabbed lists of failed / rejected payment requests:
 *   1. Gateway Failed   — method = 'Online Gateway', status = 'Failed' or 'Expired'
 *   2. Rejected Proofs  — manual proof submissions rejected, status = 'Failed'
 *
 * Each row shows: parent, student, transaction reference, amount, failure reason,
 * invoice, and the date. The accountant can:
 *   • Request New Proof — create a fresh payment attempt (old row stays untouched
 *     so the audit trail is unchanged; the new row is the new attempt).
 *   • Contact Parent    — log an office note against the request.
 *   • Reconcile Status  — record that provider settlement was verified. This does
 *     NOT flip the row to Paid with a manual click; provider settlement
 *     verification is required first, after which the request enters normal
 *     verification before it can be marked Paid.
 */

type RejectedRow = {
  id: number;
  reference: string;
  familyCode: string;
  parentName: string;
  parentMobile: string;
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
  failureReason: string;
  createdAt: string;
  submittedAt: string;
  invoiceNo: string | null;
  invoiceTotal: number | null;
  invoicePaid: number | null;
  invoiceStatus: string | null;
  receiptId: number | null;
};

const REQUEST_COLUMNS = `
  r.id, r.parent_account_id AS parentAccountId, r.reference, COALESCE(r.family_code, '') AS familyCode,
  r.admission_no AS admissionNo, r.student_name AS studentName, COALESCE(r.class_name, '') AS className,
  COALESCE(r.campus, '') AS campus, r.method, r.amount, r.status,
  COALESCE(r.provider, '') AS provider, COALESCE(r.provider_reference, '') AS providerReference,
  COALESCE(r.bank_reference, '') AS bankReference, COALESCE(r.proof_note, '') AS proofNote,
  COALESCE(r.office_note, '') AS officeNote, COALESCE(r.failure_reason, '') AS failureReason,
  DATE_FORMAT(r.created_at, '%Y-%m-%d %H:%i') AS createdAt,
  COALESCE(DATE_FORMAT(r.submitted_at, '%Y-%m-%d %H:%i'), '') AS submittedAt,
  COALESCE(r.receipt_id, NULL) AS receiptId
`;

async function listRejected(tab: "gateway" | "proofs"): Promise<RejectedRow[]> {
  let where = "r.status IN ('Failed', 'Expired')";
  if (tab === "gateway") {
    where += " AND r.method = 'Online Gateway'";
  } else {
    where += " AND r.method IN ('Bank Transfer', 'Office Instruction') AND r.status = 'Failed'";
  }

  /* the requests themselves - no joins, so no GROUP BY / only_full_group_by traps */
  const [requestRows] = await db.query(
    `SELECT ${REQUEST_COLUMNS}
       FROM fee_payment_requests r
      WHERE ${where}
      ORDER BY r.id DESC
      LIMIT 200`,
  );
  const rows = requestRows as (RejectedRow & { parentAccountId: number | null; methodRaw: string })[];

  /* every allocation line joins the request to its invoices */
  const [invoiceRows, parentRows] = (await Promise.all([
    db.query(
      `SELECT a.request_id, i.id AS invoiceId, i.invoice_no, i.total, i.paid_amount, i.status
         FROM fee_payment_allocations a
         JOIN fee_invoices i ON i.id = a.invoice_id
        WHERE a.request_id IN (SELECT id FROM fee_payment_requests WHERE ${where.replace(/\br\./g, "")})`,
    ).then(([r]) => r),
    db.query(
      `SELECT id, family_code, full_name, phone FROM parent_accounts`,
    ).then(([r]) => r),
  ])) as [Record<string, unknown>[], Record<string, unknown>[]];

  const invoiceByRequest = new Map<number, Record<string, unknown>>();
  for (const row of invoiceRows) {
    const requestId = Number(row.request_id);
    /* one representative invoice per request - the first allocation */
    if (!invoiceByRequest.has(requestId)) invoiceByRequest.set(requestId, row);
  }
  const parentById = new Map<number, Record<string, unknown>>();
  const parentByFamily = new Map<string, Record<string, unknown>>();
  for (const parent of parentRows) {
    parentById.set(Number(parent.id), parent);
    if (parent.family_code) parentByFamily.set(String(parent.family_code), parent);
  }

  return rows.map((row) => {
    const invoice = invoiceByRequest.get(Number(row.id));
    const parent =
      (row.parentAccountId ? parentById.get(Number(row.parentAccountId)) : undefined) ??
      (row.familyCode ? parentByFamily.get(row.familyCode) : undefined);
    return {
      ...row,
      parentName: String(parent?.full_name ?? ""),
      parentMobile: String(parent?.phone ?? ""),
      invoiceNo: invoice ? String(invoice.invoice_no) : null,
      invoiceTotal: invoice ? Number(invoice.total) || 0 : null,
      invoicePaid: invoice ? Number(invoice.paid_amount) || 0 : null,
      invoiceStatus: invoice ? String(invoice.status ?? "") : null,
      amount: Number(row.amount) || 0,
    };
  });
}


export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const tab = (searchParams.get("tab") ?? "gateway") as "gateway" | "proofs";
  if (tab !== "gateway" && tab !== "proofs") {
    return NextResponse.json({ error: "Invalid tab. Use 'gateway' or 'proofs'." }, { status: 400 });
  }

  const rows = await listRejected(tab);

  const [gatewayCount] = await db.query(
    `SELECT COUNT(*) AS n FROM fee_payment_requests
     WHERE status IN ('Failed', 'Expired') AND method = 'Online Gateway'`,
  );
  const [proofsCount] = await db.query(
    `SELECT COUNT(*) AS n FROM fee_payment_requests
     WHERE status = 'Failed' AND method IN ('Bank Transfer', 'Office Instruction')`,
  );

  return NextResponse.json({
    tab,
    rows,
    counts: {
      gateway: Number((gatewayCount as { n: number }[])[0]?.n) || 0,
      proofs: Number((proofsCount as { n: number }[])[0]?.n) || 0,
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }

  const action = String(body.action ?? "");
  const id = Number(body.id);
  if (!id) {
    return NextResponse.json({ error: "No request selected." }, { status: 400 });
  }

  const actor = user.name ?? user.email ?? "accountant";
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    if (action === "request-new-proof") {
      const [existing] = await connection.query(
        `SELECT * FROM fee_payment_requests WHERE id = ? LIMIT 1`,
        [id],
      );
      const existingRow = (existing as {
        id: number;
        reference: string;
        family_code: string | null;
        parent_account_id: number | null;
        admission_no: string;
        student_name: string;
        class_name: string | null;
        campus: string | null;
        method: string;
        amount: number;
        provider: string | null;
        provider_reference: string | null;
        bank_reference: string | null;
        failure_reason: string | null;
      }[])[0];
      if (!existingRow) {
        return NextResponse.json({ error: "That request could not be found." }, { status: 404 });
      }

      const originalRef = String(existingRow.reference);
      /* reference is varchar(32): trim the base so the suffix always fits */
      const newRef = `${originalRef.slice(0, 18)}-CORR-${Date.now().toString(36)}`.slice(0, 32);
      await connection.query(
        `INSERT INTO fee_payment_requests
           (reference, family_code, parent_account_id, admission_no, student_name,
            class_name, campus, method, amount, status, provider, provider_reference,
            bank_reference, proof_note, office_note, failure_reason, created_by,
            submitted_at, receipt_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        [
          newRef,
          existingRow.family_code,
          existingRow.parent_account_id,
          existingRow.admission_no,
          existingRow.student_name,
          existingRow.class_name,
          existingRow.campus,
          existingRow.method,
          existingRow.amount,
          existingRow.provider,
          existingRow.provider_reference,
          existingRow.bank_reference,
          "Corrected proof submitted; see original failure reason.",
          `New attempt for rejected request ${originalRef} by ${actor}.`,
          existingRow.failure_reason,
          actor,
        ],
      );
      await connection.commit();
      return NextResponse.json({
        message: `New payment attempt ${newRef} created. The original ${originalRef} is unchanged for audit.`,
        newReference: newRef,
      });
    }

    if (action === "contact-parent") {
      const note = text(body.note, 500);
      if (!note) {
        return NextResponse.json({ error: "A contact note is required." }, { status: 400 });
      }
      await connection.query(
        `UPDATE fee_payment_requests
          SET office_note = LEFT(CONCAT(COALESCE(office_note, ''), '\n[', DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i'), '] ', ?), 255)
          WHERE id = ?`,
        [`Contacted parent: ${note} — ${actor}`, id],
      );
      await connection.commit();
      return NextResponse.json({ message: "Parent contact logged." });
    }

    if (action === "reconcile") {
      const providerNote = text(body.providerNote, 255);
      if (!providerNote) {
        return NextResponse.json({ error: "Provider settlement verification note is required." }, { status: 400 });
      }
      await connection.query(
        `UPDATE fee_payment_requests
          SET office_note = LEFT(CONCAT(COALESCE(office_note, ''), '\n[', DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i'), '] Reconciled after provider settlement verification: ', ?), 255),
              status = 'Pending Verification',
              verified_by = ?,
              verified_at = NOW()
          WHERE id = ? AND status IN ('Failed', 'Expired')`,
        [`Provider settlement verified: ${providerNote} — ${actor}`, actor, id],
      );
      await connection.query(
        `INSERT INTO fee_payment_events
           (event_key, request_id, source, outcome, amount, payload, actor)
         VALUES (?, ?, 'Office Verification', 'Applied', NULL, ?, ?)`,
        [`reconcile-${id}-${Date.now()}`, id, `Reconcile by ${actor}: ${providerNote}`, actor],
      );
      await connection.commit();
      return NextResponse.json({
        message: "Reconciled after provider settlement verification. The request now awaits normal verification before it can be marked Paid.",
      });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error("Online rejected payments action failed:", error);
    return NextResponse.json({ error: "The action could not be completed." }, { status: 500 });
  } finally {
    connection.release();
  }
}

