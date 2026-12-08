/**
 * Fee Payment (PRD modules 17-18, the parent facing half) - shared rules.
 *
 * Safe to import from both the screen and the API route.
 *
 * THE RULES THAT MATTER HERE
 *
 * 1. A PAYMENT IS NOT A PAYMENT UNTIL IT IS VERIFIED.
 *
 *    A request is a request. It becomes a payment when the server sees a
 *    verified gateway callback, or when an accountant verifies a bank
 *    transfer. The browser screen that says "thank you" proves nothing -
 *    it only proves that a request was raised.
 *
 * 2. THE AMOUNT IS CHECKED AGAINST WHAT IS OWED, NOT AGAINST WHAT WAS
 *    TYPED.
 *
 *    A partial payment is allowed, but never below the school's minimum
 *    and never above the payable balance of the selected invoices. Both
 *    ends are checked here so the screen and the server agree.
 *
 * 3. MONEY IS ALLOCATED TO THE LEDGER ONCE.
 *
 *    A duplicate provider event must not make a second receipt, and a
 *    failed attempt must not clear dues. The allocation is written in the
 *    same transaction as the receipt, and the provider event id is
 *    unique, so the same event can only ever be applied once.
 *
 * 4. A REFUND IS A SEPARATE WORKFLOW.
 *
 *    It has its own approval, and it only touches the invoice balance
 *    when it is actually paid.
 */

export const PAYMENT_METHODS = ["Online Gateway", "Bank Transfer", "Office Instruction"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const REQUEST_STATUSES = [
  "Pending",
  "Pending Verification",
  "Paid",
  "Failed",
  "Expired",
  "Cancelled",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

export type Settings = {
  id: number;
  campus: string;
  currency: string;
  allowPartial: boolean;
  minimumPartAmount: number;
  lateFeeType: "None" | "Fixed" | "Percent";
  lateFeeValue: number;
  lateFeeGraceDays: number;
  lateFeeLabel: string;
  onlineRequestExpiryHours: number;
  receiptPrefix: string;
  requestPrefix: string;
};

export const DEFAULT_SETTINGS: Settings = {
  id: 0,
  campus: "",
  currency: "PKR",
  allowPartial: true,
  minimumPartAmount: 500,
  lateFeeType: "None",
  lateFeeValue: 0,
  lateFeeGraceDays: 0,
  lateFeeLabel: "Late fee",
  onlineRequestExpiryHours: 48,
  receiptPrefix: "RCP",
  requestPrefix: "FPY",
};

export type FeeHead = {
  feeType: string;
  description: string;
  amount: number;
  refundable: boolean;
};

export type InvoiceView = {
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
  heads: FeeHead[];
  /** Days past the due date. Zero when it is not yet due. */
  daysOverdue: number;
  lateFee: number;
  /** total - paid + late fee. Never below zero. */
  payable: number;
  /** How much of this invoice may still be paid. */
  outstanding: number;
};

/** Days between two ISO dates, negative when the second is earlier. */
export function daysBetween(from: string, to: string): number {
  if (!from || !to) return 0;
  const start = new Date(`${from}T00:00:00`).getTime();
  const end = new Date(`${to}T00:00:00`).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.floor((end - start) / 86400000);
}

/**
 * The late fee on one invoice.
 *
 * Nothing is charged before the grace days are over, and a paid invoice
 * is never charged.
 */
export function lateFeeFor(
  invoice: { total: number; paidAmount: number; status: string; dueDate: string },
  settings: Settings,
  today: string,
): number {
  if (settings.lateFeeType === "None") return 0;
  if (invoice.status === "Paid" || invoice.status === "Void") return 0;
  // A bill with nothing on it is not late: there is nothing to pay late.
  if (Number(invoice.total) <= 0) return 0;
  if (!invoice.dueDate) return 0;
  const days = daysBetween(invoice.dueDate, today) - settings.lateFeeGraceDays;
  if (days <= 0) return 0;
  if (settings.lateFeeType === "Fixed") return round2(settings.lateFeeValue);
  return round2((invoice.total * settings.lateFeeValue) / 100);
}

export function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/** Builds the invoice view the screen and the API both use. */
export function buildInvoice(
  invoice: {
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
  },
  heads: FeeHead[],
  settings: Settings,
  today: string,
): InvoiceView {
  const total = round2(Number(invoice.total) || 0);
  const paid = round2(Number(invoice.paidAmount) || 0);
  const lateFee = lateFeeFor(invoice, settings, today);
  const payable = round2(Math.max(0, total - paid + lateFee));
  const outstanding = round2(Math.max(0, payable));
  return {
    ...invoice,
    total,
    paidAmount: paid,
    heads,
    daysOverdue: Math.max(0, daysBetween(invoice.dueDate, today)),
    lateFee,
    payable,
    outstanding,
  };
}

/**
 * The amount a payment may carry.
 *
 * `selected` is the sum of the outstanding balance of the chosen
 * invoices. A partial payment is allowed only when the school allows it
 * and only above the minimum. A full payment is always allowed.
 */
export function allowedAmount(
  selected: number,
  amount: number,
  settings: Settings,
): { allowed: boolean; min: number; max: number; message: string } {
  const max = round2(Math.max(0, selected));
  const min = settings.allowPartial ? round2(Math.min(settings.minimumPartAmount, max)) : max;

  if (!Number.isFinite(amount) || amount <= 0) {
    return { allowed: false, min, max, message: "Enter an amount greater than zero." };
  }
  if (amount > max + 0.001) {
    return {
      allowed: false,
      min,
      max,
      message: `The amount is more than the payable balance of ${max.toFixed(2)}.`,
    };
  }
  if (settings.allowPartial && amount < min - 0.001 && amount < max - 0.001) {
    return {
      allowed: false,
      min,
      max,
      message: `A part payment must be at least ${min.toFixed(2)}.`,
    };
  }
  if (!settings.allowPartial && amount < max - 0.001) {
    return { allowed: false, min, max, message: "This school only accepts full payments." };
  }
  return { allowed: true, min, max, message: "" };
}

/**
 * Splits a payment across the selected invoices, oldest bill first.
 *
 * The money goes to the bill that has been waiting longest, and the
 * remainder spills over to the next one. A payment never lands on a
 * bill that is already paid.
 */
export function allocateAmount(
  invoices: InvoiceView[],
  amount: number,
): { invoiceId: number; invoiceNo: string; feeType: string | null; amount: number }[] {
  const rows: { invoiceId: number; invoiceNo: string; feeType: string | null; amount: number }[] = [];
  let left = round2(amount);
  const ordered = [...invoices]
    .filter((invoice) => invoice.outstanding > 0)
    .sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.id - b.id);

  for (const invoice of ordered) {
    if (left <= 0.001) break;
    const take = round2(Math.min(left, invoice.outstanding));
    if (take <= 0) continue;
    rows.push({ invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, feeType: null, amount: take });
    left = round2(left - take);
  }
  return rows;
}

/** The reference a parent quotes to the office. */
export function buildReference(prefix: string, id: number, today: string): string {
  const year = today.slice(0, 4);
  return `${prefix}-${year}-${String(id).padStart(6, "0")}`;
}

/** A receipt number that no other receipt can hold. */
export function buildReceiptNo(prefix: string, id: number, today: string): string {
  const year = today.slice(0, 4);
  return `${prefix}-${year}-${String(id).padStart(6, "0")}`;
}

/** Money, in the school's currency. */
export function money(value: number, currency = "PKR"): string {
  const amount = Number(value) || 0;
  return `${currency} ${amount.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The status a request shows right now, with the expiry derived from the clock. */
export function effectiveStatus(request: { status: string; expiresAt: string }, now = new Date()): string {
  if (request.status !== "Pending") return request.status;
  if (!request.expiresAt) return request.status;
  const expiry = new Date(request.expiresAt.replace(" ", "T")).getTime();
  if (Number.isFinite(expiry) && expiry <= now.getTime()) return "Expired";
  return request.status;
}

/** Status chip colour. */
export const STATUS_TONE: Record<string, string> = {
  Pending: "orange",
  "Pending Verification": "blue",
  Paid: "green",
  Failed: "red",
  Expired: "gray",
  Cancelled: "gray",
};

/** What the screen explains for each status. */
export const STATUS_NOTE: Record<string, string> = {
  Pending: "Waiting for the payment provider to confirm. This screen is not a payment proof yet.",
  "Pending Verification": "Waiting for the accountant to verify the transfer. The dues are unchanged until then.",
  Paid: "Verified and received. The receipt is below.",
  Failed: "The attempt did not go through. The dues are unchanged.",
  Expired: "The request was not confirmed in time and has expired. The dues are unchanged.",
  Cancelled: "The request was withdrawn. The dues are unchanged.",
};

/** Wraps fetch so every caller surfaces the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}
