"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownRight, ArrowRight, BarChart3, Download, Filter, Info, RefreshCw, Search, Table2, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./admission-workspace.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import {
  ADMISSION_STATUSES,
  EMPTY_FILTERS,
  INQUIRY_STATUS_OPTIONS,
  REPORT_VIEWS,
  REPORT_VIEW_LABELS,
  api,
  hasAnyFilter,
  isReportView,
  type ReportFilters,
  type ReportView,
} from "@/lib/admission-reports";

type Boot = {
  campuses: string[];
  sessions: string[];
  classes: string[];
  sources: string[];
  officers: string[];
};

type Stage = {
  status: string;
  count: number;
  admitted?: number;
  inProgress?: number;
  closed?: number;
  avgDays?: number | null;
  minDays?: number | null;
  maxDays?: number | null;
};

type Summary = {
  view: ReportView;
  total: number;
  stages: Stage[];
  note?: string;
  denominatorNote?: string;
  converted?: number;
  conversionRate?: number;
  cohort?: number;
  inProgress?: number;
  avgDays?: number | null;
  minDays?: number | null;
  maxDays?: number | null;
};

type Record = {
  id: number;
  reference: string;
  party: string;
  student: string;
  mobile: string;
  className: string;
  campus: string;
  source: string;
  status: string;
  officer: string;
  at: string;
  applicationNo: string;
};

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

const statusBadge = (status: string) => {
  if (["Active", "Converted"].includes(status)) return "active";
  if (["Rejected", "Withdrawn", "Not Interested", "Closed"].includes(status)) return "rejected";
  if (["Submitted", "Under Review"].includes(status)) return "under review";
  return "info";
};

export default function AdmissionReportsView({ page }: { page: PageSpec }) {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [filters, setFilters] = useState<ReportFilters>(EMPTY_FILTERS);
  const [view, setView] = useState<ReportView>("inquiries-funnel");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [generated, setGenerated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [drill, setDrill] = useState<{ view: ReportView; key: string } | null>(null);
  const [records, setRecords] = useState<Record[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);

  useEffect(() => {
    let active = true;
    api("/api/admission-reports")
      .then((data) => {
        if (active) setBoot(data as Boot);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Report filters could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  const setFilter = (key: keyof ReportFilters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setGenerated(false);
  };

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS);
    setSummary(null);
    setGenerated(false);
  };

  const generate = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = (await api("/api/admission-reports", {
        method: "POST",
        body: JSON.stringify({ filters, view }),
      })) as Summary;
      setSummary(data);
      setGenerated(true);
    } catch (err) {
      setSummary(null);
      setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      setLoading(false);
    }
  }, [filters, view]);

  const openDrill = async (target: { view: ReportView; key: string }) => {
    setDrill(target);
    setRecords([]);
    setDrillLoading(true);
    try {
      const data = (await api("/api/admission-reports", {
        method: "POST",
        body: JSON.stringify({ filters, drill: target }),
      })) as { records: Record[] };
      setRecords(data.records ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The underlying records could not be loaded.");
    } finally {
      setDrillLoading(false);
    }
  };

  const exportSummary = () => {
    if (!summary) return;
    const header = ["Row", "Count", "Notes"];
    const rows = summary.stages.map((stage) => {
      const extra = summary.view === "conversion-time"
        ? `avg ${stage.avgDays ?? "-"} days`
        : summary.view === "source-wise"
          ? `admitted ${stage.admitted ?? 0} / in progress ${stage.inProgress ?? 0} / closed ${stage.closed ?? 0}`
          : "";
      return [stage.status, stage.count, extra].map(csvCell).join(",");
    });
    const meta: (string | number)[][] = [
      ["Report", REPORT_VIEW_LABELS[summary.view]],
      ["Generated at", new Date().toLocaleString()],
      ["Filters", JSON.stringify(filters)],
      ["Total", summary.total],
      ...(summary.converted !== undefined ? [["Converted", summary.converted] as (string | number)[], ["Conversion rate %", summary.conversionRate ?? 0] as (string | number)[]] : []),
      ["Denominator rule", summary.denominatorNote ?? "n/a"],
    ];
    const metaCsv = meta.map((r) => r.map(csvCell).join(","));
    downloadFile(`admission-report-${summary.view}.csv`, [header.join(","), ...rows, "", ...metaCsv].join("\n"));
  };

  const exportRecords = () => {
    if (!drill || !records.length) return;
    const header = ["Reference", "Student", "Contact", "Mobile", "Class", "Campus", "Source", "Status", "Officer", "Date"];
    const rows = records.map((r) => [r.reference, r.student, r.party, r.mobile, r.className, r.campus, r.source, r.status, r.officer, r.at].map(csvCell).join(","));
    downloadFile(`admission-report-${drill.key.replace(/\W+/g, "-")}.csv`, [header.join(","), ...rows].join("\n"));
  };

  const shareOf = (count: number) =>
    summary && summary.total ? `${Math.round((count / summary.total) * 100)}%` : "—";

  /** Maps a global badge name onto the workspace tag classes. */
  const tagClass = (badge: string) =>
    badge === "active" ? styles.tagOk
    : badge === "rejected" ? styles.tagBad
    : badge === "under review" ? styles.tagInfo
    : styles.tagSlate;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${styles.workspaceFocus}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <BarChart3 size={17} /> {page.module}
          </p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={loading} onClick={() => { void generate(); }} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} />
              {loading ? "Generating…" : generated ? "Regenerate" : "Generate report"}
            </button>
            <button className={`${base.secondary} ${tabulation.heroLink}`} disabled={!summary} onClick={exportSummary} type="button">
              <Download size={15} /> Export
            </button>
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#report-results">
              Results <ArrowDownRight size={15} />
            </a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <BarChart3 size={44} />
          </div>
          <span>
            <Table2 size={25} />
          </span>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={styles.metrics5} aria-label="Admission report summary">
        {(page.metrics ?? []).map((metric) => (
          <div key={metric.label}>
            <span><BarChart3 size={17} aria-hidden="true" /></span>
            <div>
              <small>{metric.label}</small>
              <strong>{summary ? String(metricValue(summary, metric.label) ?? "—") : "—"}</strong>
            </div>
          </div>
        ))}
      </div>

      {/* -------------------------------------------------------- channel */}
      <div className={styles.channel}>
        <span className={styles.channelIcon}><Filter size={17} /></span>
        <div className={styles.channelText}>
          <b>{generated ? REPORT_VIEW_LABELS[view] : "Nothing counted yet"}</b>
          <div>
            {generated && summary
              ? `${summary.total} record(s) in this report — click any count to open the underlying rows.`
              : "Set your filters and press Generate Report; nothing is counted until a report is generated."}
          </div>
        </div>
        <span className={styles.channelTag}>{hasAnyFilter(filters) ? "Filtered" : "All records"}</span>
        <button className={styles.channelLink} onClick={resetFilters} type="button">
          Reset filters <ArrowRight size={14} />
        </button>
      </div>

      {error ? (
        <div className={`${styles.toast} ${styles.toastBad}`} role="alert">
          <span>{error}</span>
          <button className={styles.toastX} onClick={() => setError("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* ---------------------------------------------------- 01 filters */}
      <section className={styles.panel} id="report-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Report filters</h2>
              <p>Dates, campus, session, class, source, officer and status — then pick the report and generate it.</p>
            </div>
          </div>
          <span className={styles.count}>{hasAnyFilter(filters) ? "Filtered" : "All records"}</span>
        </div>
        <div className={styles.controls}>
          <label className={styles.field}>
            <span>Application from</span>
            <input className={styles.input} onChange={(e) => setFilter("applicationFrom", e.target.value)} type="date" value={filters.applicationFrom} />
          </label>
          <label className={styles.field}>
            <span>Application to</span>
            <input className={styles.input} onChange={(e) => setFilter("applicationTo", e.target.value)} type="date" value={filters.applicationTo} />
          </label>
          <label className={styles.field}>
            <span>Admission from</span>
            <input className={styles.input} onChange={(e) => setFilter("admissionFrom", e.target.value)} type="date" value={filters.admissionFrom} />
          </label>
          <label className={styles.field}>
            <span>Admission to</span>
            <input className={styles.input} onChange={(e) => setFilter("admissionTo", e.target.value)} type="date" value={filters.admissionTo} />
          </label>
          <label className={styles.field}>
            <span>Campus</span>
            <select className={styles.select} onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All Campuses</option>
              {boot?.campuses.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Session</span>
            <select className={styles.select} onChange={(e) => setFilter("session", e.target.value)} value={filters.session}>
              <option value="">All Sessions</option>
              {boot?.sessions.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Class</span>
            <select className={styles.select} onChange={(e) => setFilter("className", e.target.value)} value={filters.className}>
              <option value="">All Classes</option>
              {boot?.classes.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Source</span>
            <select className={styles.select} onChange={(e) => setFilter("source", e.target.value)} value={filters.source}>
              <option value="">All Sources</option>
              {boot?.sources.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Officer</span>
            <select className={styles.select} onChange={(e) => setFilter("officer", e.target.value)} value={filters.officer}>
              <option value="">All Officers</option>
              {boot?.officers.map((o) => <option key={o}>{o}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Status</span>
            <select className={styles.select} onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All Statuses</option>
              {(view === "inquiries-funnel" ? INQUIRY_STATUS_OPTIONS : ADMISSION_STATUSES).map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span>Report</span>
            <select
              className={styles.select}
              onChange={(e) => {
                const next = e.target.value;
                if (!isReportView(next)) return;
                setView(next);
                setGenerated(false);
                setSummary(null);
              }}
              value={view}
            >
              {REPORT_VIEWS.map((v) => <option key={v} value={v}>{REPORT_VIEW_LABELS[v]}</option>)}
            </select>
          </label>
          <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={loading} onClick={() => { void generate(); }} type="button">
            {loading ? "Generating…" : "Generate report"}
          </button>
          <button className={`${styles.btn} ${styles.btnSmall}`} onClick={resetFilters} type="button">Reset</button>
        </div>
      </section>

      {/* ------------------------------------------------------ 02 results */}
      <section className={styles.panel} id="report-results">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>{generated ? REPORT_VIEW_LABELS[view] : "Report results"}</h2>
              <p>{generated ? "Click any count to see the underlying records, then export them." : "Set your filters and press Generate Report."}</p>
            </div>
          </div>
          <span className={styles.count}>{generated && summary ? `${summary.total} record(s)` : "Not generated"}</span>
        </div>

        {!generated ? (
          <div className={styles.state}>
            <span className={styles.stateIcon}><Search size={22} /></span>
            <h3>No report generated</h3>
            <p>Choose a report and press Generate Report — nothing is counted until you do, so the numbers always match the filters.</p>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={loading} onClick={() => { void generate(); }} type="button">
              {loading ? "Generating…" : "Generate report"}
            </button>
          </div>
        ) : summary && summary.stages.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">{summary.view === "conversion-time" || summary.view === "source-wise" ? "Source" : "Group"}</th>
                  <th scope="col">Count</th>
                  <th scope="col">Share</th>
                  <th scope="col">Detail</th>
                  <th scope="col" style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {summary.stages.map((stage, index) => (
                  <tr key={stage.status}>
                    <td className={styles.rowNo}>{index + 1}</td>
                    <td><span className={`${styles.tag} ${tagClass(statusBadge(stage.status))}`}>{stage.status}</span></td>
                    <td><strong>{stage.count}</strong></td>
                    <td>{summary.view === "conversion-time" || summary.view === "source-wise" ? "—" : shareOf(stage.count)}</td>
                    <td>
                      {summary.view === "conversion-time"
                        ? `avg ${stage.avgDays ?? "—"} days (min ${stage.minDays ?? "—"} / max ${stage.maxDays ?? "—"})`
                        : summary.view === "source-wise"
                          ? `admitted ${stage.admitted ?? 0} · in progress ${stage.inProgress ?? 0} · closed ${stage.closed ?? 0}`
                          : "—"}
                    </td>
                    <td>
                      <div className={styles.actions}>
                        <button
                          className={`${styles.btn} ${styles.btnSmall}`}
                          onClick={() => { void openDrill({ view, key: stage.status }); }}
                          type="button"
                        >
                          View records
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td />
                  <td>Total</td>
                  <td>{summary.total}</td>
                  <td colSpan={3} />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <div className={styles.state}>
            <span className={styles.stateIcon}><Search size={22} /></span>
            <h3>No records match</h3>
            <p>No rows were found for this report under the current filters. Widen the dates or clear a filter and generate again.</p>
            <button className={`${styles.btn}`} onClick={resetFilters} type="button">Reset filters</button>
          </div>
        )}

        {summary?.denominatorNote || summary?.note ? (
          <div className={styles.note}>
            <Info size={14} /> {summary.denominatorNote ?? summary.note}
          </div>
        ) : null}
      </section>

      {drill ? (
        <div className="xml-modal-backdrop" onClick={() => (drillLoading ? null : setDrill(null))}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Records for ${drill.key}`}>
            <div className="xml-modal-head">
              <div>
                <h2><Table2 size={18} />{drill.key}</h2>
                <p>{REPORT_VIEW_LABELS[drill.view]} — underlying records</p>
              </div>
              <button aria-label="Close records" className="icon-btn" onClick={() => setDrill(null)} type="button"><X size={18} /></button>
            </div>
            <div className="student-form form-modal-body">
              {drillLoading ? (
                <p className="issued-note">Loading records...</p>
              ) : records.length ? (
                <div className="records-table">
                  <div className="records-row promotion-row records-row-head">
                    <span>Reference</span><span>Student</span><span>Contact</span><span>Class</span><span>Campus</span><span>Status</span><span>Officer</span><span>Date</span>
                  </div>
                  {records.map((row) => (
                    <div className="records-row promotion-row" key={row.id}>
                      <span><strong>{row.reference}</strong>{row.applicationNo ? <small>{row.applicationNo}</small> : null}</span>
                      <span>{row.student || "—"}</span>
                      <span>{row.party}<small>{row.mobile}</small></span>
                      <span>{row.className}</span>
                      <span>{row.campus}</span>
                      <span><b className={`status-badge ${statusBadge(row.status)}`}>{row.status}</b></span>
                      <span>{row.officer || "—"}</span>
                      <span>{row.at}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="issued-note"><Search size={14} /> No underlying records for this row.</p>
              )}
            </div>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" disabled={!records.length} onClick={exportRecords} type="button"><Download size={15} />Export Records</button>
              <button className="btn secondary" onClick={() => setDrill(null)} type="button">Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** Maps a metric card label onto the generated summary. */
function metricValue(summary: Summary | null, label: string): number | string | null {
  if (!summary) return 0;
  switch (label) {
    case "Inquiry Cohort":
      return summary.cohort ?? summary.total ?? 0;
    case "Converted":
      return summary.converted ?? summary.total ?? 0;
    case "Conversion Rate":
      return `${summary.conversionRate ?? 0}%`;
    case "Avg Days":
      return summary.avgDays ?? "—";
    case "In Progress":
      return summary.inProgress ?? 0;
    default:
      return summary.total ?? 0;
  }
}
