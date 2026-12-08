"use client";

import { useCallback, useEffect, useId, useState } from "react";
import {
  ArrowUpRight,
  BarChart3,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  Download,
  Layers3,
  ReceiptText,
  SlidersHorizontal,
  Users,
  Wallet,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import report from "./class-wise-basic-reports-view.module.css";
import styles from "./head-wise-dues-summary-view.module.css";

/**
 * Reporting Area > Head Wise Dues Summary (PRD).
 *
 *   "Cutoff, class, head select > each fee head ke charges, credits,
 *    allocated collections aur outstanding > student drill-down.
 *    Payment allocation fee-head wise ho taake total reconcile kare."
 */

type Row = {
  feeHead: string;
  className: string;
  campus: string;
  invoiceCount: number;
  charges: number;
  credit: number;
  allocated: number;
  outstanding: number;
};

type DrillRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  campus: string;
  charge: number;
  issueDate: string;
  dueDate: string;
  status: string;
};

type Listing = {
  dateBasis: string;
  cutoffDate: string;
  filters: { campus: string; className: string; session: string; head: string };
  options: { campuses: string[]; sessions: string[]; classNames: string[]; heads: string[] };
  rows: Row[];
  totals: { charges: number; credit: number; allocated: number; outstanding: number };
  userRole: string;
};

type Filters = Listing["filters"] & { cutoffDate: string };
const reportUrl = "/api/reports/head-wise-dues";

function initialFilters(): Filters {
  return { campus: "", session: "", className: "", head: "", cutoffDate: new Date().toISOString().slice(0, 10) };
}

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data;
}

function StudentChargesDialog({ row, applied, onClose }: { row: Row; applied: Filters; onClose: () => void }) {
  const titleId = useId();
  const [rows, setRows] = useState<DrillRow[] | null>(null);
  const [error, setError] = useState("");
  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const query = new URLSearchParams({ ...applied, campus: row.campus, className: row.className, detail: row.feeHead }).toString();

  useEffect(() => {
    const controller = new AbortController();
    void api<{ rows: DrillRow[] }>(`${reportUrl}?${query}`, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setRows(data.rows); })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Student charges could not be loaded.");
      });
    return () => controller.abort();
  }, [query]);

  return (
    <dialog aria-labelledby={titleId} className={report.dialog} onClose={onClose} ref={showDialog}>
      <div className={report.panelHeader}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><Users size={19} aria-hidden="true" /></span>
          <div>
            <h2 id={titleId}>{row.feeHead} student charges</h2>
            <p>{row.className} · {row.campus} · Issued through {applied.cutoffDate}</p>
          </div>
        </div>
        <button aria-label="Close student charges" className={report.closeButton} onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">
          <X size={19} aria-hidden="true" />
        </button>
      </div>
      {error ? <p className="form-message error" role="alert">{error}</p> : null}
      {rows ? (
        <div aria-label="Itemized student charges" className={report.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr><th>Admission no.</th><th>Student</th><th>Class</th><th>Campus</th><th>Charge (PKR)</th><th>Issue / Due</th><th>Status</th></tr>
            </thead>
            <tbody>
              {rows.length ? rows.map((charge, index) => (
                <tr key={`${charge.admissionNo}-${index}`}>
                  <td>{charge.admissionNo}</td>
                  <td><b>{charge.studentName}</b></td>
                  <td>{charge.className}</td>
                  <td>{charge.campus}</td>
                  <td><b>{money(charge.charge)}</b></td>
                  <td><small>Issued {charge.issueDate}</small><small>Due {charge.dueDate}</small></td>
                  <td>{charge.status}</td>
                </tr>
              )) : <tr><td className={report.empty} colSpan={7}>No student charges match this fee head and class.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : error ? null : <p className={report.loading} role="status">Loading student charges…</p>}
    </dialog>
  );
}

export default function HeadWiseDuesSummaryView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(false);
  const [drill, setDrill] = useState<Row | null>(null);

  const load = useCallback(async (apply: typeof filters) => {
    setBusy(true);
    try {
      const data = await api<Listing>(`${reportUrl}?${new URLSearchParams(apply)}`);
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

  const applied = listing ? { ...listing.filters, cutoffDate: listing.cutoffDate } : null;
  const rows = listing?.rows ?? [];
  const totals = listing?.totals;
  const maximumOutstanding = rows.reduce((maximum, row) => Math.max(maximum, row.outstanding), 0);
  const summary = [
    { label: "Charges", value: totals?.charges, Icon: ReceiptText, tone: report.sky, detail: "Billed across fee heads" },
    { label: "Credits", value: totals?.credit, Icon: ClipboardList, tone: styles.gold, detail: "Share of invoice discounts" },
    { label: "Allocated payments", value: totals?.allocated, Icon: Wallet, tone: report.mint, detail: "Payments applied to fee heads" },
  ];

  return (
    <section className={`${report.page} ${styles.page}`}>
      <header className={`${report.hero} ${styles.hero}`}>
        <div>
          <p className={report.eyebrow}><BarChart3 size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={report.intro}>See what was billed, credited, and collected for each fee head. Open a row to see the student charges behind it.</p>
          <div className={report.heroActions}>
            <a className={`${report.startButton} ${styles.startButton}`} href="#head-dues-filters"><SlidersHorizontal size={15} aria-hidden="true" /> Set report filters</a>
            {listing?.userRole === "admin" && applied ? (
              <a className={report.exportButton} href={`${reportUrl}?${new URLSearchParams({ ...applied, export: "1" })}`} target="_blank" rel="noreferrer">
                <Download size={15} aria-hidden="true" /> Export CSV
              </a>
            ) : listing ? <span className={report.exportNote}>CSV export requires administrator access.</span> : null}
          </div>
        </div>
        <div className={`${report.snapshot} ${styles.snapshot}`}>
          <span className={report.snapshotIcon}><Wallet size={21} aria-hidden="true" /></span>
          <div>
            <span>Outstanding balance</span>
            <strong>{totals ? <><em>PKR</em> {money(totals.outstanding)}</> : "—"}</strong>
            {applied ? <small><CalendarDays size={14} aria-hidden="true" /> Invoices issued through {applied.cutoffDate}</small> : null}
          </div>
        </div>
      </header>

      <section className={report.metrics} aria-label="Dues summary">
        {summary.map(({ label, value, Icon, tone, detail }) => (
          <article className={report.metric} key={label}>
            <span className={`${report.metricIcon} ${tone}`}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{value === undefined ? "—" : `PKR ${money(value)}`}</strong>
              <small>{detail}</small>
            </div>
          </article>
        ))}
        <article className={report.metric}>
          <span className={`${report.metricIcon} ${report.violet}`}><Layers3 size={19} aria-hidden="true" /></span>
          <div>
            <span>Fee heads</span>
            <strong>{listing ? new Set(rows.map((row) => row.feeHead)).size : "—"}</strong>
            <small>Matching the report filters</small>
          </div>
        </article>
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}

      <section aria-labelledby="head-dues-filters" className={`${report.panel} no-print`}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="head-dues-filters" tabIndex={-1}>Report filters</h2>
            <p>Choose the cutoff date, campus, session, class, or fee head.</p>
          </div>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) void load(filters); }}>
          <div className={report.filters}>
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
              <span>Fee head</span>
              <select onChange={(e) => setFilter("head", e.target.value)} value={filters.head}>
                <option value="">All heads</option>
                {(listing?.options.heads ?? []).map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
            <button className="btn primary" disabled={busy} type="submit">
              <ClipboardList size={15} aria-hidden="true" /> {busy ? "Generating…" : "Generate report"}
            </button>
          </div>
        </form>
        <details className={report.dateBasis}>
          <summary><CalendarDays size={15} aria-hidden="true" /> How the balance is calculated <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>The cutoff applies to invoice issue dates. Outstanding balance is charges less proportional invoice credits and allocated collections.</p>
        </details>
      </section>

      <section aria-busy={busy} aria-labelledby="head-dues-results" className={`${report.panel} no-print`}>
        <div className={report.panelHeader}>
          <div className={report.sectionTitle}>
            <span className={report.sectionIcon}><BarChart3 size={19} aria-hidden="true" /></span>
            <div>
              <h2 id="head-dues-results">Dues by fee head</h2>
              <p>{applied ? `${applied.campus || "All campuses"} · ${applied.session || "All sessions"} · Amounts in PKR` : "Amounts in PKR"}</p>
            </div>
          </div>
          {listing ? <span className={report.resultCount}>{rows.length} {rows.length === 1 ? "row" : "rows"}</span> : null}
        </div>
        <div aria-label="Fee head balance details" className={report.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Fee head</th>
                <th>Class · Campus</th>
                <th>Invoices</th>
                <th>Charges</th>
                <th>Credits</th>
                <th>Allocated</th>
                <th>Outstanding</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((r) => (
                  <tr key={JSON.stringify([r.feeHead, r.className, r.campus])}>
                    <td><b>{r.feeHead}</b></td>
                    <td>
                      <small>{r.className}</small>
                      <small>{r.campus}</small>
                    </td>
                    <td>{r.invoiceCount}</td>
                    <td>{money(r.charges)}</td>
                    <td>{money(r.credit)}</td>
                    <td>{money(r.allocated)}</td>
                    <td>
                      <div className={styles.outstanding}>
                        <b>{money(r.outstanding)}</b>
                        {r.outstanding > 0 ? <progress aria-hidden="true" max={maximumOutstanding} value={r.outstanding} /> : null}
                      </div>
                    </td>
                    <td>
                      <button aria-label={`Students for ${r.feeHead}, ${r.className}, ${r.campus}`} className={report.rosterButton} disabled={busy} onClick={() => setDrill(r)} type="button">
                        Students <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={report.empty} colSpan={8}>{listing ? "No dues match these filters." : error ? "The report is unavailable." : "Loading fee head balances…"}</td></tr>
              )}
            </tbody>
            {rows.length && totals ? (
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  <td />
                  <td />
                  <td>{money(totals.charges)}</td>
                  <td>{money(totals.credit)}</td>
                  <td>{money(totals.allocated)}</td>
                  <td>{money(totals.outstanding)}</td>
                  <td />
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </section>

      {drill && applied ? <StudentChargesDialog applied={applied} onClose={() => setDrill(null)} row={drill} /> : null}
    </section>
  );
}
