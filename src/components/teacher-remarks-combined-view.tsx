"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, Eye, FileSignature, Layers3, MessageSquareText, Pencil, RefreshCw, Save, Search, Send, Undo2 } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./teacher-remarks-combined-view.module.css";

/**
 * Test Management > Teacher Remarks (For Combined Result).
 * Scheme/student select > consolidated performance inspect (read-only:
 * weighted %, grade, per-test rows) > final remark enter > approve >
 * combined marksheet se link (schemeNo + version). Individual per-test
 * remarks in `test_remarks` are never overwritten — they live in a
 * separate table and only surface here as a count.
 */

const fields = [
  ["classRemarks", "Final remarks (consolidated)", "Overall term performance across the included tests..."],
  ["strengths", "Strengths", "What the student did well..."],
  ["improvements", "Improvement notes", "A concrete next step for the next term..."],
] as const;
const empty = { classRemarks: "", strengths: "", improvements: "" };
type Notes = typeof empty;
type Remark = Notes & { id: number; status: string; enteredBy: string; reviewedBy: string; reviewedAt: string };
type ConsolTest = { testId: number; testName: string; subjectName: string; weight: number; maxMarks: number; obtained: number | null; entryStatus: string | null; pct: number | null };
type Consol = { tests: ConsolTest[]; enteredCount: number; combinedPercentage: number | null; combinedGrade: string; rule: string };
type Student = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; consolidated: Consol; individualRemarkCount: number; mine: Remark | null; peers: Remark[] };
type Scheme = { id: number; schemeNo: string; name: string; className: string; term: string; campus: string; status: string; version: number; remarkCount: number; pendingCount: number; parentVisible: boolean };
type Listing = { schemes: Scheme[]; summary: { toWrite: number; pendingReview: number; parentVisible: number; total: number }; userRole: string };
type Detail = { scheme: Scheme; remarkable: boolean; parentVisible: boolean; students: Student[];
  submitted: (Remark & { studentId: number; studentName: string; admissionNo: string })[];
  events: { event: string; actor: string; note: string; createdAt: string }[] };
type Feedback = { area: "queue" | "editor" | "review"; message: string; error?: boolean };
type Review = { kind: "approve-remarks" | "return-remark"; ids: number[] };
const endpoint = "/api/test-management/teacher-remarks/for-combined-result";

function notesFrom(remark: Remark | null | undefined): Notes {
  return remark ? { classRemarks: remark.classRemarks, strengths: remark.strengths, improvements: remark.improvements } : empty;
}

async function request<T>(query = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  } : { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The remarks request could not be completed.");
  return payload;
}

function RemarkContent({ remark }: { remark: Remark }) {
  return <dl className={styles.notes}>{fields.filter(([key]) => remark[key]).map(([key, label]) =>
    <div key={key}><dt>{label}</dt><dd>{remark[key]}</dd></div>,
  )}</dl>;
}

export default function TeacherRemarksCombinedView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Listing | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [schemeId, setSchemeId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState("");
  const [form, setForm] = useState<Notes>(empty);
  const [search, setSearch] = useState("");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [studentQuery, setStudentQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [detailBusy, setDetailBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [reason, setReason] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const writing = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await request<Listing>(undefined, undefined, signal);
      if (!signal?.aborted) setData(result);
    } catch (err) {
      if (!signal?.aborted) setFeedback({ area: "queue", message: (err as Error).message, error: true });
    } finally { if (!signal?.aborted) setLoading(false); }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the scheme queue.
    void load(controller.signal);
    return () => { controller.abort(); activeRequest.current?.abort(); };
  }, [load]);

  /* Re-syncs from the server so the form always reflects the stored row —
     never a stale `detail` captured before the mutation. */
  async function open(id: number, student = "", syncForm = true): Promise<boolean> {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setSchemeId(id);
    if (!student) { setStudentId(""); setForm(empty); setStudentQuery(""); }
    setDetailBusy(true);
    try {
      const result = await request<Detail>("?schemeId=" + id, undefined, controller.signal);
      if (!controller.signal.aborted) {
        setDetail(result);
        if (syncForm) setForm(notesFrom(result.students.find((row) => String(row.studentId) === student)?.mine));
        return true;
      }
    } catch (err) {
      if (!controller.signal.aborted) setFeedback({ area: "editor", message: (err as Error).message, error: true });
    } finally { if (!controller.signal.aborted) setDetailBusy(false); }
    return false;
  }

  async function mutate(area: "editor" | "review", body: object) {
    if (!detail || writing.current) return;
    writing.current = true; setBusy(true); setFeedback(null);
    try {
      const result = await request<{ message: string }>("", { schemeId: detail.scheme.id, ...body });
      const keep = area === "editor" || !dirty;
      const [reloaded] = await Promise.all([open(detail.scheme.id, studentId, keep), load()]);
      if (area === "review") dialog.current?.close();
      setFeedback({ area, message: result.message + (reloaded ? "" : " Refresh to see the latest record.") });
    } catch (err) { setFeedback({ area, message: (err as Error).message, error: true }); }
    finally { writing.current = false; setBusy(false); }
  }

  const selected = detail && detail.scheme.id === schemeId ? detail : null;
  const student = selected?.students.find((row) => String(row.studentId) === studentId);
  const stored = notesFrom(student?.mine);
  const dirty = fields.some(([key]) => form[key] !== stored[key]);
  const editable = Boolean(student && selected?.remarkable && (!student.mine || student.mine.status === "Draft") && !busy && !detailBusy);
  const hasContent = fields.some(([key]) => form[key].trim());
  const admin = data?.userRole === "admin";
  const query = search.trim().toLowerCase();
  const schemes = data?.schemes.filter((row) => (!pendingOnly || row.pendingCount > 0) &&
    [row.name, row.schemeNo, row.className, row.term, row.campus].some((value) => value.toLowerCase().includes(query))) ?? [];
  const studentQueryTrimmed = studentQuery.trim().toLowerCase();
  const roster = selected?.students.filter((row) => !studentQueryTrimmed ||
    [row.fullName, row.admissionNo, row.rollNumber, row.section].some((value) => value.toLowerCase().includes(studentQueryTrimmed))) ?? [];
  const show = (area: Feedback["area"]) => feedback?.area === area && <p className={styles.message} data-error={Boolean(feedback.error)}
    role={feedback.error ? "alert" : "status"}>{feedback.message}</p>;

  const steps: { label: string; state: "idle" | "active" | "done" }[] = [
    { label: "Select scheme", state: selected ? "done" : "active" },
    { label: "Inspect performance", state: selected ? (student ? "done" : "active") : "idle" },
    { label: "Enter final remark", state: student ? (student.mine ? "done" : "active") : "idle" },
    { label: "Review & link marksheet", state: student?.mine?.status === "Approved" ? "done" : student?.mine?.status === "Submitted" ? "active" : "idle" },
  ];

  function queueReview(kind: Review["kind"], ids: number[]) {
    setReview({ kind, ids }); setReason(""); setFeedback(null);
    dialog.current?.showModal();
  }

  function pickStudent(value: string) {
    if (dirty && !window.confirm("Discard the unsaved remark and switch students?")) return;
    setStudentId(value);
    setForm(notesFrom(selected?.students.find((row) => String(row.studentId) === value)?.mine));
    setFeedback(null);
  }

  function openScheme(row: Scheme) {
    if (row.id !== schemeId && dirty && !window.confirm("Discard the unsaved remark and open this scheme?")) return;
    setFeedback(null);
    if (row.id !== schemeId || !selected) void open(row.id);
    document.getElementById("remark-editor")?.scrollIntoView({ block: "start" });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editable && hasContent) void mutate("editor", { kind: "submit-remark", studentId, ...form });
  }

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero}>
      <div><p className={shared.eyebrow}><MessageSquareText size={17} />{page.module}</p><h1>{page.title}</h1>
        <p className={shared.intro}>Inspect each student’s consolidated performance, write the final combined remark, and send it for review — the approved remark links to the marksheet (schemeNo + version) without ever touching individual per-test remarks.</p>
        <div className={shared.actions}><a className={shared.jump} href="#scheme-queue"><Layers3 size={15} />Scheme queue</a>
          {selected && <a className={shared.export} href="#remark-editor"><Pencil size={15} />Remark editor</a>}
          <button className={shared.export} type="button" disabled={loading || busy || detailBusy} onClick={() => {
            setFeedback(null); void load(); if (schemeId) void open(schemeId, studentId, !dirty);
          }}><RefreshCw size={15} />Refresh</button></div>
      </div>
      <div className={shared.heroSummary}><span className={shared.heroIcon}><FileSignature size={19} /></span><div>
        <p>Marksheet link</p><strong>{selected ? `${selected.scheme.schemeNo} · v${selected.scheme.version}` : "After approval"}</strong>
        <small>{selected ? `${selected.scheme.status} · ${selected.parentVisible ? "Parent-visible on published results" : "Internal until the scheme is published"}` : "Open an approved scheme to attach final remarks"}</small></div></div>
    </header>

    <section className={shared.metrics} aria-label="Remarks summary">
      {[
        { label: "Schemes in queue", value: data?.summary.total, tone: shared.blue, Icon: Layers3 },
        { label: "Schemes without remarks", value: data?.summary.toWrite, tone: shared.amber, Icon: Pencil },
        { label: "Remarks awaiting review", value: data?.summary.pendingReview, tone: shared.violet, Icon: Send },
        { label: "Published schemes", value: data?.summary.parentVisible, tone: shared.teal, Icon: Eye },
      ].map(({ label, value, tone, Icon }) => <article className={shared.metric + " " + tone} key={label}>
        <div><span><Icon size={16} /></span><h2>{label}</h2></div><p><strong>{value ?? "—"}</strong></p></article>)}
    </section>

    <section className={shared.transactions} id="scheme-queue" aria-labelledby="scheme-queue-title">
      <div className={shared.tableHeading}><div><h2 id="scheme-queue-title">Combined scheme queue</h2>
        <p>{admin ? "Approved and published schemes available for final remarks." : "Open an approved scheme assigned to your class."}</p></div>
        <Link className={shared.receiptButton} href="/test-management/assign-grades/for-combined-result">Assign Grades</Link></div>
      <div className={styles.filters}><label><Search size={14} /> Search schemes<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Scheme, number, class or term" /></label>
        <label className={styles.check}><input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} />Pending review only</label>
        {(pendingOnly || search) && <button className={shared.receiptButton} type="button" onClick={() => { setPendingOnly(false); setSearch(""); }}>Clear filters</button>}</div>
      {show("queue")}
      <div className={shared.tableWrap} role="region" aria-label="Combined scheme queue" tabIndex={0} aria-busy={loading}>
        <table className={shared.table + " " + styles.queue}><thead><tr><th>Scheme</th><th>Class / Term</th><th>Status</th><th>Remarks</th><th>Pending</th><th>Action</th></tr></thead>
          <tbody>{schemes.length ? schemes.map((row) => <tr key={row.id} data-selected={row.id === schemeId}>
            <td><b>{row.name}</b><small>{row.schemeNo} · v{row.version}{row.campus ? " · " + row.campus : ""}</small></td>
            <td>{row.className}<small>{row.term}</small></td>
            <td><span className={styles.tag} data-status={row.status}>{row.status}</span></td>
            <td>{row.remarkCount}</td><td>{row.pendingCount}</td>
            <td><button className={shared.receiptButton} type="button" disabled={busy || detailBusy} onClick={() => openScheme(row)}>Open scheme</button></td>
          </tr>) : <tr><td colSpan={6}>{loading ? "Loading schemes..." : "No approved combined schemes yet. Create and approve one in Assign Grades."}</td></tr>}</tbody>
        </table>
      </div>
    </section>

    <section id="remark-editor" className={shared.transactions} aria-labelledby="remark-editor-title">
      <div className={shared.tableHeading}><div><h2 id="remark-editor-title">{selected ? selected.scheme.name + " · Final remark" : "Remark editor"}</h2>
        {selected && <p>{[selected.scheme.className, selected.scheme.term, selected.scheme.campus, `v${selected.scheme.version}`].filter(Boolean).join(" · ")}</p>}</div>
        {student && <span className={styles.tag} data-status={student.mine?.status}>{student.mine?.status || "New remark"}</span>}</div>
      {selected && <div className={styles.steps} aria-label="Remark workflow">{steps.map((step, index) =>
        <span className={styles.step} data-state={step.state} key={step.label}><span>{index + 1}</span>{step.label}</span>)}</div>}
      {!selected && <p className={shared.empty}>{detailBusy ? "Loading scheme..." : "Open a scheme from the queue to choose a student."}</p>}
      {selected && <form className={styles.body} onSubmit={submit}>
        <div className={styles.meta}>
          <label>Student<select value={studentId} disabled={busy || detailBusy} onChange={(e) => pickStudent(e.target.value)}>
            <option value="">Choose a student</option>{roster.map((row) => <option value={row.studentId} key={row.studentId}>
              {row.fullName} · {row.admissionNo || "no admission no."}{row.rollNumber ? " · roll " + row.rollNumber : ""}{row.mine ? " · " + row.mine.status : ""}
            </option>)}</select></label>
          <label>Find student<input type="search" value={studentQuery} disabled={busy || detailBusy} onChange={(e) => setStudentQuery(e.target.value)} placeholder="Name, admission no. or roll" /></label>
        </div>
        {!selected.students.length && <p>No active students match this scheme’s class and campus.</p>}
        {selected.students.length > 0 && !roster.length && <p>No students match “{studentQuery}”.</p>}
        {student && <>
          {!selected.remarkable && <p className={styles.notice}>Remarks open once the combined scheme is approved.</p>}
          {student.mine?.status === "Submitted" && <p className={styles.notice}>This remark is with the reviewer. Editing is available if it’s returned.</p>}
          {student.mine?.status === "Approved" && <p className={styles.notice}>{selected.parentVisible ? "Approved and available on the published combined marksheet." : "Approved. It becomes visible to families once the scheme is published."}</p>}
          <h3 className={styles.perfHeading}>Consolidated performance <small>read-only · rule: {student.consolidated.rule}</small></h3>
          <div className={shared.tableWrap}>
            <table className={shared.table + " " + styles.perf}><thead><tr><th>Test</th><th>Subject</th><th>Weight</th><th>Marks</th><th>%</th><th>Status</th></tr></thead>
              <tbody>{student.consolidated.tests.map((row) => <tr key={row.testId}>
                <td><b>{row.testName}</b></td><td>{row.subjectName}</td><td>{row.weight}%</td>
                <td>{row.obtained === null ? "—" : row.obtained} / {row.maxMarks}</td>
                <td>{row.pct === null ? "—" : <>{row.pct}%<span className={styles.meter} data-low={row.pct < 40}><span style={{ width: Math.min(100, Math.max(0, row.pct)) + "%" }} /></span></>}</td>
                <td><small>{row.entryStatus ?? (row.obtained === null ? "Not entered" : "Entered")}</small></td>
              </tr>)}</tbody>
              <tfoot><tr><td colSpan={3}><b>Combined</b><small>{student.consolidated.enteredCount} of {student.consolidated.tests.length} tests entered</small></td>
                <td colSpan={2}><b>{student.consolidated.combinedPercentage === null ? "—" : student.consolidated.combinedPercentage + "%"}</b></td>
                <td><span className={styles.grade} data-empty={student.consolidated.combinedGrade === "—"}>{student.consolidated.combinedGrade}</span></td></tr></tfoot>
            </table>
          </div>
          <p className={styles.meta}>Individual per-test remarks for this student: <b>{student.individualRemarkCount}</b> row(s) — kept untouched by this page.</p>
          <fieldset className={styles.fields} disabled={!editable}>{fields.map(([key, label, placeholder]) => <label key={key}>{label}
            <textarea value={form[key]} maxLength={500} rows={4} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            <small>{form[key].length}/500</small></label>)}</fieldset>
          <div className={styles.actions}>
            {dirty && <button className={shared.receiptButton} type="button" disabled={busy} onClick={() => { setForm(stored); setFeedback(null); }}>Discard changes</button>}
            <button className={shared.receiptButton} type="button" disabled={!editable || !hasContent || !dirty}
              onClick={() => void mutate("editor", { kind: "save-remark", studentId, ...form })}><Save size={15} />Save draft</button>
            <button className={shared.generate} type="submit" disabled={!editable || !hasContent}><Send size={15} />Submit for review</button>
          </div>
          {student.peers.length > 0 && <div className={styles.cards}><h3>Other approved remarks</h3>{student.peers.map((row) =>
            <article key={row.id}><h4>{row.enteredBy}</h4><RemarkContent remark={row} /></article>)}</div>}
        </>}
        {show("editor")}
      </form>}
      {!selected && show("editor")}
    </section>

    {selected && admin && <section className={shared.transactions} aria-labelledby="remarks-review-title">
      <div className={shared.tableHeading}><div><h2 id="remarks-review-title">Review queue</h2>
        <p>{selected.submitted.length} submitted for this scheme · approving links them to {selected.scheme.schemeNo} v{selected.scheme.version}</p></div>
        {selected.submitted.length > 1 && <button className={shared.generate} type="button" disabled={busy || detailBusy}
          onClick={() => queueReview("approve-remarks", selected.submitted.map((row) => row.id))}><CheckCircle2 size={15} />Approve all submitted</button>}</div>
      <div className={styles.body}>
        {selected.submitted.length ? <div className={styles.cards}>{selected.submitted.map((row) => <article key={row.id}>
          <h3>{row.studentName}</h3><small>{row.admissionNo} · {row.enteredBy}</small><RemarkContent remark={row} />
          <div className={styles.actions}>
            <button className={shared.receiptButton} type="button" disabled={busy || detailBusy} onClick={() => queueReview("return-remark", [row.id])}><Undo2 size={14} />Return for changes</button>
            <button className={shared.generate} type="button" disabled={busy || detailBusy} onClick={() => queueReview("approve-remarks", [row.id])}><CheckCircle2 size={14} />Approve</button>
          </div></article>)}</div> : <p>No remarks are waiting for review.</p>}
        {!review && show("review")}
      </div>
    </section>}

    {selected && <section className={shared.transactions} aria-labelledby="remark-audit-title">
      <div className={shared.tableHeading}><div><h2 id="remark-audit-title">Remark activity</h2><p>Latest activity for this scheme</p></div></div>
      <div className={styles.body}>{selected.events.length ? <ol className={styles.timeline}>{selected.events.map((row, index) => <li key={index}>
        <strong>{row.event}</strong><small>{row.actor} · {row.createdAt}</small><p>{row.note}</p></li>)}</ol> : <p>No remark activity yet.</p>}</div>
    </section>}

    <dialog ref={dialog} aria-labelledby="review-dialog-title" className={shared.dialog + " " + styles.dialog} onClose={() => setReview(null)}
      onCancel={(event) => { if (busy) event.preventDefault(); }}>
      {review && <form onSubmit={(event) => { event.preventDefault(); void mutate("review", { kind: review.kind, remarkIds: review.ids, note: reason }); }}>
        <header className={shared.dialogHead}><div><h2 id="review-dialog-title">{review.kind === "approve-remarks" ? "Approve remarks?" : "Return remark?"}</h2>
          <p>{review.kind === "approve-remarks" ? review.ids.length + " submitted remark(s) will be locked and linked to the marksheet." : "The teacher can revise and resubmit the draft."}</p></div></header>
        <div className={styles.body}>{review.kind === "return-remark" && <label>Correction note<textarea required disabled={busy} minLength={5} maxLength={220} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
          {show("review")}<div className={styles.actions}>
            <button className={shared.receiptButton} type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
            <button className={shared.generate} type="submit" disabled={busy}>{review.kind === "approve-remarks" ? "Confirm approval" : "Return remark"}</button></div></div>
      </form>}
    </dialog>
  </section>;
}
