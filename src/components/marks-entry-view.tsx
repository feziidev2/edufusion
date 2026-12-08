"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardCheck, ClipboardList, FileUp, LockKeyhole, RefreshCw, Save, Search, Send, Undo2 } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { parseMarksCsv, specialMarkStatuses, validMark, type MarkDraft } from "@/lib/test-marks-entry";
import shared from "./detailed-income-report-view.module.css";
import styles from "./marks-entry-view.module.css";

type Test = { id: number; testNo: string; name: string; campus: string; className: string; sectionNames: string; subjectName: string;
  maxMarks: number; passMarks: number; assessmentDate: string; status: string };
type Student = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; obtained: number | null; entryStatus: string | null };
type Listing = { tests: (Test & { submissionStatus: string; markedCount: number })[]; userRole: string;
  summary: { toEnter: number; pendingReview: number; approved: number; locked: number } };
type Detail = { test: Test; scaleApproved: boolean; students: Student[];
  submission: { status: string; reviewedBy: string; reviewNote: string; submittedBy: string } | null;
  events: { event: string; actor: string; note: string; createdAt: string }[] };
type Feedback = { area: "queue" | "roster" | "review" | "import"; message: string; issues?: string[]; error?: boolean };
const endpoint = "/api/test-management/marks-entry";
const lockedStates = ["Approved", "Published", "Locked"];
const before = (student: Student): MarkDraft => ({
  marks: student.obtained === null ? "" : String(student.obtained),
  status: (specialMarkStatuses as readonly string[]).includes(student.entryStatus || "") ? student.entryStatus! : "",
});
const reviewLabel = (status: string) => status === "NotSubmitted" ? "Not submitted" : status;

async function request<T>(id?: number, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + (id ? "?testId=" + id : ""), body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  } : { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Marks Entry could not complete the request.");
  return payload;
}

export default function MarksEntryView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Listing | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [reviewFilter, setReviewFilter] = useState("");
  const [filterStudent, setFilterStudent] = useState("");
  const [drafts, setDrafts] = useState<Record<number, MarkDraft>>({});
  const [csv, setCsv] = useState("");
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<"approve-marks" | "return-marks" | null>(null);
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailBusy, setDetailBusy] = useState(false);
  const detailRequest = useRef<AbortController | null>(null);
  const writing = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await request<Listing>(undefined, undefined, signal);
      if (!signal?.aborted) setData(result);
    } catch (error) {
      if (!signal?.aborted) setFeedback({ area: "queue", message: (error as Error).message, error: true });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the test queue.
    void load(controller.signal);
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [load]);

  async function open(id: number, reset: boolean) {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    if (reset) {
      setSelectedId(id); setDetail(null); setDrafts({}); setCsv(""); setReason("");
      setReview(null); setNote(""); setFilterStudent("");
    }
    setDetailBusy(true);
    try {
      const result = await request<Detail>(id, undefined, controller.signal);
      if (!controller.signal.aborted) setDetail(result);
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ area: "roster", message: (error as Error).message, error: true });
    } finally {
      if (!controller.signal.aborted) setDetailBusy(false);
    }
  }

  const status = detail?.submission?.status || "NotSubmitted";
  const locked = Boolean(detail && (lockedStates.includes(detail.test.status) || status === "Approved"));
  const waiting = status === "Submitted";
  const canEdit = Boolean(detail && !waiting && (locked || (detail.scaleApproved && ["Marks Open", "Under Review"].includes(detail.test.status))));
  const canType = canEdit && !busy && !detailBusy && (!locked || reason.trim().length >= 10);
  const roster = detail?.students ?? [];
  const draftOf = (student: Student) => drafts[student.studentId] ?? before(student);
  const marked = roster.filter((student) => draftOf(student).marks !== "").length;
  const special = roster.filter((student) => Boolean(draftOf(student).status)).length;
  const blank = roster.length - marked - special;
  const invalid = roster.filter((student) => {
    const { marks } = draftOf(student);
    return marks !== "" && !validMark(marks, detail?.test.maxMarks ?? 0);
  });
  const changes = roster.flatMap((student) => {
    const saved = before(student);
    const draft = draftOf(student);
    if (saved.marks === draft.marks && saved.status === draft.status) return [];
    return [{ studentId: student.studentId, obtained: draft.marks || null, markStatus: draft.status || null, clear: !draft.marks && !draft.status }];
  });
  const shown = data?.tests.filter((row) => (!reviewFilter || row.submissionStatus === reviewFilter) &&
    [row.name, row.className, row.subjectName, row.testNo, row.campus].some((field) => field.toLowerCase().includes(search.trim().toLowerCase()))) ?? [];
  const visibleStudents = roster.filter((student) => [student.fullName, student.admissionNo, student.rollNumber, student.section]
    .some((field) => field.toLowerCase().includes(filterStudent.trim().toLowerCase())));

  function validate() {
    setFeedback(invalid.length
      ? { area: "roster", message: "Fix the highlighted marks before saving.", error: true }
      : { area: "roster", message: `${marked} scored · ${special} special statuses · ${blank} not entered.` });
    return !invalid.length;
  }

  function importText() {
    if (!detail || !canType) return;
    const parsed = parseMarksCsv(csv, new Map(roster.map((student) => [student.admissionNo.toUpperCase(), student.studentId])), detail.test.maxMarks);
    const count = Object.keys(parsed.drafts).length;
    if (parsed.errors.length || !count) {
      setFeedback({ area: "import", message: parsed.errors.length ? "Fix the CSV rows before applying the import." : "Paste or choose a CSV with student records.", issues: parsed.errors, error: true });
    } else {
      setDrafts((previous) => ({ ...previous, ...parsed.drafts }));
      setFeedback({ area: "import", message: count + " student entries added to the draft." });
    }
  }

  async function save(kind: "save-marks" | "submit-for-review" | "approve-marks" | "return-marks") {
    if (!detail || writing.current) return;
    const isReview = kind === "approve-marks" || kind === "return-marks";
    if (!isReview && (!canType || !validate())) return;
    writing.current = true; setBusy(true); setFeedback(null);
    const area = isReview ? "review" : "roster";
    try {
      const result = await request<{ message: string }>(undefined, isReview
        ? { kind, testId: detail.test.id, note }
        : { kind, testId: detail.test.id, reason, rows: changes });
      setDrafts({}); setReason(""); setReview(null); setNote("");
      await Promise.all([load(), open(detail.test.id, false)]);
      setFeedback({ area, message: result.message });
    } catch (error) {
      setFeedback({ area, message: (error as Error).message, error: true });
    } finally {
      writing.current = false; setBusy(false);
    }
  }

  function show(area: Feedback["area"]) {
    return feedback?.area === area && <div className={styles.message} data-error={Boolean(feedback.error)} role={feedback.error ? "alert" : "status"}>
      <p>{feedback.message}</p>{Boolean(feedback.issues?.length) && <ul>{feedback.issues?.slice(0, 10).map((issue) => <li key={issue}>{issue}</li>)}
        {feedback.issues!.length > 10 && <li>{feedback.issues!.length - 10} additional errors</li>}</ul>}
    </div>;
  }

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero + " " + styles.hero}>
      <div><p className={shared.eyebrow}><ClipboardCheck size={17} />{page.module}</p><h1>{page.title}</h1>
        <p className={shared.intro}>Enter marks for a test, resolve missing entries, and send the roster for review.</p>
        <div className={shared.actions}><a className={shared.jump} href="#marks-tests"><ClipboardList size={15} />Test queue</a>
          {detail && <a className={shared.export} href="#marks-roster">Open roster</a>}
          <button className={shared.export} type="button" disabled={loading || busy || detailBusy} onClick={() => {
            setFeedback(null); void load(); if (selectedId && !changes.length) void open(selectedId, false);
          }}><RefreshCw size={15} />Refresh</button>
        </div>
      </div>
      <div className={shared.heroSummary}><span className={shared.heroIcon}><ClipboardList size={19} /></span><div><p>Selected test</p>
        <strong>{detail?.test.name || "Choose a test"}</strong><small>{detail ? detail.test.className + " · " + detail.test.subjectName : "Open a test from the queue below"}</small></div></div>
    </header>

    <section className={shared.metrics} aria-label="Marks queue summary">
      {[
        { name: "Ready for entry", value: data?.summary.toEnter, tone: shared.teal, Icon: ClipboardList },
        { name: "Pending review", value: data?.summary.pendingReview, tone: shared.blue, Icon: Send },
        { name: "Marks approved", value: data?.summary.approved, tone: shared.violet, Icon: CheckCircle2 },
        { name: "Locked for entry", value: data?.summary.locked, tone: shared.amber, Icon: LockKeyhole },
      ].map(({ name, value, tone, Icon }) => <article className={shared.metric + " " + tone} key={name}>
        <div><span><Icon size={16} /></span><h2>{name}</h2></div><p><strong>{value ?? "—"}</strong></p></article>)}
    </section>

    <section id="marks-tests" className={shared.transactions} aria-labelledby="marks-tests-title">
      <div className={shared.tableHeading}><div><h2 id="marks-tests-title">Test queue</h2><p>{data?.userRole === "staff" ? "Tests assigned to you" : "Open a test to enter marks or review a submission"}</p></div>
        <Link href="/test-management/test-list" className={shared.receiptButton}>Test List</Link></div>
      <div className={styles.filters}>
        <label><Search size={14} /> Search tests<input type="search" placeholder="Test, class, subject or campus" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <label>Review status<select value={reviewFilter} onChange={(e) => setReviewFilter(e.target.value)}><option value="">All review statuses</option>{["NotSubmitted", "Draft", "Submitted", "Returned", "Approved"].map((item) => <option value={item} key={item}>{reviewLabel(item)}</option>)}</select></label>
        {(search || reviewFilter) && <button type="button" className={shared.receiptButton} onClick={() => { setSearch(""); setReviewFilter(""); }}>Clear filters</button>}
      </div>
      {show("queue")}
      <div className={shared.tableWrap} role="region" aria-label="Test queue results" tabIndex={0} aria-busy={loading}>
        <table className={shared.table + " " + styles.queue}><thead><tr><th>Test</th><th>Class / Subject</th><th>Max marks</th><th>Test status</th><th>Review</th><th>Recorded</th><th>Action</th></tr></thead>
          <tbody>{shown.length ? shown.map((test) => <tr key={test.id} data-selected={selectedId === test.id}>
            <td><b>{test.name}</b><small>{test.testNo} · {test.assessmentDate}</small></td><td>{test.className} · {test.subjectName}<small>{test.campus}</small></td>
            <td>{test.maxMarks}</td><td>{test.status}</td><td><span className={styles.tag} data-status={test.submissionStatus}>{reviewLabel(test.submissionStatus)}</span></td><td>{test.markedCount}</td>
            <td><button className={shared.receiptButton} type="button" disabled={busy} onClick={() => {
              if (test.id !== selectedId && changes.length && !window.confirm("Discard unsaved marks and open this test?")) return;
              setFeedback(null); if (test.id !== selectedId || !detail) void open(test.id, true);
              document.getElementById("marks-roster")?.scrollIntoView({ block: "start" });
            }}>Open roster</button></td>
          </tr>) : <tr><td colSpan={7}>{loading ? "Loading tests…" : "No tests match this view."}</td></tr>}</tbody>
        </table>
      </div>
    </section>

    <section id="marks-roster" className={shared.transactions} aria-labelledby="marks-roster-title">
      <div className={shared.tableHeading}><div><h2 id="marks-roster-title">{detail ? detail.test.name + " roster" : "Student roster"}</h2>
        {detail && <p>{[detail.test.className, detail.test.sectionNames, detail.test.campus, "Max " + detail.test.maxMarks, "Pass " + detail.test.passMarks].filter(Boolean).join(" · ")}</p>}</div>
        {detail && <span className={styles.tag} data-status={status}>{reviewLabel(status)}</span>}</div>
      {!detail && <p className={shared.empty}>{detailBusy ? "Loading student roster…" : "Select a test to open its roster."}</p>}
      {detail && <>
        <div className={styles.body}>
          {status === "Returned" && <div className={styles.notice}><strong>Returned by {detail.submission?.reviewedBy}</strong><p>{detail.submission?.reviewNote}</p></div>}
          {waiting && <p className={styles.notice}>This roster is read-only while the submission is under review.</p>}
          {!detail.scaleApproved && !locked && <p className={styles.notice}>Approve this test’s scale in <Link href="/test-management/assign-grades/for-particular-test">Assign Grades</Link> to enter marks.</p>}
          {locked && !waiting && <label>Correction reason<input disabled={busy} maxLength={255} value={reason} placeholder="At least 10 characters" onChange={(e) => setReason(e.target.value)} /></label>}
          {canEdit && <details className={styles.import}><summary><FileUp size={15} />Import marks from CSV</summary>
            <p>Use admission number and marks or status. A header row is optional.</p>
            <fieldset disabled={!canType || !roster.length}><label>Choose CSV file<input type="file" accept=".csv,text/csv" onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (file.size > 1024 * 1024) { setFeedback({ area: "import", message: "Choose a CSV file up to 1 MB.", error: true }); return; }
              const currentRequest = detailRequest.current;
              try {
                const contents = await file.text();
                if (detailRequest.current === currentRequest && !currentRequest?.signal.aborted) setCsv(contents);
              } catch { setFeedback({ area: "import", message: "The CSV file could not be read.", error: true }); }
            }} /></label>
              <label>CSV rows<textarea rows={3} maxLength={1024 * 1024} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="Admission No, Marks" /></label>
              <button type="button" className={shared.receiptButton} onClick={importText}>Apply to roster</button>
            </fieldset>{show("import")}</details>}
          <div className={styles.rosterTools}><label>Find a student<input type="search" value={filterStudent} onChange={(e) => setFilterStudent(e.target.value)} placeholder="Name, admission number or section" /></label>
            <div className={styles.counts}><span>{marked} scored</span><span>{special} special</span><span>{blank} not entered</span>
              {invalid.length > 0 && <span data-error="true">{invalid.length} invalid</span>}</div></div>
        </div>
        <div className={shared.tableWrap} role="region" aria-label="Student marks" tabIndex={0}>
          <table className={shared.table + " " + styles.roster}><thead><tr><th>Student</th><th>Section</th><th>Marks</th><th>Status</th></tr></thead>
            <tbody>{visibleStudents.length ? visibleStudents.map((student) => {
              const draft = draftOf(student);
              const badMark = draft.marks !== "" && !validMark(draft.marks, detail.test.maxMarks);
              return <tr key={student.studentId}>
                <td><b>{student.fullName}</b><small>{[student.admissionNo, student.rollNumber && "Roll " + student.rollNumber].filter(Boolean).join(" · ")}</small></td>
                <td>{student.section || "—"}</td>
                <td><input aria-label={"Marks for " + student.fullName} aria-invalid={badMark} disabled={!canType} inputMode="decimal" maxLength={12} value={draft.marks}
                  onInput={(e) => setDrafts({ ...drafts, [student.studentId]: { marks: e.currentTarget.value, status: "" } })} /></td>
                <td><select aria-label={"Status for " + student.fullName} disabled={!canType} value={draft.status} onChange={(e) => setDrafts({ ...drafts,
                  [student.studentId]: { marks: e.target.value ? "" : draft.marks, status: e.target.value },
                })}><option value="">{draft.marks === "" ? "Not entered" : "Entered"}</option>{specialMarkStatuses.map((item) => <option key={item}>{item}</option>)}</select></td>
              </tr>;
            }) : <tr><td colSpan={4}>{roster.length ? "No students match this search." : "No active students match this test’s campus, class and sections."}</td></tr>}</tbody>
          </table>
        </div>
        <div className={styles.footer}>
          <p>{changes.length ? `${changes.length} unsaved change(s)` : "All displayed marks are saved"}</p>
          <button className={shared.receiptButton} type="button" disabled={busy || !roster.length} onClick={validate}>Validate totals</button>
          {changes.length > 0 && <button className={shared.receiptButton} type="button" disabled={busy} onClick={() => { setDrafts({}); setFeedback(null); }}>Discard changes</button>}
          {canEdit && <button className={shared.generate} type="button" disabled={!canType || !changes.length} onClick={() => void save("save-marks")}><Save size={15} />{locked ? "Save correction" : "Save draft"}</button>}
          {canEdit && !locked && <button className={shared.generate} type="button" disabled={!canType || marked + special === 0} onClick={() => void save("submit-for-review")}><Send size={15} />Submit for review</button>}
        </div>
      </>}
      {show("roster")}
    </section>

    {detail && <section className={shared.transactions} aria-labelledby="marks-review-title">
      <div className={shared.tableHeading}><div><h2 id="marks-review-title">Review and audit</h2><p>{reviewLabel(status)}{detail.submission?.submittedBy ? " · Submitted by " + detail.submission.submittedBy : ""}</p></div></div>
      <div className={styles.body}>
        {waiting && data?.userRole === "admin" && <div className={styles.actions}>
          <button type="button" className={shared.generate} disabled={busy || detailBusy} onClick={() => { setReview("approve-marks"); setNote(""); setFeedback(null); }}><CheckCircle2 size={15} />Approve marks</button>
          <button type="button" className={shared.receiptButton} disabled={busy || detailBusy} onClick={() => { setReview("return-marks"); setNote(""); setFeedback(null); }}><Undo2 size={15} />Return for corrections</button>
        </div>}
        {review && <form className={styles.review} onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (!busy) void save(review); }}>
          <label>{review === "approve-marks" ? "Reviewer note (optional)" : "Correction note"}<textarea rows={2} value={note} disabled={busy} maxLength={255}
            required={review === "return-marks"} minLength={review === "return-marks" ? 5 : undefined} onChange={(e) => setNote(e.target.value)} /></label>
          <div className={styles.actions}><button type="button" className={shared.receiptButton} disabled={busy} onClick={() => { setReview(null); setNote(""); }}>Cancel</button>
            <button type="submit" className={shared.generate} disabled={busy}>{review === "approve-marks" ? "Confirm approval" : "Send correction note"}</button></div>
        </form>}
        {show("review")}
        {detail.events.length ? <ol className={styles.events}>{detail.events.map((event, index) => <li key={index}><strong>{event.event}</strong><small>{event.actor} · {event.createdAt}</small><p>{event.note}</p></li>)}</ol>
          : <p>No audit events yet.</p>}
      </div>
    </section>}
  </section>;
}
