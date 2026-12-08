"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowRight, BookOpenCheck, FileDown, FileSpreadsheet, Printer, RefreshCw, Search, ShieldCheck, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import { downloadMarksheets } from "./download-exam-marksheets";
import type { ExamPrintDetail, ExamPrintSource, ExamPrintStudent } from "@/lib/exam-print-marksheets";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import styles from "./exam-print-marksheets-view.module.css";

const endpoint = "/api/exam-management/print-marksheets/for-particular-exam";

async function load<T>(query: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Exam marksheets could not be loaded.");
  return payload;
}

export default function ExamPrintMarksheetsView() {
  const campus = useCampusValue();
  return <Workspace key={campus} campus={campus} />;
}

function Workspace({ campus }: { campus: string }) {
  const [exams, setExams] = useState<ExamPrintSource[]>([]);
  const [detail, setDetail] = useState<ExamPrintDetail | null>(null);
  const [selectedExam, setSelectedExam] = useState<number | null>(null);
  const [studentId, setStudentId] = useState("");
  const [signature, setSignature] = useState("physical");
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<"list" | "detail" | "pdf" | "print" | null>("list");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null);
  const preview = useRef<HTMLElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const jump = useRef(false);

  const refresh = useCallback(async (examId: number | null, list: boolean) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(list ? "list" : "detail");
    setError("");
    setNotice("");
    setDetail(null);
    setSelectedExam(examId);
    try {
      if (list) {
        const directory = await load<{ exams: ExamPrintSource[] }>("", signal);
        if (signal.aborted) return;
        setExams(directory.exams);
        if (examId !== null && !directory.exams.some((exam) => exam.id === examId)) {
          setSelectedExam(null);
          setStudentId("");
          throw new Error("The selected exam is no longer in this directory.");
        }
      }
      if (examId !== null) {
        const result = await load<ExamPrintDetail>(`?examId=${examId}`, signal);
        if (signal.aborted) return;
        setStudentId((current) => result.students.some((student) => String(student.id) === current) ? current : "");
        setDetail(result);
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Exam marksheets could not be loaded.");
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(null, true);
    return () => pending.current?.abort();
  }, [refresh]);

  useEffect(() => {
    if (!detail || !jump.current) return;
    jump.current = false;
    preview.current?.focus();
  }, [detail]);

  const needle = search.trim().toLowerCase();
  const visibleExams = exams.filter((exam) =>
    (!filter || (filter === "official") === exam.official) &&
    [exam.name, exam.examNo, exam.subjectName, exam.className, exam.term, exam.campus, exam.date].some((field) => field.toLowerCase().includes(needle)),
  );
  const selectedStudents = detail?.students.filter((student) => !studentId || String(student.id) === studentId) ?? [];
  const printable = selectedStudents.filter((student) => detail && (detail.exam.official ? student.eligible : student.result !== "Withheld"));
  const excluded = selectedStudents.length - printable.length;
  const ready = !busy && !!detail && printable.length > 0 && (!detail.exam.official || signature === "physical");
  const officialExams = exams.filter((exam) => exam.official).length;
  const metrics = [
    { label: "Published or locked", value: officialExams, icon: ShieldCheck },
    { label: "Internal previews", value: exams.length - officialExams, icon: FileSpreadsheet },
    { label: "Students in selected exam", value: detail?.students.length, icon: Users },
    { label: "Marksheets selected", value: detail ? printable.length : undefined, icon: Printer },
  ];

  const open = (examId: number) => {
    if (examId === detail?.exam.id) {
      preview.current?.focus();
      return;
    }
    jump.current = true;
    setStudentId("");
    void refresh(examId, false);
  };

  const output = async (kind: "pdf" | "print") => {
    const area = paper.current;
    if (!ready || !area || !detail) return;
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const { signal } = controller;
    setBusy(kind);
    setError("");
    setNotice("");
    try {
      // Recheck the release and the selected result before issuing a copy.
      const fresh = await load<ExamPrintDetail>(`?examId=${detail.exam.id}`, signal);
      if (signal.aborted) return;
      if (JSON.stringify(fresh) !== JSON.stringify(detail)) {
        setDetail(fresh);
        if (!fresh.students.some((student) => String(student.id) === studentId)) setStudentId("");
        setNotice("The exam or marksheet changed. Review the updated preview before creating a copy.");
        return;
      }
      await Promise.all(Array.from(area.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
      if (signal.aborted || area !== paper.current) return;
      if (kind === "print") {
        window.print();
      } else {
        const reference = detail.exam.examNo.replace(/[^a-z0-9_-]/gi, "-") || String(detail.exam.id);
        await downloadMarksheets(area, `${detail.exam.official ? "" : "draft-"}${reference}-marksheets.pdf`, signal);
        if (!signal.aborted) setNotice(`${printable.length} ${printable.length === 1 ? "marksheet" : "marksheets"} saved as PDF.`);
      }
    } catch (err) {
      if (!signal.aborted) {
        setError(err instanceof Error ? err.message : "The marksheets could not be created.");
      }
    } finally {
      if (!signal.aborted) setBusy(null);
    }
  };

  return <section className={`${base.workspace} ${tabulation.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${tabulation.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><FileSpreadsheet size={17} /> Exam management</p>
        <h1>Print exam marksheets</h1>
        <p>Review marks, grades and approved remarks for one student or the whole exam, then download a PDF or print.</p>
        <div className={base.heroActions}>
          <button className={base.heroPrimary} type="button" disabled={!!busy} onClick={() => void refresh(selectedExam, true)}>
            <RefreshCw size={15} className={busy === "list" ? base.spin : undefined} /> {busy === "list" ? "Refreshing…" : "Refresh"}
          </button>
          <a className={`${base.secondary} ${tabulation.heroLink}`} href="#exam-marksheet-directory">Browse exams <ArrowDown size={15} /></a>
        </div>
      </div>
      <div className={tabulation.art} aria-hidden="true"><div><FileSpreadsheet size={44} /></div><span><Printer size={25} /></span></div>
    </header>

    {error && <p className={base.error} role="alert">{error}</p>}
    {notice && <p className={base.notice} role="status">{notice}</p>}

    <div className={tabulation.metrics} aria-label="Marksheet totals">
      {metrics.map(({ label, value, icon: Icon }) => <div key={label}><span><Icon size={17} aria-hidden="true" /></span>
        <div><small>{label}</small><strong>{value ?? "—"}</strong></div></div>)}
    </div>

    <div className={styles.policy}>
      <span className={base.icon}><ShieldCheck size={18} /></span>
      <p><strong>Publication and signatures</strong><small>Published or locked results produce official copies for physical signing. Earlier copies carry a draft watermark.</small></p>
    </div>

    <section className={base.panel} id="exam-marksheet-directory" aria-labelledby="exam-print-exams" aria-busy={busy === "list"}>
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
        <h2 id="exam-print-exams">Exam directory</h2><p>Choose an exam to open its result roster.</p>
      </div></div><span className={base.campus}>{campus || "All campuses"} · {visibleExams.length} of {exams.length}</span></div>
      <div className={tabulation.filters}>
        <label className={base.search}><Search size={15} />
          <input aria-label="Search exams" type="search" placeholder="Exam, class, subject or code" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <select aria-label="Filter exams by publication" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="">All publication statuses</option><option value="official">Published or locked</option><option value="draft">Internal preview</option>
        </select>
      </div>
      {visibleExams.length ? <ul className={tabulation.examList}>
        {visibleExams.map((exam) => <li key={exam.id}><button type="button" aria-label={`Preview ${exam.name}`} aria-pressed={selectedExam === exam.id} disabled={!!busy} onClick={() => open(exam.id)}>
          <span><strong>{exam.name}</strong><small>{[exam.examNo, exam.date].filter(Boolean).join(" · ")}</small></span>
          <span><strong>{[exam.className, exam.subjectName].filter(Boolean).join(" · ")}</strong><small>{[exam.campus, exam.term].filter(Boolean).join(" · ")}</small></span>
          <span className={tabulation.rowBadges}><span className={base.badge} data-status={exam.official ? "Published" : "Draft"}>{exam.status}</span><ArrowRight size={15} /></span>
        </button></li>)}
      </ul> : <div className={base.empty}><p>{busy === "list" ? "Loading exams…" : exams.length ? "No exams match your filters." : error ? "Refresh to try again." : "No exams are available in this campus."}</p>
        {!busy && !error && !exams.length && <Link href="/exam-management/exam-list">Open Exam List <ArrowRight size={14} /></Link>}
      </div>}
    </section>

    {busy === "detail" && <p className={base.notice} role="status">Loading the exam roster…</p>}
    {detail && <section className={base.panel} tabIndex={-1} ref={preview} aria-labelledby="exam-print-results">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><FileSpreadsheet size={18} /></span><div>
        <h2 id="exam-print-results">Marksheet preview</h2>
        <p>{[detail.exam.name, detail.exam.className, detail.exam.subjectName].filter(Boolean).join(" · ")}</p>
      </div></div><span className={base.badge} data-status={detail.exam.official ? "Published" : "Draft"}>
        {detail.exam.official ? `Official · v${detail.version}` : "Internal draft"}
      </span></div>

      <div className={styles.controls}>
        <label><span id="exam-marksheet-student-label">Student</span><select aria-labelledby="exam-marksheet-student-label" value={studentId} disabled={!!busy} onChange={(event) => setStudentId(event.target.value)}>
          <option value="">All students ({detail.students.length})</option>
          {detail.students.map((student) => <option key={student.id} value={student.id}>{student.name} ({student.admissionNo})</option>)}
        </select></label>
        {detail.exam.official && <label><span id="exam-signature-label">Signature policy</span><select aria-labelledby="exam-signature-label" aria-describedby="exam-signature-note" value={signature} disabled={!!busy} onChange={(event) => setSignature(event.target.value)}>
          <option value="">Select a signature policy</option>
          <option value="physical">Physical signatures required</option>
          <option value="digital" disabled>Approved digital signature · unavailable</option>
        </select></label>}
      </div>
      {detail.exam.official && <p className={styles.smallNote} id="exam-signature-note">Digital signing requires an approved signing service. Physical copies include signature lines.</p>}

      {selectedStudents.length > 0 && <div className={tabulation.tableWrap}><table className={`${tabulation.results} ${styles.resultTable}`} aria-label="Student marksheet results">
        <thead><tr><th scope="col">Student</th><th scope="col">Marks</th><th scope="col">Grade / result</th><th scope="col">Position</th><th scope="col">Copy</th></tr></thead>
        <tbody>{selectedStudents.map((student) => <tr key={student.id}>
          <th scope="row"><strong>{student.name}</strong><small>{student.admissionNo} · {student.section || "—"}</small></th>
          <td data-label="Marks">{student.obtained === null ? "—" : `${student.obtained} / ${detail.exam.maxMarks}`}{student.percentage !== null && <small>{student.percentage}%</small>}</td>
          <td data-label="Grade / result">{student.grade} · {student.result}</td><td data-label="Position">{student.position ?? "—"}</td>
          <td data-label="Copy">{student.result === "Withheld" || (detail.exam.official && !student.eligible) ? "Unavailable" : detail.exam.official ? "Official" : "Draft"}</td>
        </tr>)}</tbody>
      </table></div>}

      <div className={styles.output} aria-live="polite">
        <div><strong>{printable.length} {printable.length === 1 ? "marksheet" : "marksheets"} selected</strong>
          {excluded > 0 && <small>{excluded} unavailable for output. Check the result status above.</small>}
          {!detail.students.length && <small>This exam has no students in its assigned roster.</small>}
        </div>
        <div className={base.actions}>
          <button className={base.secondary} disabled={!ready} type="button" onClick={() => void output("print")}><Printer size={15} /> Print</button>
          <button className={tabulation.primary} disabled={!ready} type="button" onClick={() => void output("pdf")}><FileDown size={15} /> {busy === "pdf" ? "Creating PDF…" : "Download PDF"}</button>
        </div>
      </div>

      {printable.length > 0 && (!detail.exam.official || signature === "physical") && <div className={styles.printArea} ref={paper}>
        {printable.map((student) => <Marksheet key={student.id} detail={detail} student={student} />)}
      </div>}
    </section>}
  </section>;
}

function Marksheet({ detail, student }: { detail: ExamPrintDetail; student: ExamPrintStudent }) {
  const { exam, school } = detail;
  const fields = [
    ["Admission no.", student.admissionNo], ["Roll no.", student.rollNumber],
    ["Class / section", [exam.className, student.section].filter(Boolean).join(" / ")], ["Exam date", exam.date],
    ...(detail.template === "detailed" ? [["Campus", exam.campus], ["Session", exam.academicYear], ["Term", exam.term], ["Pass marks", String(exam.passMarks)]] : []),
  ];
  return <article className={styles.sheet} data-template={detail.template}>
    <header className={styles.sheetHeader}>
      <div>{school.logo && <Image src={school.logo} width={48} height={48} unoptimized alt="" />}
        <span><strong>{school.name}</strong><small>{[exam.campus, exam.academicYear, exam.term].filter(Boolean).join(" · ")}</small></span>
      </div>
      <b data-official={exam.official}>{exam.official ? `Published result · v${detail.version}` : "Draft · Internal use"}</b>
    </header>
    <h3>Exam marksheet</h3>
    <p className={styles.examTitle}>{exam.name} · {exam.examNo}</p>
    <p className={styles.student}>{student.name}</p>
    <dl className={styles.facts}>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}</dl>
    <table className={styles.marks}>
      <thead><tr><th scope="col">Subject</th><th scope="col">Maximum</th><th scope="col">Obtained</th><th scope="col">Grade</th></tr></thead>
      <tbody><tr><th scope="row">{exam.subjectName || "—"}</th><td>{exam.maxMarks}</td><td>{student.obtained ?? "—"}</td><td>{student.grade}</td></tr></tbody>
    </table>
    <div className={styles.sheetResult}>
      <div><small>Percentage</small><strong>{student.percentage === null ? "—" : `${student.percentage}%`}</strong></div>
      <div><small>Result</small><strong>{student.result}</strong></div>
      {student.position !== null && <div><small>Published position</small><strong>{student.position}</strong></div>}
    </div>
    {!!student.remarks.length && <dl className={styles.remarks}>{student.remarks.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {exam.official ? <footer className={styles.signatures}><span>Class teacher</span><span>Exam coordinator</span><span>Principal</span></footer> :
      <p className={styles.draftStamp}>DRAFT — INTERNAL USE</p>}
  </article>;
}


