"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpenCheck, ClipboardList, Download, FileSpreadsheet, LockKeyhole, Printer, RefreshCw, Save, Search, ShieldCheck, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { TabulationDetail, TabulationDirectory, TabulationRecord, TabulationRow } from "@/lib/exam-tabulation";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-tabulation-view.module.css";

const endpoint = "/api/exam-management/tabulation-sheet/for-particular-exam";
const emptyDirectory: TabulationDirectory = { exams: [], sheets: [], userRole: "", summary: { drafts: 0, official: 0, missingPending: 0, supplementary: 0, total: 0 } };
const contains = (query: string, values: string[]) => values.some((value) => value.toLowerCase().includes(query.trim().toLowerCase()));

async function request<T>(suffix = "", body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + suffix, {
    cache: "no-store", signal, ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "The tabulation request could not be completed.");
  return payload as T;
}

function printable(record: TabulationRecord) {
  if (!record.snapshot) return false;
  const popup = window.open("", "_blank");
  if (!popup) return false;
  const safe = (value: unknown) => String(value ?? "").replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] || character);
  const { sheet, snapshot } = record;
  const columns = ["Student", "Admission", "Section / roll", "Marks", "Max", "Percentage", "Grade", "Outcome"];
  const rows = snapshot.rows.map((row) => [row.fullName, row.admissionNo, [row.section, row.rollNumber].filter(Boolean).join(" · "), row.obtained ?? "—",
    sheet.maxMarks, row.percentage === null ? "—" : row.percentage + "%", row.grade, row.missing ? "Not Entered" : row.entryStatus || row.result]);
  popup.opener = null;
  popup.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${safe(sheet.sheetNo)} · Exam tabulation</title>
    <style>body{font:13px Arial,sans-serif;color:#15353d;margin:26px}h1{font-size:21px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #d0e0e2;padding:7px;text-align:left;overflow-wrap:anywhere}th{background:#eaf4f1}tr{break-inside:avoid}thead{display:table-header-group}</style></head><body>
    <h1>${safe(sheet.sheetNo)} · ${safe(sheet.status)} · v${sheet.version}</h1>
    <p>${safe([sheet.examName, sheet.examType, sheet.className, sheet.subjectName, sheet.campus].filter(Boolean).join(" · "))}</p>
    <p>Internal tabulation record · ${sheet.status === "Official" ? `Approved by ${safe(sheet.approvedBy)} on ${safe(sheet.approvedAt)}` : "Draft working copy"}.</p>
    <p>${snapshot.entered} of ${snapshot.total} marks entered · ${snapshot.missing} missing · ${snapshot.passCount} passed · ${snapshot.failCount} failed</p>
    <table><thead><tr>${columns.map((column) => `<th>${column}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${safe(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></body></html>`);
  popup.document.close();
  popup.focus();
  popup.print();
  return true;
}

export default function ExamTabulationView() {
  const campus = useCampusValue();
  return <Workspace key={campus} campus={campus} />;
}

function Workspace({ campus }: { campus: string }) {
  const [directory, setDirectory] = useState(emptyDirectory);
  const [ready, setReady] = useState(false);
  const [detail, setDetail] = useState<TabulationDetail | null>(null);
  const [examId, setExamId] = useState(0);
  const [record, setRecord] = useState<TabulationRecord | null>(null);
  const [search, setSearch] = useState("");
  const [examStatus, setExamStatus] = useState("");
  const [sheetQuery, setSheetQuery] = useState("");
  const [sheetStatus, setSheetStatus] = useState("");
  const [studentQuery, setStudentQuery] = useState("");
  const [outcome, setOutcome] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [note, setNote] = useState("");
  const previewRef = useRef<HTMLElement>(null);
  const jump = useRef(false);

  const load = useCallback(async (id: number, refreshDirectory: boolean, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      if (refreshDirectory) {
        const data = await request<TabulationDirectory>("", undefined, signal);
        if (signal?.aborted) return;
        setDirectory(data);
        setReady(true);
        if (id && !data.exams.some((exam) => exam.id === id)) {
          setExamId(0);
          setDetail(null);
          setError("This exam is unavailable in the current campus.");
          return;
        }
      }
      if (id) {
        const result = await request<TabulationDetail>(`?examId=${id}`, undefined, signal);
        if (!signal?.aborted) setDetail(result);
      }
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "The exam sheets could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const id = Number(new URLSearchParams(window.location.search).get("examId"));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setExamId(id > 0 && Number.isSafeInteger(id) ? id : 0);
    void load(id > 0 && Number.isSafeInteger(id) ? id : 0, true, controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!detail || !jump.current) return;
    jump.current = false;
    previewRef.current?.focus({ preventScroll: true });
    previewRef.current?.scrollIntoView({ block: "start" });
  }, [detail]);

  const selectExam = (id: number) => {
    if (id === examId && detail) {
      previewRef.current?.focus({ preventScroll: true });
      previewRef.current?.scrollIntoView({ block: "start" });
      return;
    }
    jump.current = true;
    setExamId(id);
    setDetail(null);
    setStudentQuery("");
    setOutcome("");
    void load(id, false);
  };

  const openSheet = async (id: number) => {
    setBusy(true);
    setDialogError("");
    setError("");
    setNote("");
    try {
      setRecord(await request<TabulationRecord>(`?sheetId=${id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The saved sheet could not be loaded.");
    } finally {
      setBusy(false);
    }
  };

  const changeSheet = async (kind: "generate-draft" | "approve-sheet", id: number) => {
    setBusy(true);
    setError("");
    setDialogError("");
    setNote("");
    try {
      const result = await request<{ message: string; sheetId: number }>("", { kind, ...(kind === "generate-draft" ? { examId: id } : { sheetId: id }) });
      setNote(result.message);
      await load(examId, true);
      if (record) setRecord(await request<TabulationRecord>(`?sheetId=${result.sheetId}`));
    } catch (err) {
      const message = err instanceof Error ? err.message : "The action failed.";
      if (record) setDialogError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const exportSheet = async (id: number) => {
    setBusy(true);
    setDialogError("");
    try {
      const result = await request<{ csv: string; filename: string }>("", { kind: "export", sheetId: id });
      const url = URL.createObjectURL(new Blob(["\uFEFF", result.csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNote("Internal CSV exported.");
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "The sheet could not be exported.");
    } finally {
      setBusy(false);
    }
  };

  const disabled = loading || busy;
  const exams = directory.exams.filter((exam) => (!examStatus || exam.status === examStatus) &&
    contains(search, [exam.name, exam.examNo, exam.className, exam.subjectName, exam.campus]));
  const sheets = directory.sheets.filter((sheet) => (!sheetStatus || sheet.status === sheetStatus) &&
    contains(sheetQuery, [sheet.sheetNo, sheet.examName, sheet.examNo, sheet.className, sheet.subjectName]));
  const metrics = [
    ["Draft sheets", directory.summary.drafts, FileSpreadsheet], ["Official sheets", directory.summary.official, ShieldCheck],
    ["Drafts with missing marks", directory.summary.missingPending, ClipboardList], ["Supplementary sheets", directory.summary.supplementary, BookOpenCheck],
  ] as const;
  const visibleRows = detail?.preview.rows.filter((row) => contains(studentQuery, [row.fullName, row.admissionNo, row.section, row.rollNumber]) &&
    (!outcome || (outcome === "Missing" && row.missing) || (outcome === "Special" && row.entryStatus) || row.result === outcome)) ?? [];
  const draft = detail?.sheets.find((sheet) => sheet.status === "Draft");

  return <section className={`${base.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${styles.hero}`}>
      <div className={base.heroCopy}><p className={base.eyebrow}><FileSpreadsheet size={17} /> Exam management</p>
        <h1>Exam Tabulation Sheet</h1>
        <p>Review marks and grades for an individual exam, then save and approve an internal snapshot.</p>
        <div className={base.heroActions}>
          <button className={base.heroPrimary} type="button" disabled={disabled} onClick={() => { setNote(""); void load(examId, true); }}>
            <RefreshCw size={15} className={loading ? base.spin : undefined} /> Refresh
          </button>
          <a className={`${base.secondary} ${styles.heroLink}`} href="#tabulation-archive">Saved sheets <ArrowRight size={15} /></a>
        </div>
      </div>
      <div className={styles.art} aria-hidden="true"><div><FileSpreadsheet size={44} /></div><span><LockKeyhole size={27} /></span></div>
    </header>
    {error && <p className={base.error} role="alert">{error}</p>}
    {note && <p className={base.notice} role="status">{note}</p>}
    <div className={styles.metrics} aria-label="Tabulation workload">{metrics.map(([label, count, Icon]) => (
      <div key={label}><span><Icon size={17} /></span><div><small>{label}</small><strong>{count}</strong></div></div>
    ))}</div>

    <section className={base.panel} aria-labelledby="tabulation-exams">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
        <h2 id="tabulation-exams">Exam directory</h2><p>Open an exam to see its live marks and saved versions.</p>
      </div></div><span className={base.campus}>{campus || "All campuses"}</span></div>
      <div className={styles.filters}>
        <label className={base.search}><Search size={15} /><input type="search" aria-label="Search exams" placeholder="Exam, class, or subject" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <select aria-label="Filter exams by status" value={examStatus} onChange={(event) => setExamStatus(event.target.value)}>
          <option value="">All exam statuses</option>{[...new Set(directory.exams.map((exam) => exam.status))].map((status) => <option key={status}>{status}</option>)}
        </select>
      </div>
      {exams.length ? <ul className={styles.examList}>{exams.map((exam) => (
        <li key={exam.id}><button type="button" aria-label={`Open ${exam.name}`} aria-pressed={examId === exam.id} disabled={disabled} onClick={() => selectExam(exam.id)}>
          <span><strong>{exam.name}</strong><small>{[exam.examNo, exam.assessmentDate].filter(Boolean).join(" · ")}</small></span>
          <span><strong>{[exam.className, exam.subjectName].filter(Boolean).join(" · ")}</strong><small>{[exam.campus, exam.coordinator].filter(Boolean).join(" · ")}</small></span>
          <span className={styles.rowBadges}>{exam.examType === "Supplementary" && <span className={styles.supp}>Supplementary</span>}<span className={base.badge} data-status={exam.status}>{exam.status}</span><ArrowRight size={14} /></span>
        </button></li>
      ))}</ul> : <div className={base.empty}>{loading ? <p>Loading exams…</p> : directory.exams.length ? <p>No exams match these filters.</p> : ready ? <>
        <p>No exams are ready for tabulation in this campus.</p><Link href="/exam-management/exam-list">Open Exam List <ArrowRight size={14} /></Link>
      </> : <p>Refresh to retry loading exams.</p>}</div>}
    </section>

    {detail && <section className={base.panel} tabIndex={-1} ref={previewRef} aria-labelledby="tabulation-live">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><FileSpreadsheet size={18} /></span><div>
        <h2 id="tabulation-live">{detail.exam.name} · Live preview</h2><p>{[detail.exam.className, detail.exam.subjectName, detail.exam.sectionNames, detail.exam.assessmentDate].filter(Boolean).join(" · ")}</p>
      </div></div>{detail.exam.examType === "Supplementary" && <span className={styles.supp}>Supplementary</span>}</div>
      <div className={styles.liveFacts}>
        <span><b>{detail.preview.entered}/{detail.preview.total}</b> entered</span><span><b>{detail.preview.missing}</b> missing</span>
        <span><b>{detail.preview.passCount}</b> passed</span><span><b>{detail.preview.failCount}</b> failed</span><span><b>{detail.preview.specialCount}</b> special statuses</span>
        <span>Maximum <b>{detail.exam.maxMarks}</b> · Pass <b>{detail.exam.passMarks}</b></span>
      </div>
      <div className={styles.filters}>
        <label className={base.search}><Search size={15} /><input type="search" aria-label="Search student results" placeholder="Student, admission, or roll" value={studentQuery} onChange={(event) => setStudentQuery(event.target.value)} /></label>
        <select aria-label="Filter student results" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
          <option value="">All outcomes</option>{["Missing", "Special", "Pass", "Fail"].map((item) => <option key={item}>{item}</option>)}
        </select>
      </div>
      {visibleRows.length ? <ResultsTable rows={visibleRows} max={detail.exam.maxMarks} label="Live student results" /> :
        <p className={base.empty}>{detail.preview.rows.length ? "No students match these filters." : "This exam has no students in its roster."}</p>}
      <p className={styles.rule}>{detail.scaleApproved ? `Approved scale: ${detail.scaleName}` : detail.scaleName || "Grades appear when the exam’s grading scale is approved."}</p>
      <div className={`${base.actions} ${styles.sectionActions}`}>
        <Link className={base.secondary} href={`/exam-management/marks-entry?examId=${examId}`}>Open Marks Entry <ArrowRight size={14} /></Link>
        <button className={styles.primary} type="button" disabled={disabled || !detail.canGenerate || !detail.preview.total}
          onClick={() => void changeSheet("generate-draft", examId)}><Save size={14} /> {draft ? "Refresh draft sheet" : detail.sheets.length ? "Generate next draft" : "Generate draft sheet"}</button>
        {draft && <button className={base.secondary} type="button" disabled={disabled} onClick={() => void openSheet(draft.id)}>Review draft <ArrowRight size={14} /></button>}
      </div>
    </section>}

    <section id="tabulation-archive" className={base.panel} aria-labelledby="tabulation-sheets">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><LockKeyhole size={17} /></span><div>
        <h2 id="tabulation-sheets">Saved sheets</h2><p>Official versions preserve the rows reviewed at approval.</p>
      </div></div></div>
      <div className={styles.filters}>
        <label className={base.search}><Search size={15} /><input type="search" aria-label="Search saved sheets" placeholder="Sheet number, exam, or class" value={sheetQuery} onChange={(event) => setSheetQuery(event.target.value)} /></label>
        <select aria-label="Filter saved sheets by status" value={sheetStatus} onChange={(event) => setSheetStatus(event.target.value)}>
          <option value="">All sheet statuses</option><option>Draft</option><option>Official</option>
        </select>
      </div>
      {sheets.length ? <ul className={styles.archive}>{sheets.map((sheet) => (
        <li key={sheet.id}><div><strong>{sheet.sheetNo} · v{sheet.version}</strong><small>{[sheet.examName, sheet.subjectName, sheet.campus].filter(Boolean).join(" · ")}</small></div>
          <div className={styles.rowBadges}>{sheet.examType === "Supplementary" && <span className={styles.supp}>Supplementary</span>}
            <span className={base.badge} data-status={sheet.status === "Official" ? "Approved" : "Draft"}>{sheet.status}</span></div>
          <span>{sheet.enteredCount}/{sheet.rowCount} entered · {sheet.missingCount} missing</span>
          <button className={base.secondary} type="button" disabled={disabled} aria-label={`View ${sheet.sheetNo}`} onClick={() => void openSheet(sheet.id)}>View sheet <ArrowRight size={14} /></button>
        </li>
      ))}</ul> : <p className={base.empty}>{loading ? "Loading saved sheets…" : directory.sheets.length ? "No sheets match these filters." : "No tabulation sheets have been saved."}</p>}
    </section>

    {record && <SheetDialog record={record} busy={busy} error={dialogError} note={note}
      canApprove={record.canApprove} canRefresh={record.canRefresh}
      close={() => { setRecord(null); setDialogError(""); }} print={() => {
        if (!printable(record)) setDialogError("Allow pop-ups to open the printable sheet.");
      }} download={() => void exportSheet(record.sheet.id)} refresh={() => void changeSheet("generate-draft", record.sheet.examId)}
      approve={() => {
        if (window.confirm("Approve this reviewed draft as an official sheet?")) void changeSheet("approve-sheet", record.sheet.id);
      }} />}
  </section>;
}

function ResultsTable({ rows, max, label }: { rows: TabulationRow[]; max: number; label: string }) {
  return <div className={styles.tableWrap}><table className={styles.results} aria-label={label}>
    <thead><tr><th>Student</th><th>Section / roll</th><th>Marks</th><th>Percentage</th><th>Grade</th><th>Outcome</th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.studentId} data-missing={row.missing}>
      <th scope="row"><strong>{row.fullName}</strong><small>{row.admissionNo}</small></th>
      <td data-label="Section / roll">{[row.section, row.rollNumber].filter(Boolean).join(" · ") || "—"}</td>
      <td data-label="Marks">{row.obtained ?? "—"} / {max}</td>
      <td data-label="Percentage">{row.percentage === null ? "—" : `${row.percentage}%`}</td>
      <td data-label="Grade">{row.grade}</td>
      <td data-label="Outcome"><span className={base.badge} data-status={row.missing || row.result === "Fail" ? "Pending" : row.result === "Pass" ? "Approved" : ""}>
        {row.missing ? "Not Entered" : row.entryStatus || row.result}</span></td>
    </tr>)}</tbody>
  </table></div>;
}

function SheetDialog({ record, busy, error, note, canApprove, canRefresh, close, print, download, refresh, approve }: {
  record: TabulationRecord; busy: boolean; error: string; note: string; canApprove: boolean; canRefresh: boolean;
  close: () => void; print: () => void; download: () => void; refresh: () => void; approve: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const { sheet, snapshot } = record;
  return <dialog ref={dialog} className={`${base.dialog} ${styles.dialog}`} aria-labelledby="tabulation-sheet-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
    <header className={base.dialogHead}><h2 id="tabulation-sheet-title">{sheet.sheetNo} · {sheet.status} · v{sheet.version}</h2>
      <button className={base.iconButton} type="button" aria-label="Close sheet" onClick={close} disabled={busy}><X size={17} /></button></header>
    <div className={base.dialogBody}>
      <p>{[sheet.examName, sheet.examType, sheet.className, sheet.subjectName, sheet.campus].filter(Boolean).join(" · ")}</p>
      <p className={sheet.status === "Official" ? base.notice : styles.rule}>{sheet.status === "Official" ?
        `Approved by ${sheet.approvedBy} · ${sheet.approvedAt}` : "Internal draft working copy. Review the saved rows before approving."}</p>
      {error && <p className={base.error} role="alert">{error}</p>}
      {note && <p className={base.notice} role="status">{note}</p>}
      {snapshot ? <><p>{snapshot.entered} of {snapshot.total} entered · {snapshot.missing} missing · {snapshot.passCount} passed · {snapshot.failCount} failed</p>
        <ResultsTable rows={snapshot.rows} max={sheet.maxMarks} label="Saved sheet rows" /></> : <p className={base.empty}>This sheet has no saved rows.</p>}
      <div className={base.dialogActions}>
        {snapshot && <button className={base.secondary} type="button" onClick={print} disabled={busy}><Printer size={14} /> Print sheet</button>}
        {snapshot && record.canExport && <button className={base.secondary} type="button" onClick={download} disabled={busy}><Download size={14} /> Export CSV</button>}
        {sheet.status === "Draft" && canRefresh && <button className={base.secondary} type="button" onClick={refresh} disabled={busy}><RefreshCw size={14} /> Refresh draft</button>}
        {sheet.status === "Draft" && canApprove && snapshot && <button className={styles.primary} type="button" onClick={approve} disabled={busy}><ShieldCheck size={15} /> Approve sheet</button>}
      </div>
    </div>
  </dialog>;
}
