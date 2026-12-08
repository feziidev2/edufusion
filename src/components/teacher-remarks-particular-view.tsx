"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardList, Eye, MessageSquareText, Pencil, RefreshCw, Save, Search, Send, Undo2 } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./teacher-remarks-particular-view.module.css";

const fields = [
  ["classRemarks", "Subject / class remarks", "Summarize this student’s work on the test."],
  ["strengths", "Strengths", "Describe what the student did well."],
  ["improvements", "Improvement notes", "Suggest a concrete next step."],
] as const;
const empty = { classRemarks: "", strengths: "", improvements: "" };
type Notes = typeof empty;
type Remark = Notes & { id: number; subjectName: string; status: string; enteredBy: string; reviewedBy: string; reviewedAt: string };
type Student = { studentId: number; admissionNo: string; fullName: string; section: string; mine: Remark | null; peers: Remark[] };
type Test = { id: number; testNo: string; name: string; className: string; campus: string; sectionNames: string; subjectName: string; assessmentDate: string; status: string };
type Listing = { tests: (Test & { remarkCount: number; pendingCount: number; parentVisible: boolean })[];
  summary: { toWrite: number; pendingReview: number; parentVisible: number; total: number }; userRole: string };
type Detail = { test: Test; parentVisible: boolean; students: Student[]; submitted: (Remark & { studentName: string; admissionNo: string })[];
  events: { event: string; actor: string; note: string; createdAt: string }[] };
type Feedback = { area: "queue" | "editor" | "review"; message: string; error?: boolean };
type Review = { kind: "approve-remarks" | "return-remark"; ids: number[] };
const endpoint = "/api/test-management/teacher-remarks/for-particular-test";

function notesFrom(remark: Remark | null | undefined): Notes {
  return remark ? { classRemarks: remark.classRemarks, strengths: remark.strengths, improvements: remark.improvements } : empty;
}

async function request<T>(id?: number, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + (id ? "?testId=" + id : ""), body ? {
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

export default function TeacherRemarksView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Listing | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [testId, setTestId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState("");
  const [form, setForm] = useState<Notes>(empty);
  const [search, setSearch] = useState("");
  const [pendingOnly, setPendingOnly] = useState(false);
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
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the test queue.
    void load(controller.signal);
    return () => { controller.abort(); activeRequest.current?.abort(); };
  }, [load]);

  async function open(id: number, student = "", syncForm = true) {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setTestId(id);
    if (!student) { setStudentId(""); setForm(empty); }
    setDetailBusy(true);
    try {
      const result = await request<Detail>(id, undefined, controller.signal);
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
      const result = await request<{ message: string }>(undefined, { testId: detail.test.id, ...body });
      const [reloaded] = await Promise.all([open(detail.test.id, studentId, area === "editor" || !dirty), load()]);
      if (area === "review") dialog.current?.close();
      setFeedback({ area, message: result.message + (reloaded ? "" : " Refresh to see the latest record.") });
    } catch (err) { setFeedback({ area, message: (err as Error).message, error: true }); }
    finally { writing.current = false; setBusy(false); }
  }

  const student = detail?.students.find((row) => String(row.studentId) === studentId);
  const stored = notesFrom(student?.mine);
  const dirty = fields.some(([key]) => form[key] !== stored[key]);
  const editable = Boolean(student && (!student.mine || student.mine.status === "Draft") && !busy && !detailBusy);
  const hasContent = fields.some(([key]) => form[key].trim());
  const admin = data?.userRole === "admin";
  const selected = detail?.test.id === testId ? detail : null;
  const tests = data?.tests.filter((row) => (!pendingOnly || row.pendingCount > 0) &&
    [row.name, row.testNo, row.className, row.subjectName, row.campus].some((value) => value.toLowerCase().includes(search.trim().toLowerCase()))) ?? [];
  const show = (area: Feedback["area"]) => feedback?.area === area && <p className={styles.message} data-error={Boolean(feedback.error)}
    role={feedback.error ? "alert" : "status"}>{feedback.message}</p>;

  function queueReview(kind: Review["kind"], ids: number[]) {
    setReview({ kind, ids }); setReason(""); setFeedback(null);
    dialog.current?.showModal();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editable && hasContent) void mutate("editor", { kind: "submit-remark", studentId, ...form });
  }

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero + " " + styles.hero}>
      <div><p className={shared.eyebrow}><MessageSquareText size={17} />{page.module}</p><h1>{page.title}</h1>
        <p className={shared.intro}>Write feedback for a student’s test, review submitted remarks, and see when they’re available to families.</p>
        <div className={shared.actions}><a className={shared.jump} href="#remark-tests"><ClipboardList size={15} />Test queue</a>
          {selected && <a className={shared.export} href="#remark-editor"><Pencil size={15} />Remark editor</a>}
          <button className={shared.export} type="button" disabled={loading || busy || detailBusy} onClick={() => {
            setFeedback(null); void load(); if (testId) void open(testId, studentId, !dirty);
          }}><RefreshCw size={15} />Refresh</button></div>
      </div>
      <div className={shared.heroSummary}><span className={shared.heroIcon}><Eye size={19} /></span><div>
        <p>Parent visibility</p><strong>{selected ? selected.parentVisible ? "Published test" : "Internal review" : "After approval and publication"}</strong>
        <small>{selected?.parentVisible ? "Approved remarks can appear in results" : "Drafts and submitted feedback stay internal"}</small></div></div>
    </header>
    <section className={shared.metrics} aria-label="Remarks summary">
      {[
        { label: "Tests in queue", value: data?.summary.total, tone: shared.blue, Icon: ClipboardList },
        { label: "Tests without remarks", value: data?.summary.toWrite, tone: shared.amber, Icon: Pencil },
        { label: "Remarks awaiting review", value: data?.summary.pendingReview, tone: shared.violet, Icon: Send },
        { label: "Tests with visible remarks", value: data?.summary.parentVisible, tone: shared.teal, Icon: Eye },
      ].map(({ label, value, tone, Icon }) => <article className={shared.metric + " " + tone} key={label}>
        <div><span><Icon size={16} /></span><h2>{label}</h2></div><p><strong>{value ?? "—"}</strong></p></article>)}
    </section>

    <section className={shared.transactions} id="remark-tests" aria-labelledby="remark-tests-title">
      <div className={shared.tableHeading}><div><h2 id="remark-tests-title">Test queue</h2><p>{admin ? "Review remarks or open a class roster." : "Open a test assigned to you."}</p></div>
        <Link className={shared.receiptButton} href="/test-management/test-list">Test List</Link></div>
      <div className={styles.filters}><label><Search size={14} /> Search tests<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Test, subject, class or campus" /></label>
        <label className={styles.check}><input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} />Pending review only</label>
        {(pendingOnly || search) && <button className={shared.receiptButton} type="button" onClick={() => { setPendingOnly(false); setSearch(""); }}>Clear filters</button>}</div>
      {show("queue")}
      <div className={shared.tableWrap} role="region" aria-label="Remark test queue" tabIndex={0} aria-busy={loading}>
        <table className={shared.table + " " + styles.queue}><thead><tr><th>Test</th><th>Class / Subject</th><th>Status</th><th>Remarks</th><th>Pending</th><th>Action</th></tr></thead>
          <tbody>{tests.length ? tests.map((row) => <tr key={row.id} data-selected={row.id === testId}>
            <td><b>{row.name}</b><small>{row.testNo} · {row.assessmentDate}</small></td><td>{row.className} · {row.subjectName}<small>{row.campus}</small></td>
            <td>{row.status}</td><td>{row.remarkCount}</td><td>{row.pendingCount}</td>
            <td><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => {
              if (row.id !== testId && dirty && !window.confirm("Discard the unsaved remark and open this test?")) return;
              setFeedback(null);
              if (row.id !== testId || !selected) void open(row.id);
              document.getElementById("remark-editor")?.scrollIntoView({ block: "start" });
            }}>Open test</button></td>
          </tr>) : <tr><td colSpan={6}>{loading ? "Loading tests…" : "No tests match this view."}</td></tr>}</tbody>
        </table>
      </div>
    </section>

    <section id="remark-editor" className={shared.transactions} aria-labelledby="remark-editor-title">
      <div className={shared.tableHeading}><div><h2 id="remark-editor-title">{selected ? selected.test.name + " · Remarks" : "Remark editor"}</h2>
        {selected && <p>{[selected.test.className, selected.test.sectionNames, selected.test.campus, selected.test.subjectName].filter(Boolean).join(" · ")}</p>}</div>
        {student && <span className={styles.tag} data-status={student.mine?.status}>{student.mine?.status || "New remark"}</span>}</div>
      {!selected && <p className={shared.empty}>{detailBusy ? "Loading test roster…" : "Open a test to choose a student."}</p>}
      {selected && <form className={styles.body} onSubmit={submit}>
        <label>Student<select value={studentId} disabled={busy || detailBusy} onChange={(e) => {
          if (dirty && !window.confirm("Discard the unsaved remark and switch students?")) return;
          const id = e.target.value; setStudentId(id); setForm(notesFrom(selected.students.find((row) => String(row.studentId) === id)?.mine)); setFeedback(null);
        }}><option value="">Choose a student</option>{selected.students.map((row) => <option value={row.studentId} key={row.studentId}>
          {row.fullName} · {row.admissionNo}{row.mine ? " · " + row.mine.status : ""}
        </option>)}</select></label>
        {!selected.students.length && <p>No active students match this test’s campus, class and sections.</p>}
        {student && <>
          {student.mine?.status === "Submitted" && <p className={styles.notice}>This remark is with the reviewer. Editing is available if it’s returned.</p>}
          {student.mine?.status === "Approved" && <p className={styles.notice}>{selected.parentVisible ? "Approved and available on the published result." : "Approved. It becomes available to families once the test is published."}</p>}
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
            <article key={row.id}><h4>{row.enteredBy} · {row.subjectName}</h4><RemarkContent remark={row} /></article>)}</div>}
        </>}
        {show("editor")}
      </form>}
      {!selected && show("editor")}
    </section>

    {selected && admin && <section className={shared.transactions} aria-labelledby="remarks-review-title">
      <div className={shared.tableHeading}><div><h2 id="remarks-review-title">Review queue</h2><p>{selected.submitted.length} submitted for this test</p></div>
        {selected.submitted.length > 1 && <button className={shared.generate} type="button" disabled={busy || detailBusy}
          onClick={() => queueReview("approve-remarks", selected.submitted.map((row) => row.id))}><CheckCircle2 size={15} />Approve all submitted</button>}</div>
      <div className={styles.body}>
        {selected.submitted.length ? <div className={styles.cards}>{selected.submitted.map((row) => <article key={row.id}>
          <h3>{row.studentName}</h3><small>{row.admissionNo} · {row.enteredBy} · {row.subjectName}</small><RemarkContent remark={row} />
          <div className={styles.actions}>
            <button className={shared.receiptButton} type="button" disabled={busy || detailBusy} onClick={() => queueReview("return-remark", [row.id])}><Undo2 size={14} />Return for changes</button>
            <button className={shared.generate} type="button" disabled={busy || detailBusy} onClick={() => queueReview("approve-remarks", [row.id])}><CheckCircle2 size={14} />Approve</button>
          </div></article>)}</div> : <p>No remarks are waiting for review.</p>}
        {!review && show("review")}
      </div>
    </section>}

    {selected && <section className={shared.transactions} aria-labelledby="remark-audit-title">
      <div className={shared.tableHeading}><div><h2 id="remark-audit-title">Remark activity</h2><p>Latest activity for this test</p></div></div>
      <div className={styles.body}>{selected.events.length ? <ol className={styles.timeline}>{selected.events.map((row, index) => <li key={index}>
        <strong>{row.event}</strong><small>{row.actor} · {row.createdAt}</small><p>{row.note}</p></li>)}</ol> : <p>No remark activity yet.</p>}</div>
    </section>}

    <dialog ref={dialog} aria-labelledby="review-dialog-title" className={shared.dialog + " " + styles.dialog} onClose={() => setReview(null)}
      onCancel={(event) => { if (busy) event.preventDefault(); }}>
      {review && <form onSubmit={(event) => { event.preventDefault(); void mutate("review", { kind: review.kind, remarkIds: review.ids, note: reason }); }}>
        <header className={shared.dialogHead}><div><h2 id="review-dialog-title">{review.kind === "approve-remarks" ? "Approve remarks?" : "Return remark?"}</h2>
          <p>{review.kind === "approve-remarks" ? review.ids.length + " submitted remark(s) will be locked." : "The teacher can revise and resubmit the draft."}</p></div></header>
        <div className={styles.body}>{review.kind === "return-remark" && <label>Correction note<textarea required disabled={busy} minLength={5} maxLength={220} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
          {show("review")}<div className={styles.actions}>
            <button className={shared.receiptButton} type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
            <button className={shared.generate} type="submit" disabled={busy}>{review.kind === "approve-remarks" ? "Confirm approval" : "Return remark"}</button></div></div>
      </form>}
    </dialog>
  </section>;
}
