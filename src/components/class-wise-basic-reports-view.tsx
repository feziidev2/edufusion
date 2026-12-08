"use client";

import { useCallback, useEffect, useId, useState } from "react";
import {
  ArrowUpRight,
  BarChart3,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  Download,
  GraduationCap,
  School,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./class-wise-basic-reports-view.module.css";

/**
 * Reporting Area > Class Wise Basic Reports (PRD).
 *
 *   "Campus/session/class/status select > enrolled students, capacity,
 *    gender totals aur class contacts generate. Historical date par
 *    enrollment effective dates use hon. Count click se roster khule."
 */

type Row = {
  className: string;
  sectionName: string;
  campus: string;
  sectionId: number;
  enrolled: number;
  capacity: number | null;
  utilization: number | null;
  male: number;
  female: number;
  other: number;
  classTeacher: string;
  classTeacherMobile: string;
};

type Roster = { admissionNo: string; rollNumber: string; fullName: string; gender: string; guardianName: string; guardianMobile: string; campus: string; status: string; enrolledAt: string };

type Listing = {
  asOfDate: string;
  filters: { campus: string; session: string; className: string; status: string };
  options: { campuses: string[]; sessions: string[]; classNames: string[]; statuses: string[] };
  rows: Row[];
  totals: { classes: number; sections: number; enrolled: number; capacity: number; male: number; female: number; other: number };
  userRole: string;
};

type Filters = Listing["filters"] & { asOfDate: string };

const reportUrl = "/api/reports/class-wise-basic";
const reportDate = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "UTC" });

function initialFilters(): Filters {
  return { campus: "", session: "", className: "", status: "Active", asOfDate: new Date().toISOString().slice(0, 10) };
}

function dateLabel(date: string) {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(parsed) ? date : reportDate.format(parsed);
}

async function api<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data;
}

function RosterDialog({ row, filters, onClose }: { row: Row; filters: Filters; onClose: () => void }) {
  const titleId = useId();
  const [rows, setRows] = useState<Roster[] | null>(null);
  const [error, setError] = useState("");
  const openDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      ...filters,
      campus: row.campus,
      detail: `${row.className}|${row.sectionName}`,
    });
    if (row.sectionId) params.set("sectionId", String(row.sectionId));

    void api<{ roster: Roster[] }>(`${reportUrl}?${params}`, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setRows(data.roster); })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "The roster could not be opened.");
      });

    return () => controller.abort();
  }, [filters, row]);

  return (
    <dialog aria-labelledby={titleId} className={styles.dialog} onClose={onClose} ref={openDialog}>
      <div className={styles.panelHeader}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><Users size={19} aria-hidden="true" /></span>
          <div>
            <h2 id={titleId}>{row.className} · Section {row.sectionName} roster</h2>
            <p>{row.campus} · As of {dateLabel(filters.asOfDate)}</p>
          </div>
        </div>
        <button aria-label="Close roster" className={styles.closeButton} onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">
          <X size={19} aria-hidden="true" />
        </button>
      </div>
      {error ? <p className="form-message error" role="alert">{error}</p> : null}
      {rows ? (
        <div aria-label="Students in this section" className={styles.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th scope="col">Roll</th>
                <th scope="col">Admission no.</th>
                <th scope="col">Name</th>
                <th scope="col">Gender</th>
                <th scope="col">Guardian</th>
                <th scope="col">Mobile</th>
                <th scope="col">Enrolled</th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? rows.map((student, index) => (
                <tr key={`${student.admissionNo}-${index}`}>
                  <td>{student.rollNumber || "—"}</td>
                  <td>{student.admissionNo}</td>
                  <td><b>{student.fullName}</b></td>
                  <td>{student.gender || "—"}</td>
                  <td>{student.guardianName || "—"}</td>
                  <td>{student.guardianMobile || "—"}</td>
                  <td>{student.enrolledAt ? dateLabel(student.enrolledAt) : "—"}</td>
                </tr>
              )) : <tr><td className={styles.empty} colSpan={7}>No students in this section for this report.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : error ? null : <p className={styles.loading} role="status">Loading roster…</p>}
    </dialog>
  );
}

export default function ClassWiseBasicReportsView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(false);
  const [roster, setRoster] = useState<Row | null>(null);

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

  const totals = listing?.totals;
  const rows = listing?.rows ?? [];
  const capacity = rows.some((row) => row.capacity !== null) ? totals?.capacity : undefined;
  const appliedFilters = listing ? { ...listing.filters, asOfDate: listing.asOfDate } : null;
  const summary = [
    { label: "Classes", value: totals?.classes, detail: totals ? `${totals.sections} ${totals.sections === 1 ? "section" : "sections"}` : "Sections in report", Icon: School, tone: styles.sky },
    { label: "Recorded capacity", value: capacity, detail: "Seats with a capacity set", Icon: BarChart3, tone: styles.mint },
    { label: "Male", value: totals?.male, detail: "Enrollment count", Icon: Users, tone: styles.blue },
    { label: "Female", value: totals?.female, detail: "Enrollment count", Icon: Users, tone: styles.violet },
  ];

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}><BarChart3 size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={styles.intro}>Review enrollment and seat capacity by class and section. Open any enrollment count to see the student roster.</p>
          <div className={styles.heroActions}>
            <a className={styles.startButton} href="#class-report-filters"><SlidersHorizontal size={15} aria-hidden="true" /> Set report filters</a>
            {listing?.userRole === "admin" && appliedFilters ? (
              <a className={styles.exportButton} href={`${reportUrl}?${new URLSearchParams({ ...appliedFilters, export: "1" })}`} target="_blank" rel="noreferrer">
                <Download size={15} aria-hidden="true" /> Export CSV
              </a>
            ) : listing ? <span className={styles.exportNote}>CSV export requires administrator access.</span> : null}
          </div>
        </div>
        <div className={styles.snapshot}>
          <span className={styles.snapshotIcon}><GraduationCap size={22} aria-hidden="true" /></span>
          <div>
            <span>Enrolled students</span>
            <strong>{totals?.enrolled.toLocaleString("en-PK") ?? "—"}</strong>
            {listing ? <small><CalendarDays size={14} aria-hidden="true" /> As of {dateLabel(listing.asOfDate)}</small> : null}
          </div>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Report summary">
        {summary.map(({ label, value, detail, Icon, tone }) => (
          <article className={styles.metric} key={label}>
            <span className={`${styles.metricIcon} ${tone}`}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{value?.toLocaleString("en-PK") ?? "—"}</strong>
              <small>{detail}</small>
            </div>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}

      <section aria-labelledby="class-report-filters" className={`${styles.panel} no-print`}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="class-report-filters" tabIndex={-1}>Report filters</h2>
            <p>Choose the scope and date for your enrollment snapshot.</p>
          </div>
        </div>
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) void load(filters); }}>
          <div className={styles.filters}>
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
              <span>Status</span>
              <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
                {(listing?.options.statuses ?? ["Active"]).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label>
              <span>As-of date</span>
              <input onInput={(e) => setFilter("asOfDate", e.currentTarget.value)} type="date" value={filters.asOfDate} />
            </label>
            <button className="btn primary" disabled={busy} type="submit">
              <ClipboardList size={15} aria-hidden="true" /> {busy ? "Generating…" : "Generate report"}
            </button>
          </div>
        </form>
        <details className={styles.dateBasis}>
          <summary><CalendarDays size={15} aria-hidden="true" /> How the snapshot is counted <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>The report counts enrollments created on or before the as-of date that match the selected status. The Active filter also checks the student’s current profile status. Choose All sessions to include every session.</p>
        </details>
      </section>

      <section aria-labelledby="class-report-results" aria-busy={busy} className={`${styles.panel} no-print`}>
        <div className={styles.panelHeader}>
          <div className={styles.sectionTitle}>
            <span className={styles.sectionIcon}><BarChart3 size={19} aria-hidden="true" /></span>
            <div>
              <h2 id="class-report-results">Enrollment by section</h2>
              <p>{listing ? `${listing.filters.status} enrollments · ${listing.filters.session || "All sessions"} · As of ${dateLabel(listing.asOfDate)}` : "Class and section totals"}</p>
            </div>
          </div>
          {totals ? <span className={styles.resultCount}>{totals.sections} {totals.sections === 1 ? "section" : "sections"}</span> : null}
        </div>
        <div aria-label="Class and section enrollment" className={styles.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Class / Section</th>
                <th>Campus</th>
                <th>Enrolled</th>
                <th>Capacity</th>
                <th>Seat utilization</th>
                <th>Male</th>
                <th>Female</th>
                <th>Other</th>
                <th>Class teacher</th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((row) => (
                  <tr key={`${row.className}|${row.sectionName}|${row.campus}|${row.sectionId}`}>
                    <td>
                      <b>{row.className}</b>
                      <small>Section {row.sectionName}</small>
                    </td>
                    <td>{row.campus}</td>
                    <td>
                      <button aria-label={`View roster for ${row.className}, section ${row.sectionName}, ${row.campus} · ${row.enrolled} enrolled`} className={styles.rosterButton} disabled={busy} onClick={() => setRoster(row)} type="button">
                        {row.enrolled} <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    </td>
                    <td>{row.capacity ?? "—"}</td>
                    <td>
                      {row.utilization !== null ? (
                        <div className={styles.utilization} data-over-capacity={row.utilization > 100}>
                          <span>{row.utilization}%</span>
                          <progress aria-hidden="true" max={100} value={Math.min(100, row.utilization)} />
                        </div>
                      ) : "—"}
                    </td>
                    <td>{row.male}</td>
                    <td>{row.female}</td>
                    <td>{row.other}</td>
                    <td>
                      <small>{row.classTeacher || "-"}</small>
                      <small>{row.classTeacherMobile}</small>
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={styles.empty} colSpan={9}>{listing ? "No enrollments match these filters." : error ? "The report is unavailable." : "Loading enrollment report…"}</td></tr>
              )}
            </tbody>
            {rows.length && totals ? (
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  <td />
                  <td>{totals.enrolled}</td>
                  <td>{capacity ?? "—"}</td>
                  <td />
                  <td>{totals.male}</td>
                  <td>{totals.female}</td>
                  <td>{totals.other}</td>
                  <td />
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </section>

      {roster && appliedFilters ? <RosterDialog filters={appliedFilters} onClose={() => setRoster(null)} row={roster} /> : null}
    </section>
  );
}
