"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpenCheck, Check, ClipboardCheck, FilePenLine, Inbox, LockKeyhole, MessageSquareText, RefreshCw, Save, Search, Send, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { promotionRecommendations, type FinalRemarkNotes } from "@/lib/final-exam-remarks";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-teacher-remarks-view.module.css";

type Exam = { id: number; examNo?: string; schemeNo?: string; name: string; className: string; subjectName?: string; campus: string; status: string; assessmentDate?: string; term?: string; session?: string };
type ExamSummary = Exam & { remarkCount: number; draftCount: number; pendingCount: number; approvedCount: number };
type Directory = { exams: ExamSummary[]; summary: { total: number; toWrite: number; pendingReview: number; approved: number } };
type Notes = { classRemarks: string; strengths: string; improvements: string; internalNotes: string } & FinalRemarkNotes;
type Student = Notes & { studentId: number; fullName: string; admissionNo: string; rollNumber: string; section: string; status: string; reviewNote: string; revision: string; remarkId: number | null;
  finalPercentage?: number | null; grade?: string; result?: string; promotionEligible?: boolean | null };
type Detail = { exam?: Exam; scheme?: Exam; roster: Student[]; userRole: string; marksheetRefs?: string[] };
type Draft = { notes: Notes; revision: string };
type Drafts = Record<string, Draft>;

const modes = {
  exam: { endpoint: "for-particular-exam", id: "examId", title: "Teacher Remarks", directory: "Exam directory", source: "exam", plural: "exams", link: "/exam-management/exam-list", linkLabel: "Open Exam List" },
  final: { endpoint: "for-final-result", id: "schemeId", title: "Final Result Remarks", directory: "Final result schemes", source: "scheme", plural: "schemes", link: "/exam-management/exam-grades/for-final-result", linkLabel: "Open Final Result Grades" },
} as const;
type Mode = (typeof modes)[keyof typeof modes];
const emptyDirectory = { exams: [], summary: { total: 0, toWrite: 0, pendingReview: 0, approved: 0 } };
const fields = [["classRemarks", "Class remarks"], ["strengths", "Strengths"], ["improvements", "Areas for improvement"]] as const;
const finalFields = [["overallProgress", "Overall progress"], ["finalComment", "Final comment"]] as const;
const emptyNotes: Notes = { classRemarks: "", strengths: "", improvements: "", internalNotes: "", overallProgress: "", finalComment: "", promotionRecommendation: "Not Applicable", marksheetRef: "" };
const draftKey = (exam: number, student: number) => exam + "/" + student;
const statusLabel = (status: string) => status === "Submitted" ? "In review" : status === "Not Entered" ? "Not started" : status;
const matches = (query: string, values: string[]) => values.some((value) => value.toLowerCase().includes(query.trim().toLowerCase()));

async function request<T>(mode: Mode, suffix = "", options?: RequestInit) {
  const response = await fetch(`/api/exam-management/teacher-remarks/${mode.endpoint}${suffix}`, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The remarks request could not be completed.");
  return data as T;
}

export default function ExamTeacherRemarksView({ finalResult = false }: { finalResult?: boolean }) {
  const campus = useCampusValue();
  const mode = finalResult ? modes.final : modes.exam;
  const [drafts, setDrafts] = useState<Drafts>({});
  useEffect(() => {
    if (!Object.keys(drafts).length) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [drafts]);
  const update = (key: string, draft?: Draft) => setDrafts((existing) => {
    const next = { ...existing };
    if (draft) next[key] = draft;
    else delete next[key];
    return next;
  });
  const discard = (id: number) => setDrafts((existing) => Object.fromEntries(
    Object.entries(existing).filter(([key]) => !key.startsWith(id + "/")),
  ));
  return <Workspace key={mode.id + campus} mode={mode} campus={campus} drafts={drafts} update={update} discard={discard} />;
}

function Workspace({ mode, campus, drafts, update, discard }: {
  mode: Mode; campus: string; drafts: Drafts; update: (key: string, draft?: Draft) => void; discard: (id: number) => void;
}) {
  const final = mode.id === "schemeId";
  const all = final ? "All schemes" : "All exams";
  const [directory, setDirectory] = useState<Directory>(emptyDirectory);
  const [selected, setSelected] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(all);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const fetchRef = useRef<AbortController | null>(null);
  const requested = useRef(false);
  const jump = useRef(false);

  const load = useCallback(async () => {
    fetchRef.current?.abort();
    const controller = new AbortController();
    fetchRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const data = await request<Directory & { schemes?: ExamSummary[] }>(mode, "", { signal: controller.signal });
      if (controller.signal.aborted) return;
      const exams = data.schemes ?? data.exams;
      setDirectory({ exams, summary: data.summary });
      const target = requested.current ? 0 : Number(new URLSearchParams(window.location.search).get(mode.id));
      requested.current = true;
      setSelected((current) => exams.some((exam) => exam.id === (current || target)) ? current || target : 0);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "The directory could not be loaded.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => fetchRef.current?.abort();
  }, [load]);

  const refresh = () => {
    if (Object.keys(drafts).some((key) => key.startsWith(selected + "/"))) {
      if (!window.confirm(`Discard unsaved changes for this ${mode.source} and reload?`)) return;
      discard(selected);
    }
    setReload((value) => value + 1);
    void load();
  };

  const focus = useCallback(() => {
    if (!jump.current) return;
    const editor = document.getElementById("exam-remark-workspace");
    if (!editor) return;
    jump.current = false;
    editor.focus({ preventScroll: true });
    editor.scrollIntoView({ block: "start" });
  }, []);

  const visible = directory.exams.filter((exam) => matches(query, [exam.name, exam.examNo, exam.schemeNo, exam.className, exam.subjectName, exam.term, exam.campus].filter((value): value is string => Boolean(value))) &&
    (filter === all || (filter === "No remarks" && !exam.remarkCount) || (filter === "Has drafts" && exam.draftCount > 0) ||
      (filter === "In review" && exam.pendingCount > 0) || (filter === "Has approvals" && exam.approvedCount > 0)));
  const metrics = [
    [final ? "Schemes" : "Exams", directory.summary.total, BookOpenCheck], [final ? "Schemes without remarks" : "Exams without remarks", directory.summary.toWrite, FilePenLine],
    ["Remarks in review", directory.summary.pendingReview, Inbox], ["Approved remarks", directory.summary.approved, ClipboardCheck],
  ] as const;

  return <section className={`${base.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${styles.hero}${final ? ` ${styles.finalHero}` : ""}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><BookOpenCheck size={17} /> Exam management</p>
        <h1>{mode.title}</h1>
        <p>{final ? "Review each student’s final results, write feedback for families, and send promotion recommendations for approval." : "Write feedback for individual exams, keep private notes in a separate field, and send remarks for approval."}</p>
        <div className={base.heroActions}><button className={base.heroPrimary} type="button" onClick={refresh} disabled={loading || busy}>
          <RefreshCw size={15} className={loading ? base.spin : undefined} /> Refresh
        </button></div>
      </div>
      <div className={styles.illustration} aria-hidden="true"><div className={styles.paper}><MessageSquareText size={30} /><i /><i /></div><div className={styles.stamp}><Check size={31} strokeWidth={3} /></div></div>
    </header>

    {error && <p className={base.error} role="alert">{error}</p>}
    <div className={styles.metrics} aria-label="Remarks workload">{metrics.map(([label, total, Icon]) =>
      <div key={label}><span><Icon size={18} /></span><div><small>{label}</small><strong>{total}</strong></div></div>,
    )}</div>

    <section className={base.panel} aria-labelledby="remarks-directory">
      <div className={base.panelHead}>
        <div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div><h2 id="remarks-directory">{mode.directory}</h2><p>{final ? "Choose a scheme to see its calculated results and feedback roster." : "Choose an exam to open its feedback roster."}</p></div></div>
        <span className={base.campus}>{campus || "All campuses"}</span>
      </div>
      <div className={styles.filters}>
        <label className={base.search}><Search size={15} /><input type="search" aria-label={`Search ${mode.plural}`} placeholder={final ? "Scheme, class, or term" : "Exam, class, or subject"} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <select aria-label={`Filter ${mode.plural} by remarks`} value={filter} onChange={(event) => setFilter(event.target.value)}>
          {[all, "No remarks", "Has drafts", "In review", "Has approvals"].map((label) => <option key={label}>{label}</option>)}
        </select>
      </div>
      {visible.length > 0 ? <ul className={styles.examList}>{visible.map((exam) =>
        <li key={exam.id}><button type="button" aria-label={`Open ${exam.name}`} aria-pressed={selected === exam.id} disabled={busy} onClick={() => { jump.current = true; setSelected(exam.id); if (selected === exam.id) focus(); }}>
          <span><strong>{exam.name}</strong><small>{[exam.examNo || exam.schemeNo, exam.assessmentDate || exam.session].filter(Boolean).join(" · ")}</small></span>
          <span><strong>{[exam.className, exam.subjectName || exam.term].filter(Boolean).join(" · ")}</strong><small>{[exam.campus, exam.status].filter(Boolean).join(" · ")}</small></span>
          <span className={styles.examEnd}><span>{exam.approvedCount} of {exam.remarkCount} approved{exam.pendingCount ? ` · ${exam.pendingCount} in review` : ""}</span><ArrowRight size={16} /></span>
        </button></li>,
      )}</ul> : <div className={base.empty}>{loading ? <p>Loading {mode.plural}…</p> : directory.exams.length ? <p>No {mode.plural} match these filters.</p> : <>
        <p>No {mode.plural} are available in this campus.</p><Link href={mode.link}>{mode.linkLabel} <ArrowRight size={14} /></Link>
      </>}</div>}
    </section>

    {!!selected && <Editor key={`${selected}:${reload}`} mode={mode} id={selected} drafts={drafts} update={update} setWorkspaceBusy={setBusy} reloadDirectory={load} focus={focus} />}
  </section>;
}

function Editor({ mode, id, drafts, update, setWorkspaceBusy, reloadDirectory, focus }: {
  mode: Mode; id: number; drafts: Drafts; update: (key: string, draft?: Draft) => void;
  setWorkspaceBusy: (busy: boolean) => void; reloadDirectory: () => Promise<void>; focus: () => void;
}) {
  const final = mode.id === "schemeId";
  const feedbackFields = final ? finalFields : fields;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [studentId, setStudentId] = useState(0);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("All students");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [returning, setReturning] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const data = await request<Detail>(mode, `?${mode.id}=${id}`, { signal });
      if (signal?.aborted) return;
      setDetail({ ...data, roster: data.roster.map((student) => ({ ...emptyNotes, ...student })) });
      setStudentId((student) => data.roster.some((row) => row.studentId === student) ? student : data.roster[0]?.studentId || 0);
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : "The roster could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [id, mode]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useEffect(() => { if (detail && !loading) focus(); }, [detail, loading, focus]);

  const roster = detail?.roster ?? [];
  const source = detail?.scheme ?? detail?.exam;
  const student = roster.find((row) => row.studentId === studentId);
  const key = draftKey(id, studentId);
  const draft = drafts[key];
  const notes = draft?.notes ?? student;
  const editable = !!student && ["Not Entered", "Draft"].includes(student.status);
  const disabled = loading || saving;
  const hasPublic = !!notes && (feedbackFields.some(([field]) => notes[field].trim()) || (final && notes.promotionRecommendation !== "Not Applicable"));
  const hasContents = hasPublic || Boolean(notes?.internalNotes.trim() || (final && notes?.marksheetRef.trim()));
  const pending = roster.filter((row) => row.status === "Submitted");
  const visible = roster.filter((row) => (status === "All students" || statusLabel(row.status) === status) &&
    matches(query, [row.fullName, row.admissionNo, row.section, row.rollNumber]));

  const change = (field: keyof Notes, value: string) => {
    if (!student || !notes || !editable) return;
    const next = { ...notes, [field]: value };
    update(key, (Object.keys(emptyNotes) as (keyof Notes)[]).every((name) => next[name] === student[name]) ? undefined : { notes: next, revision: draft?.revision ?? student.revision });
    setNotice("");
    setError("");
  };

  const mutate = async (kind: string, payload: Record<string, unknown>, savedKey?: string) => {
    setSaving(true);
    setWorkspaceBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await request<{ message: string }>(mode, "", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [mode.id]: id, kind, ...payload }),
      });
      if (savedKey) update(savedKey);
      setReturning(false);
      setNotice(result.message);
      await Promise.all([load(), reloadDirectory()]);
    } catch (error) {
      setError(error instanceof Error ? error.message : "The remarks action failed.");
    } finally {
      setSaving(false);
      setWorkspaceBusy(false);
    }
  };

  const save = (submit: boolean) => {
    if (!student || !notes || !editable || disabled || (submit ? !hasPublic : !hasContents)) return;
    const values = Object.fromEntries((Object.keys(emptyNotes) as (keyof Notes)[]).map((field) => [field, notes[field]]));
    if (submit && !window.confirm(`Submit ${student.fullName}’s remark for review?`)) return;
    void mutate(submit ? "submit-remark" : "save-remark", { ...values, studentId, revision: draft?.revision ?? student.revision }, key);
  };

  return <section className={base.panel} id="exam-remark-workspace" tabIndex={-1} aria-labelledby="exam-remark-title">
    <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><FilePenLine size={19} /></span><div>
      <h2 id="exam-remark-title">{source?.name || "Student feedback"}</h2>
      {source && <p>{[source.examNo || source.schemeNo, source.className, source.subjectName || source.term, source.session].filter(Boolean).join(" · ")}</p>}
    </div></div>{source && <span className={base.badge} data-status={source.status}>{source.status}</span>}</div>
    {error && <p className={`${base.error} ${styles.feedback}`} role="alert">{error}</p>}
    {notice && <p className={`${base.notice} ${styles.feedback}`} role="status">{notice}</p>}
    {loading && !detail && <p className={base.empty}>Loading feedback roster…</p>}
    {detail && !roster.length && <p className={base.empty}>{final ? "No students match this scheme’s class, session, and campus." : "No students are enrolled in this exam’s class and sections."}</p>}
    {!!roster.length && <div className={styles.editorGrid}>
      <section className={styles.roster} aria-labelledby="remarks-roster">
        <div className={styles.rosterHead}><h3 id="remarks-roster">Students</h3><span>{roster.length}</span></div>
        <div className={styles.filters}>
          <label className={base.search}><Search size={15} /><input type="search" aria-label="Search students" placeholder="Name or admission no." value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <select aria-label="Filter students by remark status" value={status} onChange={(event) => setStatus(event.target.value)}>
            {["All students", "Not started", "Draft", "In review", "Approved"].map((label) => <option key={label}>{label}</option>)}
          </select>
        </div>
        {visible.length ? <ul className={styles.students}>{visible.map((row) => (
          <li key={row.studentId}><button type="button" aria-label={`Open feedback for ${row.fullName}`} aria-pressed={studentId === row.studentId} disabled={disabled}
            onClick={() => { setStudentId(row.studentId); setNotice(""); setError(""); }}>
            <span><strong>{row.fullName}</strong><small>{[row.admissionNo, row.section].filter(Boolean).join(" · ")}</small></span>
            <span className={base.badge} data-status={row.status}>{drafts[draftKey(id, row.studentId)] ? "Unsaved" : statusLabel(row.status)}</span>
          </button></li>
        ))}</ul> : <p className={base.empty}>No students match these filters.</p>}
      </section>

      {student && notes && <section className={styles.formCard} aria-labelledby="remark-student-name">
        <header><div><h3 id="remark-student-name">{student.fullName}</h3><p>{[student.admissionNo, student.section && `Section ${student.section}`, student.rollNumber && `Roll ${student.rollNumber}`].filter(Boolean).join(" · ")}</p></div>
          <span className={base.badge} data-status={student.status}>{statusLabel(student.status)}</span></header>
        {student.reviewNote && student.status === "Draft" && <p className={styles.returnNote}><strong>Returned for corrections</strong> {student.reviewNote}</p>}
        {student.status === "Submitted" && <p className={styles.returnNote}>This remark is read-only during review.</p>}
        {final && <dl className={styles.resultContext} aria-label="Calculated result">
          <div><dt>Final score</dt><dd>{student.finalPercentage == null ? "—" : `${student.finalPercentage}%`}</dd></div>
          <div><dt>Grade</dt><dd>{student.grade || "—"}</dd></div>
          <div><dt>Result</dt><dd>{student.result || "—"}</dd></div>
          <div><dt>Scheme eligibility</dt><dd>{student.promotionEligible == null ? "—" : student.promotionEligible ? "Eligible" : "Ineligible"}</dd></div>
        </dl>}
        <fieldset disabled={disabled || !editable} className={styles.noteFields}>
          <legend><MessageSquareText size={17} /> Family-visible feedback</legend>
          <p>{final ? "Appears on the final marksheet after the remark is approved and the scheme is published." : "Appears with the exam result after both the remark is approved and the exam is published."}</p>
          {feedbackFields.map(([field, label]) => <div key={field} className={base.description}>
            <label htmlFor={`exam-remark-${field}`}>{label}</label>
            <textarea id={`exam-remark-${field}`} maxLength={final ? 2000 : 1000} rows={field === "classRemarks" ? 3 : 2} value={notes[field]} onChange={(event) => change(field, event.target.value)} />
          </div>)}
          {final && <div className={base.description}>
            <label htmlFor="final-remark-recommendation">Promotion recommendation</label>
            <select id="final-remark-recommendation" value={notes.promotionRecommendation} onChange={(event) => change("promotionRecommendation", event.target.value)}>
              {promotionRecommendations.map((choice) => <option key={choice}>{choice}</option>)}
            </select>
            <p>Enrollment changes are handled in Student Promotion.</p>
          </div>}
        </fieldset>
        {final && <div className={styles.sheet}>
          <div className={base.description}><label htmlFor="final-remark-sheet">Marksheet reference</label>
            <input id="final-remark-sheet" list="official-final-tabulations" maxLength={255} disabled={disabled || !editable} value={notes.marksheetRef} onChange={(event) => change("marksheetRef", event.target.value)} />
            <datalist id="official-final-tabulations">{detail?.marksheetRefs?.map((ref) => <option key={ref} value={ref} />)}</datalist>
          </div>
          {source?.status !== "Draft" && <Link className={base.secondary} href={`/exam-management/tabulation-sheet/for-final-result?schemeId=${id}`}>Final tabulation <ArrowRight size={14} /></Link>}
        </div>}
        <fieldset disabled={disabled || !editable} className={`${styles.noteFields} ${styles.private}`}>
          <legend><LockKeyhole size={15} /> Staff only</legend>
          <div className={base.description}><label htmlFor="exam-remark-private">Private notes</label>
            <textarea id="exam-remark-private" maxLength={final ? 2000 : 1000} rows={2} value={notes.internalNotes} onChange={(event) => change("internalNotes", event.target.value)} />
          </div>
        </fieldset>
        {editable && <div className={styles.formActions}><span aria-live="polite">{draft ? "Unsaved changes" : ""}</span>
          <div className={base.actions}>
            <button type="button" className={base.secondary} onClick={() => save(false)} disabled={disabled || !hasContents || !draft}><Save size={14} /> Save draft</button>
            <button type="button" className={styles.primary} onClick={() => save(true)} disabled={disabled || !hasPublic}><Send size={14} /> Submit for review</button>
          </div>
        </div>}
      </section>}
    </div>}

    {detail?.userRole === "admin" && !!pending.length && <div className={styles.review}>
      <div><h3>Review queue</h3><p>{pending.length} submitted remark(s) for this {mode.source}.</p></div>
      <div className={base.actions}>
        <button className={base.secondary} type="button" disabled={disabled} onClick={() => { setError(""); setReturning(true); }}>Return all submitted</button>
        <button className={styles.primary} type="button" disabled={disabled} onClick={() => {
          if (window.confirm(`Approve the ${pending.length} submitted remark(s) for this ${mode.source}?`)) {
            void mutate("approve-remarks", { remarkIds: pending.map((student) => student.remarkId) });
          }
        }}><ClipboardCheck size={15} /> Approve all submitted</button>
      </div>
    </div>}
    {returning && <ReturnDialog busy={saving} error={error} close={() => { setReturning(false); setError(""); }}
      submit={(note) => void mutate("return-remarks", { note, remarkIds: pending.map((student) => student.remarkId) })} />}
  </section>;
}

function ReturnDialog({ busy, error, close, submit }: { busy: boolean; error: string; close: () => void; submit: (note: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className={base.dialog} aria-labelledby="return-exam-remarks" onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
    <div className={base.dialogHead}><h2 id="return-exam-remarks">Return remarks for corrections</h2>
      <button className={base.iconButton} type="button" onClick={close} disabled={busy} aria-label="Close dialog"><X size={17} /></button></div>
    <form className={base.dialogBody} onSubmit={(event) => { event.preventDefault(); if (note.trim().length >= 5 && !busy) submit(note.trim()); }}>
      {error && <p className={base.error} role="alert">{error}</p>}
      <div className={base.description}><label htmlFor="exam-remark-review-note">Review note</label>
        <textarea id="exam-remark-review-note" required minLength={5} maxLength={255} rows={3} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
      </div>
      <div className={base.dialogActions}><button type="button" className={base.secondary} onClick={close} disabled={busy}>Cancel</button>
        <button type="submit" className={styles.primary} disabled={busy || note.trim().length < 5}>Return remarks</button></div>
    </form>
  </dialog>;
}
