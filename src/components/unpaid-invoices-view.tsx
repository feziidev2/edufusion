"use client";

import { Fragment, useEffect, useState } from "react";
import { ArrowRight, CalendarDays, ChevronDown, Download, ReceiptText, SlidersHorizontal, Wallet } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import report from "./class-wise-basic-reports-view.module.css";
import styles from "./unpaid-invoices-view.module.css";

type Filters = { campus: string; className: string; session: string; status: string; cutoffDate: string };
type Row = {
  id: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  campus: string;
  sessionName: string;
  issueDate: string;
  dueDate: string;
  total: number;
  paidAmount: number;
  remaining: number;
  status: string;
  overdue: boolean;
  daysOverdue: number;
};
type Listing = {
  dateBasis: string;
  cutoffDate: string;
  filters: Omit<Filters, "cutoffDate">;
  options: { campuses: string[]; sessions: string[]; classNames: string[]; statuses: string[] };
  rows: Row[];
  totals: { invoices: number; billed: number; paid: number; remaining: number; overdue: number; notYetDue: number; overdueAmount: number; notYetDueAmount: number };
  userRole: string;
};
type Detail = {
  invoice: Pick<Row, "issueDate" | "dueDate" | "total" | "paidAmount" | "remaining" | "status"> & { subtotal: number; discount: number; tax: number };
  items: { feeType: string; description: string; amount: number; refundable: boolean }[];
  payments: { id: number; amount: number; method: string; reference: string; status: string; receivedAt: string }[];
};

const reportUrl = "/api/reports/unpaid-invoices";
const currency = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const schoolDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" });
const displayDate = new Intl.DateTimeFormat("en-PK", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

function initialFilters(): Filters {
  return { campus: "", session: "", className: "", status: "", cutoffDate: schoolDate.format(new Date()) };
}

function formatDate(value: string) {
  const date = Date.parse(value + "T00:00:00Z");
  return Number.isNaN(date) ? value || "—" : displayDate.format(date);
}

async function request<T>(query: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const response = await fetch(reportUrl + "?" + query, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as T;
}

function InvoiceDetail({ invoiceId }: { invoiceId: number }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void request<Detail>(new URLSearchParams({ detail: String(invoiceId) }), controller.signal)
      .then(setDetail)
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Invoice details are unavailable.");
      });
    return () => controller.abort();
  }, [invoiceId]);

  if (error) return <p role="alert">{error}</p>;
  if (!detail) return <p role="status">Loading invoice details…</p>;

  const { invoice, items, payments } = detail;
  const amounts = [
    ["Subtotal", invoice.subtotal], ["Discount", invoice.discount], ["Tax", invoice.tax],
    ["Billed", invoice.total], ["Paid", invoice.paidAmount], ["Outstanding", invoice.remaining],
  ] as const;

  return (
    <>
      <dl className={styles.detailTotals}>
        {amounts.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{currency.format(amount)}</dd></div>)}
      </dl>
      <div className={styles.detailTables}>
        <section aria-labelledby={"fee-items-" + invoiceId}>
          <h3 id={"fee-items-" + invoiceId}>Fee items</h3>
          <div className={report.tableWrap}>
            <table className="dpv-table">
              <thead><tr><th scope="col">Fee head</th><th scope="col">Amount (PKR)</th><th scope="col">Refundable</th></tr></thead>
              <tbody>
                {items.map((item, index) => (
                  <tr key={index}><td>{item.feeType}{item.description && <small>{item.description}</small>}</td>
                    <td className={styles.number}>{currency.format(item.amount)}</td><td>{item.refundable ? "Yes" : "No"}</td></tr>
                ))}
                {!items.length && <tr><td colSpan={3}>No fee items recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section aria-labelledby={"invoice-payments-" + invoiceId}>
          <h3 id={"invoice-payments-" + invoiceId}>Payments</h3>
          {payments.length ? <div className={report.tableWrap}>
            <table className="dpv-table">
              <thead><tr><th scope="col">Received</th><th scope="col">Method</th><th scope="col">Status</th><th scope="col">Amount (PKR)</th></tr></thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id}><td>{formatDate(payment.receivedAt)}</td>
                    <td>{payment.method}{payment.reference && <small>{payment.reference}</small>}</td>
                    <td>{payment.status}</td><td className={styles.number}>{currency.format(payment.amount)}</td></tr>
                ))}
              </tbody>
            </table>
          </div> : <p>No payments recorded yet.</p>}
        </section>
      </div>
    </>
  );
}

export default function UnpaidInvoicesView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(true);
  const [openId, setOpenId] = useState<number | null>(null);

  async function load(apply: Filters, signal?: AbortSignal) {
    setBusy(true);
    setError("");
    try {
      const data = await request<Listing>(new URLSearchParams(apply), signal);
      if (!signal?.aborted) {
        setListing(data);
        setOpenId(null);
      }
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(initialFilters(), controller.signal);
    return () => controller.abort();
  }, []);

  function setFilter(key: keyof Filters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  const totals = listing?.totals;
  const exportParams = listing?.userRole === "admin" && new URLSearchParams({
    ...listing.filters, cutoffDate: listing.cutoffDate, export: "1",
  });
  const appliedScope = listing && [listing.filters.campus || "All campuses", listing.filters.session, listing.filters.className, listing.filters.status].filter(Boolean).join(" · ");
  const metrics = [
    { label: "Unpaid invoices", value: totals?.invoices.toLocaleString("en-PK"), icon: ReceiptText, tone: styles.blue },
    { label: "Total billed", value: totals && currency.format(totals.billed), icon: Wallet, tone: styles.blue, unit: "PKR" },
    { label: "Total paid", value: totals && currency.format(totals.paid), icon: Wallet, tone: styles.teal, unit: "PKR" },
  ];

  return (
    <section className={report.page + " " + styles.page}>
      <header className={report.hero + " " + styles.hero}>
        <div>
          <p className={report.eyebrow}><ReceiptText size={16} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={report.intro}>See which invoices are still open, how much is owed, and what has already been paid.</p>
          <div className={report.heroActions + " no-print"}>
            <a className={report.startButton + " " + styles.start} href="#unpaid-invoice-filters">Set report filters <ArrowRight size={15} aria-hidden="true" /></a>
            {exportParams ? <a className={report.exportButton} href={reportUrl + "?" + exportParams} download><Download size={15} aria-hidden="true" /> Export CSV</a>
              : listing && <span className={report.exportNote}>CSV export is for admins</span>}
          </div>
        </div>
        <div className={styles.balance} aria-live="polite">
          <div className={styles.balanceLabel}>Outstanding balance <span>PKR</span></div>
          <strong>{totals ? currency.format(totals.remaining) : "—"}</strong>
          {listing && <small><CalendarDays size={14} aria-hidden="true" /> Due through {formatDate(listing.cutoffDate)}</small>}
        </div>
      </header>

      <section className={report.metrics + " " + styles.metrics} aria-label="Unpaid invoice summary">
        {metrics.map(({ label, value, icon: Icon, tone, unit }) => (
          <article key={label} className={report.metric + " " + styles.metric}>
            <span className={report.metricIcon + " " + tone}><Icon size={19} aria-hidden="true" /></span>
            <div><span>{label}</span><strong>{value ?? "—"}</strong></div>
            {unit && <small className={styles.unit}>{unit}</small>}
          </article>
        ))}
      </section>

      <section className={report.panel + " no-print"} aria-labelledby="unpaid-invoice-filters">
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon + " " + styles.blue}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div><h2 id="unpaid-invoice-filters" tabIndex={-1}>Report filters</h2><p>Choose a cutoff and narrow the list by campus, session, class, or status.</p></div>
        </div>
        <form className={report.filters + " " + styles.filters} onSubmit={(event) => { event.preventDefault(); void load(filters); }}>
          <label><span>Cutoff date</span><input type="date" required value={filters.cutoffDate} onInput={(event) => setFilter("cutoffDate", event.currentTarget.value)} /></label>
          <label><span>Campus</span><select value={filters.campus} onChange={(event) => setFilter("campus", event.target.value)}>
            <option value="">All campuses</option>{listing?.options.campuses.map((campus) => <option key={campus}>{campus}</option>)}
          </select></label>
          <label><span>Session</span><select value={filters.session} onChange={(event) => setFilter("session", event.target.value)}>
            <option value="">All sessions</option>{listing?.options.sessions.map((session) => <option key={session}>{session}</option>)}
          </select></label>
          <label><span>Class</span><select value={filters.className} onChange={(event) => setFilter("className", event.target.value)}>
            <option value="">All classes</option>{listing?.options.classNames.map((className) => <option key={className}>{className}</option>)}
          </select></label>
          <label><span>Status</span><select value={filters.status} onChange={(event) => setFilter("status", event.target.value)}>
            <option value="">All unpaid</option>{listing?.options.statuses.map((status) => <option key={status}>{status}</option>)}
          </select></label>
          <button className={styles.generate} type="submit" disabled={busy}><ReceiptText size={15} aria-hidden="true" />{busy ? "Generating…" : "Generate report"}</button>
        </form>
        {error && <p role="alert" className="form-message error">{error}</p>}
        {listing && <details className={report.dateBasis}>
          <summary><CalendarDays size={15} aria-hidden="true" /> How the cutoff works <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>{listing.dateBasis}</p>
        </details>}
      </section>

      <section className={report.panel} aria-labelledby="unpaid-invoice-results" aria-busy={busy}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon + " " + styles.blue}><ReceiptText size={19} aria-hidden="true" /></span>
          <div><h2 id="unpaid-invoice-results">Unpaid invoices</h2>
            {listing && <p>{appliedScope} · Due through {formatDate(listing.cutoffDate)}</p>}
          </div>
        </div>
        {totals && <div className={styles.breakdown} aria-label="Outstanding balance by due date">
          {totals.remaining > 0 && <progress max={totals.remaining} value={totals.overdueAmount} aria-label="Overdue share of outstanding balance" />}
          <div className={styles.breakdownLabels}>
            <div><span className={styles.overdueDot} aria-hidden="true" /><span>Overdue · {totals.overdue}</span><strong>PKR {currency.format(totals.overdueAmount)}</strong></div>
            <div><span className={styles.dueDot} aria-hidden="true" /><span>Due on cutoff · {totals.notYetDue}</span><strong>PKR {currency.format(totals.notYetDueAmount)}</strong></div>
          </div>
        </div>}
        <div className={report.tableWrap + " " + styles.ledger} role="region" aria-label="Unpaid invoice balances in PKR" tabIndex={0}>
          <table className="dpv-table">
            <thead><tr>
              <th scope="col">Invoice / student</th><th scope="col">Class / campus</th><th scope="col">Dates</th>
              <th scope="col" className={styles.number}>Billed (PKR)</th><th scope="col" className={styles.number}>Paid (PKR)</th>
              <th scope="col" className={styles.number}>Outstanding (PKR)</th><th scope="col">Status</th><th scope="col">Due status</th>
            </tr></thead>
            <tbody>
              {listing?.rows.length ? listing.rows.map((row) => (
                <Fragment key={row.id}>
                  <tr className={openId === row.id ? styles.openRow : undefined}>
                    <td>
                      <button type="button" className={styles.invoiceButton} aria-expanded={openId === row.id}
                        aria-controls={openId === row.id ? "details-invoice-" + row.id : undefined}
                        aria-label={"Invoice " + row.invoiceNo + " details"}
                        onClick={() => setOpenId(openId === row.id ? null : row.id)}>
                        {row.invoiceNo}<ChevronDown size={13} aria-hidden="true" />
                      </button>
                      <small>{row.studentName} · {row.admissionNo}</small>
                    </td>
                    <td>{row.className}<small>{row.campus} · {row.sessionName}</small></td>
                    <td><strong>Due {formatDate(row.dueDate)}</strong><small>Issued {formatDate(row.issueDate)}</small></td>
                    <td className={styles.number}>{currency.format(row.total)}</td>
                    <td className={styles.number}>{currency.format(row.paidAmount)}</td>
                    <td className={styles.number + " " + styles.amount}>{currency.format(row.remaining)}</td>
                    <td><span className={styles.status}>{row.status}</span></td>
                    <td><span className={styles.status + " " + (row.overdue ? styles.overdue : styles.due)}>{row.overdue ? row.daysOverdue + "d overdue" : "Due on cutoff"}</span></td>
                  </tr>
                  {openId === row.id && <tr className={styles.detailRow}><td colSpan={8}>
                    <div id={"details-invoice-" + row.id} className={styles.detail} aria-label={"Details for " + row.invoiceNo} role="region">
                      <InvoiceDetail invoiceId={row.id} />
                    </div>
                  </td></tr>}
                </Fragment>
              )) : <tr><td className={report.empty} colSpan={8}>{listing ? "No unpaid invoices match these filters." : busy ? "Loading invoices…" : "The report is unavailable."}</td></tr>}
            </tbody>
            {totals && totals.invoices > 0 && <tfoot><tr>
              <th scope="row" colSpan={3}>Report totals</th>
              <td className={styles.number}>{currency.format(totals.billed)}</td><td className={styles.number}>{currency.format(totals.paid)}</td>
              <td className={styles.number}>{currency.format(totals.remaining)}</td><td colSpan={2} />
            </tr></tfoot>}
          </table>
        </div>
      </section>
    </section>
  );
}
