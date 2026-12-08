"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardList, Eye, GraduationCap, Layers3, Pencil, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import shared from "./detailed-income-report-view.module.css";
import styles from "./assign-grades-particular-view.module.css";

type Band = { grade: string; minPct: string; maxPct: string; label: string; isPass: boolean };
type Scale = { id: number; name: string; version: string; isActive: boolean; bands: (Omit<Band, "minPct" | "maxPct"> & { id: number; minPct: number; maxPct: number })[] };
type Test = { id: number; testNo: string; name: string; className: string; subjectName: string; maxMarks: number; status: string; isArchived: boolean };
type Data = { tests: Test[]; scales: Scale[]; userRole: string };
type Grade = {
  studentId: number; admissionNo: string; studentName: string; marks: number | null; percentage: number | null; entryStatus: string;
  calculatedGrade: string; finalGrade: string; isOverride: boolean; overrideReason: string; overrideBy: string; overrideAt: string;
};
type Detail = { test: Test; assignment: { scaleId: number; approved: boolean; approvedBy: string } | null; assignedScale: Scale | null; studentGrades: Grade[] };
type Result = { marks: number | string; percentage: number | null; grade: string; label?: string; pass: boolean };
type Feedback = { area: "test" | "scale" | "preview" | "override"; message: string; error?: boolean };

const endpoint = "/api/test-management/assign-grades/for-particular-test";
const emptyBand: Band = { grade: "", minPct: "", maxPct: "", label: "", isPass: true };
const emptyScale = { name: "", version: "v1", description: "", bands: [{ ...emptyBand, minPct: "0", maxPct: "100" }] };
const emptyOverride = { studentId: "", finalGrade: "", reason: "" };

async function request<T>(testId = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + (testId ? "?testId=" + encodeURIComponent(testId) : ""), body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  } : { cache: "no-store", signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The grading request could not be completed.");
  return result;
}

export default function AssignGradesParticularView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingTest, setLoadingTest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState("");
  const [scaleId, setScaleId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [form, setForm] = useState(emptyScale);
  const [marks, setMarks] = useState("0, 25, 50, 75, 100");
  const [max, setMax] = useState("100");
  const [results, setResults] = useState<Result[] | null>(null);
  const [override, setOverride] = useState(emptyOverride);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const writing = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await request<Data>("", undefined, signal);
      if (!signal?.aborted) setData(result);
    } catch (error) {
      if (!signal?.aborted) setFeedback({ area: "test", message: (error as Error).message, error: true });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Fetch test and scale options on mount.
    void load(controller.signal);
    return () => { controller.abort(); detailRequest.current?.abort(); };
  }, [load]);

  async function loadTest(id: string, reset: boolean) {
    detailRequest.current?.abort();
    if (reset) { setDetail(null); setScaleId(""); setResults(null); setOverride(emptyOverride); }
    setLoadingTest(Boolean(id));
    if (!id) return;
    const controller = new AbortController();
    detailRequest.current = controller;
    try {
      const result = await request<Detail>(id, undefined, controller.signal);
      if (controller.signal.aborted) return;
      setDetail(result);
      if (reset) {
        setScaleId(result.assignment ? String(result.assignment.scaleId) : "");
        setMax(String(result.test.maxMarks));
        setMarks([...new Set([0, result.test.maxMarks / 2, result.test.maxMarks])].join(", "));
      }
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ area: "test", message: (error as Error).message, error: true });
    } finally {
      if (!controller.signal.aborted) setLoadingTest(false);
    }
  }

  async function perform<T extends { message?: string }>(area: Feedback["area"], body: object, complete: (result: T) => void | Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await request<T>("", body);
      await complete(result);
      if (result.message) setFeedback({ area, message: result.message });
    } catch (error) {
      setFeedback({ area, message: (error as Error).message, error: true });
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function changeBand(index: number, field: keyof Band, value: string | boolean) {
    setForm((previous) => ({ ...previous, bands: previous.bands.map((band, position) => position === index ? { ...band, [field]: value } : band) }));
  }

  function saveScale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform<{ scaleId: number; message: string }>("scale", { kind: "save-scale", ...form }, async (result) => {
      setScaleId(String(result.scaleId));
      setResults(null);
      setForm(emptyScale);
      await load();
    });
  }

  const admin = data?.userRole === "admin";
  const frozen = detail?.test.isArchived || ["Published", "Locked"].includes(detail?.test.status || "");
  const approved = Boolean(detail?.assignment?.approved);
  const scale = data?.scales.find((item) => String(item.id) === scaleId) || (String(detail?.assignedScale?.id) === scaleId ? detail?.assignedScale : undefined);
  const eligible = detail?.studentGrades.filter((grade) => grade.marks !== null && grade.calculatedGrade);
  const overrideStudent = eligible?.find((grade) => String(grade.studentId) === override.studentId);
  const show = (area: Feedback["area"]) => feedback?.area === area && <p className={styles.notice} data-error={Boolean(feedback.error)} role={feedback.error ? "alert" : "status"}>{feedback.message}</p>;

  return <section className={shared.page + " " + styles.page}>
    <header className={shared.hero + " " + styles.hero}>
      <div>
        <p className={shared.eyebrow}><GraduationCap size={17} />{page.module}</p>
        <h1>{page.title}</h1>
        <p className={shared.intro}>Set a grading scale for a test, preview sample marks, and review the grades from Marks Entry.</p>
        <div className={shared.actions}>
          <a className={shared.jump} href="#grade-test"><ClipboardList size={16} />Select test</a>
          <a className={shared.export} href="#grade-preview"><Eye size={15} />Marks preview</a>
          <button className={shared.export} type="button" disabled={loading || busy || loadingTest} onClick={() => {
            setFeedback(null); void Promise.all([load(), loadTest(selection, false)]);
          }}><RefreshCw size={15} />Refresh</button>
        </div>
      </div>
      <div className={shared.heroSummary}><span className={shared.heroIcon}><Layers3 size={19} /></span>
        <div><p>Selected test</p><strong>{detail?.test.name || "Choose a test"}</strong><small>{detail ? [detail.test.testNo, detail.test.status].join(" · ") : "Scale settings and student grades appear here"}</small></div>
      </div>
    </header>

    <section id="grade-test" className={shared.transactions} aria-labelledby="grade-test-title">
      <div className={shared.tableHeading}><div><h2 id="grade-test-title">Test and scale assignment</h2><p>{frozen ? "This test is read-only." : "Approval freezes the scale for this test."}</p></div>
        <Link className={shared.receiptButton} href="/test-management/test-list">Test List</Link></div>
      <div className={styles.body}>
        <div className={styles.fields}>
          <label>Test<select value={selection} disabled={loading || busy} onChange={(event) => { setFeedback(null); setSelection(event.target.value); void loadTest(event.target.value, true); }}>
            <option value="">Choose a test</option>{data?.tests.map((test) => <option key={test.id} value={test.id}>{test.name} · {test.testNo} · {test.className}{test.isArchived ? " (archived)" : ""}</option>)}</select></label>
          <label>Grading scale<select value={scaleId} disabled={loading || busy || loadingTest} onChange={(event) => { setScaleId(event.target.value); setResults(null); }}>
            <option value="">Choose a scale</option>{data?.scales.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.version}</option>)}
            {detail?.assignedScale && !detail.assignedScale.isActive && <option value={detail.assignedScale.id}>{detail.assignedScale.name} · {detail.assignedScale.version} (archived)</option>}</select></label>
        </div>
        {loadingTest && <p role="status">Loading the selected test…</p>}
        {detail && <dl className={styles.facts}>
          <div><dt>Maximum marks</dt><dd>{detail.test.maxMarks}</dd></div>
          <div><dt>Assigned scale</dt><dd>{detail.assignedScale ? detail.assignedScale.name + " · " + detail.assignedScale.version : "Unassigned"}</dd></div>
          <div><dt>Approval</dt><dd>{approved ? "Approved by " + detail.assignment?.approvedBy : detail.assignment ? "Pending approval" : "Awaiting assignment"}</dd></div>
        </dl>}
        {scale && <details className={styles.bandsPreview}><summary>View {scale.bands.length} grading bands</summary>
          <ul>{scale.bands.map((band) => <li key={band.id}><b>{band.grade}</b><span>{band.minPct}%–{band.maxPct}%</span><span>{band.isPass ? "Pass" : "Fail"}</span></li>)}</ul></details>}
        {admin && <div className={styles.actions}>
          <button className={shared.receiptButton} type="button" disabled={!detail || !scale?.isActive || frozen || approved || busy || loadingTest || detail.assignment?.scaleId === scale.id}
            onClick={() => void perform("test", { kind: "assign-scale", testId: selection, scaleId }, () => loadTest(selection, false))}>Assign scale to test</button>
          <button className={shared.generate} type="button" disabled={!detail?.assignedScale?.isActive || frozen || approved || busy || loadingTest}
            onClick={() => void perform("test", { kind: "approve-scale", testId: selection }, () => loadTest(selection, false))}><CheckCircle2 size={15} />Approve assigned scale</button>
        </div>}
        {show("test")}
      </div>
    </section>

    {admin && <section className={shared.transactions} aria-labelledby="create-grading-scale">
      <div className={shared.tableHeading}><div><h2 id="create-grading-scale">Create a grading scale</h2><p>Cover 0% to 100% in steps of 0.01%. Adjacent bands can end at 59.99% and start at 60%.</p></div></div>
      <form className={styles.body} onSubmit={saveScale}>
        <fieldset className={styles.fields} disabled={busy}>
          <label>Scale name<input required maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <label>Version<input maxLength={40} value={form.version} onChange={(event) => setForm({ ...form, version: event.target.value })} /></label>
          <label>Description (optional)<input maxLength={255} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
        </fieldset>
        <div className={styles.bandList}>{form.bands.map((band, index) => <fieldset className={styles.band} disabled={busy} key={index}>
          <legend>Band {index + 1}</legend>
          <label>Grade<input required maxLength={12} value={band.grade} onChange={(event) => changeBand(index, "grade", event.target.value)} /></label>
          <label>Min %<input required type="number" min="0" max="100" step=".01" value={band.minPct} onInput={(event) => changeBand(index, "minPct", event.currentTarget.value)} /></label>
          <label>Max %<input required type="number" min="0" max="100" step=".01" value={band.maxPct} onInput={(event) => changeBand(index, "maxPct", event.currentTarget.value)} /></label>
          <label>Label (optional)<input maxLength={60} value={band.label} onChange={(event) => changeBand(index, "label", event.target.value)} /></label>
          <label>Outcome<select value={band.isPass ? "pass" : "fail"} onChange={(event) => changeBand(index, "isPass", event.target.value === "pass")}><option value="pass">Pass</option><option value="fail">Fail</option></select></label>
          <button className={shared.receiptButton} type="button" disabled={form.bands.length === 1} aria-label={"Remove band " + (index + 1)}
            onClick={() => setForm({ ...form, bands: form.bands.filter((_, position) => position !== index) })}><Trash2 size={15} /></button>
        </fieldset>)}</div>
        <div className={styles.actions}>
          <button className={shared.receiptButton} disabled={busy || form.bands.length >= 100} type="button" onClick={() => setForm({ ...form, bands: [...form.bands, emptyBand] })}><Plus size={15} />Add band</button>
          <button className={shared.generate} type="submit" disabled={busy}><Save size={15} />Save scale</button>
        </div>
        {show("scale")}
      </form>
    </section>}

    <section id="grade-preview" className={shared.transactions} aria-labelledby="sample-marks-title">
      <div className={shared.tableHeading}><div><h2 id="sample-marks-title">Sample marks preview</h2><p>{scale ? scale.name + " · " + scale.version : "Choose a grading scale above to try sample marks."}</p></div></div>
      <form className={styles.body} onSubmit={(event) => {
        event.preventDefault();
        setResults(null);
        void perform<{ results: Result[]; message?: string }>("preview", { kind: "preview", scaleId, maxMarks: max, marks: marks.split(",").map((mark) => mark.trim()).filter(Boolean) }, (response) => setResults(response.results));
      }}>
        <div className={styles.fields}>
          <label>Marks (comma separated)<input required disabled={busy || loadingTest} value={marks} onChange={(event) => { setMarks(event.target.value); setResults(null); }} /></label>
          <label>Max marks<input required disabled={busy || loadingTest} min=".01" step=".01" type="number" value={max} onInput={(event) => { setMax(event.currentTarget.value); setResults(null); }} /></label>
        </div>
        <div className={styles.actions}><button className={shared.generate} type="submit" disabled={!scale || busy || loadingTest}><Eye size={15} />Preview grades</button></div>
        {show("preview")}
      </form>
      {results && <div className={shared.tableWrap} role="region" aria-label="Sample grades" tabIndex={0}>
        <table className={shared.table + " " + styles.previewTable}><thead><tr><th>Marks</th><th>Percentage</th><th>Grade</th><th>Label</th><th>Outcome</th></tr></thead>
          <tbody>{results.map((row, index) => <tr key={index}><td>{row.marks}</td><td>{row.percentage === null ? "—" : row.percentage + "%"}</td><td><b>{row.grade}</b></td><td>{row.label || "—"}</td><td>{row.percentage === null || row.grade === "—" ? "—" : row.pass ? "Pass" : "Fail"}</td></tr>)}</tbody>
        </table>
      </div>}
    </section>

    <section className={shared.transactions} aria-labelledby="student-grades-title">
      <div className={shared.tableHeading}><div><h2 id="student-grades-title">Student grades</h2><p>Marks Entry supplies the marks. An override changes the final grade and records the reason.</p></div>
        <Link className={shared.receiptButton} href="/test-management/marks-entry">Marks Entry</Link></div>
      {admin && detail && !frozen && approved && Boolean(eligible?.length) && <form className={styles.body} onSubmit={(event) => {
        event.preventDefault();
        void perform("override", { kind: "override-grade", testId: selection, ...override }, async () => { setOverride(emptyOverride); await loadTest(selection, false); });
      }}>
        <div className={styles.fields}>
          <label>Student<select required value={override.studentId} onChange={(event) => setOverride({ ...emptyOverride, studentId: event.target.value })}>
            <option value="">Choose a student</option>{eligible?.map((row) => <option key={row.studentId} value={row.studentId}>{row.studentName} · {row.admissionNo}</option>)}</select></label>
          <label>Final grade<select required value={override.finalGrade} onChange={(event) => setOverride({ ...override, finalGrade: event.target.value })}>
            <option value="">Choose a grade</option>{detail.assignedScale?.bands.map((band) => <option key={band.id}>{band.grade}</option>)}</select></label>
          <label>Override reason<input required maxLength={255} value={override.reason} onChange={(event) => setOverride({ ...override, reason: event.target.value })} /></label>
        </div>
        {overrideStudent && <p>{overrideStudent.percentage}% calculated · Current grade {overrideStudent.finalGrade}</p>}
        <div className={styles.actions}><button className={shared.generate} type="submit" disabled={busy || loadingTest}><Pencil size={15} />Apply override</button></div>
        {show("override")}
      </form>}
      {detail?.studentGrades.length ? <div className={shared.tableWrap} role="region" aria-label="Recorded student grades" tabIndex={0}>
        <table className={shared.table + " " + styles.gradesTable}><thead><tr><th>Student</th><th>Marks</th><th>Percentage</th><th>Calculated</th><th>Final grade</th><th>Override history</th></tr></thead>
          <tbody>{detail.studentGrades.map((row) => <tr key={row.studentId}><td><b>{row.studentName || "Student"}</b><small>{row.admissionNo}</small></td>
            <td>{row.marks ?? (row.entryStatus || "—")}</td><td>{row.percentage === null ? "—" : row.percentage + "%"}</td><td>{row.calculatedGrade || "—"}</td><td><b>{row.finalGrade || "—"}</b></td>
            <td>{row.isOverride ? <>{row.overrideReason}<small>{[row.overrideBy, row.overrideAt].filter(Boolean).join(" · ")}</small></> : "—"}</td></tr>)}</tbody>
        </table></div> : <p className={shared.empty}>{detail ? "No student marks have been recorded for this test." : "Choose a test to see student grades."}</p>}
    </section>
  </section>;
}
