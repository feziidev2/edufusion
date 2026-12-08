"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown, ArrowDownLeft, ArrowUpRight, CalendarDays, CircleCheck, ClipboardList,
  Download, HandCoins, Landmark, ReceiptText, Scale, SlidersHorizontal, TriangleAlert, Wallet,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./accounts-summary-report-view.module.css";

type Filters = { period: string; campus: string };
type Listing = {
  dateBasis: string;
  period: string;
  fromDate: string;
  toDate: string;
  filters: Filters;
  options: { campuses: string[] };
  billed: number;
  creditAdjustments: number;
  debitAdjustments: number;
  collected: number;
  applied: number;
  refunds: number;
  reversals: number;
  openingDues: number;
  closingDues: number;
  reconciled: number;
  reconciliationOk: boolean;
  cashBank: { method: string; amount: number }[];
  advances: number;
  advancesRefunded: number;
  userRole: string;
};

const decimal = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const money = (value?: number) => value === undefined ? "—" : decimal.format(value);

export default function AccountsSummaryReportView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [filters, setFilters] = useState<Filters>(() => ({
    period: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit" }).format(new Date()),
    campus,
  }));
  const [report, setReport] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const appliedMonth = useRef(filters.period);
  const currentRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (next: Filters) => {
    currentRequest.current?.abort();
    const request = new AbortController();
    currentRequest.current = request;
    setError("");
    setBusy(true);
    try {
      const response = await fetch(`/api/reports/accounts-summary?${new URLSearchParams(next)}`, { signal: request.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The report could not be generated.");
      if (request.signal.aborted) return;
      const result = data as Listing;
      appliedMonth.current = result.filters.period;
      setReport(result);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const next = { period: appliedMonth.current, campus };
    // A change in the global campus switcher applies to the report.
    setFilters(next);
    void load(next);
    return () => currentRequest.current?.abort();
  }, [campus, load]);

  const metrics = [
    { label: "Opening dues", value: report?.openingDues, caption: "Balance carried forward", icon: ArrowUpRight, tone: styles.violet },
    { label: "Billed", value: report?.billed, caption: "Charges before credits", icon: ReceiptText, tone: styles.blue },
    { label: "Fee collections", value: report?.collected, caption: "Invoice-linked receipts received", icon: Wallet, tone: styles.green },
    { label: "Closing dues", value: report?.closingDues, caption: "Net balance at period end", icon: ArrowDownLeft, tone: styles.amber },
  ];
  const monthsDiffer = report && filters.period !== report.filters.period;
  const campusesDiffer = report && filters.campus !== report.filters.campus;
  const canExport = report?.userRole === "admin" && !busy && !monthsDiffer && !campusesDiffer && !error;
  const exportQuery = report ? new URLSearchParams({ ...report.filters, export: "1" }) : null;
  const campuses = Array.from(new Set([...(report?.options.campuses ?? []), ...(campus ? [campus] : [])]));
  const movements = [
    { label: "Opening dues", value: report?.openingDues, marker: "" },
    { label: "Billed", value: report?.billed, marker: "+" },
    { label: "Credit adjustments", value: report?.creditAdjustments, marker: "−" },
    { label: "Debit adjustments", value: report?.debitAdjustments, marker: "+" },
    { label: "Applied to dues", value: report?.applied, marker: "−" },
    { label: "Invoice refunds", value: report?.refunds, marker: "+" },
    { label: "Payment reversals", value: report?.reversals, marker: "+" },
  ];
  const maxReceipt = Math.max(0, ...(report?.cashBank ?? []).map(({ amount }) => amount));

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}><Landmark size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={styles.intro}>Track fee collections and see how the outstanding balance changed over the month.</p>
          <div className={styles.heroActions}>
            <a className={styles.jump} href="#accounts-reconciliation"><ArrowDown size={15} aria-hidden="true" /> View reconciliation</a>
            {report?.userRole === "admin" && (
              canExport
                ? <a className={styles.export} href={`/api/reports/accounts-summary?${exportQuery}`} download><Download size={15} aria-hidden="true" /> Export CSV</a>
                : <button className={styles.export} type="button" disabled><Download size={15} aria-hidden="true" /> Export CSV</button>
            )}
            {report && report.userRole !== "admin" && <small className={styles.exportNotice}>CSV export is admin-only</small>}
          </div>
        </div>
        <div className={styles.scope} aria-live="polite">
          <span className={styles.scopeIcon}><CalendarDays size={20} aria-hidden="true" /></span>
          <div>
            <p>Report period</p>
            <strong>{report ? `${dateFormat.format(new Date(report.fromDate))} – ${dateFormat.format(new Date(report.toDate))}` : busy ? "Loading report…" : "Report unavailable"}</strong>
            {report && <small>{report.filters.campus || "All campuses"}</small>}
          </div>
        </div>
      </header>

      <form className={`${styles.filters} no-print`} aria-labelledby="accounts-filters" onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const values = new FormData(event.currentTarget);
        const next = { period: String(values.get("period") || ""), campus: String(values.get("campus") || "") };
        setFilters(next);
        void load(next);
      }}>
        <h2 id="accounts-filters"><SlidersHorizontal size={17} aria-hidden="true" /> Report filters</h2>
        <label>Month
          <input type="month" name="period" required min="1000-01" max="9999-12" value={filters.period} onInput={(event) => {
            const period = event.currentTarget.value;
            setFilters((current) => ({ ...current, period }));
          }} />
        </label>
        <label>Campus
          <select name="campus" value={filters.campus} onChange={(event) => {
            const campus = event.target.value;
            setFilters((current) => ({ ...current, campus }));
          }}>
            <option value="">All campuses</option>
            {campuses.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button className={styles.generate} type="submit" disabled={busy}>
          <ClipboardList size={16} aria-hidden="true" />{busy ? "Generating…" : "Generate report"}
        </button>
        {(monthsDiffer || campusesDiffer) && <p className={styles.filterNote}>Generate the report to apply your changes.</p>}
      </form>

      {error && <div className="form-message error" role="alert">{error}</div>}
      <div className={styles.results} aria-busy={busy}>
        <section className={styles.metrics} aria-label="Accounts summary">
          {metrics.map(({ label, value, caption, icon: Icon, tone }) => (
            <article key={label} className={`${styles.metric} ${tone}`}>
              <div className={styles.metricLabel}><span><Icon size={18} aria-hidden="true" /></span><h2>{label}</h2></div>
              <p><small>PKR</small> <strong>{money(value)}</strong></p>
              <span className={styles.caption}>{caption}</span>
            </article>
          ))}
        </section>

        <div className={styles.breakdown}>
          <section className={styles.panel} id="accounts-reconciliation" aria-labelledby="accounts-reconciliation-title">
            <header className={styles.panelHead}>
              <div className={styles.panelTitle}><span><Scale size={20} aria-hidden="true" /></span><h2 id="accounts-reconciliation-title">Dues reconciliation</h2></div>
              {report && (
                <span className={report.reconciliationOk ? styles.verified : styles.mismatch}>
                  {report.reconciliationOk ? <CircleCheck size={15} aria-hidden="true" /> : <TriangleAlert size={15} aria-hidden="true" />}
                  {report.reconciliationOk ? "Reconciled" : "Mismatch"}
                </span>
              )}
            </header>
            <dl className={styles.movements}>
              {movements.map(({ label, value, marker }) => (
                <div key={label}>
                  <dt><span aria-hidden="true">{marker}</span>{label}</dt>
                  <dd>{money(value)}</dd>
                </div>
              ))}
              <div className={styles.closing}><dt>Closing dues <small>PKR</small></dt><dd>{money(report?.closingDues)}</dd></div>
            </dl>
            {report && <p className={styles.crossCheck}>Calculated closing balance <b>PKR {money(report.reconciled)}</b></p>}
            <details className={styles.dateBasis}>
              <summary>How the balance is calculated</summary>
              <p>{report?.dateBasis ?? "Bills use the invoice issue date. Fee collections use the receipt date."} Payments applied from advances reduce dues and are tracked separately from new collections.</p>
              <p>Closing dues are the opening balance plus charges, debit adjustments, refunds and reversals, less credits and applied payments.</p>
            </details>
          </section>

          <div className={styles.sidePanels}>
            <section className={styles.panel} aria-labelledby="accounts-collections">
              <header className={styles.panelHead}>
                <div className={styles.panelTitle}><span><Wallet size={20} aria-hidden="true" /></span><h2 id="accounts-collections">Collections by method</h2></div>
              </header>
              <div className={styles.collections}>
                {report?.cashBank.length ? (
                  <dl className={styles.methods}>
                    {report.cashBank.map(({ method, amount }) => (
                      <div key={method}>
                        <dt>{method}</dt><dd>PKR {money(amount)}</dd>
                        <dd className={styles.methodTrack} aria-hidden="true"><span style={{ width: `${maxReceipt > 0 ? Math.max(0, (amount / maxReceipt) * 100) : 0}%` }} /></dd>
                      </div>
                    ))}
                  </dl>
                ) : <p className={styles.empty}>{report ? "No fee collections in this period." : busy ? "Loading collections…" : "Collections unavailable."}</p>}
                <div className={styles.sideTotal}><span>Total collected</span><strong>PKR {money(report?.collected)}</strong></div>
              </div>
            </section>

            <section className={styles.panel} aria-labelledby="accounts-advances">
              <header className={styles.panelHead}>
                <div className={styles.panelTitle}><span><HandCoins size={20} aria-hidden="true" /></span><h2 id="accounts-advances">Fee advances</h2></div>
              </header>
              <dl className={styles.advanceAmounts}>
                <div><dt>Received</dt><dd>PKR {money(report?.advances)}</dd></div>
                <div><dt>Refunded</dt><dd>PKR {money(report?.advancesRefunded)}</dd></div>
              </dl>
            </section>
          </div>
        </div>
      </div>
    </section>
  );
}
