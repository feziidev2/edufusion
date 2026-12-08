"use client";

import Link from "next/link";
import { ArrowDown, ArrowRight, BarChart3, BookOpenCheck, ClipboardCheck, FileDown, FileSpreadsheet, History, RefreshCw, Search, ShieldCheck, UserMinus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCampusValue } from "@/lib/campus-context";
import { emptyExamReportFilters, type ExamReport, type ExamReportDetail, type ExamReportFilters } from "@/lib/exam-report-types";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import styles from "./exam-reports-view.module.css";

const endpoint = "/api/exam-management/exam-reports";
const asPercent = (value: number | null | undefined) => value == null ? "—" : `${value}%`;

async function read<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${endpoint}?${params}`, { cache: "no-store", signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The exam report could not be loaded.");
  return data;
}

export default function ExamReportsView() {
  const campus = useCampusValue();
  return <Workspace key={campus} campus={campus} />;
}

function Workspace({ campus }: { campus: string }) {
  const [filters, setFilters] = useState<ExamReportFilters>(emptyExamReportFilters);
  const [applied, setApplied] = useState<ExamReportFilters>(emptyExamReportFilters);
  const [report, setReport] = useState<ExamReport | null>(null);
  const [detail, setDetail] = useState<ExamReportDetail | null>(null);
  const [searchStudent, setSearchStudent] = useState("");
  const [studentOutcome, setStudentOutcome] = useState("");
  const [busy, setBusy] = useState<"report" | "detail" | "export" | null>("report");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  const detailSection = useRef<HTMLElement>(null);
  const focusDetail = useRef(false);

  const load = useCallback(async (next: ExamReportFilters, keepExam?: number) => {
    controller.current?.abort();
    const nextRequest = new AbortController();
    controller.current = nextRequest;
    const { signal } = nextRequest;
    setBusy("report");
    setError("");
    setNotice("");
    if (!keepExam) setDetail(null);
    try {
      const data = await read<ExamReport>(new URLSearchParams(next), signal);
      if (signal.aborted) return;
      setReport(data);
      setApplied(next);
      if (keepExam && data.rows.some((exam) => exam.id === keepExam)) {
        const refreshed = await read<ExamReportDetail>(new URLSearchParams({ examId: String(keepExam) }), signal);
        if (!signal.aborted) setDetail(refreshed);
      } else setDetail(null);
    } catch (err) {
      if (!signal.aborted) {
        setDetail(null);
        setError(err instanceof Error ? err.message : "Exam reports could not be loaded.");
      }
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(emptyExamReportFilters);
    return () => controller.current?.abort();
  }, [load]);

  useEffect(() => {
    if (detail && focusDetail.current) {
      focusDetail.current = false;
      detailSection.current?.focus();
    }
  }, [detail]);

  const open = async (id: number) => {
    if (detail?.exam.id === id) {
      detailSection.current?.focus();
      return;
    }
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const { signal } = next;
    setBusy("detail");
    setError("");
    setNotice("");
    setDetail(null);
    setSearchStudent("");
    setStudentOutcome("");
    try {
      const nextDetail = await read<ExamReportDetail>(new URLSearchParams({ examId: String(id) }), signal);
      if (signal.aborted) return;
      focusDetail.current = true;
      setDetail(nextDetail);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "The exam details could not be loaded.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  };

  const download = async (kind: "summary" | "students" | "history") => {
    if (!report?.canExport || busy) return;
    if (kind !== "summary" && !detail) return;
    const params = kind === "summary" ? new URLSearchParams(applied) : new URLSearchParams({ examId: String(detail?.exam.id) });
    params.set("export", kind);
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const { signal } = next;
    setBusy("export");
    setNotice("");
    setError("");
    try {
      const response = await fetch(`${endpoint}?${params}`, { cache: "no-store", signal });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error || "The CSV could not be exported.");
      }
      const file = await response.blob();
      if (signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] || "exam-report.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice("CSV downloaded.");
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "The CSV could not be exported.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  };

  const update = <K extends keyof ExamReportFilters,>(key: K, value: ExamReportFilters[K]) =>
    setFilters((current) => ({ ...current, [key]: value }));
  const apply = (event: FormEvent) => { event.preventDefault(); void load(filters); };
  const totals = report?.summary;
  const metrics = [
    { label: "Exam records", value: totals?.exams, hint: totals ? `${totals.published} published or locked` : "", icon: FileSpreadsheet },
    { label: "Marking completion", value: asPercent(totals?.completion), hint: totals ? `${totals.completed} of ${totals.roster} roster entries` : "", icon: ClipboardCheck },
    { label: "Absent candidates", value: totals?.absent, hint: totals ? `${totals.missing} marks missing` : "", icon: UserMinus },
    { label: "Official pass rate", value: asPercent(totals?.passRate), hint: totals ? `${totals.passed} of ${totals.evaluated} evaluated` : "", icon: BarChart3 },
  ];
  const rows = report?.rows ?? [];
  const studentTerm = searchStudent.trim().toLowerCase();
  const students = detail?.students.filter((student) => (!studentOutcome || student.result === studentOutcome) &&
    [student.name, student.admission, student.roll, student.section].some((part) => part.toLowerCase().includes(studentTerm))) ?? [];
  const outcomes = [...new Set(detail?.students.map((student) => student.result) ?? [])].sort();
  const highestGradeCount = Math.max(1, ...(report?.grades.map((grade) => grade.count) ?? []));
  const exportButton = (kind: "summary" | "students" | "history", label: string, disabled = false) =>
    report?.canExport && <button type="button" className={base.secondary} disabled={!!busy || disabled} onClick={() => void download(kind)}><FileDown size={15} />{label}</button>;

  return <section className={`${base.workspace} ${tabulation.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${tabulation.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><FileSpreadsheet size={17} /> Exam management</p>
        <h1>Exam Reports</h1>
        <p>Review marking progress, published outcomes and recheck history across your exams.</p>
        <div className={base.heroActions}>
          <button className={base.heroPrimary} type="button" disabled={!!busy} onClick={() => void load(applied, detail?.exam.id)}>
            <RefreshCw size={15} className={busy === "report" ? base.spin : undefined} /> {busy === "report" ? "Refreshing…" : "Refresh"}
          </button>
          <a className={`${base.secondary} ${tabulation.heroLink}`} href="#exam-report-filters">Report filters <ArrowDown size={15} /></a>
        </div>
      </div>
      <div className={tabulation.art} aria-hidden="true"><div><FileSpreadsheet size={44} /></div><span><BarChart3 size={25} /></span></div>
    </header>
    {error && <p className={base.error} role="alert">{error}</p>}
    {notice && <p className={base.notice} role="status">{notice}</p>}
    <div className={tabulation.metrics} aria-label="Exam report totals">
      {metrics.map(({ label, value, hint, icon: Icon }) => <div key={label}><span><Icon size={17} aria-hidden="true" /></span>
        <div><small>{label}</small><strong>{value ?? "—"}</strong>{hint && <small className={styles.metricHint}>{hint}</small>}</div></div>)}
    </div>
    <div className={styles.policy}><span className={base.icon}><ShieldCheck size={18} /></span><div>
      <b>Exam publication rules</b><p>Published and locked exams contribute grades and pass rates. Other exam records show marking progress.</p>
    </div></div>

    <section className={base.panel} id="exam-report-filters" aria-labelledby="exam-report-filter-heading">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><Search size={18} /></span><div>
        <h2 id="exam-report-filter-heading">Report filters</h2><p>Filter exam records for the selected campus.</p>
      </div></div><span className={base.campus}>{campus || "All campuses"}</span></div>
      <form className={styles.filterForm} onSubmit={apply}>
        <label><span id="exam-report-session">Academic session</span><select aria-labelledby="exam-report-session" value={filters.session} onChange={(event) => update("session", event.target.value)}>
          <option value="">All sessions</option>{report?.options.sessions.map((option) => <option key={option}>{option}</option>)}
        </select></label>
        <label><span id="exam-report-class">Class</span><select aria-labelledby="exam-report-class" value={filters.className} onChange={(event) => update("className", event.target.value)}>
          <option value="">All classes</option>{report?.options.classes.map((option) => <option key={option}>{option}</option>)}
        </select></label>
        <label><span id="exam-report-subject">Subject</span><select aria-labelledby="exam-report-subject" value={filters.subject} onChange={(event) => update("subject", event.target.value)}>
          <option value="">All subjects</option>{report?.options.subjects.map((option) => <option key={option}>{option}</option>)}
        </select></label>
        <label><span id="exam-report-outcome">Outcome view</span><select aria-labelledby="exam-report-outcome" value={filters.outcome} onChange={(event) => update("outcome", event.target.value as ExamReportFilters["outcome"])}>
          <option value="all">All exam activity</option><option value="published">Published outcomes</option><option value="recheck">Exams with a recheck</option>
        </select></label>
        <label className={styles.search}><span>Exam search</span><input type="search" maxLength={160} placeholder="Exam name or code" value={filters.search} onChange={(event) => update("search", event.target.value)} /></label>
        <div className={base.actions}>
          <button className={tabulation.primary} type="submit" disabled={!!busy}>Apply filters</button>
          <button className={base.secondary} type="button" disabled={!!busy} onClick={() => { setFilters(emptyExamReportFilters); void load(emptyExamReportFilters); }}>Reset</button>
        </div>
      </form>
    </section>

    <section className={base.panel} aria-labelledby="exam-outcomes-heading" aria-busy={busy === "report"}>
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
        <h2 id="exam-outcomes-heading">Exam outcomes</h2><p>Open a record for student results and recheck details.</p>
      </div></div>{exportButton("summary", "Export summary CSV", !rows.length)}</div>
      {report?.capped && <p className={tabulation.rule}>Showing the latest 250 matching exams. Narrow your filters to include older records in the report or export.</p>}
      {rows.length ? <div className={tabulation.tableWrap}>
        <table className={tabulation.results} aria-label="Exam outcomes">
          <thead><tr><th scope="col">Exam</th><th scope="col">Class / subject</th><th scope="col">Publication</th><th scope="col">Completed</th><th scope="col">Absent</th><th scope="col">Official pass rate</th><th scope="col">Open</th></tr></thead>
          <tbody>{rows.map((exam) => <tr key={exam.id}>
            <th scope="row"><strong>{exam.name}</strong><small>{[exam.reference, exam.date].filter(Boolean).join(" · ")}</small></th>
            <td data-label="Class / subject">{[exam.className, exam.subject].filter(Boolean).join(" · ")}<small>{[exam.session, exam.campus].filter(Boolean).join(" · ")}</small></td>
            <td data-label="Publication"><span className={base.badge} data-status={exam.released ? "Published" : "Draft"}>{exam.status}</span>
              <small>{exam.rechecks ? `v${exam.version} · ${exam.rechecks} recheck(s)` : exam.released ? `v${exam.version}` : "Internal"}</small></td>
            <td data-label="Completed">{exam.completed} / {exam.roster}<small>{exam.missing} missing</small></td>
            <td data-label="Absent">{exam.absent}</td>
            <td data-label="Official pass rate">{asPercent(exam.passRate)}{exam.released && <small>{exam.passed} passed · {exam.failed} failed</small>}</td>
            <td data-label="Open"><button className={base.secondary} type="button" aria-label={`Open ${exam.name}`} aria-pressed={detail?.exam.id === exam.id} disabled={!!busy} onClick={() => void open(exam.id)}>Details <ArrowRight size={14} /></button></td>
          </tr>)}</tbody>
        </table>
      </div> : <div className={base.empty}><p>{busy === "report" ? "Loading exam reports…" : report ? "No exams match these filters." : "Refresh to try loading the report again."}</p></div>}
    </section>

    {busy === "detail" && <p className={base.notice} role="status">Loading exam details…</p>}
    {detail && <section className={base.panel} ref={detailSection} tabIndex={-1} aria-labelledby="exam-report-detail">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><ClipboardCheck size={18} /></span><div>
        <h2 id="exam-report-detail">{detail.exam.name} · Student results</h2><p>{[detail.exam.reference, detail.exam.className, detail.exam.subject, `Marks v${detail.exam.version}`].filter(Boolean).join(" · ")}</p>
      </div></div><div className={base.actions}>{exportButton("students", "Full roster CSV", !detail.students.length)}
        <button type="button" className={base.secondary} disabled={!!busy} onClick={() => setDetail(null)}>Close details</button>
      </div></div>
      <div className={tabulation.liveFacts}>
        <span>{detail.exam.completed} completed</span><span>{detail.exam.missing} missing</span><span>{detail.exam.absent} absent</span>
        <span>{detail.exam.exempt} exempt</span><span>{detail.exam.withheld} withheld</span>
        {!detail.exam.released && <span>Internal · {detail.exam.status}</span>}
      </div>
      <div className={tabulation.filters}>
        <label className={base.search}><Search size={15} /><input aria-label="Search student results" type="search" placeholder="Student, admission, roll or section" value={searchStudent} onChange={(event) => setSearchStudent(event.target.value)} /></label>
        <select aria-label="Filter student results" value={studentOutcome} onChange={(event) => setStudentOutcome(event.target.value)}>
          <option value="">All student statuses</option>{outcomes.map((outcome) => <option key={outcome}>{outcome}</option>)}
        </select>
      </div>
      {students.length ? <div className={tabulation.tableWrap}><table className={tabulation.results} aria-label="Student exam results">
        <thead><tr><th scope="col">Student</th><th scope="col">Section / roll</th><th scope="col">Marks</th><th scope="col">Percentage</th><th scope="col">Grade</th><th scope="col">Result or status</th></tr></thead>
        <tbody>{students.map((student) => <tr key={student.id} data-missing={student.result === "Not entered"}>
          <th scope="row"><strong>{student.name}</strong><small>{student.admission}</small></th>
          <td data-label="Section / roll">{[student.section, student.roll].filter(Boolean).join(" · ") || "—"}</td>
          <td data-label="Marks">{student.marks === null ? "—" : `${student.marks} / ${detail.exam.maxMarks}`}</td>
          <td data-label="Percentage">{asPercent(student.percentage)}</td>
          <td data-label="Grade">{student.grade || "—"}</td>
          <td data-label="Result or status">{student.result}</td>
        </tr>)}</tbody>
      </table></div> : <p className={base.empty}>{detail.students.length ? "No students match these filters." : "No students are assigned to this exam roster."}</p>}
      <details className={styles.history} key={detail.exam.id}>
        <summary><History size={16} /><span>Recheck history</span><small>{detail.history.length} {detail.history.length === 1 ? "entry" : "entries"}{detail.historyCapped ? " shown" : ""}</small></summary>
        {detail.history.length ? <>
          <div className={styles.historyActions}>{exportButton("history", "Recheck history CSV")}</div>
          <ol>{detail.history.map((row) => <li key={`${row.kind}-${row.id}`}>
            <strong>{row.title}</strong><span>{[row.date, row.actor].filter(Boolean).join(" · ")}</span><p>{row.note}</p>
          </li>)}</ol>
        </> : <p>No recheck activity is recorded for this exam.</p>}
      </details>
    </section>}

    <div className={styles.insights}>
      <section className={base.panel} aria-labelledby="exam-subject-rates">
        <div className={base.heading}><span className={base.icon}><BarChart3 size={18} /></span><div>
          <h2 id="exam-subject-rates">Subject performance</h2><p>Pass rate and average across evaluated results.</p>
        </div></div>
        {report?.subjects.length ? <div className={tabulation.tableWrap}><table className={tabulation.results} aria-label="Published subject performance">
          <thead><tr><th scope="col">Subject</th><th scope="col">Exams</th><th scope="col">Evaluated</th><th scope="col">Pass rate</th><th scope="col">Average</th></tr></thead>
          <tbody>{report.subjects.map((subject) => <tr key={subject.name}>
            <th scope="row">{subject.name}</th><td data-label="Exams">{subject.exams}</td><td data-label="Evaluated">{subject.evaluated}</td>
            <td data-label="Pass rate">{asPercent(subject.passRate)}</td><td data-label="Average">{asPercent(subject.average)}</td>
          </tr>)}</tbody>
        </table></div> : <p className={base.empty}>No published subject outcomes in this view.</p>}
      </section>
      <section className={base.panel} aria-labelledby="exam-grade-distribution">
        <div className={base.heading}><span className={base.icon}><BarChart3 size={18} /></span><div>
          <h2 id="exam-grade-distribution">Grade distribution</h2><p>Grades from published or locked exams.</p>
        </div></div>
        {report?.grades.length ? <ul className={styles.gradeList}>{report.grades.map(({ name, count }) => <li key={name}>
          <strong>{name}</strong><meter max={highestGradeCount} value={count} aria-label={`Grade ${name}`} /><span>{count}</span>
        </li>)}</ul> : <p className={base.empty}>No evaluated grades in this view.</p>}
      </section>
    </div>
    {report && !rows.length && !error && <Link className={styles.examListLink} href="/exam-management/exam-list">Open Exam List <ArrowRight size={15} /></Link>}
  </section>;
}

