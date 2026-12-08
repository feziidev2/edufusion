"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, BookOpenText, CalendarDays, ChevronDown, Download, Landmark, SlidersHorizontal } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import report from "./class-wise-basic-reports-view.module.css";
import styles from "./debit-credit-statement-view.module.css";

type EntityType = "Fee Head" | "Expense Category";
type Filters = { entityType: EntityType; entity: string; campus: string; fromDate: string; toDate: string };
type Line = { date: string; debit: number; credit: number; runningBalance: number; source: string; party: string };

type Listing = {
  entityType: EntityType;
  debitMeaning: string;
  creditMeaning: string;
  balanceMeaning: string;
  dateBasis: string;
  fromDate: string;
  toDate: string;
  filters: Pick<Filters, "campus" | "entity" | "entityType">;
  options: { byType: Record<EntityType, { entities: string[]; campuses: string[] }> };
  openingBalance: number;
  lines: Line[];
  totals: { debit: number; credit: number; closingBalance: number };
  userRole: string;
};

const statementUrl = "/api/reports/debit-credit";
const schoolDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" });
const displayDate = new Intl.DateTimeFormat("en-PK", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const currency = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const entityLabels = { "Fee Head": "All fee heads", "Expense Category": "All expense categories" };

function initialFilters(): Filters {
  const toDate = schoolDate.format(new Date());
  return { entityType: "Fee Head", entity: "", campus: "", fromDate: toDate.slice(0, 7) + "-01", toDate };
}

function formatDate(value: string) {
  const date = Date.parse(value + "T00:00:00Z");
  return Number.isNaN(date) ? value : displayDate.format(date);
}

export default function DebitCreditStatementView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(true);

  const load = useCallback(async (apply: Filters, signal?: AbortSignal) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(statementUrl + "?" + new URLSearchParams(apply), { signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((data as { error?: string }).error || "The statement could not be generated.");
      if (!signal?.aborted) setListing(data as Listing);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "The statement could not be generated.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(initialFilters(), controller.signal);
    return () => controller.abort();
  }, [load]);

  function setFilter(key: Exclude<keyof Filters, "entityType">, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  const options = listing?.options.byType[filters.entityType];
  const period = listing ? formatDate(listing.fromDate) + " – " + formatDate(listing.toDate) : "";
  const exportParams = listing?.userRole === "admin" ? new URLSearchParams({
    ...listing.filters, fromDate: listing.fromDate, toDate: listing.toDate, export: "1",
  }) : null;
  const isExpense = listing?.entityType === "Expense Category";
  const metrics = [
    { label: "Opening balance", value: listing?.openingBalance, detail: "Balance before the selected dates", icon: Landmark, tone: styles.openingTone },
    { label: "Total debits", value: listing?.totals.debit, detail: isExpense ? "Posted expenses" : "Fee charges raised", icon: ArrowUpRight, tone: styles.debitTone },
    { label: "Total credits", value: listing?.totals.credit, detail: isExpense ? "Expense reversals" : "Collections allocated", icon: ArrowDownLeft, tone: styles.creditTone },
  ];

  return (
    <section className={report.page + " " + styles.page}>
      <header className={report.hero + " " + styles.hero}>
        <div>
          <p className={report.eyebrow}><BookOpenText size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={report.intro}>Follow fee charges, collections, or expense movements from opening to closing balance.</p>
          <div className={report.heroActions + " no-print"}>
            <a className={report.startButton + " " + styles.start} href="#statement-filters">Set statement filters <ArrowRight size={14} aria-hidden="true" /></a>
            {exportParams ? (
              <a className={report.exportButton} href={statementUrl + "?" + exportParams} download>
                <Download size={15} aria-hidden="true" /> Export CSV
              </a>
            ) : listing ? <span className={report.exportNote}>CSV export is for admins</span> : null}
          </div>
        </div>
        <div className={styles.balance}>
          <span className={styles.balanceLabel}>Closing balance <span>PKR</span></span>
          <strong>{listing ? currency.format(listing.totals.closingBalance) : "—"}</strong>
          {period && <small><CalendarDays size={14} aria-hidden="true" />{period}</small>}
        </div>
      </header>

      <section aria-label="Statement totals in PKR" className={report.metrics + " " + styles.metrics}>
        {metrics.map(({ label, value, detail, icon: Icon, tone }) => (
          <article key={label} className={report.metric + " " + styles.metric}>
            <span className={report.metricIcon + " " + tone}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{value === undefined ? "—" : currency.format(value)}</strong>
              <small>{detail}</small>
            </div>
            <span className={styles.currency}>PKR</span>
          </article>
        ))}
      </section>

      <section aria-labelledby="statement-filters" className={report.panel + " no-print"}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon + " " + styles.openingTone}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="statement-filters" tabIndex={-1}>Statement filters</h2>
            <p>Choose the ledger and the dates to include.</p>
          </div>
        </div>
        <form className={report.filters + " " + styles.filters} onSubmit={(event) => { event.preventDefault(); void load(filters); }}>
          <label><span>Entity type</span>
            <select value={filters.entityType} onChange={(event) => {
              const entityType = event.target.value as EntityType;
              setFilters((current) => ({
                ...current, entityType, entity: "",
                campus: listing?.options.byType[entityType].campuses.includes(current.campus) ? current.campus : "",
              }));
            }}>
              <option>Fee Head</option>
              <option>Expense Category</option>
            </select>
          </label>
          <label><span>Entity</span>
            <select value={filters.entity} onChange={(event) => setFilter("entity", event.target.value)}>
              <option value="">{entityLabels[filters.entityType]}</option>
              {options?.entities.map((entity) => <option key={entity}>{entity}</option>)}
            </select>
          </label>
          <label><span>Campus</span>
            <select value={filters.campus} onChange={(event) => setFilter("campus", event.target.value)}>
              <option value="">All campuses</option>
              {options?.campuses.map((campus) => <option key={campus}>{campus}</option>)}
            </select>
          </label>
          <label><span>From date</span>
            <input type="date" required max={filters.toDate || undefined} value={filters.fromDate} onChange={(event) => setFilter("fromDate", event.target.value)} />
          </label>
          <label><span>To date</span>
            <input type="date" required min={filters.fromDate || undefined} value={filters.toDate} onChange={(event) => setFilter("toDate", event.target.value)} />
          </label>
          <button className={styles.generate} disabled={busy} type="submit"><BookOpenText size={15} aria-hidden="true" />{busy ? "Generating…" : "Generate statement"}</button>
        </form>
        {error && <p role="alert" className="form-message error">{error}</p>}
        {listing && <details className={report.dateBasis + " " + styles.basis}>
          <summary><BookOpenText size={15} aria-hidden="true" /> How to read this statement <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>{listing.debitMeaning} {listing.creditMeaning} {listing.balanceMeaning} {listing.dateBasis}</p>
        </details>}
      </section>

      <section aria-labelledby="statement-transactions" aria-busy={busy} className={report.panel}>
        <div className={report.panelHeader + " " + styles.panelHeader}>
          <div className={report.sectionTitle}>
            <span className={report.sectionIcon + " " + styles.openingTone}><BookOpenText size={19} aria-hidden="true" /></span>
            <div><h2 id="statement-transactions">Transaction ledger</h2>
              {listing && <p>{listing.filters.entity || entityLabels[listing.entityType]} · {listing.filters.campus || "All campuses"}</p>}
            </div>
          </div>
          {listing && <span className={report.resultCount + " " + styles.count}>{listing.lines.length} {listing.lines.length === 1 ? "transaction" : "transactions"}</span>}
        </div>
        <div className={report.tableWrap + " " + styles.table} role="region" aria-label="Debit and credit transactions in PKR" tabIndex={0}>
          <table className="dpv-table">
            <thead><tr>
              <th scope="col">Date</th><th scope="col">Source transaction</th><th scope="col">Party</th>
              <th scope="col" className={styles.number}>Debit (PKR)</th>
              <th scope="col" className={styles.number}>Credit (PKR)</th>
              <th scope="col" className={styles.number}>Running balance (PKR)</th>
            </tr></thead>
            <tbody>
              {listing && <tr className={styles.opening}>
                <th scope="row" colSpan={5}>Opening balance</th><td className={styles.number}>{currency.format(listing.openingBalance)}</td>
              </tr>}
              {listing?.lines.length ? listing.lines.map((line, index) => (
                <tr key={index}>
                  <td className={styles.date}>{formatDate(line.date)}</td>
                  <td><strong>{line.source || "—"}</strong></td><td>{line.party || "—"}</td>
                  <td className={styles.number + " " + (line.debit ? styles.debitValue : "")}>{line.debit ? currency.format(line.debit) : "—"}</td>
                  <td className={styles.number + " " + (line.credit ? styles.creditValue : "")}>{line.credit ? currency.format(line.credit) : "—"}</td>
                  <td className={styles.number}><strong>{currency.format(line.runningBalance)}</strong></td>
                </tr>
              )) : (
                <tr><td className={report.empty} colSpan={6}>{listing ? "No transactions match the selected filters." : busy ? "Loading transactions…" : "The ledger is unavailable."}</td></tr>
              )}
            </tbody>
            {listing && <tfoot><tr>
              <th scope="row" colSpan={3}>Period totals and closing balance</th>
              <td className={styles.number}>{currency.format(listing.totals.debit)}</td>
              <td className={styles.number}>{currency.format(listing.totals.credit)}</td>
              <td className={styles.number + " " + styles.closing}>{currency.format(listing.totals.closingBalance)}</td>
            </tr></tfoot>}
          </table>
        </div>
      </section>
    </section>
  );
}
