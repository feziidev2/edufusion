"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpenCheck, Check, ClipboardList, FileUp, LockKeyhole, RefreshCw, Save, Search, Send, ShieldCheck, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { parseMarksCsv, specialMarkStatuses, validMark, type MarkDraft } from "@/lib/test-marks-entry";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-marks-entry-view.module.css";

type Exam = { id: number; examNo: string; name: string; className: string; subjectName: string; campus: string; maxMarks: number; passMarks: number; status: string; assessmentDate: string; submissionStatus: string };
type Student = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; obtained: number | null; entryStatus: string };
type Directory = { exams: Exam[]; summary: { toEnter: number; pendingReview: number; approved: number; locked: number } };
type Detail = {
  exam: Exam & { academicYearName: string; term: string }; roster: Student[];
  submission: { status: string; version: number; submittedBy: string; submittedAt: string; reviewNote: string } | null;
  editable: boolean; locked: boolean; userRole: string;
};
type Change = { draft: MarkDraft; previous: { obtained: number | null; status: string | null } };
type Changes = Record<number, Change>;
type ChangeCache = Map<number, Changes>;
type NoteAction = "return-marks" | "recheck";

const api = "/api/exam-management/marks-entry";
const emptyDirectory = { exams: [], summary: { toEnter: 0, pendingReview: 0, approved: 0, locked: 0 } };
const emptyChanges: Changes = {};
const listFilters = ["All exams", "Marks Open", "Under Review", "Approved", "Published", "Locked", "Scheduled", "Draft"];

async function request<T>(query = "", options?: RequestInit): Promise<T> {
  const response = await fetch(api + query, { cache: "no-store", ...options });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The marks request could not be completed.");
  return payload as T;
}

function matchesSearch(query: string, candidate: string[]) {
  return candidate.some((value) => value.toLowerCase().includes(query.trim().toLowerCase()));
}

export default function ExamMarksEntryView() {
  const campus = useCampusValue();
  const [cache, setCache] = useState<ChangeCache>(() => new Map());
  const cacheChanges = (id: number, changes: Changes) => setCache((previous) => {
    const next = new Map(previous);
    if (Object.keys(changes).length) next.set(id, changes);
    else next.delete(id);
    return next;
  });
  return <Workspace key={campus} campus={campus} cache={cache} cacheChanges={cacheChanges} />;
}

function Workspace({ campus, cache, cacheChanges }: { campus: string; cache: ChangeCache; cacheChanges: (id: number, changes: Changes) => void }) {
  const [directory, setDirectory] = useState<Directory>(emptyDirectory);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All exams");
  const [refreshCount, setRefreshCount] = useState(0);
  const activeLoad = useRef<AbortController | null>(null);
  const requested = useRef(false);
  const jump = useRef(false);

  const load = useCallback(async () => {
    activeLoad.current?.abort();
    const controller = new AbortController();
    activeLoad.current = controller;
    setLoading(true);
    setError("");
    try {
      const data = await request<Directory>("", { signal: controller.signal });
      if (controller.signal.aborted) return;
      setDirectory(data);
      const target = requested.current ? 0 : Number(new URLSearchParams(window.location.search).get("examId"));
      requested.current = true;
      setSelected((current) => data.exams.some((exam) => exam.id === (current || target)) ? current || target : 0);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Exams could not be loaded.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => activeLoad.current?.abort();
  }, [load]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (![...cache.values()].some((changes) => Object.keys(changes).length)) return;
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [cache]);

  const refresh = () => {
    if (cache.has(selected)) {
      if (!window.confirm("Discard the unsaved marks for this exam and reload?")) return;
      cacheChanges(selected, emptyChanges);
    }
    setRefreshCount((value) => value + 1);
    void load();
  };

  const examine = (id: number) => {
    jump.current = true;
    setSelected(id);
    if (selected === id) focusLedger();
  };

  const focusLedger = () => {
    const section = document.getElementById("marks-ledger");
    if (!section || !jump.current) return;
    jump.current = false;
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
  };

  const visible = directory.exams.filter((exam) => (filter === "All exams" || exam.status === filter) &&
    matchesSearch(query, [exam.name, exam.examNo, exam.className, exam.subjectName, exam.campus]));
  const stats = [
    ["Marks open", directory.summary.toEnter, ClipboardList], ["In review", directory.summary.pendingReview, Send],
    ["Approved", directory.summary.approved, ShieldCheck], ["Locked", directory.summary.locked, LockKeyhole],
  ] as const;

  return (
    <section className={`${base.workspace} ${styles.workspace}`}>
      <header className={`${base.hero} ${styles.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><BookOpenCheck size={17} /> Exam management</p>
          <h1>Marks Entry</h1>
          <p>Record exam marks, check roster progress, and submit results for approval.</p>
          <div className={base.heroActions}><button type="button" className={base.heroPrimary} disabled={loading || busy} onClick={refresh}><RefreshCw size={15} className={loading ? base.spin : undefined} /> Refresh</button></div>
        </div>
        <div className={styles.illustration} aria-hidden="true"><div className={styles.illustrationSheet}><ClipboardList size={37} /><i /><i /></div><div className={styles.illustrationStamp}><Check size={33} strokeWidth={3} /></div></div>
      </header>
      {error && <p className={base.error} role="alert">{error}</p>}
      <div className={styles.stats} aria-label="Exam workload">{stats.map(([label, total, Icon]) =>
        <div key={label}><span className={styles.markIcon}><Icon size={17} /></span><div><small>{label}</small><strong>{total}</strong></div></div>,
      )}</div>
      <section className={base.panel} aria-labelledby="marks-exam-directory">
        <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
          <h2 id="marks-exam-directory">Exam directory</h2><p>Open an exam to view its roster and marks.</p>
        </div></div><span className={base.campus}>{campus || "All campuses"}</span></div>
        <div className={styles.filters}>
          <label className={base.search}><Search size={15} /><input type="search" aria-label="Search exams" placeholder="Exam, class, or subject" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <select aria-label="Exam status" value={filter} onChange={(event) => setFilter(event.target.value)}>
            {listFilters.map((label) => <option key={label}>{label}</option>)}
          </select>
        </div>
        {visible.length ? <ul className={styles.exams}>{visible.map((exam) => (
          <li key={exam.id}>
            <button type="button" aria-pressed={selected === exam.id} className={styles.exam} disabled={busy} onClick={() => examine(exam.id)}>
              <span><strong>{exam.name}</strong><small>{[exam.examNo, exam.assessmentDate].filter(Boolean).join(" · ")}</small></span>
              <span><strong>{[exam.className, exam.subjectName].filter(Boolean).join(" · ")}</strong><small>{[exam.campus, `Max ${exam.maxMarks}`, exam.submissionStatus === "Returned" ? "Returned for corrections" : ""].filter(Boolean).join(" · ")}</small></span>
              <span className={styles.examEnd}><span className={base.badge} data-status={exam.status}>{exam.status}</span>{cache.has(exam.id) && <span className={styles.unsaved}>Unsaved</span>}<ArrowRight size={16} /></span>
            </button>
          </li>
        ))}</ul> : <div className={base.empty}>{loading ? <p>Loading exams…</p> : directory.exams.length ? <p>No exams match these filters.</p> : <>
          <p>No exams are available in this campus.</p><Link href="/exam-management/exam-list">Open Exam List <ArrowRight size={14} /></Link>
        </>}</div>}
      </section>
      {!!selected && <Ledger key={`${selected}:${refreshCount}`} id={selected} changes={cache.get(selected) ?? emptyChanges}
        cacheChanges={cacheChanges} setWorkspaceBusy={setBusy} reloadDirectory={load} focusLedger={focusLedger} />}
    </section>
  );
}

function Ledger({ id, changes, cacheChanges, setWorkspaceBusy, reloadDirectory, focusLedger }: {
  id: number; changes: Changes; cacheChanges: (id: number, changes: Changes) => void; setWorkspaceBusy: (busy: boolean) => void;
  reloadDirectory: () => Promise<void>; focusLedger: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [csv, setCsv] = useState("");
  const [importIssues, setImportIssues] = useState<string[]>([]);
  const [importNotice, setImportNotice] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<NoteAction | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const next = await request<Detail>("?examId=" + id, { signal });
      if (!signal?.aborted) setDetail(next);
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : "The roster could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => { if (detail && !loading) focusLedger(); }, [detail, focusLedger, loading]);

  const roster = detail?.roster ?? [];
  const exam = detail?.exam;
  const pending = Object.keys(changes).length;
  const editable = !!detail?.editable && !loading && !saving;
  const draftOf = (row: Student): MarkDraft => changes[row.studentId]?.draft ?? { marks: row.obtained === null ? "" : String(row.obtained), status: row.entryStatus };
  const markValid = (draft: MarkDraft) => !draft.marks || !!exam && validMark(draft.marks, exam.maxMarks);
  const recorded = (draft: MarkDraft) => Boolean(draft.status || draft.marks);
  const completed = roster.filter((row) => recorded(draftOf(row)) && markValid(draftOf(row))).length;
  const hasErrors = roster.some((row) => !markValid(draftOf(row)));
  const filtered = roster.filter((row) => matchesSearch(query, [row.fullName, row.admissionNo, row.rollNumber, row.section]) && (!onlyMissing || !recorded(draftOf(row))));

  const update = (next: Changes) => {
    cacheChanges(id, next);
    setError("");
    setNotice("");
  };

  const addChange = (next: Changes, row: Student, draft: MarkDraft) => {
    const previous = next[row.studentId]?.previous ?? { obtained: row.obtained, status: row.entryStatus || null };
    if ((draft.marks || "") === (previous.obtained === null ? "" : String(previous.obtained)) && (draft.status || null) === previous.status) delete next[row.studentId];
    else next[row.studentId] = { draft, previous };
  };

  const change = (row: Student, draft: MarkDraft) => {
    const next = { ...changes };
    addChange(next, row, draft);
    update(next);
  };

  const applyImport = () => {
    if (!exam || !editable) return;
    const parsed = parseMarksCsv(csv, new Map(roster.map((row) => [row.admissionNo.toUpperCase(), row.studentId])), exam.maxMarks);
    setImportIssues(parsed.errors);
    if (parsed.errors.length) { setImportNotice("Fix these CSV rows before applying the import."); return; }
    const imported = Object.keys(parsed.drafts).length;
    if (!imported) { setImportNotice("Choose a CSV or paste at least one student row."); return; }
    const next = { ...changes };
    for (const row of roster) if (parsed.drafts[row.studentId]) addChange(next, row, parsed.drafts[row.studentId]);
    update(next);
    setImportNotice(`Applied ${imported} CSV row(s) to the roster. Save draft to keep the changes.`);
  };

  const mutate = async (kind: string, fields: Record<string, unknown> = {}) => {
    setSaving(true);
    setWorkspaceBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ message: string }>("", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ examId: id, kind, ...fields }),
      });
      if (kind === "save-marks") update({});
      setAction(null);
      setNotice(result.message);
      await Promise.all([load(), reloadDirectory()]);
    } catch (error) {
      setError(error instanceof Error ? error.message : "The marks action failed.");
    } finally {
      setSaving(false);
      setWorkspaceBusy(false);
    }
  };

  const save = () => {
    if (!editable || hasErrors || !pending) return;
    const rows = Object.entries(changes).map(([studentId, { draft, previous }]) => ({
      studentId: Number(studentId), obtained: draft.marks ? Number(draft.marks) : null, markStatus: draft.status || null, previous,
    }));
    void mutate("save-marks", { rows });
  };

  return (
    <section id="marks-ledger" tabIndex={-1} className={base.panel} aria-labelledby="marks-ledger-heading" aria-busy={loading}>
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><ClipboardList size={19} /></span><div>
        <h2 id="marks-ledger-heading">{exam?.name || "Student roster"}</h2>
        {exam && <p>{[exam.examNo, exam.className, exam.subjectName, exam.term, exam.academicYearName].filter(Boolean).join(" · ")}</p>}
      </div></div>{detail && <span className={base.badge} data-status={detail.locked ? "Approved" : detail.editable ? "" : "Pending"}>
        {detail.locked ? "Marks locked" : detail.exam.status}{detail.submission ? ` · v${detail.submission.version}` : ""}
      </span>}</div>
      {error && <p className={`${base.error} ${styles.feedback}`} role="alert">{error}</p>}
      {notice && <p className={`${base.notice} ${styles.feedback}`} role="status">{notice}</p>}
      {loading && !detail && <p className={base.empty}>Loading roster…</p>}
      {detail && exam && <>
        <div className={styles.progress}>
          <div><strong>{completed} / {roster.length} recorded</strong><span>Maximum {exam.maxMarks} · Pass mark {exam.passMarks}</span></div>
          <progress aria-label="Roster completion" max={Math.max(1, roster.length)} value={completed} />
        </div>
        {detail.submission?.reviewNote && <p className={styles.reviewNote}>{detail.submission.reviewNote}</p>}
        {detail.exam.status === "Under Review" && <p className={styles.reviewNote}>Marks are read-only during review.{detail.submission?.submittedBy ? " Submitted by " + detail.submission.submittedBy + "." : ""}</p>}
        {["Draft", "Scheduled"].includes(detail.exam.status) && <p className={styles.reviewNote}>Open marks entry from <Link href="/exam-management/exam-list">Exam List</Link> to edit this roster.</p>}
        <div className={styles.filters}>
          <label className={base.search}><Search size={15} /><input type="search" aria-label="Search roster" value={query} placeholder="Student, admission number, or section" onChange={(event) => setQuery(event.target.value)} /></label>
          <label className={styles.check}><input type="checkbox" checked={onlyMissing} onChange={(event) => setOnlyMissing(event.target.checked)} /> Missing only</label>
        </div>
        {detail.editable && !!roster.length && <details className={styles.import}><summary><FileUp size={15} /> Import CSV</summary>
          <fieldset disabled={!editable}>
            <p>Put the admission number in the first column and the mark or status in the second.</p>
            <label>Choose CSV file<input type="file" accept=".csv,text/csv" onChange={async (event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!file) return;
              setImportIssues([]);
              if (file.size > 1_048_576) { setImportNotice("Choose a CSV file up to 1 MB."); return; }
              try { setCsv(await file.text()); setImportNotice(""); }
              catch { setImportNotice("This CSV could not be read."); }
            }} /></label>
            <label>CSV rows<textarea rows={3} maxLength={1_048_576} placeholder={"Admission No,Marks\nA-001,42"} value={csv} onChange={(event) => { setCsv(event.target.value); setImportIssues([]); setImportNotice(""); }} /></label>
            <button className={base.secondary} onClick={applyImport} type="button">Apply CSV</button>
          </fieldset>
          {importNotice && <p role={importIssues.length ? "alert" : "status"}>{importNotice}</p>}
          {!!importIssues.length && <ul>{importIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
        </details>}
        {filtered.length ? <div className={styles.tableWrap}><table className={styles.roster} aria-label="Student marks">
          <thead><tr><th>Student</th><th>Section / roll</th><th>Marks</th><th>Status</th><th>Outcome</th></tr></thead>
          <tbody>{filtered.map((row) => {
            const draft = draftOf(row);
            const valid = markValid(draft);
            const result = draft.status || (!draft.marks ? "Not entered" : !valid ? "Check marks" : Number(draft.marks) >= exam.passMarks ? "Pass" : "Below pass");
            return <tr key={row.studentId}>
              <th scope="row"><strong>{row.fullName}</strong><small>{row.admissionNo}</small></th>
              <td data-label="Section / roll">{[row.section, row.rollNumber].filter(Boolean).join(" · ") || "—"}</td>
              <td data-label="Marks"><input type="number" inputMode="decimal" min="0" max={exam.maxMarks} step=".01" disabled={!editable || !!draft.status} aria-invalid={!valid}
                aria-label={`Marks for ${row.fullName}`} value={draft.marks} onChange={(event) => change(row, { marks: event.target.value, status: "" })} /></td>
              <td data-label="Status"><select disabled={!editable} aria-label={`Status for ${row.fullName}`} value={draft.status}
                onChange={(event) => change(row, { status: event.target.value, marks: event.target.value ? "" : draft.marks })}>
                <option value="">Score entry</option>{specialMarkStatuses.map((status) => <option key={status}>{status}</option>)}</select></td>
              <td data-label="Outcome"><span className={base.badge} data-status={result === "Pass" ? "Approved" : !valid || result === "Below pass" ? "Pending" : ""}>{result}</span></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className={base.empty}>{roster.length ? "No students match these filters." : "No students are enrolled in this exam’s class and sections."}</p>}
        {hasErrors && <p role="alert" className={`${base.error} ${styles.feedback}`}>Use marks from 0 to {exam.maxMarks} with up to two decimal places.</p>}
        <div className={styles.footer}>
          <span aria-live="polite">{pending ? `${pending} unsaved row(s)` : detail.editable ? "Blank marks remain unentered." : ""}</span>
          <div className={base.actions}>
            {detail.editable && !!roster.length && <>
              <button type="button" className={base.secondary} disabled={!editable || !pending || hasErrors} onClick={save}><Save size={15} /> Save draft</button>
              <button type="button" className={styles.primary} disabled={!editable || !!pending || !completed} onClick={() => {
                if (window.confirm("Submit these marks and make the roster read-only during review?")) void mutate("submit-for-review");
              }}><Send size={15} /> Submit for review</button>
            </>}
            {detail.userRole === "admin" && detail.submission?.status === "Submitted" && exam.status === "Under Review" && <>
              <button type="button" className={base.secondary} disabled={saving || loading} onClick={() => { setError(""); setAction("return-marks"); }}>Return for corrections</button>
              <button type="button" className={styles.primary} disabled={saving || loading} onClick={() => {
                if (window.confirm("Approve and lock the submitted marks?")) void mutate("approve-marks");
              }}><ShieldCheck size={15} /> Approve and lock</button>
            </>}
            {detail.userRole === "admin" && detail.locked && detail.submission?.status === "Approved" && <button type="button" className={base.secondary}
              disabled={saving || loading} onClick={() => { setError(""); setAction("recheck"); }}><LockKeyhole size={15} /> Open recheck</button>}
          </div>
        </div>
      </>}
      {action && <ReviewDialog action={action} saving={saving} error={error} close={() => { setAction(null); setError(""); }}
        submit={(note) => void mutate(action, action === "recheck" ? { reason: note } : { note })} />}
    </section>
  );
}

function ReviewDialog({ action, saving, error, close, submit }: {
  action: NoteAction; saving: boolean; error: string; close: () => void; submit: (note: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState("");
  const recheck = action === "recheck";
  const minimum = recheck ? 10 : 5;
  const title = recheck ? "Open a recheck" : "Return for corrections";

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className={base.dialog} aria-labelledby="exam-review-dialog" onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}>
    <div className={base.dialogHead}><h2 id="exam-review-dialog">{title}</h2><button className={base.iconButton} type="button" aria-label="Close dialog" onClick={close} disabled={saving}><X size={17} /></button></div>
    <form className={base.dialogBody} onSubmit={(event) => { event.preventDefault(); if (note.trim().length >= minimum && !saving) submit(note.trim()); }}>
      {error && <p role="alert" className={base.error}>{error}</p>}
      <div className={base.field}><label htmlFor="exam-review-note">{recheck ? "Recheck reason" : "Review note"}</label>
        <textarea id="exam-review-note" rows={3} required minLength={minimum} maxLength={recheck ? 230 : 255} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} /></div>
      <p>{recheck ? "A recheck opens a new version and records the justification." : "The teacher can edit the roster after the marks are returned."}</p>
      <div className={base.dialogActions}><button className={base.secondary} type="button" disabled={saving} onClick={close}>Cancel</button>
        <button className={styles.primary} type="submit" disabled={saving || note.trim().length < minimum}>{recheck ? "Start recheck" : "Return marks"}</button></div>
    </form>
  </dialog>;
}
