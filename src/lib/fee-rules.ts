/**
 * The financial rules that apply to EVERY fee screen (PRD modules 17-18).
 *
 * Safe to import from the screen and from the API routes.
 *
 * WHY THIS FILE EXISTS
 *
 * The rules are not decoration and they are not per screen. A parent, an
 * accountant and a bulk billing job must all say the same thing about what
 * "Overdue" means, what a receipt proves, and what the outstanding balance
 * of a student is. If each screen worked it out for itself, they would
 * disagree, and the disagreement would show up as money.
 *
 * So every rule is written once, here.
 *
 * THE RULES
 *
 * 1. INVOICE STATUS: Draft, Issued, Partially Paid, Paid, Overdue, Voided.
 *    Overdue is DERIVED from the due date and the remaining balance. It is
 *    never stored, so it can never drift: a bill that is not due, or that
 *    is fully paid, is not overdue whatever the row says.
 *
 * 2. PAYMENT STATUS: Pending Verification, Posted, Rejected, Reversed,
 *    Refunded. Only POSTED money counts.
 *
 * 3. A RECEIPT IS THE PROOF OF A POSTED PAYMENT. An invoice is a bill.
 *
 * 4. EVERY FEE LINE carries student, enrollment, fee head, service
 *    period, amount, approved discount, tax when configured, due date.
 *
 * 5. OPENING DUES carry a migration reference.
 *
 * 6. STUDENT OUTSTANDING = issued charges - posted credit adjustments -
 *    allocated net payments.
 *
 * 7. AN UNALLOCATED ADVANCE IS A LIABILITY. It reduces nothing until it is
 *    applied to an invoice.
 *
 * 8. THE SAME CHARGE CANNOT BE GENERATED TWICE for the same student, fee
 *    head, service period and charge type. A legitimate extra charge
 *    carries an explicit unique reference.
 *
 * 9. A POSTED INVOICE OR PAYMENT IS NEVER DELETED AND NEVER OVERWRITTEN.
 *    It is corrected with an adjustment, a reversal or a refund.
 *
 * 10. EVERY TRANSACTION LEAVES BALANCED LEDGER ENTRIES.
 */

export const INVOICE_STATUSES = [
  "Draft",
  "Issued",
  "Partially Paid",
  "Paid",
  "Overdue",
  "Voided",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "Pending Verification",
  "Posted",
  "Rejected",
  "Reversed",
  "Refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const ADVANCE_STATUSES = ["Unallocated", "Partially Allocated", "Allocated"] as const;

export const CHARGE_TYPES = [
  "Tuition",
  "Transport",
  "Admission",
  "Library",
  "Exam",
  "Other",
  "Opening Dues",
] as const;
export type ChargeType = (typeof CHARGE_TYPES)[number];

export const ADJUSTMENT_TYPES = [
  "Credit Adjustment",
  "Debit Adjustment",
  "Reversal",
  "Refund",
] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

export function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** "2026-10" for a YYYY-MM-DD string. */
export function monthKey(value: string): string {
  return value.length >= 7 ? value.slice(0, 7) : value;
}

/** The first and the last day of a YYYY-MM month. */
export function monthRange(month: string): { start: string; end: string } {
  const [year, m] = month.split("-").map(Number);
  const last = new Date(year, m, 0).getDate();
  return {
    start: `${month}-01`,
    end: `${month}-${String(last).padStart(2, "0")}`,
  };
}

/**
 * THE DERIVED STATUS.
 *
 * An invoice is Overdue when it is due, it is not settled, and it is not a
 * draft. Overdue is never written to the row: it is computed here so that
 * a bill stops being overdue the moment it is paid, with no job to run.
 */
export function deriveInvoiceStatus(invoice: {
  status: string;
  dueDate: string;
  total: number;
  paidAmount: number;
  creditAdjustments: number;
  today: string;
}): InvoiceStatus {
  const stored = invoice.status as InvoiceStatus;
  if (stored === "Voided") return "Voided";
  if (stored === "Draft") return "Draft";

  const settled = round2(invoice.total - invoice.creditAdjustments);
  const outstanding = round2(settled - invoice.paidAmount);

  if (outstanding <= 0.001) return "Paid";
  if (invoice.paidAmount > 0.001) {
    // A part payment on a bill that is now past its date is still overdue:
    // money is still owed.
    if (invoice.dueDate && invoice.dueDate < invoice.today) return "Overdue";
    return "Partially Paid";
  }
  if (invoice.dueDate && invoice.dueDate < invoice.today) return "Overdue";
  return "Issued";
}

/**
 * STUDENT OUTSTANDING
 *
 *   issued charges
 *     - posted credit adjustments
 *     - allocated net payments
 *
 * An unallocated advance is NOT in this number. It is a liability the
 * school holds, and it only becomes a reduction when it is applied to an
 * invoice.
 */
export function outstandingFor(input: {
  issuedCharges: number;
  creditAdjustments: number;
  allocatedPayments: number;
}): number {
  return round2(
    Math.max(0, round2(input.issuedCharges - input.creditAdjustments) - input.allocatedPayments),
  );
}

/** What an unallocated advance is worth, and how much of it is still free. */
export function advanceBalance(advance: {
  amount: number;
  allocated: number;
}): { unallocated: number; status: string } {
  const unallocated = round2(Math.max(0, round2(advance.amount) - advance.allocated));
  const status = unallocated <= 0.001 ? "Allocated" : advance.allocated > 0 ? "Partially Allocated" : "Unallocated";
  return { unallocated, status };
}

/**
 * THE DUPLICATE KEY.
 *
 * The same student, fee head, service period and charge type is the same
 * charge. A second one is a mistake unless it carries a unique reference,
 * and that is the only way to say "yes, this one really is extra".
 */
export function duplicateKey(input: {
  admissionNo: string;
  feeHead: string;
  servicePeriodStart: string;
  servicePeriodEnd: string;
  chargeType: string;
}): string {
  return [
    input.admissionNo,
    input.feeHead.trim().toLowerCase(),
    input.servicePeriodStart,
    input.servicePeriodEnd,
    input.chargeType,
  ].join("|");
}

/** The line of a charge: student, enrollment, fee head, period, money, due date. */
export type FeeLine = {
  admissionNo: string;
  studentName: string;
  enrollmentId: number | null;
  feeHead: string;
  chargeType: ChargeType;
  servicePeriodStart: string;
  servicePeriodEnd: string;
  serviceMonth: string;
  quantity: number;
  unitAmount: number;
  amount: number;
  discountAmount: number;
  taxName: string;
  taxRate: number;
  taxAmount: number;
  netAmount: number;
  dueDate: string;
  uniqueReference: string;
  isOpening: boolean;
  migrationReference: string;
};

/** The money on one line, with the discount and the tax worked out. */
export function computeLine(input: {
  quantity: number;
  unitAmount: number;
  discountAmount: number;
  taxRate: number;
}): { amount: number; taxAmount: number; netAmount: number } {
  const amount = round2(input.quantity * input.unitAmount);
  const taxable = Math.max(0, round2(amount - input.discountAmount));
  const taxAmount = round2((taxable * (input.taxRate || 0)) / 100);
  return { amount, taxAmount, netAmount: round2(taxable + taxAmount) };
}

/**
 * THE LEDGER.
 *
 * Every transaction leaves entries that add up. The helper builds them, so
 * a billing run and a collection cannot drift apart.
 */
export type LedgerEntry = {
  accountCode: string;
  debit: number;
  credit: number;
  description: string;
};

export function billingEntries(amount: number, taxAmount = 0): LedgerEntry[] {
  const total = round2(amount);
  const rows: LedgerEntry[] = [{ accountCode: "Fee Receivable", debit: total, credit: 0, description: "Fee billed" }];
  if (taxAmount > 0) {
    rows.push({ accountCode: "Tax Payable", debit: 0, credit: round2(taxAmount), description: "Tax charged" });
  }
  rows.push({ accountCode: "Fee Income", debit: 0, credit: round2(total - taxAmount), description: "Fee income" });
  return rows;
}

export function collectionEntries(amount: number, method: string): LedgerEntry[] {
  const total = round2(amount);
  const account = method === "Cash" ? "Cash" : "Bank";
  return [
    { accountCode: account, debit: total, credit: 0, description: "Fee received" },
    { accountCode: "Fee Receivable", debit: 0, credit: total, description: "Fee received" },
  ];
}

export function advanceEntry(amount: number, method = "Cash"): LedgerEntry[] {
  const total = round2(amount);
  const account = method === "Cash" ? "Cash" : "Bank";
  return [
    { accountCode: account, debit: total, credit: 0, description: "Advance received" },
    { accountCode: "Advance Liability", debit: 0, credit: total, description: "Advance held, not yet applied" },
  ];
}

/** Applying an advance moves credit, and moves no cash. */
export function advanceAppliedEntries(amount: number): LedgerEntry[] {
  const total = round2(amount);
  return [
    { accountCode: "Advance Liability", debit: total, credit: 0, description: "Advance applied to fees" },
    { accountCode: "Fee Receivable", debit: 0, credit: total, description: "Advance applied to fees" },
  ];
}

/** A refunded unused advance is a bank or cash outflow, on approval only. */
export function advanceRefundEntries(amount: number, method = "Bank"): LedgerEntry[] {
  const total = round2(amount);
  const account = method === "Cash" ? "Cash" : "Bank";
  return [
    { accountCode: "Advance Liability", debit: total, credit: 0, description: "Unused advance refunded" },
    { accountCode: account, debit: 0, credit: total, description: "Refund paid out" },
  ];
}

export function refundEntries(amount: number, method = "Bank"): LedgerEntry[] {
  const total = round2(amount);
  const account = method === "Cash" ? "Cash" : "Bank";
  return [
    { accountCode: "Fee Receivable", debit: total, credit: 0, description: "Refund of a posted payment" },
    { accountCode: account, debit: 0, credit: total, description: "Refund paid out" },
  ];
}

/** True when the entries of one transaction add up. */
export function isBalanced(entries: { debit: number; credit: number }[]): boolean {
  const debit = round2(entries.reduce((sum, entry) => sum + Number(entry.debit || 0), 0));
  const credit = round2(entries.reduce((sum, entry) => sum + Number(entry.credit || 0), 0));
  return Math.abs(debit - credit) < 0.01;
}

/**
 * The billing cutoff.
 *
 * A student who has transferred or left stops being billed from the day
 * they left. Their bill for that month is cut at the leaving date, and
 * they are skipped entirely if they left before the billing month started.
 */
export function cutoffFor(
  enrollment: { startDate: string; endDate: string | null; status: string },
  serviceStart: string,
  serviceEnd: string,
): { billable: boolean; reason: string; periodEnd: string } {
  const left = enrollment.endDate ? isoDate(enrollment.endDate) : "";
  const status = enrollment.status;

  // Completed means the enrollment was closed by promotion. The student is
  // still billable in that historical session; it does not mean they left.
  if (status === "Transferred" || status === "Withdrawn") {
    if (!left) {
      return { billable: false, reason: "The student has left the school, so there is no cutoff date to bill up to.", periodEnd: serviceEnd };
    }
    if (left < serviceStart) {
      return { billable: false, reason: `The student left on ${left}, before the billing month started.`, periodEnd: serviceEnd };
    }
    const periodEnd = left < serviceEnd ? left : serviceEnd;
    return {
      billable: true,
      reason: `The student left on ${left}. The bill is cut at that date.`,
      periodEnd,
    };
  }

  if (enrollment.startDate && enrollment.startDate > serviceEnd) {
    return { billable: false, reason: `The student joins on ${enrollment.startDate}, after this billing month.`, periodEnd: serviceEnd };
  }

  return { billable: true, reason: "", periodEnd: serviceEnd };
}

/** Status chip colour for an invoice. */
export const INVOICE_TONE: Record<string, string> = {
  Draft: "gray",
  Issued: "blue",
  "Partially Paid": "orange",
  Paid: "green",
  Overdue: "red",
  Voided: "gray",
};

/** Status chip colour for a payment. */
export const PAYMENT_TONE: Record<string, string> = {
  "Pending Verification": "orange",
  Posted: "green",
  Rejected: "red",
  Reversed: "purple",
  Refunded: "gray",
};
