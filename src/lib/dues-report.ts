/**
 * Print Dues Report (PRD module 05: Print Dues Report) — shared rules.
 *
 * Safe to import from both the screen and the API routes.
 *
 * ONE RULE DRIVES EVERYTHING HERE:
 *
 *   "Unapplied advance separately show; issued dues se do baar subtract na ho."
 *
 * An advance is money in hand with no bill attached to it. When part of it
 * settles an invoice, that part stops being an advance and becomes part of
 * the invoice's paid_amount. The two must never both be counted.
 *
 * The arithmetic, stated once so it cannot drift between screens:
 *
 *   invoice.balance  = invoice.total - invoice.paid_amount
 *                       (paid_amount ALREADY includes any advance that was
 *                        applied to this invoice, so nothing else is
 *                        subtracted here)
 *
 *   unappliedAdvance = SUM(active advance amounts) - SUM(allocations)
 *                       (allocations are the rows that consumed it)
 *
 *   familyDues       = SUM(invoice.balance)
 *
 * `unappliedAdvance` is a CREDIT sitting with the school, not a reduction of
 * `familyDues`. Printing it on the same line as a deduction is what makes a
 * family appear to owe money they already handed over.
 */

/** Money rounding. Currency precision is never left to floating point. */
export function money(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** Fixed 2-decimal string for display and CSV, so columns line up. */
export function moneyText(value: unknown): string {
  return money(value).toFixed(2);
}

export type InvoiceRow = {
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sessionName: string;
  campus: string;
  issueDate: string;
  dueDate: string;
  total: number;
  paid: number;
  balance: number;
  /** How much of this invoice was settled by advance money. */
  advanceApplied: number;
  /** Days past the due date; 0 when not yet due, null when there is no due date. */
  daysOverdue: number | null;
  status: string;
};

export type ChildSummary = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  invoices: InvoiceRow[];
  invoiceTotal: number;
  paidTotal: number;
  balanceTotal: number;
  advanceHeld: number;
};

export type AdvanceSummary = {
  id: number;
  admissionNo: string;
  studentName: string;
  amount: number;
  allocated: number;
  /** amount - allocated. Never negative; an over-allocated advance is flagged. */
  unapplied: number;
  method: string;
  receivedAt: string;
  reference: string;
  overAllocated: boolean;
};

export type FamilySummary = {
  familyId: string;
  familyName: string;
  guardians: string[];
  children: ChildSummary[];
  invoiceTotal: number;
  paidTotal: number;
  balanceTotal: number;
  advanceHeld: number;
  advanceApplied: number;
  /** Bills already past their due date. */
  overdueInvoices: number;
  overdueAmount: number;
  /**
   * Set when the numbers do not reconcile — an invoice paid beyond its total,
   * or an advance over-allocated. The report prints it rather than quietly
   * showing a negative balance as if it were real.
   */
  warnings: string[];
};

export const text = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export const isoDate = (value: unknown): string => {
  const clean = text(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
};

/** Whole days between a due date and the cut-off. Negative means not yet due. */
export function daysOverdue(dueDate: string, cutoff: string): number | null {
  if (!dueDate || !cutoff) return null;
  const due = Date.parse(`${dueDate}T00:00:00`);
  const cut = Date.parse(`${cutoff}T00:00:00`);
  if (!Number.isFinite(due) || !Number.isFinite(cut)) return null;
  return Math.round((cut - due) / 86_400_000);
}

/** Builds the per-family rollup from flat rows. */
export function buildFamily(input: {
  familyId: string;
  familyName: string;
  guardians: string[];
  children: ChildSummary[];
  advances: AdvanceSummary[];
}): FamilySummary {
  const children = input.children;

  const invoiceTotal = money(children.reduce((sum, child) => sum + child.invoiceTotal, 0));
  const paidTotal = money(children.reduce((sum, child) => sum + child.paidTotal, 0));
  const balanceTotal = money(children.reduce((sum, child) => sum + child.balanceTotal, 0));
  const advanceHeld = money(input.advances.reduce((sum, advance) => sum + advance.unapplied, 0));
  const advanceApplied = money(input.advances.reduce((sum, advance) => sum + advance.allocated, 0));

  let overdueInvoices = 0;
  let overdueAmount = 0;
  const warnings: string[] = [];

  for (const child of children) {
    for (const invoice of child.invoices) {
      if (invoice.daysOverdue !== null && invoice.daysOverdue > 0 && invoice.balance > 0) {
        overdueInvoices += 1;
        overdueAmount = money(overdueAmount + invoice.balance);
      }
      if (invoice.paid > invoice.total) {
        warnings.push(
          `${invoice.invoiceNo} for ${child.studentName} is paid ${moneyText(invoice.paid - invoice.total)} more than its total. ` +
            "The balance below is negative, which means the ledger needs a refund or a reallocation.",
        );
      }
      if (invoice.balance < 0 && invoice.paid <= invoice.total) {
        warnings.push(`${invoice.invoiceNo} has a negative balance without an overpayment. Check the invoice total.`);
      }
    }
  }

  for (const advance of input.advances) {
    if (advance.overAllocated) {
      warnings.push(
        `Advance of ${moneyText(advance.amount)} received ${advance.receivedAt} has ${moneyText(advance.allocated)} allocated against it, ` +
          "more than was received. The unapplied figure is shown as zero rather than negative.",
      );
    }
  }

  // The reconciliation the report exists to make visible: money received must
  // equal money applied plus money still held. If it does not, an advance is
  // being counted twice somewhere and that has to be said out loud.
  const received = money(input.advances.reduce((sum, advance) => sum + advance.amount, 0));
  if (money(advanceApplied + advanceHeld) !== received) {
    warnings.push(
      `Advance ledger does not reconcile: received ${moneyText(received)}, applied ${moneyText(advanceApplied)}, ` +
        `still held ${moneyText(advanceHeld)}.`,
    );
  }

  return {
    familyId: input.familyId,
    familyName: input.familyName,
    guardians: input.guardians,
    children,
    invoiceTotal,
    paidTotal,
    balanceTotal,
    advanceHeld,
    advanceApplied,
    overdueInvoices,
    overdueAmount: money(overdueAmount),
    warnings,
  };
}

/** CSV for a family report. The advance block is labelled, never merged in. */
export function familyToCsv(family: FamilySummary, cutoff: string): string {
  const cell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const lines: string[] = [];

  lines.push([cell("Family"), cell(family.familyName), cell(family.familyId), cell("As at"), cell(cutoff)].join(","));
  lines.push([cell("Guardians"), cell(family.guardians.join("; ") || "—")].join(","));
  lines.push("");

  lines.push([cell("Student"), cell("Admission No"), cell("Class"), cell("Invoice"), cell("Issued"), cell("Due"),
    cell("Total"), cell("Paid"), cell("of which advance"), cell("Balance"), cell("Days Overdue"), cell("Status")].join(","));

  for (const child of family.children) {
    if (child.invoices.length === 0) {
      lines.push([cell(child.studentName), cell(child.admissionNo), cell(child.className), cell("— no invoices at this cut-off —")].join(","));
      continue;
    }
    for (const invoice of child.invoices) {
      lines.push([
        cell(child.studentName), cell(child.admissionNo), cell(child.className),
        cell(invoice.invoiceNo), cell(invoice.issueDate), cell(invoice.dueDate || "—"),
        cell(moneyText(invoice.total)), cell(moneyText(invoice.paid)), cell(moneyText(invoice.advanceApplied)),
        cell(moneyText(invoice.balance)),
        cell(invoice.daysOverdue === null ? "—" : invoice.daysOverdue > 0 ? invoice.daysOverdue : 0),
        cell(invoice.status),
      ].join(","));
    }
  }

  lines.push("");
  lines.push([cell("Invoice total"), cell(moneyText(family.invoiceTotal))].join(","));
  lines.push([cell("Paid"), cell(moneyText(family.paidTotal))].join(","));
  lines.push([cell("Outstanding dues"), cell(moneyText(family.balanceTotal))].join(","));
  lines.push([cell("Overdue"), cell(`${moneyText(family.overdueAmount)} across ${family.overdueInvoices} invoice(s)`)].join(","));

  lines.push("");
  // Kept as its own block on purpose. This is credit held by the school and
  // is NOT deducted from the outstanding figure above.
  lines.push([cell("ADVANCES — shown separately, NOT deducted from dues")].join(","));
  if (family.advanceHeld === 0 && family.advanceApplied === 0) {
    lines.push([cell("No advances on record.")].join(","));
  } else {
    lines.push([cell("Advance received"), cell(moneyText(family.advanceApplied + family.advanceHeld))].join(","));
    lines.push([cell("Applied to invoices"), cell(moneyText(family.advanceApplied))].join(","));
    lines.push([cell("Unapplied (credit with the school)"), cell(moneyText(family.advanceHeld))].join(","));
  }

  if (family.warnings.length) {
    lines.push("");
    lines.push([cell("RECONCILIATION WARNINGS")].join(","));
    for (const warning of family.warnings) lines.push([cell(warning)].join(","));
  }

  return lines.join("\n");
}

/** Client fetch wrapper so callers always surface the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}