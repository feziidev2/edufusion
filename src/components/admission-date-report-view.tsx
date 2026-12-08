"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ArrowDown, CalendarDays, CircleCheck, ClipboardList, Download, ListFilter,
  RotateCcw, Send, UserRoundCheck, Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { schoolReportDates } from "@/lib/report-format";
import shared from "./detailed-income-report-view.module.css";
import styles from "./admission-date-report-view.module.css";

type Filters = { fromDate: string; toDate: string; campus: string; className: string; status: string };

type Row = {
  id: number;
  applicationNo: string;
  admissionNo: string;
  fullName: string;
  campus: string;
  sessionName: string;
  admissionDate: string;
  className: string;
  sectionName: string;
  admissionType: string;
  source: string;
  status: string;
  submittedAt: string;
  submittedBy: string;
  approvedAt: string;
  approvedBy: string;
  activatedAt: string;
  activatedBy: string;
};

type Listing = {
  dateBasis: string;
  fromDate: string;
  toDate: string;
  filters: Omit<Filters, "fromDate" | "toDate">;
  options: { campuses: string[]; classNames: string[]; statuses: string[] };
  rows: Row[];
  totals: { applications: number; activated: number; approved: number; submitted: number };
  userRole: string;
};

const endpoint = "/api/reports/admission-date?";
const dateLabel = new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const numberLabel = new Intl.NumberFormat("en-PK");
const metrics = [
  { key: "applications", label: "Applications", detail: "Matching the report filters", icon: Users, tone: shared.blue },
  { key: "submitted", label: "Submitted", detail: "With a submission date", icon: Send, tone: shared.violet },
  { key: "approved", label: "Approved", detail: "With an approval date", icon: CircleCheck, tone: shared.amber },
  { key: "activated", label: "Activated", detail: "With an activation date", icon: UserRoundCheck, tone: shared.teal },
] as const;

function defaultFilters(): Filters {
  return { ...schoolReportDates()!, campus: "", className: "", status: "" };
}

function displayDate(value: string) {
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) ? dateLabel.format(date) : "—";
}

function milestone(date: string, officer: string) {
  return <>{displayDate(date)}{date && officer && <small>{officer}</small>}</>;
}

export default function AdmissionDateReportView({ page }: { page: PageSpec }) {
  const [filters, setFilters] = useState(defaultFilters);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);

  const load = useCallback(async (next: Filters, signal?: AbortSignal) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint + new URLSearchParams(next), { signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load admissions.");
      setListing(data as Listing);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "Could not load admissions.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The initial request owns the loading state.
    void load(defaultFilters(), controller.signal);
    return () => controller.abort();
  }, [load]);

  const applied = listing && { ...listing.filters, fromDate: listing.fromDate, toDate: listing.toDate };
  const dirty = applied && (Object.keys(filters) as (keyof Filters)[]).some((key) => filters[key] !== applied[key]);
  const period = applied ? [displayDate(applied.fromDate), displayDate(applied.toDate)].join(" – ") : "—";
  const exportUrl = applied && endpoint + new URLSearchParams({ ...applied, export: "1" });
  const resultCount = listing?.rows.length;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!schoolReportDates(filters.fromDate, filters.toDate)) {
      setError("From date must be on or before To date.");
      return;
    }
    void load(filters);
  }

  function reset() {
    const defaults = defaultFilters();
    setFilters(defaults);
    void load(defaults);
  }

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><CalendarDays size={15} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Review who applied, when they were admitted, and how each application progressed.</p>
          <div className={shared.actions}>
            <a className={shared.jump} href="#admission-results"><ArrowDown size={15} />View results</a>
            {listing?.userRole === "admin" && exportUrl && (
              <a className={shared.export} href={exportUrl} download><Download size={15} />Export CSV</a>
            )}
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><CalendarDays size={18} /></span>
          <div>
            <p>Report period</p>
            <strong>{period}</strong>
            <small>{applied ? [applied.campus || "All campuses", applied.className || "All classes", applied.status || "All statuses"].join(" · ") : "Loading report scope"}</small>
          </div>
        </div>
      </header>

      <form className={shared.filters} onSubmit={submit} aria-labelledby="admission-filters">
        <div className={shared.filterHeader}>
          <h2 id="admission-filters"><ListFilter size={17} />Report filters</h2>
        </div>
        <fieldset className={styles.fields} disabled={busy}>
          {(["fromDate", "toDate"] as const).map((key) => (
            <label key={key}>
              {key === "fromDate" ? "From date" : "To date"}
              <input name={key} type="date" required value={filters[key]} onInput={(e) => {
                const value = e.currentTarget.value;
                setFilters((previous) => ({ ...previous, [key]: value }));
              }} />
            </label>
          ))}
          {([
            ["campus", "Campus", "All campuses", listing?.options.campuses],
            ["className", "Class", "All classes", listing?.options.classNames],
            ["status", "Status", "All statuses", listing?.options.statuses],
          ] as const).map(([key, label, all, options]) => (
            <label key={key}>
              {label}
              <select value={filters[key]} onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}>
                <option value="">{all}</option>
                {options?.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
          ))}
        </fieldset>
        <div className={shared.filterFoot}>
          <p role="status">{busy ? "Loading admissions…" : dirty ? "Generate report to apply your changes." : "Dates are based on the recorded admission date."}</p>
          <div className={styles.controls}>
            <button className={shared.receiptButton} disabled={busy} type="button" onClick={reset}><RotateCcw size={14} />Reset filters</button>
            <button className={shared.generate} disabled={busy} type="submit"><ClipboardList size={15} />Generate report</button>
          </div>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </form>

      <section className={shared.metrics} aria-label="Admission summary" aria-busy={busy}>
        {metrics.map(({ key, label, detail, icon: Icon, tone }) => (
          <article className={shared.metric + " " + tone} key={key}>
            <div><span><Icon size={16} /></span><h2>{label}</h2></div>
            <p><strong>{listing ? numberLabel.format(listing.totals[key]) : "—"}</strong></p>
            <span>{detail}</span>
          </article>
        ))}
      </section>

      <section className={shared.transactions} id="admission-results" aria-labelledby="admission-results-title" aria-busy={busy}>
        <div className={shared.tableHeading}>
          <div>
            <h2 id="admission-results-title">Admission records</h2>
            <p>{resultCount === undefined ? "Admissions and application milestones" : numberLabel.format(resultCount) + (resultCount === 1 ? " matching application" : " matching applications")}</p>
          </div>
          <details className={shared.basisNotes}>
            <summary>How dates are counted</summary>
            <p>{listing?.dateBasis ?? "The range uses the recorded admission date."}</p>
          </details>
        </div>
        {listing?.rows.length ? (
          <div className={shared.tableWrap} role="region" aria-label="Admissions table" tabIndex={0}>
            <table className={shared.table + " " + styles.table}>
              <thead><tr>
                <th scope="col">Student / Application</th><th scope="col">Admission date</th>
                <th scope="col">Class / Section</th><th scope="col">Campus / Session</th>
                <th scope="col">Type / Source</th><th scope="col">Status</th>
                <th scope="col">Submitted</th><th scope="col">Approved</th><th scope="col">Activated</th>
              </tr></thead>
              <tbody>{listing.rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row"><b>{row.fullName || "Unnamed student"}</b><small>{[row.admissionNo, row.applicationNo].filter(Boolean).join(" · ")}</small></th>
                  <td>{displayDate(row.admissionDate)}</td>
                  <td>{row.className || "—"}{row.sectionName && <small>{row.sectionName}</small>}</td>
                  <td>{row.campus || "—"}{row.sessionName && <small>{row.sessionName}</small>}</td>
                  <td>{row.admissionType || "—"}{row.source && <small>{row.source}</small>}</td>
                  <td><span className={styles.status} data-status={row.status}>{row.status}</span></td>
                  <td>{milestone(row.submittedAt, row.submittedBy)}</td>
                  <td>{milestone(row.approvedAt, row.approvedBy)}</td>
                  <td>{milestone(row.activatedAt, row.activatedBy)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : (
          <p className={shared.empty}>{busy ? "Loading admission records…" : listing ? "No admissions match these filters." : "The report is unavailable."}</p>
        )}
      </section>
    </section>
  );
}
