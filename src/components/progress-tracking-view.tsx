"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, ClipboardList, Eye, Plus, RefreshCw, Route, Target, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";

import { schoolReportDates } from "@/lib/report-format";
import shared from "./detailed-income-report-view.module.css";
import styles from "./progress-tracking-view.module.css";
/**
 * Manage Student Behavior > Progress Tracking (PRD).
 *
 *   "Student/time range > behavior timeline > goal, assigned mentor,
 *    action plan, review date aur progress note add > follow-up >
 *    close/reopen. Improvement ko incident count ke saath context mein
 *    show karein; disputed record correction history rakhe."
 */

type Plan = {
  id: number;
  planNo: string;
  studentId: number;
  admissionNo: string;
  studentName: string;
  grade: string;
  section: string;
  campus: string;
  goal: string;
  mentorId: number | null;
  mentorName: string;
  actionPlan: string;
  reviewDate: string;
  progressNote: string;
  pointsDelta: number;
  status: string;
  reopenCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string;
  closedBy: string;
  incidentTotal: number;
};

type Event = { event: string; actor: string; note: string; createdAt: string };
type Correction = { field: string; oldValue: string; newValue: string; reason: string; actor: string; createdAt: string };
type ContextIncident = { incidentNo: string; incidentDate: string; tone: string; categoryName: string; severity: string; points: number; description: string };

type Data = {
  plans: Plan[];
  summary: { count: number; active: number; reopened: number; closed: number; completed: number; pointsDelta: number };
  options: {
    students: { id: number; admissionNo: string; name: string; grade: string; section: string; campus: string; active: boolean }[];
    mentors: { id: number; name: string; role: string; campus: string }[];
  };
  userRole: string;
  actorName: string;
};

type Detail = {
  plan: Plan;
  events: Event[];
  corrections: Correction[];
  context: { windowFrom: string; windowTo: string; counts: { total: number; positive: number; concern: number; points: number }; incidents: ContextIncident[] };
  userRole: string;
};


const endpoint = "/api/behavior/progress-tracking";
const filtersDefault = { from: "", to: "", status: "", studentId: "", q: "" };
const initial = { studentId: "", goal: "", mentorId: "", actionPlan: "", reviewDate: "", progressNote: "", pointsDelta: "0", followupNote: "" };
const statuses = ["Active", "Reopened", "Closed", "Completed"];
const correctionFields = {
  goal: "Goal", action_plan: "Action plan", progress_note: "Progress note", review_date: "Review date",
  points_delta: "Plan points", mentor_name: "Recorded mentor name",
};
const actions = { "add-note": "Add follow-up", close: "Close plan", reopen: "Reopen plan", complete: "Mark complete", correct: "Correct record" };
type Action = keyof typeof actions;
type Feedback = { text: string; error?: boolean };

async function request<T>(query = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  } : { cache: "no-store", signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Progress Tracking could not complete the request.");
  return result;
}

function FeedbackMessage({ feedback }: { feedback: Feedback | null }) {
  return feedback && <p className={styles.message} data-error={Boolean(feedback.error)} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>;
}

export default function ProgressTrackingView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [form, setForm] = useState(initial);
  const [filters, setFilters] = useState(filtersDefault);
  const [applied, setApplied] = useState(filtersDefault);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailFeedback, setDetailFeedback] = useState<Feedback | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [appliedRange, setAppliedRange] = useState({ from: "", to: "" });
  const [range, setRange] = useState({ from: "", to: "" });
  const [action, setAction] = useState<Action | null>(null);
  const [entry, setEntry] = useState({ note: "", points: "", field: "goal" as keyof typeof correctionFields, value: "" });
  const dialog = useRef<HTMLDialogElement>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const saving = useRef(false);

  const load = useCallback(async (next: typeof filtersDefault, signal?: AbortSignal) => {
    setLoading(true);
    setListError("");
    try {
      const result = await request<Data>("?" + new URLSearchParams(next), undefined, signal);
      if (!signal?.aborted) { setData(result); setApplied(next); }
    } catch (error) {
      if (!signal?.aborted) setListError((error as Error).message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the initial plan register.
    void load(filtersDefault, controller.signal);
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [load]);

  async function loadDetail(id: number, window: typeof range) {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDetailBusy(true);
    setDetailError("");
    try {
      const result = await request<Detail>("?" + new URLSearchParams({ planId: String(id), ...window }), undefined, controller.signal);
      if (!controller.signal.aborted) {
        setDetail(result);
        setAppliedRange(window);
        setRange({ from: result.context.windowFrom, to: result.context.windowTo });
      }
    } catch (error) {
      if (!controller.signal.aborted) setDetailError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setDetailBusy(false);
    }
  }

  function open(id: number) {
    setDetail(null);
    setDetailFeedback(null);
    setAction(null);
    setRange({ from: "", to: "" });
    dialog.current?.showModal();
    void loadDetail(id, { from: "", to: "" });
  }

  function chooseAction(next: Action | null) {
    setEntry({ note: "", points: "", field: "goal", value: "" });
    setDetailFeedback(null);
    setAction(next);
  }

  async function mutate(body: object, refresh: (result: { message: string; planId?: number }) => Promise<void>, report: (value: Feedback) => void) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const result = await request<{ message: string; planId?: number }>("", body);
      report({ text: result.message });
      await refresh(result);
    } catch (error) {
      report({ text: (error as Error).message, error: true });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    void mutate({ ...form, kind: "create-plan" }, async ({ planId }) => {
      setForm(initial);
      await load(applied);
      if (planId) open(planId);
    }, setFeedback);
  }

  function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !action) return;
    setDetailFeedback(null);
    const planId = detail.plan.id;
    void mutate({ kind: action, planId, note: entry.note, pointsDelta: entry.points, field: entry.field, newValue: entry.value, reason: entry.note }, async () => {
      setAction(null);
      await Promise.all([load(applied), loadDetail(planId, appliedRange)]);
    }, setDetailFeedback);
  }

  const today = schoolReportDates()?.toDate ?? "";
  const students = data?.options.students ?? [];
  const student = students.find((item) => String(item.id) === form.studentId);
  const mentors = [...new Map(data?.options.mentors.filter((item) => item.role === "admin" || (student && student.campus === item.campus)).map((item) => [item.id, item])).values()];
  const plan = detail?.plan;
  const active = plan?.status === "Active" || plan?.status === "Reopened";
  const summary = data?.summary;

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><Route size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Set student goals, document follow-ups, and review behavior alongside each plan.</p>
          <div className={shared.actions}>
            <a className={shared.jump} href="#new-progress-plan"><Plus size={16} />New progress plan</a>
            <a className={shared.export} href="#progress-register"><ClipboardList size={15} />Plan register</a>
            <button className={shared.export} type="button" disabled={loading || busy} onClick={() => void load(applied)}><RefreshCw size={15} />Refresh</button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}><span className={shared.heroIcon}><Target size={19} /></span>
          <div><p>Plans in this view</p><strong>{summary?.count ?? "—"}</strong><small>{data?.userRole === "staff" ? "Plans you created or mentor" : "Based on the applied filters"}</small></div>
        </div>
      </header>

      <section className={shared.metrics} aria-label="Plan summary" aria-busy={loading}>
        {[
          { label: "Active plans", value: summary?.active, color: shared.teal, MetricIcon: ClipboardList },
          { label: "Reopened", value: summary?.reopened, color: shared.amber, MetricIcon: RefreshCw },
          { label: "Closed or completed", value: summary && summary.closed + summary.completed, color: shared.blue, MetricIcon: CheckCircle2 },
          { label: "Plan points total", value: summary?.pointsDelta, color: shared.violet, MetricIcon: Target },
        ].map(({ label, value, color, MetricIcon }) => <article className={shared.metric + " " + color} key={label}><div><span><MetricIcon size={16} /></span><h2>{label}</h2></div><p><strong>{typeof value === "number" ? value : "—"}</strong></p></article>)}
      </section>

      <section id="new-progress-plan" className={shared.transactions} aria-labelledby="new-plan-title">
        <div className={shared.tableHeading}><div><h2 id="new-plan-title">Create a progress plan</h2><p>Choose a student and describe the goal and steps to reach it.</p></div></div>
        <form onSubmit={submit}>
          <fieldset disabled={!data || busy} className={styles.formGrid}>
            <label>Student<select required value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value, mentorId: "" })}>
              <option value="">Choose a student</option>{students.filter((row) => row.active).map((row) => <option value={row.id} key={row.id}>{row.name} · {row.admissionNo} · {row.campus}</option>)}
            </select></label>
            <label>Goal<input required maxLength={255} value={form.goal} placeholder="e.g. Participate in group work each week" onChange={(e) => setForm({ ...form, goal: e.target.value })} /></label>
            <label>Mentor<select value={form.mentorId} disabled={!student} onChange={(e) => setForm({ ...form, mentorId: e.target.value })}>
              <option value="">{data?.userRole === "staff" ? "Assign to me" : "Unassigned"}</option>{mentors.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}
            </select></label>
            <label>Review date<input type="date" min={today} value={form.reviewDate} onInput={(e) => setForm({ ...form, reviewDate: e.currentTarget.value })} /></label>
            <label>Plan points<input type="number" min={-1000} max={1000} step={1} value={form.pointsDelta} onChange={(e) => setForm({ ...form, pointsDelta: e.target.value })} /></label>
            <label className={styles.full}>Action plan<textarea required rows={3} maxLength={4000} value={form.actionPlan} onChange={(e) => setForm({ ...form, actionPlan: e.target.value })} /></label>
            <label>Progress note<textarea rows={2} maxLength={4000} value={form.progressNote} onChange={(e) => setForm({ ...form, progressNote: e.target.value })} /></label>
            <label>Initial activity note<textarea rows={2} maxLength={500} value={form.followupNote} onChange={(e) => setForm({ ...form, followupNote: e.target.value })} /></label>
          </fieldset>
          <div className={styles.footer}><FeedbackMessage feedback={feedback} /><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => { setForm(initial); setFeedback(null); }}>Clear form</button><button className={shared.generate} type="submit" disabled={!data || busy}><Plus size={15} />Create plan</button></div>
        </form>
      </section>

      <section id="progress-register" className={shared.transactions} aria-labelledby="plan-register-title">
        <div className={shared.tableHeading}><div><h2 id="plan-register-title">Plan register</h2><p>{summary?.count ?? 0} plans shown</p></div></div>
        <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); void load(filters); }}>
          <div className={styles.filterGrid}>
            <label>Created from<input type="date" max={filters.to || undefined} value={filters.from} onInput={(e) => setFilters({ ...filters, from: e.currentTarget.value })} /></label>
            <label>Created to<input type="date" min={filters.from || undefined} value={filters.to} onInput={(e) => setFilters({ ...filters, to: e.currentTarget.value })} /></label>
            <label>Status<select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">All statuses</option>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
            <label>Student<select value={filters.studentId} onChange={(e) => setFilters({ ...filters, studentId: e.target.value })}><option value="">All students</option>{students.map((row) => <option value={row.id} key={row.id}>{row.name} · {row.admissionNo}</option>)}</select></label>
            <label>Search<input type="search" maxLength={80} value={filters.q} placeholder="Plan, student or goal" onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></label>
          </div>
          <div className={styles.filterActions}><button className={shared.receiptButton} type="button" disabled={loading || busy} onClick={() => { setFilters(filtersDefault); void load(filtersDefault); }}>Clear filters</button><button className={shared.generate} type="submit" disabled={loading || busy}>Apply filters</button></div>
        </form>
        {listError && <FeedbackMessage feedback={{ text: listError, error: true }} />}
        <div className={shared.tableWrap} role="region" aria-label="Progress plan results" tabIndex={0} aria-busy={loading}>
          <table className={shared.table + " " + styles.register}>
            <thead><tr><th>Plan</th><th>Student</th><th>Goal</th><th>Mentor</th><th>Review date</th><th>Points</th><th>Status</th><th>Incidents</th><th>Action</th></tr></thead>
            <tbody>{data?.plans.length ? data.plans.map((row) => <tr key={row.id}>
              <td><strong>{row.planNo}</strong><small>{row.createdAt.slice(0, 10)}</small></td><td><strong>{row.studentName}</strong><small>{row.admissionNo} · {row.campus}</small></td>
              <td>{row.goal}</td><td>{row.mentorName || "Unassigned"}</td><td>{row.reviewDate || "—"}</td><td>{row.pointsDelta}</td>
              <td><span className={styles.badge} data-tone={row.status}>{row.status}</span></td><td>{row.incidentTotal}</td>
              <td><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => open(row.id)}><Eye size={14} />View</button></td>
            </tr>) : <tr><td colSpan={9}>{loading ? "Loading plans…" : listError ? "Refresh to try again." : "No plans match these filters."}</td></tr>}</tbody>
          </table>
        </div>
      </section>

      <dialog ref={dialog} className={shared.dialog + " " + styles.dialog} aria-labelledby="plan-detail-title"
        onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={() => detailRequest.current?.abort()}>
        <header className={shared.dialogHead}>
          <div><h2 id="plan-detail-title">{plan ? plan.planNo + " · " + plan.studentName : "Progress plan"}</h2>
            {plan && <p>{plan.admissionNo} · {plan.grade} {plan.section} · {plan.campus}</p>}</div>
          <button className={shared.close} type="button" aria-label="Close details" disabled={busy} onClick={() => dialog.current?.close()}><X size={17} /></button>
        </header>
        {detailError && <FeedbackMessage feedback={{ text: detailError, error: true }} />}
        {!plan && detailBusy && <p className={styles.body}>Loading plan…</p>}
        {detail && plan && <div className={styles.body}>
          <section className={styles.panel} aria-label="Plan overview">
            <dl className={styles.overview}>
              <div><dt>Status</dt><dd><span className={styles.badge} data-tone={plan.status}>{plan.status}</span></dd></div>
              <div><dt>Mentor</dt><dd>{plan.mentorName || "Unassigned"}</dd></div>
              <div><dt>Review date</dt><dd>{plan.reviewDate || "—"}</dd></div>
              <div><dt>Plan points</dt><dd>{plan.pointsDelta}</dd></div>
              <div><dt>Created by</dt><dd>{plan.createdBy} · {plan.createdAt.slice(0, 10)}</dd></div>
              <div><dt>Times reopened</dt><dd>{plan.reopenCount}</dd></div>
              {plan.closedAt && <div><dt>{plan.status === "Completed" ? "Completed by" : "Closed by"}</dt><dd>{plan.closedBy} · {plan.closedAt.slice(0, 10)}</dd></div>}
            </dl>
            <h3>Goal</h3><p>{plan.goal}</p>
            <h3>Action plan</h3><p>{plan.actionPlan}</p>
            {plan.progressNote && <><h3>Progress notes</h3><p>{plan.progressNote}</p></>}
          </section>

          <section className={styles.panel} aria-labelledby="behavior-timeline-title">
            <h3 id="behavior-timeline-title">Behavior timeline</h3>
            <form className={styles.timelineFilters} onSubmit={(event) => { event.preventDefault(); void loadDetail(plan.id, range); }}>
              <label>Incident from<input type="date" max={range.to || undefined} value={range.from} onInput={(e) => setRange({ ...range, from: e.currentTarget.value })} /></label>
              <label>Incident to<input type="date" min={range.from || undefined} value={range.to} onInput={(e) => setRange({ ...range, to: e.currentTarget.value })} /></label>
              <button className={shared.receiptButton} type="button" disabled={detailBusy || busy} onClick={() => void loadDetail(plan.id, { from: "", to: "" })}>Reset dates</button>
              <button className={shared.generate} type="submit" disabled={detailBusy || busy}>Apply dates</button>
            </form>
            <div className={styles.timelineCounts} aria-busy={detailBusy}>
              <span>{detail.context.counts.total} incidents</span><span>{detail.context.counts.positive} positive</span>
              <span>{detail.context.counts.concern} concerns</span><span>{detail.context.counts.points} incident points</span>
            </div>
            {detail.context.counts.total > detail.context.incidents.length && <p>Showing the latest {detail.context.incidents.length} incidents.</p>}
            {detail.context.incidents.length ? <ul className={styles.timeline}>{detail.context.incidents.map((incident) => <li key={incident.incidentNo}>
              <span><strong>{incident.categoryName}</strong> · {incident.incidentDate} · {incident.incidentNo}</span>
              <span><span className={styles.badge} data-tone={incident.tone}>{incident.tone}</span> {incident.severity} · {incident.points} pts</span>
            </li>)}</ul> : <p>No incidents in this date range.</p>}
          </section>

          <section className={styles.panel} aria-labelledby="plan-actions-title">
            <h3 id="plan-actions-title">Plan actions</h3>
            <div className={styles.inlineActions}>
              {(Object.keys(actions) as Action[]).filter((key) =>
                key !== "reopen" ? (key !== "close" && key !== "complete") || active : !active,
              ).map((key) => <button type="button" className={shared.receiptButton} key={key} disabled={busy || detailBusy}
                aria-pressed={action === key} onClick={() => chooseAction(key)}>{actions[key]}</button>)}
            </div>
            {action && <form className={styles.actionForm} onSubmit={submitAction}>
              <h4>{actions[action]}</h4>
              {action === "correct" && <>
                <label>Field<select value={entry.field} onChange={(e) => setEntry({ ...entry, field: e.target.value as typeof entry.field, value: "" })}>
                  {Object.entries(correctionFields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                <label>New value{entry.field === "action_plan" || entry.field === "progress_note"
                  ? <textarea required maxLength={4000} rows={2} value={entry.value} onChange={(e) => setEntry({ ...entry, value: e.target.value })} />
                  : <input required maxLength={entry.field === "mentor_name" ? 120 : 255}
                      type={entry.field === "review_date" ? "date" : entry.field === "points_delta" ? "number" : "text"}
                      min={entry.field === "points_delta" ? -1000 : undefined} max={entry.field === "points_delta" ? 1000 : undefined}
                      value={entry.value} onInput={(e) => setEntry({ ...entry, value: e.currentTarget.value })} />}</label>
              </>}
              <label>{action === "correct" || action === "reopen" ? "Reason" : action === "add-note" ? "Follow-up note" : "Summary (optional)"}
                <textarea required={["correct", "reopen", "add-note"].includes(action)} maxLength={action === "correct" ? 255 : action === "add-note" ? 1000 : 500}
                  rows={2} value={entry.note} onChange={(e) => setEntry({ ...entry, note: e.target.value })} /></label>
              {action === "add-note" && <label>Adjust plan points (optional)<input type="number" min={-1000} max={1000} step={1} value={entry.points} onChange={(e) => setEntry({ ...entry, points: e.target.value })} /></label>}
              <div className={styles.inlineActions}><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => chooseAction(null)}>Cancel</button>
                <button className={shared.generate} type="submit" disabled={busy || detailBusy}>{action === "correct" ? "Apply correction" : action === "add-note" ? "Save follow-up" : "Confirm " + action}</button></div>
            </form>}
            <FeedbackMessage feedback={detailFeedback} />
          </section>

          <section className={styles.panel} aria-labelledby="activity-title"><h3 id="activity-title">Activity history</h3>
            {detail.events.length ? <ol className={styles.timeline}>{detail.events.map((entry, index) => <li key={index}>
              <div><strong>{entry.event}</strong><p>{entry.note}</p></div><small>{entry.actor} · {entry.createdAt}</small></li>)}</ol> : <p>No activity recorded.</p>}
          </section>
          {detail.corrections.length > 0 && <section className={styles.panel} aria-labelledby="corrections-title"><h3 id="corrections-title">Correction history</h3>
            <ul className={styles.timeline}>{detail.corrections.map((entry, index) => <li key={index}>
              <div><strong>{correctionFields[entry.field as keyof typeof correctionFields] || entry.field}</strong><p>{entry.reason}</p>
                <dl className={styles.overview}><div><dt>Previous value</dt><dd>{entry.oldValue || "—"}</dd></div><div><dt>Updated value</dt><dd>{entry.newValue}</dd></div></dl></div>
              <small>{entry.actor} · {entry.createdAt}</small></li>)}</ul>
          </section>}
        </div>}
      </dialog>
    </section>
  );
}

