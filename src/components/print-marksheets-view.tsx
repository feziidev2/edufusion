"use client";

import Image from "next/image";
import { ArrowDown, ArrowRight, BookOpenCheck, CalendarDays, FileCheck2, FileText, MapPin, Printer, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import styles from "./print-marksheets-view.module.css";

type Test = {
  id: number; testNo: string; name: string; className: string; sectionNames: string;
  subjectName: string; passMarks: number; assessmentDate: string; status: string;
  academicYearName: string; term: string; campus: string;
};
type Student = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  gender: string; dateOfBirth: string; guardianName: string; obtained: number | null;
  maxMarks: number; percentage: number | null; grade: string; entryStatus: string;
  classRemarks: string; strengths: string; improvements: string;
};
type MarksheetData = {
  test: Test; students: Student[]; school: { name: string; logo: string };
  isOfficial: boolean; verificationCode: string;
};

const API = "/api/test-management/print-marksheets/for-particular-test";
const official = (test: Test) => test.status === "Published" || test.status === "Locked";
const filters = [
  { value: "all", label: "All tests" },
  { value: "official", label: "Official" },
  { value: "draft", label: "Draft" },
] as const;

async function getData<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(API + path, { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Marksheets could not be loaded.");
  return payload as T;
}

function focusSection(id: string) {
  const section = document.getElementById(id);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}

export default function PrintMarksheetsView() {
  const campus = useCampusValue();
  return <MarksheetWorkspace key={campus} campus={campus} />;
}

function MarksheetWorkspace({ campus }: { campus: string }) {
  const [tests, setTests] = useState<Test[]>([]);
  const [data, setData] = useState<MarksheetData | null>(null);
  const [testId, setTestId] = useState<number | null>(null);
  const [studentId, setStudentId] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]["value"]>("all");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<"tests" | "preview" | null>("tests");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const paper = useRef<HTMLDivElement>(null);
  const jumpToPreview = useRef(false);

  const load = useCallback(async (action: "tests" | "preview", id: number | null = null) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(action);
    setError("");
    setData(null);
    setTestId(id);
    try {
      if (action === "tests") {
        const list = await getData<{ tests: Test[] }>("", signal);
        if (signal.aborted) return;
        setTests(list.tests);
        if (id !== null && !list.tests.some((test) => test.id === id)) {
          setTestId(null);
          setStudentId("");
          setError("The selected test is no longer available. Choose another test.");
          return;
        }
      }
      if (id !== null) {
        const sheet = await getData<MarksheetData>("?testId=" + id, signal);
        if (signal.aborted) return;
        setStudentId((previous) => sheet.students.some((student) => String(student.studentId) === previous) ? previous : "");
        setData(sheet);
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Marksheets could not be loaded.");
    } finally {
      if (!signal.aborted) setPending(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load("tests");
    return () => request.current?.abort();
  }, [load]);

  useEffect(() => {
    if (data && jumpToPreview.current) {
      jumpToPreview.current = false;
      focusSection("particular-marksheet-preview");
    }
  }, [data]);

  const openTest = (test: Test) => {
    if (data?.test.id === test.id) {
      focusSection("particular-marksheet-preview");
      return;
    }
    setStudentId("");
    jumpToPreview.current = true;
    void load("preview", test.id);
  };

  const searchTerm = search.trim().toLowerCase();
  const visibleTests = tests.filter((test) =>
    (filter === "all" || (filter === "official") === official(test)) &&
    [test.name, test.testNo, test.className, test.subjectName, test.sectionNames, test.campus]
      .some((field) => field.toLowerCase().includes(searchTerm)),
  );
  const officialCount = tests.filter(official).length;
  const students = data?.students.filter((student) => !studentId || String(student.studentId) === studentId) ?? [];

  const print = async () => {
    const area = paper.current;
    if (!area || !students.length || pending) return;
    await Promise.all(Array.from(area.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
    if (area === paper.current && !request.current?.signal.aborted) window.print();
  };

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><BookOpenCheck size={15} /> Test management</p>
          <h1>Print test marksheets</h1>
          <p>Choose a test, review the results for one student or the whole roster, then print or save a PDF.</p>
          <div className={styles.actions}>
            <button className={styles.heroPrimary} type="button" onClick={() => focusSection("particular-marksheet-tests")}>
              Browse tests <ArrowDown size={15} />
            </button>
            <button className={styles.heroSecondary} type="button" onClick={() => void load("tests", testId)} disabled={pending !== null}>
              <RefreshCw size={15} className={pending === "tests" ? styles.spin : undefined} /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.illustration} aria-hidden="true">
          <div className={styles.orbit} />
          <div className={styles.paper}><FileCheck2 size={26} /><i /><i /><i /></div>
          <div className={styles.printTile}><Printer size={26} /></div>
        </div>
      </header>

      {error && <div role="alert" className={styles.error}>{error}</div>}

      <section className={styles.panel} id="particular-marksheet-tests" tabIndex={-1} aria-busy={pending === "tests"}>
        <div className={styles.panelHeader}>
          <div className={styles.heading}>
            <span className={styles.panelIcon}><FileText size={21} /></span>
            <div><h2>Choose a test</h2><p>Published and locked tests produce official copies. Earlier stages print with a draft watermark.</p></div>
          </div>
          <span className={styles.campus}><MapPin size={15} /> {campus || "All campuses"}</span>
        </div>
        <div className={styles.filters}>
          <label className={styles.search}>
            <Search size={17} />
            <input aria-label="Search tests" type="search" value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by test, class, or subject" />
          </label>
          <div className={styles.segmented} role="group" aria-label="Filter by publication status">
            {filters.map((item) => (
              <button key={item.value} type="button" aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>
                {item.label} <span>{item.value === "all" ? tests.length : item.value === "official" ? officialCount : tests.length - officialCount}</span>
              </button>
            ))}
          </div>
        </div>
        {visibleTests.length ? (
          <ul className={styles.testList}>
            {visibleTests.map((test) => (
              <li key={test.id}>
                <button className={styles.test} type="button" aria-pressed={testId === test.id}
                  onClick={() => openTest(test)} disabled={pending === "tests"} aria-label={"Preview " + test.name + " (" + test.testNo + ")"}>
                  <span className={styles.testIdentity}><strong>{test.name}</strong><small>{test.testNo}</small></span>
                  <span className={styles.testSubject}><strong>{test.className || "Class unavailable"}</strong><small>{test.subjectName || "—"}</small></span>
                  <span className={styles.date}><CalendarDays size={14} />{test.assessmentDate || "Date unavailable"}</span>
                  <span className={styles.testAction}>
                    <span className={styles.status} data-official={official(test)}>{test.status}</span>
                    <ArrowRight size={17} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty} role="status">
            {pending === "tests" ? "Loading tests…" : tests.length ? "No tests match these filters." : error ? "Refresh to try loading the test list again." : "No tests are available for the selected campus."}
          </p>
        )}
        {pending === "preview" && <p className={styles.empty} role="status">Loading marksheets…</p>}
      </section>

      {data && (
        <section className={styles.panel} id="particular-marksheet-preview" tabIndex={-1}>
          <div className={styles.panelHeader}>
            <div className={styles.heading}>
              <span className={styles.panelIcon}><FileCheck2 size={21} /></span>
              <div>
                <h2>Marksheet preview</h2>
                <p>{[data.test.name, data.test.className, data.test.subjectName].filter(Boolean).join(" · ")}</p>
              </div>
            </div>
            <span className={styles.status} data-official={data.isOfficial}>{data.isOfficial ? "Official copy" : "Draft preview"}</span>
          </div>
          {data.students.length ? (
            <>
              <div className={styles.previewTools}>
                <div className={styles.studentControl}>
                  <label htmlFor="particular-marksheet-student">Students</label>
                  <select id="particular-marksheet-student" value={studentId} onChange={(event) => setStudentId(event.target.value)}>
                    <option value="">All students ({data.students.length})</option>
                    {data.students.map((student) => (
                      <option key={student.studentId} value={student.studentId}>{student.fullName} ({student.admissionNo})</option>
                    ))}
                  </select>
                </div>
                <div className={styles.printControls}>
                  <span aria-live="polite">{students.length} {students.length === 1 ? "marksheet" : "marksheets"}</span>
                  <button className={styles.printButton} type="button" disabled={!students.length || pending !== null} onClick={() => void print()}>
                    <Printer size={16} /> Print / Save PDF
                  </button>
                </div>
              </div>
              <div className={styles.printArea} ref={paper}>
                {students.map((student) => <Marksheet data={data} student={student} key={student.studentId} />)}
              </div>
            </>
          ) : <p className={styles.empty}>This test has no active students in its assigned class and sections.</p>}
        </section>
      )}
    </section>
  );
}

function Marksheet({ data, student }: { data: MarksheetData; student: Student }) {
  const { test, school, isOfficial } = data;
  const result = student.obtained === null ? student.entryStatus : student.obtained >= test.passMarks ? "Pass" : "Fail";
  const marks = student.obtained ?? "—";
  const percentage = student.percentage === null ? "—" : student.percentage + "%";
  const details = [
    ["Admission no.", student.admissionNo], ["Roll no.", student.rollNumber],
    ["Class / section", [test.className, student.section].filter(Boolean).join(" / ")],
    ["Assessment date", test.assessmentDate], ["Guardian", student.guardianName],
    ["Date of birth", student.dateOfBirth], ["Gender", student.gender], ["Test status", test.status],
  ];
  const remarks = [["Remarks", student.classRemarks], ["Strengths", student.strengths], ["Improvements", student.improvements]].filter(([, value]) => value);

  return (
    <article className={styles.sheet}>
      {!isOfficial && <span className={styles.watermark} aria-hidden="true">DRAFT</span>}
      <header className={styles.sheetHeader}>
        <div className={styles.school}>
          {school.logo ? <Image alt="" src={school.logo} width={45} height={45} loading="eager" unoptimized /> : <BookOpenCheck size={30} />}
          <div><strong>{school.name}</strong><small>{[test.campus, test.academicYearName, test.term].filter(Boolean).join(" · ")}</small></div>
        </div>
        <span className={styles.status} data-official={isOfficial}>{isOfficial ? test.status : "Draft copy"}</span>
      </header>
      <div className={styles.sheetTitle}>
        <h3>Student marksheet</h3>
        <p>{test.name} · {test.testNo}</p>
      </div>
      <p className={styles.studentName}>{student.fullName}</p>
      <dl className={styles.details}>
        {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}
      </dl>
      <table className={styles.marks}>
        <thead><tr><th scope="col">Subject</th><th scope="col">Max marks</th><th scope="col">Obtained</th><th scope="col">Percentage</th><th scope="col">Grade</th><th scope="col">Result</th></tr></thead>
        <tbody><tr><th scope="row">{test.subjectName || "—"}</th><td>{student.maxMarks}</td><td>{marks}</td><td>{percentage}</td><td>{student.grade}</td><td>{result}</td></tr></tbody>
        <tfoot><tr><th scope="row">Total</th><td>{student.maxMarks}</td><td>{marks}</td><td>{percentage}</td><td>{student.grade}</td><td>{result}</td></tr></tfoot>
      </table>
      {remarks.length > 0 && (
        <dl className={styles.remarks}>
          {remarks.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      )}
      <div className={styles.signatures}><span>Class teacher</span><span>Examination in-charge</span><span>Principal</span></div>
      <footer className={styles.reference}>
        {isOfficial ? <>Verification code <strong>{data.verificationCode}</strong></> : "Draft preview · Publish the test to issue an official marksheet."}
      </footer>
    </article>
  );
}
