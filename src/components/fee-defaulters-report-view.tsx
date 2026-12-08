"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  CalendarClock,
  ChevronDown,
  ClipboardList,
  Download,
  Hourglass,
  ReceiptText,
  SlidersHorizontal,
  Users,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import report from "./class-wise-basic-reports-view.module.css";
import styles from "./fee-defaulters-report-view.module.css";

/**
 * Reporting Area > Fee Defaulters Report (PRD).
 *
 *   "Cutoff, class, minimum balance aur aging select > overdue unpaid
 *    invoice/installment balances with guardian contact > family
 *    grouping/print/export. Future installments aur unverified
 *    payments separately mark hon."
 */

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
  balance: number;
  status: string;
  gender: string;
  guardianName: string;
  guardianMobile: string;
  familyCode: string;
  daysOverdue: number;
  agingBucket: string;
};

type Family = { familyCode: string; students: string[]; balance: number; count: number };

type Future = { invoiceNo: string; admissionNo: string; studentName: string; className: string; campus: string; dueDate: string; total: number; paidAmount: number; balance: number };

type Unverified = { id: number; invoiceId: number | null; invoiceNo: string; studentName: string; className: string; campus: string; amount: number; method: string; reference: string; status: string; receivedAt: string };

type Listing = {
  cutoffDate: string;
  filters: { campus: string; className: string; session: string; minBalance: number; aging: string };
  options: { campuses: string[]; sessions: string[]; classNames: string[] };
  rows: Row[];
  familyGroups: Family[];
  futureInstallments: Future[];
  unverifiedPayments: Unverified[];
  totals: { invoices: number; balance: number; byAging: Record<string, number> };
  userRole: string;
};

const reportUrl = "/api/reports/fee-defaulters";
const agingBuckets = [
  { key: "0-30", label: "0–30 days", tone: styles.recent },
  { key: "31-60", label: "31–60 days", tone: styles.watch },
  { key: "61-90", label: "61–90 days", tone: styles.late },
  { key: "90+", label: "Over 90 days", tone: styles.oldest },
];
const reportDate = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "UTC" });

function initialFilters() {
  return { campus: "", session: "", className: "", minBalance: "0", aging: "", cutoffDate: new Date().toISOString().slice(0, 10) };
}

function dateLabel(value: string) {
  const date = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(date) ? value || "—" : reportDate.format(date);
}

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string) {
  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data;
}

export default function FeeDefaultersReportView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (apply: typeof filters) => {
    setBusy(true);
    try {
      const data = (await api(`${reportUrl}?${new URLSearchParams(apply)}`)) as Listing;
      setListing(data);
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

  const setFilter = (key: keyof typeof filters, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const totals = listing?.totals;
  const applied = listing?.filters;
  const exportParams = listing ? new URLSearchParams({
    ...listing.filters,
    minBalance: String(listing.filters.minBalance),
    cutoffDate: listing.cutoffDate,
    export: "1",
  }) : null;
  const aging = agingBuckets.map((bucket) => ({ ...bucket, balance: totals?.byAging[bucket.key] ?? 0 }));
  const summary = [
    { label: "Overdue invoices", value: totals?.invoices, detail: "With an unpaid balance", Icon: ReceiptText, tone: report.sky },
    { label: "Over 90 days", value: totals ? `PKR ${money(totals.byAging["90+"] ?? 0)}` : undefined, detail: "Oldest overdue balance", Icon: Hourglass, tone: styles.rose },
    { label: "Future installments", value: listing?.futureInstallments.length, detail: "Due after the cutoff", Icon: CalendarClock, tone: report.mint },
    { label: "Pending verification", value: listing?.unverifiedPayments.length, detail: "Payments awaiting review", Icon: ClipboardList, tone: report.violet },
  ];

  return (
    <section className={`${report.page} ${styles.page}`}>
      <header className={`${report.hero} ${styles.hero}`}>
        <div>
          <p className={report.eyebrow}><BarChart3 size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={report.intro}>Review overdue fees by invoice or family and see how long each balance has been outstanding.</p>
          <div className={report.heroActions}>
            <a className={`${report.startButton} ${styles.startButton}`} href="#fee-defaulter-filters"><SlidersHorizontal size={15} aria-hidden="true" /> Set report filters</a>
            {listing?.userRole === "admin" && exportParams ? (
              <a className={report.exportButton} href={`${reportUrl}?${exportParams}`} target="_blank" rel="noreferrer">
                <Download size={15} aria-hidden="true" /> Export CSV
              </a>
            ) : listing ? <span className={report.exportNote}>CSV export requires administrator access.</span> : null}
          </div>
        </div>
        <div className={`${report.snapshot} ${styles.snapshot}`}>
          <span className={report.snapshotIcon}><Wallet size={21} aria-hidden="true" /></span>
          <div>
            <span>Overdue balance</span>
            <strong>{totals ? <><em>PKR</em> {money(totals.balance)}</> : "—"}</strong>
            {listing ? <small><CalendarClock size={14} aria-hidden="true" /> Due through {dateLabel(listing.cutoffDate)}</small> : null}
          </div>
        </div>
      </header>

      <section className={report.metrics} aria-label="Defaulter summary">
        {summary.map(({ label, value, detail, Icon, tone }) => (
          <article className={report.metric} key={label}>
            <span className={`${report.metricIcon} ${tone}`}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{value ?? "—"}</strong>
              <small>{detail}</small>
            </div>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}

      <section aria-labelledby="fee-defaulter-filters" className={`${report.panel} no-print`}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="fee-defaulter-filters" tabIndex={-1}>Report filters</h2>
            <p>Choose a cutoff date and narrow the report by balance, age, or class.</p>
          </div>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) void load(filters); }}>
          <div className={`${report.filters} ${styles.filters}`}>
            <label>
              <span>Cutoff date</span>
              <input onInput={(e) => setFilter("cutoffDate", e.currentTarget.value)} type="date" value={filters.cutoffDate} />
            </label>
            <label>
              <span>Campus</span>
              <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
                <option value="">All campuses</option>
                {(listing?.options.campuses ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>
              <span>Session</span>
              <select onChange={(e) => setFilter("session", e.target.value)} value={filters.session}>
                <option value="">All sessions</option>
                {(listing?.options.sessions ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label>
              <span>Class</span>
              <select onChange={(e) => setFilter("className", e.target.value)} value={filters.className}>
                <option value="">All classes</option>
                {(listing?.options.classNames ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>
              <span>Min balance (PKR)</span>
              <input onChange={(e) => setFilter("minBalance", e.target.value)} placeholder="0.00" step="any" type="number" value={filters.minBalance} />
            </label>
            <label>
              <span>Aging</span>
              <select onChange={(e) => setFilter("aging", e.target.value)} value={filters.aging}>
                <option value="">All ages</option>
                {agingBuckets.map((bucket) => <option key={bucket.key} value={bucket.key}>{bucket.label}</option>)}
              </select>
            </label>
            <button className="btn primary" disabled={busy} type="submit">
              <ClipboardList size={15} aria-hidden="true" /> {busy ? "Generating…" : "Generate report"}
            </button>
          </div>
        </form>
        <details className={report.dateBasis}>
          <summary><CalendarClock size={15} aria-hidden="true" /> How the overdue balance is calculated <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>For eligible invoices due on or before the cutoff, the balance is the invoice total less payments recorded against it. Future installments and payments pending verification have their own sections.</p>
        </details>
      </section>

      <section aria-busy={busy} aria-labelledby="fee-overdue-invoices" className={`${report.panel} no-print`}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><ReceiptText size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="fee-overdue-invoices">Overdue invoices</h2>
            <p>{listing ? `${applied?.campus || "All campuses"} · ${applied?.session || "All sessions"} · Due through ${dateLabel(listing.cutoffDate)}` : "Balances and guardian contacts"}</p>
          </div>
        </div>
        {totals ? (
          <div className={styles.aging}>
            <h3>Overdue balance by age</h3>
            {totals.balance > 0 ? (
              <div aria-hidden="true" className={styles.agingBar}>
                {aging.filter((bucket) => bucket.balance > 0).map((bucket) => (
                  <span className={bucket.tone} key={bucket.key} style={{ flexGrow: bucket.balance }} />
                ))}
              </div>
            ) : null}
            <dl className={styles.agingLegend}>
              {aging.map((bucket) => (
                <div key={bucket.key}>
                  <dt><span aria-hidden="true" className={bucket.tone} />{bucket.label}</dt>
                  <dd>PKR {money(bucket.balance)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
        <div aria-label="Overdue invoice details" className={`${report.tableWrap} ${styles.invoiceTable}`} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Invoice / Student</th>
                <th>Class · Campus</th>
                <th>Issue / Due</th>
                <th>Total (PKR)</th>
                <th>Paid (PKR)</th>
                <th>Balance (PKR)</th>
                <th>Aging</th>
                <th>Guardian contact</th>
              </tr>
            </thead>
            <tbody>
              {(listing?.rows ?? []).length ? (
                (listing?.rows ?? []).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>{r.invoiceNo}</b>
                      <small>{r.studentName}</small>
                      <small>{r.admissionNo}</small>
                    </td>
                    <td>
                      <small>{r.className}</small>
                      <small>{r.campus}</small>
                    </td>
                    <td>
                      <small>Issued {dateLabel(r.issueDate)}</small>
                      <small>Due {dateLabel(r.dueDate)}</small>
                    </td>
                    <td>{money(r.total)}</td>
                    <td>{money(r.paidAmount)}</td>
                    <td><b className={styles.overdueAmount}>{money(r.balance)}</b></td>
                    <td>
                      <span className={r.agingBucket === "90+" ? "dpv-chip dpv-chip-red" : r.agingBucket === "61-90" ? "dpv-chip dpv-chip-orange" : "dpv-chip dpv-chip-gray"}>
                        {r.daysOverdue} {r.daysOverdue === 1 ? "day" : "days"}
                      </span>
                    </td>
                    <td>
                      <small>{r.guardianName || "-"}</small>
                      <small>{r.guardianMobile}</small>
                      <small>{r.familyCode}</small>
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={report.empty} colSpan={8}>{listing ? "No overdue invoices match these filters." : error ? "The report is unavailable." : "Loading overdue invoices…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="fee-family-balances" className={`${report.panel} no-print`}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><Users size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="fee-family-balances">Overdue balances by family</h2>
            <p>Combined balances across each family’s overdue invoices.</p>
          </div>
        </div>
        <div aria-label="Family balance details" className={`${report.tableWrap} ${styles.secondaryTable}`} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Family</th>
                <th>Students</th>
                <th>Invoices</th>
                <th>Balance (PKR)</th>
              </tr>
            </thead>
            <tbody>
              {(listing?.familyGroups ?? []).length ? (
                (listing?.familyGroups ?? []).map((f) => (
                  <tr key={f.familyCode}>
                    <td><b>{f.familyCode}</b></td>
                    <td><small>{f.students.join(", ")}</small></td>
                    <td>{f.count}</td>
                    <td><b>{money(f.balance)}</b></td>
                  </tr>
                ))
              ) : (
                <tr><td className={report.empty} colSpan={4}>{listing ? "No family balances for these filters." : error ? "Family balances are unavailable." : "Loading family balances…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="fee-future-installments" className={`${report.panel} no-print`}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><CalendarClock size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="fee-future-installments">Future installments</h2>
            <p>Scheduled payments due after the report cutoff.</p>
          </div>
        </div>
        <div aria-label="Future installment details" className={`${report.tableWrap} ${styles.secondaryTable}`} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Invoice / Student</th>
                <th>Class</th>
                <th>Due date</th>
                <th>Total (PKR)</th>
                <th>Paid (PKR)</th>
                <th>Balance (PKR)</th>
              </tr>
            </thead>
            <tbody>
              {(listing?.futureInstallments ?? []).length ? (
                (listing?.futureInstallments ?? []).map((r, i) => (
                  <tr key={i}>
                    <td>
                      <b>{r.invoiceNo}</b>
                      <small>{r.studentName}</small>
                    </td>
                    <td>{r.className}</td>
                    <td>{dateLabel(r.dueDate)}</td>
                    <td>{money(r.total)}</td>
                    <td>{money(r.paidAmount)}</td>
                    <td>{money(r.balance)}</td>
                  </tr>
                ))
              ) : (
                <tr><td className={report.empty} colSpan={6}>{listing ? "No future installments." : error ? "Future installments are unavailable." : "Loading future installments…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="fee-unverified-payments" className={`${report.panel} no-print`}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><ClipboardList size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="fee-unverified-payments">Payments pending verification</h2>
            <p>Payments awaiting review before posting to an invoice.</p>
          </div>
        </div>
        <div aria-label="Unverified payment details" className={`${report.tableWrap} ${styles.secondaryTable}`} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Invoice / Student</th>
                <th>Class</th>
                <th>Amount (PKR)</th>
                <th>Method</th>
                <th>Reference</th>
                <th>Received</th>
              </tr>
            </thead>
            <tbody>
              {(listing?.unverifiedPayments ?? []).length ? (
                (listing?.unverifiedPayments ?? []).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>{r.invoiceNo || "-"}</b>
                      <small>{r.studentName}</small>
                    </td>
                    <td>{r.className}</td>
                    <td><b>{money(r.amount)}</b></td>
                    <td>{r.method}</td>
                    <td>{r.reference || "-"}</td>
                    <td>{dateLabel(r.receivedAt)}</td>
                  </tr>
                ))
              ) : (
                <tr><td className={report.empty} colSpan={6}>{listing ? "No unverified payments." : error ? "Unverified payments are unavailable." : "Loading unverified payments…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}
