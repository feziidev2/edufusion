"use client";

import { Activity, ArrowDown, BarChart3, BookOpen, CheckCircle2, ChevronDown, ClipboardList, Download, Filter, MapPin, RefreshCw, Search, Users, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import { reportCsvCell } from "@/lib/report-format";
import type { TestReport, TestReportDetail, TestReportFilters, TestReportRow } from "@/lib/test-report-types";
import styles from "./test-reports-view.module.css";

const API = "/api/test-management/test-reports";
const EMPTY_FILTERS: TestReportFilters = { test: "", term: "", className: "", subjectName: "", status: "" };
const filterFields = [
  { key: "term", options: "terms", label: "Term", all: "All terms" },
  { key: "className", options: "classes", label: "Class", all: "All classes" },
  { key: "subjectName", options: "subjects", label: "Subject", all: "All subjects" },
  { key: "status", options: "statuses", label: "Status", all: "All statuses" },
] as const;
const percent = (value: number | null) => value === null ? "—" : value + "%";

async function getReport<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(API + "?" + params, { cache: "no-store", signal });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Reports could not be loaded.");
  return payload as T;
}

function saveReport(rows: TestReportRow[]) {
  const csv = [
    ["Test", "Class", "Subject", "Term", "Date", "Status", "Roster", "Entered", "Missing", "Absent", "Exempt", "Withheld", "Pass", "Fail", "PassRate%", "Avg%", "Test number", "Campus"],
    ...rows.map((test) => [
      test.name, test.className, test.subjectName, test.term, test.assessmentDate, test.status, test.rosterCount,
      test.enteredCount, test.missingCount, test.absentCount, test.exemptCount, test.withheldCount,
      test.passCount, test.failCount, test.passRate ?? "", test.avgPercentage ?? "", test.testNo, test.campus,
    ]),
  ].map((row) => row.map((cell) => reportCsvCell(String(cell))).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "test-reports.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openResults() {
  const section = document.getElementById("test-report-details");
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}

export default function TestReportsView() {
  const campus = useCampusValue();
  return <TestReportsWorkspace key={campus} campus={campus} />;
}

function TestReportsWorkspace({ campus }: { campus: string }) {
  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [report, setReport] = useState<TestReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openTest, setOpenTest] = useState<number | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (filters: TestReportFilters) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    setOpenTest(null);

    try {
      const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value.trim()));
      const payload = await getReport<TestReport>(params, signal);
      if (!signal.aborted) setReport(payload);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Reports could not be loaded.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(EMPTY_FILTERS);
    return () => request.current?.abort();
  }, [load]);

  const summary = report?.summary;
  const grades = Object.entries(summary?.gradeDistribution ?? {}).sort(([a], [b]) => a === "—" ? 1 : b === "—" ? -1 : a.localeCompare(b));
  const gradedEntries = grades.reduce((total, [, count]) => total + count, 0);
  const subjects = report?.subjectPerformance ?? [];
  const applied = report?.applied ?? EMPTY_FILTERS;
  const hasFilters = Object.values(draft).some(Boolean) || Object.values(applied).some(Boolean);
  const metrics = [
    { label: "Tests", value: summary?.totalTests ?? "—", icon: ClipboardList, tone: "blue" },
    { label: "Published", value: summary?.publishedTests ?? "—", icon: CheckCircle2, tone: "green" },
    { label: "Missing marks", value: summary?.missingMarks ?? "—", icon: TriangleAlert, tone: "amber" },
    { label: "Evaluated entries", value: summary?.evaluatedStudents ?? "—", icon: Users, tone: "purple" },
    { label: "Pass rate", value: percent(summary?.overallPassRate ?? null), icon: Activity, tone: "teal" },
  ];

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div className={styles.intro}>
          <p className={styles.eyebrow}><BarChart3 size={15} /> Test management</p>
          <h1>Test reports</h1>
          <p>Track missing marks, compare subject performance, and review the results behind each test.</p>
          <div className={styles.heroActions}>
            <button className={styles.heroPrimary} type="button" onClick={openResults}>View test results <ArrowDown size={15} /></button>
            <button className={styles.heroSecondary} type="button" disabled={loading} onClick={() => void load(applied)}>
              <RefreshCw size={15} className={loading ? styles.spin : undefined} /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true"><div className={styles.orbit} /><div className={styles.chartCard}><i /><i /><i /><i /></div><div className={styles.artTile}><Activity size={29} /></div></div>
      </header>

      <section className={styles.panel} aria-labelledby="test-report-filter-title">
        <div className={styles.panelHead}>
          <div className={styles.heading}><span className={styles.icon}><Filter size={18} /></span><h2 id="test-report-filter-title">Report filters</h2></div>
          <span className={styles.campus}><MapPin size={14} />{campus || "All campuses"}</span>
        </div>
        <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); void load(draft); }}>
          <div className={styles.filterField}>
            <label htmlFor="reports-search">Test</label>
            <span className={styles.search}><Search size={15} /><input id="reports-search" type="search" placeholder="Name or test number"
              value={draft.test} onChange={(event) => setDraft({ ...draft, test: event.target.value })} maxLength={150} /></span>
          </div>
          {filterFields.map((field) => (
            <div className={styles.filterField} key={field.key}>
              <label htmlFor={`reports-${field.key}`}>{field.label}</label>
              <select id={`reports-${field.key}`} value={draft[field.key]} onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}>
                <option value="">{field.all}</option>
                {report?.filters[field.options].map((value) => <option key={value}>{value}</option>)}
              </select>
            </div>
          ))}
          <div className={styles.formActions}>
            <button className={styles.primary} type="submit" disabled={loading}>Apply filters</button>
            <button className={styles.secondary} type="button" disabled={!hasFilters || loading} onClick={() => { setDraft(EMPTY_FILTERS); void load(EMPTY_FILTERS); }}>Reset</button>
          </div>
        </form>
      </section>

      {error && <p role="alert" className={styles.error}>{error} {report ? "Showing the last loaded results." : ""}</p>}
      <div aria-busy={loading} className={styles.report}>
        {loading && <p className={styles.loading} role="status">Loading test reports…</p>}
        <section className={styles.metrics} aria-label="Report summary">
          {metrics.map(({ label, value, icon: Icon, tone }) => (
            <div className={styles.metric} key={label} data-tone={tone}>
              <span className={styles.metricIcon}><Icon size={18} /></span>
              <div><small>{label}</small><strong>{value}</strong></div>
            </div>
          ))}
        </section>

        {report && (
          <div className={styles.overview}>
            <section className={styles.panel} aria-labelledby="test-report-grades-title">
              <div className={styles.panelHead}><div className={styles.heading}><span className={styles.icon}><BarChart3 size={18} /></span><h2 id="test-report-grades-title">Grade distribution</h2></div></div>
              {gradedEntries ? (
                <ul className={styles.bars}>
                  {grades.map(([grade, count]) => (
                    <li key={grade} className={styles.gradeRow}>
                      <span>{grade === "—" ? "Unassigned" : grade}</span>
                      <div className={styles.track} aria-hidden="true"><i style={{ width: (count / gradedEntries * 100) + "%" }} /></div>
                      <strong>{count.toLocaleString()}</strong>
                    </li>
                  ))}
                </ul>
              ) : <p className={styles.empty}>Grades will appear when marks are evaluated.</p>}
            </section>
            <section className={styles.panel} aria-labelledby="test-report-subjects-title">
              <div className={styles.panelHead}><div className={styles.heading}><span className={styles.icon}><BookOpen size={18} /></span><h2 id="test-report-subjects-title">Subject performance</h2></div></div>
              {subjects.length ? (
                <div className={styles.subjects}>
                  <div className={styles.subjectHeader} aria-hidden="true"><span>Subject</span><span>Pass rate</span><span>Avg score</span></div>
                  <ul className={styles.bars}>
                    {subjects.map((subject) => (
                      <li key={subject.subject} className={styles.subjectRow}>
                        <div><strong>{subject.subject || "Unassigned subject"}</strong><small>{subject.tests} {subject.tests === 1 ? "test" : "tests"} · {subject.pass}/{subject.entered} passed</small></div>
                        <div><strong aria-label={`Pass rate ${percent(subject.passRate)}`}>{percent(subject.passRate)}</strong>
                          {subject.passRate !== null && <div className={styles.track} aria-hidden="true"><i style={{ width: subject.passRate + "%" }} /></div>}
                        </div>
                        <strong aria-label={`Average score ${percent(subject.avgPercentage)}`}>{percent(subject.avgPercentage)}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : <p className={styles.empty}>No subjects match the current filters.</p>}
            </section>
          </div>
        )}

        <section className={styles.panel} id="test-report-details" tabIndex={-1} aria-labelledby="test-report-results-title">
          <div className={styles.panelHead}>
            <div className={styles.heading}>
              <span className={styles.icon}><ClipboardList size={19} /></span>
              <div><h2 id="test-report-results-title">Results by test</h2><p>Pass rates use entered marks. Open a test to see missing marks and exclusions.</p></div>
            </div>
            <button type="button" className={styles.secondary} disabled={loading || Boolean(error) || !report?.perTest.length}
              onClick={() => { if (report?.perTest.length) saveReport(report.perTest); }}><Download size={15} /> Export CSV</button>
          </div>
          {report?.truncated && <p className={styles.notice}>Showing the most recent 500 matching tests. Narrow the filters to report on a smaller group.</p>}
          {report?.perTest.length ? (
            <ul className={styles.testList}>
              {report.perTest.map((test) => (
                <li key={test.id} className={styles.testCard}>
                  <button className={styles.test} type="button" disabled={loading || Boolean(error)} aria-expanded={openTest === test.id}
                    aria-controls={openTest === test.id ? `report-detail-${test.id}` : undefined}
                    aria-label={`Details for ${test.name} (${test.testNo})`}
                    onClick={() => setOpenTest(openTest === test.id ? null : test.id)}>
                    <span className={styles.testName}><strong>{test.name}</strong><small>{[test.testNo, test.assessmentDate, test.campus].filter(Boolean).join(" · ")}</small></span>
                    <span className={styles.testClass}><strong>{[test.className, test.subjectName].filter(Boolean).join(" · ") || "—"}</strong><small>{test.term}</small></span>
                    <span className={styles.testCoverage}><strong>{test.enteredCount}/{test.rosterCount}</strong><small>Entered marks</small></span>
                    <span className={styles.testRate}><strong>{percent(test.passRate)}</strong><small>Pass rate</small></span>
                    <span className={styles.testAction}><span className={styles.status} data-result={test.status}>{test.status}</span><ChevronDown size={16} /></span>
                  </button>
                  {openTest === test.id && <TestDetail test={test} />}
                </li>
              ))}
            </ul>
          ) : <p className={styles.empty}>{loading ? "Loading results…" : error ? "Refresh to try again." : "No tests match the current filters."}</p>}
        </section>
      </div>
    </section>
  );
}

function TestDetail({ test }: { test: TestReportRow }) {
  const [data, setData] = useState<TestReportDetail | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ testId: String(test.id) });
    getReport<TestReportDetail>(params, signal)
      .then((payload) => { if (!signal.aborted) setData(payload); })
      .catch((err) => { if (!signal.aborted) setError(err instanceof Error ? err.message : "Test detail could not be loaded."); });
    return () => controller.abort();
  }, [test.id, attempt]);

  return (
    <div className={styles.detail} id={`report-detail-${test.id}`} aria-busy={!data && !error}>
      {error ? (
        <div className={styles.detailError}><p role="alert">{error}</p><button className={styles.secondary} type="button" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Retry</button></div>
      ) : data ? (
        <>
          <dl className={styles.breakdown}>
            {[
              ["Missing", data.test.missingCount], ["Absent", data.test.absentCount], ["Exempt", data.test.exemptCount],
              ["Withheld", data.test.withheldCount], ["Pass", data.test.passCount], ["Fail", data.test.failCount],
              ["Avg score", percent(data.test.avgPercentage)],
            ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          {data.students.length ? (
            <div className={styles.studentList}>
              <table className={styles.studentTable} aria-label={`${test.name} student results`}>
                <thead><tr><th scope="col">Student</th><th scope="col">Marks</th><th scope="col">Score</th><th scope="col">Grade</th><th scope="col">Result</th></tr></thead>
                <tbody>{data.students.map((student) => (
                  <tr key={student.id}>
                    <th scope="row"><strong>{student.name}</strong><small>{[student.admissionNo, student.section, student.rollNumber ? `Roll ${student.rollNumber}` : ""].filter(Boolean).join(" · ")}</small></th>
                    <td>{student.marks ?? "—"}</td><td>{percent(student.percentage)}</td><td>{student.grade}</td>
                    <td><span className={styles.status} data-result={student.result}>{student.result}</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className={styles.empty}>No active students are assigned to this test’s class and sections.</p>}
        </>
      ) : <p className={styles.empty} role="status">Loading student results…</p>}
    </div>
  );
}
