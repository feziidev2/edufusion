"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, CalendarDays, Download, FileText, Landmark, ReceiptText, SlidersHorizontal, Users, Wallet, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import type { IncomeFilters, IncomeLine } from "@/lib/report-income";
import styles from "./detailed-income-report-view.module.css";

type Listing = {
  filters: IncomeFilters;
  options: { campuses: string[]; methods: string[]; heads: string[]; accounts: string[] };
  lines: IncomeLine[];
  total: number;
  count: number;
  payerCount: number;
  receiptCount: number;
  userRole: string;
};

type Receipt = {
  payment: { id: number; amount: number; method: string; account: string; reference: string; receiptNo: string; receivedAt: string; receivedBy: string; notes: string };
  invoice: { invoiceNo: string; className: string; campus: string; total: number; paidAmount: number; status: string };
  operatingAmount: number;
  allocations: { feeType: string; amount: number; allocation: IncomeLine["allocation"]; operating: boolean }[];
};

type OpenReceipt = { line: IncomeLine; receipt?: Receipt; error?: string };
const amount = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateLabel = new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const formatDate = (iso: string) => dateLabel.format(new Date(iso));

function initialFilters(campus: string): IncomeFilters {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
  return { fromDate: today.slice(0, 7) + "-01", toDate: today, campus, account: "", method: "", head: "", basis: "cash" };
}

async function getReport<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/reports/detailed-income?${params}`, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

export default function DetailedIncomeReportView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [filters, setFilters] = useState(() => initialFilters(campus));
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<OpenReceipt | null>(null);
  const appliedFilters = useRef(filters);
  const reportRequest = useRef<AbortController | null>(null);
  const receiptRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (next: IncomeFilters) => {
    reportRequest.current?.abort();
    const request = new AbortController();
    reportRequest.current = request;
    setBusy(true);
    setError("");
    try {
      const result = await getReport<Listing>(new URLSearchParams(next), request.signal);
      if (request.signal.aborted) return;
      appliedFilters.current = result.filters;
      setListing(result);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const next = { ...appliedFilters.current, campus };
    setFilters(next);
    void load(next);
    return () => {
      reportRequest.current?.abort();
      receiptRequest.current?.abort();
    };
  }, [campus, load]);

  const closeReceipt = () => {
    receiptRequest.current?.abort();
    setOpen(null);
  };

  const openReceipt = async (line: IncomeLine) => {
    if (!line.id) return;
    receiptRequest.current?.abort();
    const request = new AbortController();
    receiptRequest.current = request;
    setOpen({ line });
    const params = new URLSearchParams({ detail: String(line.id), campus: listing?.filters.campus ?? "" });
    try {
      const receipt = await getReport<Receipt>(params, request.signal);
      if (!request.signal.aborted) setOpen({ line, receipt });
    } catch (err) {
      if (!request.signal.aborted) setOpen({ line, error: err instanceof Error ? err.message : "The receipt could not be loaded." });
    }
  };

  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const setField = <K extends keyof IncomeFilters>(field: K, value: IncomeFilters[K]) => {
    setFilters((current) => ({ ...current, [field]: value }));
  };
  const changeBasis = (basis: IncomeFilters["basis"]) => {
    setFilters((current) => ({
      ...current, basis, method: "", account: "",
      head: basis === "accrual" && current.head === "Unallocated" ? "" : current.head,
    }));
  };
  const pending = listing && Object.entries(listing.filters).some(([key, value]) => filters[key as keyof IncomeFilters] !== value);
  const canExport = listing?.userRole === "admin" && !busy && !pending && !error;
  const exportUrl = listing && `/api/reports/detailed-income?${new URLSearchParams({ ...listing.filters, export: "1" })}`;
  const accrual = listing?.filters.basis === "accrual";
  const metrics = [
    { label: accrual ? "Recognized income" : "Cash-basis income", value: listing && amount.format(listing.total), icon: Wallet, caption: "Across the generated results", theme: styles.teal },
    { label: "Report lines", value: listing?.count, icon: FileText, caption: accrual ? "Issued invoice lines" : "Payment allocations", theme: styles.blue },
    { label: "Payers", value: listing?.payerCount, icon: Users, caption: "Unique payers in these results", theme: styles.violet },
    { label: "Receipts", value: listing?.receiptCount, icon: ReceiptText, caption: accrual ? "Available on cash basis" : "Receipts or payment records", theme: styles.amber },
  ];
  const campusChoices = Array.from(new Set([...(listing?.options.campuses ?? []), ...(campus ? [campus] : [])]));
  const feeHeads = Array.from(new Set([
    ...(listing?.options.heads ?? []).filter((name) => name !== "Unallocated"),
    ...(filters.head ? [filters.head] : []),
    ...(filters.basis === "cash" ? ["Unallocated"] : []),
  ]));

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}><Landmark size={15} aria-hidden="true" /> {page.module}</p>
          <h1>{page.title}</h1>
          <p className={styles.intro}>Trace fee income to its invoice, payment method and fee head.</p>
          <div className={styles.actions}>
            <a className={styles.jump} href="#income-transactions"><ArrowDown size={15} aria-hidden="true" /> View transactions</a>
            {listing?.userRole === "admin" && (canExport && exportUrl
              ? <a href={exportUrl} className={styles.export} download><Download size={15} aria-hidden="true" /> Export CSV</a>
              : <button className={styles.export} disabled type="button"><Download size={15} aria-hidden="true" /> Export CSV</button>)}
            {listing && listing.userRole !== "admin" && <span className={styles.notice}>CSV export is admin-only</span>}
          </div>
        </div>
        <div className={styles.heroSummary} aria-live="polite">
          <span className={styles.heroIcon}><CalendarDays size={20} aria-hidden="true" /></span>
          <div>
            <p>{accrual ? "Accrual basis" : "Cash basis"}</p>
            <strong>{listing ? `${formatDate(listing.filters.fromDate)} – ${formatDate(listing.filters.toDate)}` : busy ? "Loading report…" : "Report unavailable"}</strong>
            {listing && <small>{listing.filters.campus || "All campuses"}</small>}
          </div>
        </div>
      </header>

      <form className={styles.filters} aria-labelledby="income-filter-heading" onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const fields = new FormData(event.currentTarget);
        const next = { ...filters, fromDate: String(fields.get("fromDate") || ""), toDate: String(fields.get("toDate") || "") };
        setFilters(next);
        void load(next);
      }}>
        <div className={styles.filterHeader}>
          <h2 id="income-filter-heading"><SlidersHorizontal size={17} aria-hidden="true" /> Report filters</h2>
          <fieldset className={styles.basis}>
            <legend className={styles.srOnly}>Accounting basis</legend>
            <label><input type="radio" name="basis" checked={filters.basis === "cash"} onChange={() => changeBasis("cash")} />Cash basis</label>
            <label><input type="radio" name="basis" checked={filters.basis === "accrual"} onChange={() => changeBasis("accrual")} />Accrual basis</label>
          </fieldset>
        </div>
        <div className={styles.filterGrid}>
          <label>From date<input name="fromDate" type="date" required max={filters.toDate} value={filters.fromDate} onInput={(e) => setField("fromDate", e.currentTarget.value)} /></label>
          <label>To date<input name="toDate" type="date" required min={filters.fromDate} value={filters.toDate} onInput={(e) => setField("toDate", e.currentTarget.value)} /></label>
          <label>Campus<select value={filters.campus} onChange={(e) => setField("campus", e.currentTarget.value)}>
            <option value="">All campuses</option>{campusChoices.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Fee head<select value={filters.head} onChange={(e) => setField("head", e.currentTarget.value)}>
            <option value="">All fee heads</option>{feeHeads.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Payment method<select disabled={filters.basis === "accrual"} value={filters.method} onChange={(e) => setField("method", e.currentTarget.value)}>
            <option value="">All methods</option>{listing?.options.methods.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label>Receiving account<select disabled={filters.basis === "accrual"} value={filters.account} onChange={(e) => setField("account", e.currentTarget.value)}>
            <option value="">All accounts</option>{listing?.options.accounts.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
        </div>
        <div className={styles.filterFoot}>
          <p>{pending ? "Generate the report to apply your changes." : filters.basis === "accrual" ? "Accrual uses invoice issue dates. Payment filters apply to cash basis." : "Cash basis uses the date the payment was received."}</p>
          <button className={styles.generate} type="submit" disabled={busy}>{busy ? "Generating…" : "Generate report"}</button>
        </div>
      </form>

      {error && <div className="form-message error" role="alert">{error}</div>}
      <section className={styles.metrics} aria-label="Income detail summary" aria-busy={busy}>
        {metrics.map(({ label, value, caption, icon: Icon, theme }, index) => (
          <article className={`${styles.metric} ${theme}`} key={label}>
            <div><span><Icon size={18} aria-hidden="true" /></span><h2>{label}</h2></div>
            <p>{index === 0 && <small>PKR</small>} <strong>{value ?? "—"}</strong></p>
            <span>{caption}</span>
          </article>
        ))}
      </section>

      <section className={styles.transactions} id="income-transactions" aria-labelledby="income-transaction-heading" aria-busy={busy}>
        <header className={styles.tableHeading}>
          <div>
            <h2 id="income-transaction-heading">{accrual ? "Issued invoice lines" : "Posted payment lines"}</h2>
            <p>{listing ? `${listing.count} ${listing.count === 1 ? "line" : "lines"} · PKR ${amount.format(listing.total)}` : "Amounts in PKR"}</p>
          </div>
          <details className={styles.basisNotes}>
            <summary>How income is calculated</summary>
            <p>Cash shows posted invoice payments before refunds. Applying an advance is excluded from new cash income. Accrual shows the value of issued invoice lines.</p>
            <p>Refundable deposits and loan heads are excluded. Proportional rows use invoice head amounts when the receipt has no recorded head split. Unallocated rows are legacy payments without fee-head details.</p>
          </details>
        </header>
        {listing?.lines.length ? (
          <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Income transaction table">
            <table className={styles.table}>
              <thead><tr><th>Date</th><th>Payer</th>{!accrual && <th>Method / account</th>}<th>{accrual ? "Invoice" : "Receipt / invoice"}</th><th>Fee head</th><th>Amount (PKR)</th>{!accrual && <th className={styles.receiptColumn}>Details</th>}</tr></thead>
              <tbody>
                {listing.lines.map((line, index) => (
                  <tr key={`${line.id ?? line.invoiceNo}-${line.feeType}-${index}`}>
                    <td>{formatDate(line.date)}</td>
                    <td><b>{line.payer}</b><small>{[line.className, line.campus].filter(Boolean).join(" · ")}</small></td>
                    {!accrual && <td>{line.method}{line.account !== line.method && <small>{line.account}</small>}</td>}
                    <td><b>{line.receiptNo || line.reference || line.invoiceNo}</b>{!accrual && <small>{line.invoiceNo}</small>}</td>
                    <td>{line.feeType}{line.allocation === "Proportional" && <small>Proportional split</small>}</td>
                    <td><b>{amount.format(line.amount)}</b></td>
                    {!accrual && <td className={styles.receiptColumn}><button className={styles.receiptButton} type="button" onClick={() => void openReceipt(line)}><ReceiptText size={14} aria-hidden="true" /> Receipt</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={styles.empty}>{busy ? "Loading income lines…" : listing ? "No income lines match these filters." : "Income lines are unavailable."}</p>}
      </section>

      {open && (
        <dialog ref={showDialog} className={styles.dialog} aria-labelledby="income-receipt-title" onClose={closeReceipt}>
          <div className={styles.dialogHead}>
            <div><h2 id="income-receipt-title">Receipt details</h2><p>{open.line.receiptNo || open.line.reference || open.line.invoiceNo}</p></div>
            <button type="button" className={styles.close} aria-label="Close receipt" onClick={(event) => event.currentTarget.closest("dialog")?.close()}><X size={19} aria-hidden="true" /></button>
          </div>
          {open.error ? <p className={styles.empty} role="alert">{open.error}</p> : open.receipt ? (
            <div className={styles.receiptBody}>
              <dl className={styles.receiptGrid}>
                <div><dt>Payment applied to invoice</dt><dd>PKR {amount.format(open.receipt.payment.amount)}</dd></div>
                <div><dt>Income included</dt><dd>PKR {amount.format(open.receipt.operatingAmount)}</dd></div>
                <div><dt>Payment ID</dt><dd>{open.receipt.payment.id}</dd></div>
                <div><dt>Received</dt><dd>{formatDate(open.receipt.payment.receivedAt)}</dd></div>
                <div><dt>Method / account</dt><dd>{[...new Set([open.receipt.payment.method, open.receipt.payment.account])].join(" / ")}</dd></div>
                <div><dt>Received by</dt><dd>{open.receipt.payment.receivedBy || "—"}</dd></div>
                <div><dt>Invoice</dt><dd>{open.receipt.invoice.invoiceNo} · {open.receipt.invoice.status}</dd></div>
                <div><dt>Invoice total / paid</dt><dd>PKR {amount.format(open.receipt.invoice.total)} / {amount.format(open.receipt.invoice.paidAmount)}</dd></div>
              </dl>
              {open.receipt.payment.reference && open.receipt.payment.reference !== open.receipt.payment.receiptNo && <p>Reference: {open.receipt.payment.reference}</p>}
              <h3>Fee-head allocation</h3>
              <dl className={styles.allocations}>
                {open.receipt.allocations.map((line) => (
                  <div key={line.feeType}>
                    <dt>{line.feeType}<small>{line.allocation}{!line.operating && " · Excluded from income"}</small></dt>
                    <dd>PKR {amount.format(line.amount)}</dd>
                  </div>
                ))}
              </dl>
              {open.receipt.payment.notes && <p>{open.receipt.payment.notes}</p>}
            </div>
          ) : <p className={styles.empty} role="status">Loading receipt…</p>}
        </dialog>
      )}
    </section>
  );
}
