"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Archive,
  ArchiveRestore,
  ClipboardList,
  Eye,
  FileEdit,
  GitBranch,
  Inbox,
  Lock,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  ThumbsUp,
  Unlock,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./test-list-view.module.css";

const STATUSES = ["Draft", "Scheduled", "Marks Open", "Under Review", "Approved", "Published", "Locked"] as const;
const STATUS_TONE: Record<string, string> = {
  Draft: "gray",
  Scheduled: "blue",
  "Marks Open": "orange",
  "Under Review": "purple",
  Approved: "green",
  Published: "green",
  Locked: "red",
};
/** The single legal next step per status — mirrors the server's transition table. */
const NEXT_ACTION: Record<string, { kind: string; label: string; Icon: LucideIcon }> = {
  Draft: { kind: "schedule", label: "Schedule", Icon: Send },
  Scheduled: { kind: "open-marks", label: "Open marks entry", Icon: Unlock },
  "Marks Open": { kind: "send-review", label: "Send for review", Icon: Send },
  "Under Review": { kind: "approve", label: "Approve", Icon: ThumbsUp },
  Approved: { kind: "publish", label: "Publish", Icon: Send },
  Published: { kind: "lock", label: "Lock", Icon: Lock },
};

type Test = {
  id: number;
  testNo: string;
  name: string;
  academicYearId: number | null;
  academicYearName: string;
  term: string;
  campus: string;
  classId: number | null;
  className: string;
  sectionIds: string[];
  sectionNames: string;
  subjectId: number | null;
  subjectName: string;
  maxMarks: number;
  passMarks: number;
  assessmentDate: string;
  weight: number;
  gradingScale: string;
  status: string;
  isArchived: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

type Summary = Record<string, number>;
type Options = {
  academicYears: { id: number; name: string; status: string }[];
  campuses: { id: number; name: string }[];
  classes: { id: number; name: string; code: string }[];
  subjects: { id: number; name: string; code: string }[];
  sections: { id: number; classId: number; name: string; code: string }[];
};
type Data = { tests: Test[]; summary: Summary; options: Options; userRole: string };
type Detail = { test: Test; events: { event: string; actor: string; note: string; createdAt: string }[]; userRole: string };

type Filters = { status: string; classId: string; subjectId: string; q: string; archived: boolean };
const EMPTY_FILTERS: Filters = { status: "", classId: "", subjectId: "", q: "", archived: false };

type FormState = {
  testId: number;
  name: string;
  academicYearId: string;
  academicYearName: string;
  term: string;
  campus: string;
  classId: string;
  className: string;
  sectionIds: string[];
  sectionNames: string;
  subjectId: string;
  subjectName: string;
  maxMarks: string;
  passMarks: string;
  assessmentDate: string;
  weight: string;
  gradingScale: string;
};
const EMPTY_FORM: FormState = {
  testId: 0, name: "", academicYearId: "", academicYearName: "", term: "", campus: "",
  classId: "", className: "", sectionIds: [], sectionNames: "", subjectId: "", subjectName: "",
  maxMarks: "", passMarks: "", assessmentDate: "", weight: "0", gradingScale: "",
};

const endpoint = "/api/test-management/test-list";

/** Client-side mirror of the server's save-draft rules, reported per field. */
function validate(f: FormState): Record<string, string> {
  const e: Record<string, string> = {};
  if (!f.name.trim()) e.name = "Test name is required.";
  if (!f.academicYearId) e.academicYearId = "Choose an academic session.";
  if (!f.term) e.term = "Choose a term.";
  if (!f.campus) e.campus = "Choose a campus.";
  if (!f.classId) e.classId = "Choose a class.";
  if (!f.sectionIds.length) e.sectionIds = "Pick at least one section.";
  if (!f.subjectId) e.subjectId = "Choose a subject.";
  const max = Number(f.maxMarks);
  if (!f.maxMarks || !Number.isFinite(max) || max <= 0) e.maxMarks = "Maximum marks must be greater than 0.";
  const pass = Number(f.passMarks);
  if (f.passMarks === "" || !Number.isFinite(pass) || pass < 0) e.passMarks = "Pass marks are required.";
  else if (Number.isFinite(max) && pass > max) e.passMarks = "Pass marks cannot exceed the maximum.";
  if (!f.assessmentDate) e.assessmentDate = "Assessment date is required.";
  const w = Number(f.weight);
  if (f.weight !== "" && (!Number.isFinite(w) || w < 0 || w > 100)) e.weight = "Weight must be between 0 and 100.";
  if (!f.gradingScale.trim()) e.gradingScale = "Grading scale version is required.";
  return e;
}

export default function TestListView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((text: string, bad = false) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ text, bad });
    toastTimer.current = setTimeout(() => setToast(null), 8000);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [qInput, setQInput] = useState("");
  const setF = <K extends keyof Filters>(key: K, value: Filters[K]) => setFilters((f) => ({ ...f, [key]: value }));

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const setFormField = (key: keyof FormState, value: string | string[]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setFieldErrors((e) => (e[key as string] ? { ...e, [key as string]: "" } : e));
  };

  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const listRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (f: Filters) => {
    // A newer request always supersedes an in-flight one, so a slow response
    // can never overwrite the results of a later filter change.
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (f.status) params.set("status", f.status);
      if (f.classId) params.set("classId", f.classId);
      if (f.subjectId) params.set("subjectId", f.subjectId);
      if (f.q) params.set("q", f.q);
      if (f.archived) params.set("archived", "1");
      const response = await fetch(`${endpoint}?${params}`, { cache: "no-store", signal: controller.signal });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Tests could not be loaded.");
      if (controller.signal.aborted) return;
      setData(payload);
      setError("");
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Tests could not be loaded.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  // Search is debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setFilters((f) => (f.q === qInput ? f : { ...f, q: qInput })), 350);
    return () => clearTimeout(timer);
  }, [qInput]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial list fetch on filter change
    void load(filters);
  }, [filters, load]);
  useEffect(() => () => { listRequest.current?.abort(); detailRequest.current?.abort(); }, []);

  const openDetail = useCallback(async (id: number) => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDetailId(id);
    setDetail(null);
    if (!modal.current?.open) modal.current?.showModal();
    try {
      const response = await fetch(`${endpoint}?testId=${id}`, { cache: "no-store", signal: controller.signal });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The test could not be loaded.");
      if (!controller.signal.aborted) setDetail(payload);
    } catch (err) {
      if (!controller.signal.aborted) notify(err instanceof Error ? err.message : "The test could not be loaded.", true);
    }
  }, [notify]);

  const closeDetail = useCallback(() => {
    detailRequest.current?.abort();
    setDetailId(null);
    setDetail(null);
    modal.current?.close();
  }, []);

  const sectionsForClass = (classId: string) =>
    (data?.options.sections ?? []).filter((s) => String(s.classId) === classId);

  const toggleSection = (id: string) => {
    // Functional update: consecutive clicks must compose instead of each one
    // reading a stale sectionIds from the render closure.
    setForm((f) => {
      const next = f.sectionIds.includes(id)
        ? f.sectionIds.filter((s) => s !== id)
        : [...f.sectionIds, id];
      const names = next
        .map((sid) => data?.options.sections.find((s) => String(s.id) === sid)?.name)
        .filter(Boolean)
        .join(", ");
      return { ...f, sectionIds: next, sectionNames: names };
    });
    setFieldErrors((e) => (e.sectionIds ? { ...e, sectionIds: "" } : e));
  };

  const submitDraft = async (event: FormEvent) => {
    event.preventDefault();
    const errs = validate(form);
    setFieldErrors(errs);
    const first = Object.values(errs).filter(Boolean)[0];
    if (first) { notify(first, true); return; }

    const opts = data?.options;
    const selectedClass = opts?.classes.find((c) => String(c.id) === form.classId);
    const selectedSubject = opts?.subjects.find((s) => String(s.id) === form.subjectId);
    const selectedYear = opts?.academicYears.find((y) => String(y.id) === form.academicYearId);
    const selectedSections = form.sectionIds
      .map((sid) => opts?.sections.find((s) => String(s.id) === sid))
      .filter(Boolean);

    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "save-draft",
          testId: form.testId || undefined,
          name: form.name,
          academicYearId: Number(form.academicYearId),
          academicYearName: selectedYear?.name || form.academicYearName,
          term: form.term,
          campus: form.campus,
          classId: Number(form.classId),
          className: selectedClass?.name || form.className,
          sectionIds: form.sectionIds,
          sectionNames: selectedSections.map((s) => s?.name).filter(Boolean).join(", "),
          subjectId: Number(form.subjectId),
          subjectName: selectedSubject?.name || form.subjectName,
          maxMarks: Number(form.maxMarks),
          passMarks: Number(form.passMarks),
          assessmentDate: form.assessmentDate,
          weight: Number(form.weight) || 0,
          gradingScale: form.gradingScale,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The test could not be saved.");
      notify((payload as { message?: string }).message || "Saved.");
      if (!form.testId) setForm(EMPTY_FORM);
      await load(filters);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The test could not be saved.", true);
    } finally {
      setBusy(false);
    }
  };

  const transition = async (kind: string, test: Test) => {
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, testId: test.id }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      await load(filters);
      if (detailId === test.id) await openDetail(test.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
    } finally {
      setBusy(false);
    }
  };

  const rows = data?.tests ?? [];
  const summary = data?.summary ?? {};
  const countFor = (status: string) => {
    const map: Record<string, number> = {
      Draft: summary.draft ?? 0,
      Scheduled: summary.scheduled ?? 0,
      "Marks Open": summary.marksOpen ?? 0,
      "Under Review": summary.underReview ?? 0,
      Approved: summary.approved ?? 0,
      Published: summary.published ?? 0,
      Locked: summary.locked ?? 0,
    };
    return map[status] ?? 0;
  };
  const inFlow = (summary.scheduled ?? 0) + (summary.marksOpen ?? 0) + (summary.underReview ?? 0) + (summary.approved ?? 0);
  const immutable = (summary.published ?? 0) + (summary.locked ?? 0);
  const total = summary.count ?? 0;

  const dimensions = data?.options ?? { classes: [], subjects: [] };
  const categoryName = data?.options.classes.find((c) => String(c.id) === filters.classId)?.name || "";
  const subjectName = data?.options.subjects.find((s) => String(s.id) === filters.subjectId)?.name || "";
  const chips: { key: keyof Filters; label: string; value: string }[] = [
    filters.status && { key: "status", label: "Status", value: filters.status },
    filters.classId && { key: "classId", label: "Class", value: categoryName || filters.classId },
    filters.subjectId && { key: "subjectId", label: "Subject", value: subjectName || filters.subjectId },
    filters.q && { key: "q", label: "Search", value: filters.q },
    filters.archived && { key: "archived", label: "Archive", value: "incl. archived" },
  ].filter(Boolean) as { key: keyof Filters; label: string; value: string }[];

  const dropChip = (key: keyof Filters) => {
    if (key === "q") setQInput("");
    if (key === "archived") { setF("archived", false); return; }
    setF(key, "" as never);
  };

  const next = detail ? NEXT_ACTION[detail.test.status] : undefined;

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><ClipboardList size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>
            Draft an assessment, freeze it on schedule, then walk it through review to a locked record — every step is audited.
          </p>
          <div className={shared.actions}>
            <a className={shared.jump} href="#test-form"><FileEdit size={16} />Add test</a>
            <a className={shared.export} href="#test-list"><Search size={15} />Tests list</a>
            <button className={shared.export} disabled={loading} onClick={() => void load(filters)} type="button">
              <RefreshCw size={15} />Refresh
            </button>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.pipeline}>
          <span className={shared.heroIcon}><GitBranch size={19} /></span>
          <div className={styles.pipeBody}>
            <p>Status pipeline</p>
            <small>Click a stage to filter the list below</small>
            <ol>
              {STATUSES.map((status) => (
                <li key={status}>
                  <button
                    aria-pressed={filters.status === status}
                    data-active={filters.status === status}
                    onClick={() => setF("status", filters.status === status ? "" : status)}
                    type="button"
                  >
                    <i className={styles.dot} data-tone={STATUS_TONE[status]} data-live={countFor(status) > 0} />
                    <span>{status}</span>
                    <b>{data ? countFor(status) : "—"}</b>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </header>

      <section className={shared.metrics + " " + styles.metrics} aria-label="Test summary" aria-busy={loading}>
        {[
          { label: "Total tests", value: total, detail: "In current scope", tone: shared.teal, Icon: ClipboardList },
          { label: "Draft", value: summary.draft ?? 0, detail: "Still editable", tone: shared.blue, Icon: Pencil },
          { label: "In the flow", value: inFlow, detail: "Awaiting publication", tone: shared.amber, Icon: Activity },
          { label: "Published / locked", value: immutable, detail: "Immutable records", tone: shared.violet, Icon: ShieldCheck },
        ].map(({ label, value, detail: blurb, tone, Icon }) => {
          const share = total ? Math.round((value / total) * 100) : 0;
          return (
            <article className={shared.metric + " " + tone} key={label}>
              <div><span><Icon size={16} /></span><h2>{label}</h2></div>
              <p><strong>{data ? value : "—"}</strong></p>
              <span className={styles.metricFoot}>
                <em>{blurb}</em>
                <span className={styles.share} aria-hidden="true"><i style={{ width: share + "%" }} /></span>
              </span>
            </article>
          );
        })}
      </section>

      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {toast ? (
        <div className={toast.bad ? styles.toastBad : styles.toast} role={toast.bad ? "alert" : "status"}>
          {toast.text}
          <button aria-label="Dismiss message" onClick={() => setToast(null)} type="button"><X size={13} /></button>
        </div>
      ) : null}

      <div className={styles.rules}>
        <ShieldCheck size={17} />
        <div>
          <b>Assessment rules enforced server-side.</b>
          <small>
            Blank marks = Not Entered · zero = actual zero · Absent / Exempt / Withheld stay separate. Marks never exceed
            max or go negative. Grading scale version is captured before any calculation. Completed tests are archived —
            never deleted.
          </small>
        </div>
      </div>

      {/* -------- 1 · add / edit draft -------- */}
      <section className={shared.transactions} id="test-form">
        <div className={shared.tableHeading}>
          <div>
            <h2>{form.testId ? `Edit draft · ${form.testId}` : "Add test (draft)"}</h2>
            <p>Scope first, then the assessment numbers. Only Draft tests can be edited.</p>
          </div>
          {form.testId ? (
            <button className={shared.receiptButton} onClick={() => { setForm(EMPTY_FORM); setFieldErrors({}); }} type="button">
              <X size={14} />Cancel edit
            </button>
          ) : null}
        </div>
        <form className={styles.form} noValidate onSubmit={submitDraft}>
          <fieldset disabled={busy}>
            <legend>Scope</legend>
            <div className={styles.fields}>
              <Field error={fieldErrors.name} label="Test name" required>
                <input
                  onChange={(e) => setFormField("name", e.target.value)}
                  placeholder="e.g. Midterm Mathematics"
                  type="text"
                  value={form.name}
                />
              </Field>
              <Field error={fieldErrors.academicYearId} label="Session" required>
                <select onChange={(e) => {
                  const y = data?.options.academicYears.find((a) => String(a.id) === e.target.value);
                  setForm((f) => ({ ...f, academicYearId: e.target.value, academicYearName: y?.name ?? "" }));
                  setFieldErrors((er) => ({ ...er, academicYearId: "" }));
                }} value={form.academicYearId}>
                  <option value="">Choose…</option>
                  {data?.options.academicYears.map((y) => <option key={y.id} value={String(y.id)}>{y.name}</option>)}
                </select>
              </Field>
              <Field error={fieldErrors.term} label="Term" required>
                <select onChange={(e) => setFormField("term", e.target.value)} value={form.term}>
                  <option value="">Choose…</option>
                  {["Term 1", "Term 2", "Final"].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
              <Field error={fieldErrors.campus} label="Campus" required>
                <select onChange={(e) => setFormField("campus", e.target.value)} value={form.campus}>
                  <option value="">Choose…</option>
                  {data?.options.campuses.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>
              </Field>
              <Field error={fieldErrors.classId} label="Class" required>
                <select onChange={(e) => {
                  const c = data?.options.classes.find((x) => String(x.id) === e.target.value);
                  setForm((f) => ({ ...f, classId: e.target.value, className: c?.name ?? "", sectionIds: [], sectionNames: "" }));
                  setFieldErrors((er) => ({ ...er, classId: "", sectionIds: "" }));
                }} value={form.classId}>
                  <option value="">Choose…</option>
                  {data?.options.classes.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                </select>
              </Field>
              <Field error={fieldErrors.subjectId} label="Subject" required>
                <select onChange={(e) => {
                  const s = data?.options.subjects.find((x) => String(x.id) === e.target.value);
                  setForm((f) => ({ ...f, subjectId: e.target.value, subjectName: s?.name ?? "" }));
                  setFieldErrors((er) => ({ ...er, subjectId: "" }));
                }} value={form.subjectId}>
                  <option value="">Choose…</option>
                  {data?.options.subjects.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
                </select>
              </Field>
            </div>

            <div className={styles.sectionPicker} data-invalid={Boolean(fieldErrors.sectionIds)}>
              <span className={styles.legendLabel}>Sections <i>*</i></span>
              {form.classId && sectionsForClass(form.classId).length ? (
                <div className={styles.picks}>
                  {sectionsForClass(form.classId).map((s) => (
                    <button
                      aria-pressed={form.sectionIds.includes(String(s.id))}
                      data-on={form.sectionIds.includes(String(s.id))}
                      key={s.id}
                      onClick={() => toggleSection(String(s.id))}
                      type="button"
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
              ) : (
                <small className={styles.hint}>{form.classId ? "No active sections for this class." : "Choose a class to list its sections."}</small>
              )}
              {fieldErrors.sectionIds ? <em className={styles.fieldError}>{fieldErrors.sectionIds}</em> : null}
            </div>

            <legend>Assessment</legend>
            <div className={styles.fields}>
              <Field error={fieldErrors.maxMarks} label="Max marks" required>
                <input min={1} onChange={(e) => setFormField("maxMarks", e.target.value)} placeholder="100" type="number" value={form.maxMarks} />
              </Field>
              <Field error={fieldErrors.passMarks} label="Pass marks" required>
                <input min={0} onChange={(e) => setFormField("passMarks", e.target.value)} placeholder="40" type="number" value={form.passMarks} />
              </Field>
              <Field error={fieldErrors.assessmentDate} label="Assessment date" required>
                <input onChange={(e) => setFormField("assessmentDate", e.target.value)} type="date" value={form.assessmentDate} />
              </Field>
              <Field error={fieldErrors.weight} label="Weight (%)">
                <input max={100} min={0} onChange={(e) => setFormField("weight", e.target.value)} placeholder="0" type="number" value={form.weight} />
              </Field>
              <Field error={fieldErrors.gradingScale} label="Grading scale version" required>
                <input onChange={(e) => setFormField("gradingScale", e.target.value)} placeholder="e.g. A-F 2026 v1" type="text" value={form.gradingScale} />
              </Field>
            </div>
          </fieldset>

          <div className={styles.formFoot}>
            <p role="status">
              {busy ? "Saving…"
                : Object.values(fieldErrors).some(Boolean)
                  ? "Fix the highlighted fields to continue."
                  : "Required fields are marked with *."}
            </p>
            <button className={shared.generate} disabled={busy} type="submit">
              <Save size={15} />{form.testId ? "Update draft" : "Save draft"}
            </button>
          </div>
        </form>
      </section>

      {/* -------- 2 · filters + list -------- */}
      <section className={shared.transactions} id="test-list">
        <div className={shared.tableHeading}>
          <div>
            <h2>Tests <span className={styles.count}>{data ? total : "—"}</span></h2>
            <p>Pick a status from the pipeline above, or narrow by class, subject or text.</p>
          </div>
          <label className={styles.check}>
            <input
              checked={filters.archived}
              onChange={(e) => setF("archived", e.target.checked)}
              type="checkbox"
            />
            <span>Show archived</span>
          </label>
        </div>

        <div className={styles.filters}>
          <label>
            <span>Class</span>
            <select onChange={(e) => setF("classId", e.target.value)} value={filters.classId}>
              <option value="">All classes</option>
              {dimensions.classes.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
            </select>
          </label>
          <label>
            <span>Subject</span>
            <select onChange={(e) => setF("subjectId", e.target.value)} value={filters.subjectId}>
              <option value="">All subjects</option>
              {dimensions.subjects.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
            </select>
          </label>
          <label className={styles.searchBox}>
            <span>Search</span>
            <Search size={14} />
            <input
              onChange={(e) => setQInput(e.target.value)}
              placeholder="test no / name / subject / class"
              type="search"
              value={qInput}
            />
          </label>
        </div>

        {chips.length > 0 ? (
          <div className={styles.chips} aria-label="Applied filters">
            {chips.map((chip) => (
              <span className={styles.chip} key={chip.key}>
                <b>{chip.label}</b>{chip.value}
                <button aria-label={`Remove ${chip.label} filter`} onClick={() => dropChip(chip.key)} type="button">
                  <X size={11} />
                </button>
              </span>
            ))}
            <button className={styles.clearAll} onClick={() => { setQInput(""); setFilters(EMPTY_FILTERS); }} type="button">
              Clear all
            </button>
          </div>
        ) : null}

        <div className={shared.tableWrap + " " + styles.tableWrap} role="region" aria-label="Tests" tabIndex={0}>
          <table className={shared.table + " " + styles.table} role="table" aria-label="Test results">
            <thead role="rowgroup">
              <tr role="row">
                <th>Test</th>
                <th>Session / Term</th>
                <th>Class / Sections</th>
                <th>Subject</th>
                <th>Max / Pass</th>
                <th>Date</th>
                <th>Weight</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.length ? rows.map((t) => (
                <tr role="row" data-selected={detailId === t.id} key={t.id}>
                  <td role="cell" className={styles.testTitle}>
                    <b>{t.name}</b>
                    <small className={styles.mono}>{t.testNo}</small>
                  </td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Session / Term</span><small>{t.academicYearName} · {t.term}</small></td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Class / Sections</span><small>{t.className} · {t.sectionNames || t.sectionIds.join(", ")}</small></td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Subject</span>{t.subjectName}</td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Max / Pass</span><small>{t.maxMarks} / {t.passMarks}</small></td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Date</span><small>{t.assessmentDate}</small></td>
                  <td role="cell">
                    <span className={styles.mobileLabel} aria-hidden="true">Weight</span>
                    <span className={styles.weight}>
                      <i style={{ width: Math.min(100, t.weight) + "%" }} />
                      <em>{t.weight}%</em>
                    </span>
                  </td>
                  <td role="cell" className={styles.testStatus}>
                    <span className={styles.pill} data-tone={STATUS_TONE[t.status]}>{t.status}</span>
                    {t.isArchived ? <span className={styles.pill} data-tone="archived">Archived</span> : null}
                  </td>
                  <td role="cell" className={styles.testActions}>
                    <div className={styles.rowActions}>
                      {t.status === "Draft" ? (
                        <button
                          className={shared.receiptButton}
                          onClick={() => {
                            setForm({
                              ...EMPTY_FORM,
                              testId: t.id,
                              name: t.name,
                              academicYearId: t.academicYearId ? String(t.academicYearId) : "",
                              academicYearName: t.academicYearName,
                              term: t.term,
                              campus: t.campus,
                              classId: t.classId ? String(t.classId) : "",
                              className: t.className,
                              sectionIds: t.sectionIds,
                              sectionNames: t.sectionNames,
                              subjectId: t.subjectId ? String(t.subjectId) : "",
                              subjectName: t.subjectName,
                              maxMarks: String(t.maxMarks),
                              passMarks: String(t.passMarks),
                              assessmentDate: t.assessmentDate,
                              weight: String(t.weight),
                              gradingScale: t.gradingScale,
                            });
                            setFieldErrors({});
                            document.getElementById("test-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
                          }}
                          type="button"
                        >
                          <Pencil size={13} />Edit
                        </button>
                      ) : null}
                      <button className={shared.receiptButton} onClick={() => void openDetail(t.id)} type="button">
                        <Eye size={13} />View
                      </button>
                    </div>
                  </td>
                </tr>
              )) : (
                <tr role="row" className={styles.emptyRow}>
                  <td role="cell" colSpan={9}>
                    <span className={styles.emptyState}>
                      <Inbox size={19} />
                      <strong>{loading ? "Loading tests…" : "No tests match the current filters"}</strong>
                      <p>{loading ? "Fetching the list." : "Clear a filter, or add the first draft to get started."}</p>
                    </span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* -------- 3 · detail + transitions -------- */}
      <dialog
        aria-labelledby="test-detail-title"
        className={shared.dialog + " " + styles.dialog}
        onClose={closeDetail}
        ref={modal}
      >
        <header className={shared.dialogHead}>
          <div>
            <h2 id="test-detail-title">{detail ? detail.test.name : "Test detail"}</h2>
            <p>{detail ? `${detail.test.testNo} · ${detail.test.className} · ${detail.test.subjectName}` : "Loading test…"}</p>
          </div>
          <button className={shared.close} aria-label="Close test detail" onClick={closeDetail} type="button">
            <X size={17} />
          </button>
        </header>

        {!detail ? (
          <p className={shared.empty} role="status">Loading test…</p>
        ) : (
          <div className={styles.dialogBody}>
            <div className={styles.detailHead}>
              <span className={styles.pill + " " + styles.pillBig} data-tone={STATUS_TONE[detail.test.status]}>
                {detail.test.status}
              </span>
              <small>Created by {detail.test.createdBy} · {detail.test.createdAt}</small>
            </div>

            <dl className={styles.detailGrid}>
              {[
                ["Session / Term", `${detail.test.academicYearName} · ${detail.test.term}`],
                ["Campus", detail.test.campus],
                ["Class / Sections", `${detail.test.className} · ${detail.test.sectionNames}`],
                ["Subject", detail.test.subjectName],
                ["Max / Pass", `${detail.test.maxMarks} / ${detail.test.passMarks}`],
                ["Assessment date", detail.test.assessmentDate],
                ["Weight", `${detail.test.weight}%`],
                ["Grading scale", detail.test.gradingScale],
              ].map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>
              ))}
            </dl>

            <div className={styles.dialogActions}>
              {next ? (
                <button className={shared.generate} disabled={busy} onClick={() => void transition(next.kind, detail.test)} type="button">
                  <next.Icon size={15} />{next.label}
                </button>
              ) : (
                <span className={styles.terminal}>Terminal state — this record is final.</span>
              )}
              <button
                className={shared.receiptButton}
                disabled={busy}
                onClick={() => void transition(detail.test.isArchived ? "restore" : "archive", detail.test)}
                type="button"
              >
                {detail.test.isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                {detail.test.isArchived ? "Restore" : "Archive"}
              </button>
            </div>

            <section aria-labelledby="audit-title">
              <h3 id="audit-title">Audit trail <span className={styles.count}>{detail.events.length}</span></h3>
              <ol className={styles.timeline}>
                {detail.events.map((e, i) => (
                  <li key={`${e.event}-${i}`}>
                    <i className={styles.tlDot} data-tone={STATUS_TONE[Object.keys(NEXT_ACTION).find((k) => e.event.toLowerCase().includes(k.toLowerCase())) ?? ""] || "gray"} />
                    <div>
                      <b>{e.event}</b>
                      <p>{e.note || "—"}</p>
                      <small>{e.actor} · {e.createdAt}</small>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </dialog>
    </section>
  );
}

/** Small labelled control that surfaces its own validation message. */
function Field({ label, required, error, children }: {
  label: string; required?: boolean; error?: string; children: React.ReactNode;
}) {
  return (
    <label className={error ? styles.invalid : undefined}>
      <span>{label}{required ? <i>*</i> : null}</span>
      {children}
      {error ? <em className={styles.fieldError}>{error}</em> : null}
    </label>
  );
}
