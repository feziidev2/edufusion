import type { RowDataPacket } from "mysql2";
import { db } from "@/lib/db";
import { round2 } from "@/lib/fee-rules";

export const UNALLOCATED_HEAD = "Unallocated";

export type IncomeFilters = {
  fromDate: string;
  toDate: string;
  campus: string;
  account: string;
  head: string;
  method: string;
  basis: "cash" | "accrual";
};

export type IncomeLine = {
  id: number | null;
  date: string;
  payer: string;
  payerKey: string;
  className: string;
  campus: string;
  method: string;
  account: string;
  reference: string;
  receiptNo: string;
  invoiceNo: string;
  feeType: string;
  allocation: "Recorded" | "Invoice head" | "Proportional" | "Unallocated";
  amount: number;
};

type CashRow = RowDataPacket & {
  id: number;
  date: string;
  payer: string;
  payerKey: string;
  studentName: string;
  className: string;
  campus: string;
  method: string;
  account: string;
  reference: string;
  receiptNo: string;
  invoiceNo: string;
  paymentAmount: string;
  receivedBy: string;
  notes: string;
  invoiceTotal: string;
  invoicePaid: string;
  invoiceStatus: string;
  recordedHead: string | null;
  itemHead: string | null;
  itemAmount: string | null;
  operating: number | null;
};

const isOperating = (head: string) => !/deposit|loan/i.test(head);
const operatingSql = "item.refundable = 0 AND item.fee_type NOT LIKE '%Deposit%' AND item.fee_type NOT LIKE '%Loan%'";

async function cashRows(scope: { filters: IncomeFilters } | { detailId: number; campus: string }) {
  const conditions = ["p.status = 'Posted'", "p.method <> 'Advance'"];
  const values: (string | number)[] = [];
  const campus = "detailId" in scope ? scope.campus : scope.filters.campus;
  if (campus) {
    conditions.push("i.campus = ?");
    values.push(campus);
  }
  if ("detailId" in scope) {
    conditions.push("p.id = ?");
    values.push(scope.detailId);
  } else {
    const { fromDate, toDate, method } = scope.filters;
    conditions.push("p.received_at >= ?", "p.received_at <= CONCAT(?, ' 23:59:59')");
    values.push(fromDate, toDate);
    if (method) {
      conditions.push("p.method = ?");
      values.push(method);
    }
  }

  const [rows] = await db.query<CashRow[]>(
    `WITH payments AS (
       SELECT p.id, p.invoice_id, p.reference, p.received_at, p.posted_at, p.method, p.amount,
              p.received_by, p.notes, i.invoice_no, i.student_name, i.admission_no, i.class_name, i.campus,
              i.total, i.paid_amount, i.status AS invoice_status
         FROM fee_payments p JOIN fee_invoices i ON i.id = p.invoice_id
        WHERE ${conditions.join(" AND ")}
     ), request_matches AS (
       SELECT p.id, IF(COUNT(DISTINCT r.id) = 1, MAX(r.id), NULL) AS request_id,
              IF(COUNT(DISTINCT r.id) = 1 AND COUNT(DISTINCT COALESCE(a.fee_type, '')) = 1,
                 MAX(a.fee_type), NULL) AS fee_type
         FROM payments p
         JOIN fee_payment_allocations a ON a.invoice_id = p.invoice_id AND a.amount = p.amount
         JOIN fee_payment_requests r ON r.id = a.request_id AND r.status = 'Paid'
          AND p.reference = COALESCE(NULLIF(r.provider_reference, ''), NULLIF(r.bank_reference, ''), r.reference)
          AND (p.reference = r.reference OR DATE(r.verified_at) = DATE(COALESCE(p.posted_at, p.received_at)))
        GROUP BY p.id
     )
     SELECT p.id, DATE_FORMAT(p.received_at, '%Y-%m-%d') AS date,
            COALESCE(custom.payer_name, p.student_name) AS payer, p.student_name AS studentName,
            COALESCE(NULLIF(p.admission_no, ''), CONCAT(COALESCE(p.campus, ''), ':', p.student_name)) AS payerKey,
            COALESCE(p.class_name, '') AS className, COALESCE(p.campus, '') AS campus,
            p.method, COALESCE(NULLIF(direct.receiving_account, ''), NULLIF(custom.payment_account, ''), p.method) AS account,
            COALESCE(p.reference, '') AS reference,
            COALESCE(receipt.receipt_no, direct.payment_no, custom.payment_no, '') AS receiptNo,
            p.invoice_no AS invoiceNo, p.amount AS paymentAmount, p.received_by AS receivedBy, p.notes,
            p.total AS invoiceTotal, p.paid_amount AS invoicePaid, p.invoice_status AS invoiceStatus,
            match_row.fee_type AS recordedHead, item.fee_type AS itemHead, item.amount AS itemAmount,
            (${operatingSql}) AS operating
       FROM payments p
       LEFT JOIN fee_direct_payments direct ON direct.payment_no = p.reference
       LEFT JOIN fee_custom_payments custom ON custom.payment_no = p.reference
       LEFT JOIN request_matches match_row ON match_row.id = p.id
       LEFT JOIN fee_receipts receipt ON receipt.request_id = match_row.request_id
       LEFT JOIN fee_invoice_items item ON item.invoice_id = p.invoice_id
      ORDER BY p.received_at DESC, p.id DESC, item.id`,
    values,
  );
  return rows;
}

function allocatePayment(rows: CashRow[]) {
  const payment = rows[0];
  const cents = Math.round(Number(payment.paymentAmount) * 100);
  if (payment.recordedHead) {
    const item = rows.find((row) => row.itemHead === payment.recordedHead);
    return [{
      feeType: payment.recordedHead, amount: cents / 100, allocation: "Recorded" as const,
      operating: item ? Boolean(item.operating) : isOperating(payment.recordedHead),
    }];
  }
  const items = rows.filter((row) => row.itemHead && Number(row.itemAmount) > 0);
  const weight = items.reduce((sum, row) => sum + Math.round(Number(row.itemAmount) * 100), 0);
  if (!weight) return [{ feeType: UNALLOCATED_HEAD, amount: cents / 100, allocation: "Unallocated" as const, operating: true }];
  let cumulative = 0;
  let allocated = 0;
  const totalWeight = BigInt(weight);
  const denominator = BigInt(2) * totalWeight;
  const doubledCents = BigInt(2) * BigInt(Math.abs(cents));
  // Round cumulative shares so the individual lines add up to the payment exactly.
  return items.flatMap((row) => {
    cumulative += Math.round(Number(row.itemAmount) * 100);
    const next = Number((doubledCents * BigInt(cumulative) + totalWeight) / denominator) * Math.sign(cents);
    const amount = (next - allocated) / 100;
    allocated = next;
    return amount === 0 ? [] : [{
      feeType: row.itemHead!, amount, allocation: items.length > 1 ? "Proportional" as const : "Invoice head" as const,
      operating: Boolean(row.operating),
    }];
  });
}

export async function loadIncomeLines(filters: IncomeFilters): Promise<IncomeLine[]> {
  if (filters.basis === "accrual") {
    const [rows] = await db.query<(RowDataPacket & IncomeLine)[]>(
      `SELECT NULL AS id, DATE_FORMAT(i.issue_date, '%Y-%m-%d') AS date, i.student_name AS payer,
              COALESCE(NULLIF(i.admission_no, ''), CONCAT(COALESCE(i.campus, ''), ':', i.student_name)) AS payerKey,
              COALESCE(i.class_name, '') AS className, COALESCE(i.campus, '') AS campus,
              '' AS method, '' AS account, '' AS reference, '' AS receiptNo, i.invoice_no AS invoiceNo,
              item.fee_type AS feeType, item.amount, 'Invoice head' AS allocation
         FROM fee_invoice_items item JOIN fee_invoices i ON i.id = item.invoice_id
        WHERE i.status NOT IN ('Voided', 'Draft') AND i.issue_date BETWEEN ? AND ?
          AND ${operatingSql}
          ${filters.campus ? "AND i.campus = ?" : ""} ${filters.head ? "AND item.fee_type = ?" : ""}
        ORDER BY i.issue_date DESC, i.id DESC, item.id`,
      [filters.fromDate, filters.toDate, ...(filters.campus ? [filters.campus] : []), ...(filters.head ? [filters.head] : [])],
    );
    return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
  }

  const grouped = new Map<number, CashRow[]>();
  for (const row of await cashRows({ filters })) {
    if (filters.account && filters.account !== row.account) continue;
    const group = grouped.get(row.id);
    if (group) group.push(row);
    else grouped.set(row.id, [row]);
  }
  return Array.from(grouped.values()).flatMap((rows) => {
    const { id, date, payer, payerKey, className, campus, method, account, reference, receiptNo, invoiceNo } = rows[0];
    return allocatePayment(rows)
      .filter(({ operating, feeType }) => operating && (!filters.head || feeType === filters.head))
      .map(({ feeType, allocation, amount }) => ({
        id, date, payer, payerKey, className, campus, method, account, reference, receiptNo, invoiceNo, feeType, allocation, amount,
      }));
  });
}

export async function loadIncomeReceipt(detailId: number, campus: string) {
  const rows = await cashRows({ detailId, campus });
  if (!rows.length) return null;
  const row = rows[0];
  const allocations = allocatePayment(rows);
  return {
    payment: {
      id: row.id, amount: Number(row.paymentAmount), method: row.method, account: row.account, reference: row.reference,
      receiptNo: row.receiptNo, receivedAt: row.date, receivedBy: row.receivedBy || "", notes: row.notes || "",
    },
    invoice: {
      invoiceNo: row.invoiceNo, studentName: row.studentName, className: row.className, campus: row.campus,
      total: Number(row.invoiceTotal), paidAmount: Number(row.invoicePaid), status: row.invoiceStatus,
    },
    operatingAmount: round2(allocations.reduce((sum, line) => sum + (line.operating ? line.amount : 0), 0)),
    allocations,
  };
}
