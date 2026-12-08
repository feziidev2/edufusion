"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, BarChart3, CalendarDays, ChevronDown, ClipboardList, Download, Layers3, SlidersHorizontal, Wallet } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import report from "./class-wise-basic-reports-view.module.css";
import styles from "./income-expense-report-view.module.css";

type Line = { head: string; amount: number };
type Filters = { fromDate: string; toDate: string; campus: string; account: string; basis: string };

type Listing = {
  dateBasis: string;
  basis: string;
  fromDate: string;
  toDate: string;
  filters: Pick<Filters, "campus" | "account" | "basis">;
  options: { campuses: string[]; accounts: { id: number; name: string; accountType: string }[] };
  income: Line[];
  expense: Line[];
  totals: { income: number; expense: number; surplus: number };
  userRole: string;
};

const reportUrl = "/api/reports/income-expense";
const schoolDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" });
const displayDate = new Intl.DateTimeFormat("en-PK", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const currency = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function initialFilters(): Filters {
  const toDate = schoolDate.format(new Date());
  return { fromDate: toDate.slice(0, 7) + "-01", toDate, campus: "", account: "", basis: "cash" };
}

function formatDate(value: string) {
  const date = Date.parse(value + "T00:00:00Z");
  return Number.isNaN(date) ? value : displayDate.format(date);
}

function CategoryTable({ label, lines, total, error }: {
  label: "Income" | "Expenses";
  lines: Line[] | undefined;
  total: number | undefined;
  error: string;
}) {
  const isIncome = label === "Income";
  const Icon = isIncome ? ArrowDownLeft : ArrowUpRight;
  const id = isIncome ? "income-report-categories" : "expense-report-categories";

  return (
    <section aria-labelledby={id} className={report.panel + " " + styles.categoryPanel}>
      <div className={report.panelHeader}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon + " " + (isIncome ? styles.incomeTone : styles.expenseTone)}><Icon size={19} aria-hidden="true" /></span>
          <div><h2 id={id}>{label} by category</h2></div>
        </div>
        {lines ? <span className={report.resultCount}>{lines.length} {lines.length === 1 ? "category" : "categories"}</span> : null}
      </div>
      <div aria-label={label + " category amounts"} className={report.tableWrap + " " + styles.tableWrap} role="region" tabIndex={0}>
        <table className="dpv-table">
          <thead><tr><th scope="col">Category</th><th scope="col">Amount (PKR)</th></tr></thead>
          <tbody>
            {lines?.length ? lines.map((line) => (
              <tr key={line.head}><td>{line.head}</td><td>{currency.format(line.amount)}</td></tr>
            )) : (
              <tr><td className={report.empty} colSpan={2}>{lines ? "No amounts in this date range." : error ? "Category amounts are unavailable." : "Loading categories…"}</td></tr>
            )}
          </tbody>
          {total !== undefined ? (
            <tfoot><tr><th scope="row">{isIncome ? "Total income" : "Total expenses"}</th><td>{currency.format(total)}</td></tr></tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}

export default function IncomeExpenseReportView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (apply: Filters) => {
    setBusy(true);
    try {
      const response = await fetch(reportUrl + "?" + new URLSearchParams(apply));
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((data as { error?: string }).error || "The report could not be generated.");
      setListing(data as Listing);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(initialFilters());
  }, [load]);

  const setFilter = (key: keyof Filters, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const totals = listing?.totals;
  const deficit = (totals?.surplus ?? 0) < 0;
  const resultLabel = !totals ? "Net result" : deficit ? "Net deficit" : totals.surplus > 0 ? "Net surplus" : "Balanced";
  const basisLabel = listing?.basis === "accrual" ? "Accrual basis" : "Cash basis";
  const period = listing ? formatDate(listing.fromDate) + " – " + formatDate(listing.toDate) : "";
  const exportQuery = listing ? new URLSearchParams({
    ...listing.filters, fromDate: listing.fromDate, toDate: listing.toDate, basis: listing.basis, export: "1",
  }) : null;
  const comparison = [
    { label: "Total income", value: totals?.income, detail: "Revenue in this period", Icon: ArrowDownLeft, tone: styles.incomeTone, bar: styles.incomeBar },
    { label: "Total expenses", value: totals?.expense, detail: "Spending in this period", Icon: ArrowUpRight, tone: styles.expenseTone, bar: styles.expenseBar },
  ];
  const comparisonMax = Math.max(0, totals?.income ?? 0, totals?.expense ?? 0);

  return (
    <section className={report.page + " " + styles.page}>
      <header className={report.hero + " " + styles.hero}>
        <div>
          <p className={report.eyebrow}><BarChart3 size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={report.intro}>Compare income and spending by category, and see whether the selected period ended in a surplus or deficit.</p>
          <div className={report.heroActions}>
            <a className={report.startButton + " " + styles.startButton} href="#income-expense-filters"><SlidersHorizontal size={15} aria-hidden="true" /> Set report filters</a>
            {listing?.userRole === "admin" && exportQuery ? (
              <a className={report.exportButton} href={reportUrl + "?" + exportQuery} target="_blank" rel="noreferrer">
                <Download size={15} aria-hidden="true" /> Export CSV
              </a>
            ) : listing ? <span className={report.exportNote}>CSV export requires administrator access.</span> : null}
          </div>
        </div>
        <div className={report.snapshot + " " + styles.snapshot} data-deficit={deficit}>
          <span className={report.snapshotIcon}><Wallet size={21} aria-hidden="true" /></span>
          <div>
            <span>{resultLabel}</span>
            <strong>{totals ? <><em>PKR</em> {currency.format(Math.abs(totals.surplus))}</> : "—"}</strong>
            {listing ? (
              <small className={styles.snapshotMeta}><span>{basisLabel}</span><span><CalendarDays size={13} aria-hidden="true" /> {period}</span></small>
            ) : null}
          </div>
        </div>
      </header>

      <section className={report.metrics + " " + styles.metrics} aria-label="Income and expense summary">
        {comparison.map(({ label, value, detail, Icon, tone, bar }) => (
          <article className={report.metric + " " + styles.comparison} key={label}>
            <span className={report.metricIcon + " " + tone}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{value === undefined ? "—" : "PKR " + currency.format(value)}</strong>
              <small>{detail}</small>
              {value !== undefined && value >= 0 && comparisonMax > 0 ? (
                <progress aria-hidden="true" className={bar} max={comparisonMax} value={value} />
              ) : null}
            </div>
          </article>
        ))}
        <article className={report.metric}>
          <span className={report.metricIcon + " " + report.violet}><Layers3 size={19} aria-hidden="true" /></span>
          <div>
            <span>Categories</span>
            <strong>{listing ? listing.income.length + listing.expense.length : "—"}</strong>
            <small>{listing ? listing.income.length + " income · " + listing.expense.length + " expense" : "Income and expense categories"}</small>
          </div>
        </article>
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}

      <section aria-labelledby="income-expense-filters" className={report.panel + " no-print"}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="income-expense-filters" tabIndex={-1}>Report filters</h2>
            <p>Choose a date range, campus, account, and accounting basis.</p>
          </div>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) void load(filters); }}>
          <div className={report.filters + " " + styles.filters}>
            <label>
              <span>From date</span>
              <input max={filters.toDate || undefined} onInput={(e) => setFilter("fromDate", e.currentTarget.value)} required type="date" value={filters.fromDate} />
            </label>
            <label>
              <span>To date</span>
              <input min={filters.fromDate || undefined} onInput={(e) => setFilter("toDate", e.currentTarget.value)} required type="date" value={filters.toDate} />
            </label>
            <label>
              <span>Campus</span>
              <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
                <option value="">All campuses</option>
                {(listing?.options.campuses ?? []).map((campus) => <option key={campus} value={campus}>{campus}</option>)}
              </select>
            </label>
            <label>
              <span>Account</span>
              <select onChange={(e) => setFilter("account", e.target.value)} value={filters.account}>
                <option value="">All accounts</option>
                {(listing?.options.accounts ?? []).map((account) => <option key={account.id} value={account.name}>{account.name} ({account.accountType})</option>)}
              </select>
            </label>
            <label>
              <span>Accounting basis</span>
              <select onChange={(e) => setFilter("basis", e.target.value)} value={filters.basis}>
                <option value="cash">Cash basis</option>
                <option value="accrual">Accrual basis</option>
              </select>
            </label>
            <button className="btn primary" disabled={busy} type="submit">
              <ClipboardList size={15} aria-hidden="true" /> {busy ? "Generating…" : "Generate report"}
            </button>
          </div>
        </form>
        <details className={report.dateBasis}>
          <summary><CalendarDays size={15} aria-hidden="true" /> How the accounting basis works <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>Cash basis uses posted fee collections and expense payments. Accrual basis uses issued fee invoices and approved or posted expenses. Each basis uses the selected date range.</p>
        </details>
      </section>

      <section aria-busy={busy} aria-label="Income and expense categories" className={styles.categories + " no-print"}>
        <CategoryTable error={error} label="Income" lines={listing?.income} total={totals?.income} />
        <CategoryTable error={error} label="Expenses" lines={listing?.expense} total={totals?.expense} />
      </section>
    </section>
  );
}
