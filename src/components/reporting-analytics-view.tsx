"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { BarChart3, CalendarDays, ChartNoAxesCombined, Eye, Flag, Inbox, RefreshCw, ShieldCheck, Sparkles, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./reporting-analytics-view.module.css";

type Student = { studentId: number; studentName: string; admissionNo: string; grade: string; section: string; campus: string };
type StudentRow = Student & { count: number; points: number };
type Category = { name: string; tone: string; count: number; points: number };
type Totals = { total: number; positive: number; concern: number; points: number; students: number };
type Report = {
  totals: Totals;
  trend: { month: string; positive: number; concern: number; points: number }[];
  statusBreakdown: { status: string; count: number }[];
  categoryBreakdown: Category[];
  students: Student[];
  repeatConcerns: StudentRow[];
  positiveRecognition: StudentRow[];
  planSummary: { statusBreakdown: { status: string; count: number; points: number }[]; pointsDelta: number };
  options: {
    dimensions: { campus: string; grade: string; section: string }[];
    categories: { id: number; name: string; tone: string; active: boolean }[];
  };
  userRole: string;
};

type Drill = {
  student: { id: number; name: string; admissionNo: string; grade: string; section: string; campus: string };
  counts: Omit<Totals, "students">;
  byCategory: Category[];
  incidents: { incidentNo: string; incidentDate: string; tone: string; categoryName: string; severity: string; points: number; status: string }[];
  planCount: number;
  plans: { planNo: string; goal: string; status: string; pointsDelta: number; reviewDate: string }[];
};

const empty = { campus: "", grade: "", section: "", categoryId: "", tone: "", from: "", to: "" };
type Filters = typeof empty;
type ChipKey = keyof Filters;
const endpoint = "/api/behavior/reporting-and-analytics";
const monthDisplay = new Intl.DateTimeFormat("en", { month: "short", year: "numeric", timeZone: "UTC" });
const monthShort = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
// Incident status colours — kept in one place so the bar and its legend never drift apart.
const statusPalette = ["#3c799d", "#297c69", "#b16a34", "#7a5bb8", "#c0505f", "#5b7f3f", "#8a6d3b"];

async function request<T>(params: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + "?" + params, { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Could not load the behavior report.");
  return payload;
}

function CategoryRows({ rows }: { rows: Category[] }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return <ul className={styles.distribution}>{rows.map((row) => <li key={JSON.stringify([row.name, row.tone])}>
    <div><strong>{row.name}</strong><span className={styles.tag} data-tone={row.tone}>{row.tone}</span></div>
    <meter className={styles.meter} data-tone={row.tone} min={0} max={max} value={row.count} aria-label={row.name + " " + row.tone + " incidents"} />
    <div><span>{row.count} {row.count === 1 ? "incident" : "incidents"}</span><span>{row.points} pts</span></div>
  </li>)}</ul>;
}

/** Shared "nothing to show" block so every panel degrades the same way. */
function EmptyState({ title, hint }: { title: string; hint: string }) {
  return <div className={styles.emptyState}>
    <span><Inbox size={19} /></span>
    <strong>{title}</strong>
    <p>{hint}</p>
  </div>;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function StudentList({ id, title, hint, rows, onView, tone }: { id: string; title: string; hint: string; rows: StudentRow[]; onView: (id: number) => void; tone: string }) {
  return <section id={id} className={shared.transactions}>
    <div className={shared.tableHeading}><div><h2>{title}</h2><p>{hint}</p></div></div>
    <div className={shared.tableWrap} tabIndex={0} role="region" aria-label={title}>
      <table className={shared.table + " " + styles.studentTable}>
        <thead><tr><th>Student</th><th>Incidents</th><th>Points</th><th>Action</th></tr></thead>
        <tbody>{rows.length ? rows.map((row) => <tr key={row.studentId}>
          <td><div className={styles.studentCell}><i className={styles.avatar}>{initials(row.studentName) || "?"}</i>
            <div><strong>{row.studentName}</strong><small>{[row.admissionNo, row.grade, row.section, row.campus].filter(Boolean).join(" · ")}</small></div></div></td>
          <td><span className={styles.tag} data-tone={tone}>{row.count}</span></td><td>{row.points}</td>
          <td><button className={shared.receiptButton} type="button" onClick={() => onView(row.studentId)}><Eye size={14} />View student</button></td>
        </tr>) : <tr><td colSpan={4}><span className={styles.inlineEmpty}>No students match the current filters.</span></td></tr>}</tbody>
      </table>
    </div>
  </section>;
}

export default function ReportingAnalyticsView({ page }: { page: PageSpec }) {
  const [report, setReport] = useState<Report | null>(null);
  const [draft, setDraft] = useState(empty);
  const [applied, setApplied] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [studentId, setStudentId] = useState("");
  const [drill, setDrill] = useState<Drill | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (filters: Filters, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const result = await request<Report>(new URLSearchParams(filters), signal);
      if (!signal?.aborted) { setReport(result); setApplied(filters); setStudentId(""); }
    } catch (failure) {
      if (!signal?.aborted) setError((failure as Error).message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the report on mount.
    void load(empty, controller.signal);
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [load]);

  async function openStudent(id: number) {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDrill(null);
    setDrillError("");
    setDrillLoading(true);
    if (!modal.current?.open) modal.current?.showModal();
    try {
      const payload = await request<{ drill: Drill }>(new URLSearchParams({ ...applied, drillStudent: String(id) }), controller.signal);
      if (!controller.signal.aborted) setDrill(payload.drill);
    } catch (failure) {
      if (!controller.signal.aborted) setDrillError((failure as Error).message);
    } finally {
      if (!controller.signal.aborted) setDrillLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.from && draft.to && draft.from > draft.to) { setError("Start date must be on or before the end date."); return; }
    void load(draft);
  }

  /** Drop one applied filter without touching the rest of the scope. */
  function dropChip(key: ChipKey) {
    const next = { ...applied, [key]: "" };
    setDraft(next);
    void load(next);
  }

  const dimensions = report?.options.dimensions ?? [];
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const campuses = unique(dimensions.map((row) => row.campus));
  const grades = unique(dimensions.filter((row) => !draft.campus || row.campus === draft.campus).map((row) => row.grade));
  const sections = unique(dimensions.filter((row) => (!draft.campus || row.campus === draft.campus) && (!draft.grade || row.grade === draft.section)).map((row) => row.section));
  const chartMax = Math.max(1, ...(report?.trend.map((row) => row.positive + row.concern) ?? []));
  const hasChanges = Object.entries(draft).some(([key, value]) => value !== applied[key as keyof Filters]);

  const totals = report?.totals;
  const positive = totals?.positive ?? 0;
  const concern = totals?.concern ?? 0;
  const decided = positive + concern;
  const positiveShare = decided ? Math.round((positive / decided) * 100) : 0;

  // Scope summary: every filter that is actually applied, shown as removable chips.
  const categoryName = report?.options.categories.find((row) => String(row.id) === applied.categoryId)?.name || "";
  const chips: { key: ChipKey; label: string; value: string }[] = [
    applied.campus && { key: "campus", label: "Campus", value: applied.campus },
    applied.grade && { key: "grade", label: "Grade", value: applied.grade },
    applied.section && { key: "section", label: "Section", value: applied.section },
    applied.categoryId && { key: "categoryId", label: "Category", value: categoryName || applied.categoryId },
    applied.tone && { key: "tone", label: "Type", value: applied.tone },
    applied.from && { key: "from", label: "From", value: applied.from },
    applied.to && { key: "to", label: "Through", value: applied.to },
  ].filter(Boolean) as { key: ChipKey; label: string; value: string }[];

  const scopeText = chips.length
    ? chips.map((chip) => `${chip.label}: ${chip.value}`).join(" · ")
    : "All campuses, types and dates";

  const navItems: { label: string; href: string }[] = [
    { label: "Filters", href: "#behavior-filters" },
    { label: "Trend", href: "#trend" },
    { label: "Status & Category", href: "#status" },
    { label: "Repeat Concerns", href: "#repeat" },
    { label: "Positive Recognition", href: "#positive" },
    { label: "Plans Summary", href: "#plans" },
  ];

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero + " " + styles.hero}>
      <div><p className={shared.eyebrow}><ChartNoAxesCombined size={16} />{page.module}</p>
        <h1>{page.title}</h1><p className={shared.intro}>Track behavior trends and review the records behind the numbers.</p>
        <div className={shared.actions}>
          <a href="#behavior-filters" className={shared.jump}><CalendarDays size={16} />Report filters</a>
          <Link href="/manage-student-behavior/progress-tracking" className={shared.export}>Progress Tracking</Link>
          <button className={shared.export} type="button" disabled={loading} onClick={() => void load(applied)}><RefreshCw size={15} />Refresh</button>
        </div>
      </div>
      <div className={shared.heroSummary + " " + styles.scope}>
        <span className={shared.heroIcon}><ShieldCheck size={19} /></span>
        <div className={styles.scopeBody}>
          <p>Behavioral balance</p>
          <strong>{decided ? `${positiveShare}% positive` : "No incidents yet"}</strong>
          <div className={styles.ratio} role="img" aria-label={`${positive} positive and ${concern} concern incidents`}>
            <i data-tone="Positive" style={{ flexGrow: positive || (decided ? 0 : 1) }} />
            <i data-tone="Concern" style={{ flexGrow: concern }} />
          </div>
          <div className={styles.ratioLabels}><span>{positive} positive</span><span>{totals?.points ?? 0} pts</span><span>{concern} concern</span></div>
          <small>Points stay separate from academic grades</small>
        </div>
      </div>
    </header>

    <nav className={styles.nav} aria-label="Report sections">
      {navItems.map((item) => <a key={item.href} href={item.href}>{item.label}</a>)}
    </nav>

    <section className={shared.metrics} aria-label="Behavior report totals" aria-busy={loading}>
      {[
        { label: "Total incidents", value: totals?.total, color: shared.blue, Icon: BarChart3 },
        { label: "Positive incidents", value: positive, color: shared.teal, Icon: Sparkles },
        { label: "Concerns", value: concern, color: shared.amber, Icon: Flag },
        { label: "Students involved", value: totals?.students, color: shared.violet, Icon: Users },
      ].map(({ label, value, color, Icon }) => {
        const share = totals?.total ? Math.round(((value ?? 0) / totals.total) * 100) : 0;
        return <article className={shared.metric + " " + color} key={label}>
          <div><span><Icon size={16} /></span><h2>{label}</h2></div>
          <p><strong>{value ?? "—"}</strong></p>
          <span className={styles.metricShare} aria-hidden="true"><i style={{ width: share + "%" }} /></span>
        </article>;
      })}
    </section>

    <section id="behavior-filters" className={shared.transactions} aria-labelledby="behavior-filters-title">
      <div className={shared.tableHeading}><div><h2 id="behavior-filters-title">Report filters</h2>
        <p>{report?.userRole === "staff" ? "Incidents you recorded and plans you created or mentor." : "Choose a campus, class or date range to narrow the report."}</p></div></div>
      {/* noValidate: the friendly range message below must win over the browser bubble. */}
      <form className={styles.filters} onSubmit={submit} noValidate>
        <fieldset className={styles.fields} disabled={loading}>
          <label>Campus<select value={draft.campus} onChange={(e) => setDraft({ ...draft, campus: e.target.value, grade: "", section: "" })}>
            <option value="">All campuses</option>{campuses.map((item) => <option key={item}>{item}</option>)}
          </select></label>
          <label>Grade<select value={draft.grade} onChange={(e) => setDraft({ ...draft, grade: e.target.value, section: "" })}>
            <option value="">All grades</option>{grades.map((item) => <option key={item}>{item}</option>)}
          </select></label>
          <label>Section<select value={draft.section} onChange={(e) => setDraft({ ...draft, section: e.target.value })}>
            <option value="">All sections</option>{sections.map((item) => <option key={item}>{item}</option>)}
          </select></label>
          <label>Category<select value={draft.categoryId} onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}>
            <option value="">All categories</option>{report?.options.categories.map((item) => <option key={item.id} value={item.id}>{item.name}{item.active ? "" : " (archived)"}</option>)}
          </select></label>
          <label>Type<select value={draft.tone} onChange={(e) => setDraft({ ...draft, tone: e.target.value })}><option value="">All types</option><option>Positive</option><option>Concern</option></select></label>
          <label>From date<input type="date" max={draft.to || undefined} value={draft.from} onInput={(e) => setDraft({ ...draft, from: e.currentTarget.value })} /></label>
          <label>To date<input type="date" min={draft.from || undefined} value={draft.to} onInput={(e) => setDraft({ ...draft, to: e.currentTarget.value })} /></label>
        </fieldset>
        <div className={styles.filterFoot}>
          <p role="status">{loading ? "Loading report…" : hasChanges ? "Run report to apply changes." : scopeText}</p>
          <button className={shared.receiptButton} type="button" disabled={loading} onClick={() => { setDraft(empty); void load(empty); }}>Clear filters</button>
          <button className={shared.generate} type="submit" disabled={loading}>Run report</button>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </form>
      {!loading && chips.length > 0 && <div className={styles.chips} aria-label="Applied filters">
        {chips.map((chip) => <span className={styles.chip} key={chip.key}>
          <b>{chip.label}</b>{chip.value}
          <button type="button" aria-label={`Remove ${chip.label} filter`} onClick={() => dropChip(chip.key)}><X size={11} /></button>
        </span>)}
      </div>}
    </section>

    <div className={styles.dashboard}>
      <section id="trend" className={shared.transactions} aria-labelledby="monthly-trend-title">
        <div className={shared.tableHeading}><div><h2 id="monthly-trend-title">Monthly trend</h2><p>Positive and concern incidents per month</p></div>
          <div className={styles.legend}><span className={styles.tag} data-tone="Positive">Positive</span><span className={styles.tag} data-tone="Concern">Concern</span></div></div>
        {report?.trend.length ? <div className={styles.chart}>
          <p className={styles.chartSummary}>
            <span><b>{report.trend.length}</b> month{report.trend.length === 1 ? "" : "s"}</span>
            <span><b>{positive}</b> positive</span>
            <span><b>{concern}</b> concern</span>
            <span><b>{totals?.points ?? 0}</b> points</span>
          </p>
          <div className={styles.chartScroll}>
            <div className={styles.chartInner}>
              <div className={styles.chartBody}>
                <div className={styles.axis} aria-hidden="true"><span>{chartMax}</span><span>{Math.round(chartMax / 2)}</span><span>0</span></div>
                <div className={styles.plot}>
                  <div className={styles.grid} aria-hidden="true"><i /><i /><i /></div>
                  <div className={styles.cols}>
                    {report.trend.map((item) => {
                      const total = item.positive + item.concern;
                      const label = monthDisplay.format(new Date(item.month + "-01T00:00:00Z"));
                      return <div className={styles.col} key={item.month} title={`${label}: ${item.positive} positive, ${item.concern} concern, ${item.points} points`}>
                        <span className={styles.colValue}>{total}</span>
                        <div className={styles.bar}>
                          {item.positive > 0 && <i data-tone="Positive" style={{ height: (100 * item.positive / chartMax) + "%" }} />}
                          {item.concern > 0 && <i data-tone="Concern" style={{ height: (100 * item.concern / chartMax) + "%" }} />}
                        </div>
                      </div>;
                    })}
                  </div>
                </div>
              </div>
              <div className={styles.labels} aria-hidden="true">
                {report.trend.map((item) => <span key={item.month}>
                  <b>{monthShort.format(new Date(item.month + "-01T00:00:00Z"))}</b>
                  <small>{item.points} pts</small>
                </span>)}
              </div>
            </div>
          </div>
        </div> : <EmptyState title={loading ? "Loading trend…" : "No incidents in this range"} hint="Widen the date range or clear a filter to see the monthly trend." />}
      </section>

      <section id="status" className={shared.transactions} aria-labelledby="status-title">
        <div className={shared.tableHeading}><div><h2 id="status-title">Incident status</h2><p>Review and resolution split</p></div></div>
        {report?.statusBreakdown.length ? <div className={styles.statusBox}>
          <div className={styles.segmented} role="img" aria-label={report.statusBreakdown.map((row) => `${row.status} ${row.count}`).join(", ")}>
            {report.statusBreakdown.map((row, index) => <span key={row.status} style={{ flexGrow: row.count, background: statusPalette[index % statusPalette.length] }} title={`${row.status}: ${row.count}`} />)}
          </div>
          <ul className={styles.segLegend}>
            {report.statusBreakdown.map((row, index) => {
              const pct = totals?.total ? Math.round((row.count / totals.total) * 100) : 0;
              return <li key={row.status}>
                <i style={{ background: statusPalette[index % statusPalette.length] }} />
                <strong>{row.status}</strong>
                <em>{row.count}</em>
                <b>{pct}%</b>
              </li>;
            })}
          </ul>
        </div> : <EmptyState title="No status data" hint="Incidents will appear here as soon as they are recorded." />}
      </section>
    </div>

    <div className={styles.dashboard}>
      <section id="category" className={shared.transactions}>
        <div className={shared.tableHeading}><div><h2>Category breakdown</h2><p>Incident counts and behavioral points by category</p></div></div>
        {report?.categoryBreakdown.length ? <CategoryRows rows={report.categoryBreakdown} /> : <EmptyState title="No categories match" hint="Clear the category or type filter to see every category." />}
      </section>
      <section id="plans" className={shared.transactions}>
        <div className={shared.tableHeading}><div><h2>Progress plan summary</h2><p>Uses campus, grade, section and plan creation dates.</p></div></div>
        {report?.planSummary.statusBreakdown.some((row) => row.count) ? <div className={shared.tableWrap}><table className={shared.table}><thead><tr><th>Status</th><th>Plans</th><th>Plan points</th></tr></thead>
          <tbody>{report.planSummary.statusBreakdown.map((row) => <tr key={row.status}><th scope="row">{row.status}</th><td>{row.count}</td><td>{row.points}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row">Total</th><td>{report.planSummary.statusBreakdown.reduce((sum, row) => sum + row.count, 0)}</td><td>{report.planSummary.pointsDelta}</td></tr></tfoot>
        </table></div> : <EmptyState title="No progress plans yet" hint="Plans created for this scope will be summarised here." />}
      </section>
    </div>

    <section className={shared.transactions} aria-labelledby="student-detail-heading">
      <div className={shared.tableHeading}><div><h2 id="student-detail-heading">Student reports</h2><p>Open any student with an incident in this report.</p></div></div>
      <form className={styles.studentPicker} onSubmit={(e) => { e.preventDefault(); if (studentId) void openStudent(Number(studentId)); }}>
        <label>Student<select disabled={loading || !report?.students.length} value={studentId} onChange={(e) => setStudentId(e.target.value)}>
          <option value="">{report?.students.length ? "Choose a student" : "No students in this report"}</option>{report?.students.map((row) => <option value={row.studentId} key={row.studentId}>{row.studentName} · {row.admissionNo}</option>)}</select></label>
        <button className={shared.generate} type="submit" disabled={!studentId || loading}><Eye size={15} />View report</button>
      </form>
    </section>
    <div className={styles.studentLists}>
      <StudentList id="repeat" title="Repeat concerns" hint="Students with two or more concerns · up to 50, alphabetically" rows={report?.repeatConcerns ?? []} onView={openStudent} tone="Concern" />
      <StudentList id="positive" title="Positive recognition" hint="Students with a positive incident · up to 50, alphabetically" rows={report?.positiveRecognition ?? []} onView={openStudent} tone="Positive" />
    </div>

    <dialog ref={modal} className={shared.dialog + " " + styles.dialog} aria-labelledby="student-report-title" onClose={() => detailRequest.current?.abort()}>
      <header className={shared.dialogHead}><div><h2 id="student-report-title">{drill?.student.name || "Student behavior report"}</h2>
        {drill && <p>{[drill.student.admissionNo, drill.student.grade, drill.student.section, drill.student.campus].filter(Boolean).join(" · ")}</p>}</div>
        <button className={shared.close} type="button" aria-label="Close student report" onClick={() => modal.current?.close()}><X size={17} /></button>
      </header>
      {drillLoading && <p className={styles.empty} role="status">Loading student report…</p>}
      {drillError && <p className={styles.error} role="alert">{drillError}</p>}
      {drill && <div className={styles.dialogBody}>
        <section aria-labelledby="student-incidents-title"><h3 id="student-incidents-title">Incidents in the applied filters</h3>
          <div className={styles.legend}><span className={styles.tag}>{drill.counts.total} total</span><span className={styles.tag} data-tone="Positive">{drill.counts.positive} positive</span>
            <span className={styles.tag} data-tone="Concern">{drill.counts.concern} concerns</span><span className={styles.tag}>{drill.counts.points} behavioral points</span></div>
          {drill.counts.total > drill.incidents.length && <p>Showing the latest {drill.incidents.length} incidents.</p>}
          {drill.incidents.length ? <div className={shared.tableWrap} role="region" aria-label="Student incidents" tabIndex={0}>
            <table className={shared.table + " " + styles.detailTable}><thead><tr><th>Date</th><th>Incident</th><th>Category</th><th>Severity</th><th>Status</th><th>Points</th></tr></thead>
              <tbody>{drill.incidents.map((item) => <tr key={item.incidentNo}><td>{item.incidentDate}</td><td>{item.incidentNo}</td>
                <td>{item.categoryName}<small>{item.tone}</small></td><td>{item.severity}</td><td>{item.status}</td><td>{item.points}</td></tr>)}</tbody></table>
          </div> : <p>No incidents in the applied filters.</p>}
          {drill.byCategory.length > 0 && <details className={styles.details}><summary>Category breakdown</summary><CategoryRows rows={drill.byCategory} /></details>}
        </section>
        <section aria-labelledby="student-plans-title"><h3 id="student-plans-title">Progress plans</h3>
          <p>{drill.planCount} matching plans. Campus, grade, section and plan creation dates apply.</p>
          {drill.planCount > drill.plans.length && <p>Showing the latest {drill.plans.length} plans.</p>}
          {drill.planCount > 0 && <div className={shared.tableWrap} role="region" aria-label="Student progress plans" tabIndex={0}>
            <table className={shared.table + " " + styles.detailTable}><thead><tr><th>Plan</th><th>Goal</th><th>Status</th><th>Plan points</th><th>Review date</th></tr></thead>
              <tbody>{drill.plans.map((item) => <tr key={item.planNo}><td>{item.planNo}</td><td>{item.goal}</td><td>{item.status}</td><td>{item.pointsDelta}</td><td>{item.reviewDate || "—"}</td></tr>)}</tbody></table>
          </div>}
        </section>
      </div>}
    </dialog>
  </section>;
}
