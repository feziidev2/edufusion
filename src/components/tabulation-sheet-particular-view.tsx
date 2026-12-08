"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowRight, CheckCircle2, Download, FileCheck2, FileSpreadsheet, Files, Info, Printer, RefreshCw, Save, Search, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import styles from "./tabulation-workspace.module.css";

const endpoint = "/api/test-management/tabulation-sheet/for-particular-test";
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

type Test = { id: number; testNo: string; name: string; className: string; subjectName: string; assessmentDate: string; status: string };
type SheetRow = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; obtained: number | null; entryStatus: string | null; percentage: number | null; grade: string; result: string; missing: boolean };
type Snapshot = { rows: SheetRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number; generatedAt: string };
type Sheet = { id: number; sheetNo: string; testName: string; className: string; subjectName: string; maxMarks: number; rowCount: number; enteredCount: number; missingCount: number; status: string; version: number; approvedBy: string; approvedAt: string; hasSnapshot: boolean };
type Overview = { tests: Test[]; sheets: Sheet[]; summary: { drafts: number; official: number; missingPending: number; total: number }; userRole: string };
type Preview = { test: Test & { sectionNames: string; maxMarks: number; passMarks: number }; preview: Snapshot; scaleName: string; sheets: Sheet[] };
type SavedSheet = { sheet: Sheet; snapshot: Snapshot | null; canExport: boolean };
type Action = "generate-draft" | "approve-sheet" | "export";

async function request<T>(query = "", options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + query, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new Error(data?.error || "The tabulation request failed. Please try again.");
  return data;
}

function formatDate(value: string) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? dateFormat.format(date) : "—";
}

function Badge({ label, tone = "neutral" }: { label: string; tone?: "neutral" | "green" | "amber" | "red" }) {
  return <span className={styles.badge} data-tone={tone}>{label}</span>;
}

function MarksTable({ snapshot, maxMarks, missingOnly = false, saved = false }: { snapshot: Snapshot; maxMarks: number; missingOnly?: boolean; saved?: boolean }) {
  const rows = missingOnly ? snapshot.rows.filter((row) => row.missing) : snapshot.rows;
  return (
    <div className={styles.tableScroll} role="region" aria-label={saved ? "Saved marks" : "Live marks"} tabIndex={0}>
      <table className={styles.table}>
        <thead><tr><th scope="col">Student</th><th scope="col">Admission no.</th><th scope="col">Section</th><th scope="col">Marks</th><th scope="col">Percentage</th><th scope="col">Grade</th><th scope="col">Result</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.studentId} className={row.missing ? styles.missingRow : undefined}>
              <td><strong>{row.fullName}</strong>{row.rollNumber && <small>Roll {row.rollNumber}</small>}</td>
              <td>{row.admissionNo || "—"}</td>
              <td>{row.section || "—"}</td>
              <td>{row.obtained ?? "—"} / {maxMarks}</td>
              <td>{row.percentage === null ? "—" : `${row.percentage}%`}</td>
              <td>{row.grade || "—"}</td>
              <td><Badge label={row.missing ? "Missing marks" : row.entryStatus ?? row.result} tone={row.missing || row.result === "Fail" ? "red" : row.entryStatus ? "amber" : "green"} /></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className={styles.empty}>{missingOnly ? "No students are missing marks." : "No students are on this test roster."}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export default function TabulationParticularView() {
  const campus = useCampusValue();
  return <TabulationWorkspace campus={campus} key={campus} />;
}

function TabulationWorkspace({ campus }: { campus: string }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<SavedSheet | null>(null);
  const [search, setSearch] = useState("");
  const [className, setClassName] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [sheetFilter, setSheetFilter] = useState("all");
  const [pending, setPending] = useState<string | null>("refresh");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [loadError, setLoadError] = useState("");
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const savedHeading = useRef<HTMLHeadingElement>(null);
  const initiator = useRef<HTMLButtonElement | null>(null);
  const operation = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void request<Overview>("", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setOverview(data);
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setLoadError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(null);
      });
    return () => controller.abort();
  }, []);

  async function run(label: string, work: () => Promise<void>) {
    if (operation.current || pending) return;
    operation.current = true;
    setPending(label);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "The action failed.", error: true });
    } finally {
      operation.current = false;
      setPending(null);
    }
  }

  function focusHeading(ref: { current: HTMLHeadingElement | null }) {
    // Wait for React to commit a newly opened panel.
    requestAnimationFrame(() => ref.current?.focus());
  }

  async function refresh() {
    const updated = await request<Overview>();
    setOverview(updated);
    setLoadError("");
    if (detail) {
      setDetail(updated.tests.some((test) => test.id === detail.test.id)
        ? await request<Preview>(`?testId=${detail.test.id}`) : null);
    }
    if (saved) setSaved(await request<SavedSheet>(`?sheetId=${saved.sheet.id}`));
  }

  function openTest(id: number) {
    void run(`test-${id}`, async () => {
      const preview = await request<Preview>(`?testId=${id}`);
      setDetail(preview);
      setMissingOnly(false);
      focusHeading(previewHeading);
    });
  }

  function openSheet(id: number, button: HTMLButtonElement) {
    void run(`sheet-${id}`, async () => {
      const sheet = await request<SavedSheet>(`?sheetId=${id}`);
      initiator.current = button;
      setSaved(sheet);
      focusHeading(savedHeading);
    });
  }

  function act(kind: Action, id: number) {
    void run(kind, async () => {
      const result = await request<{ message?: string; csv?: string; filename?: string }>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, [kind === "generate-draft" ? "testId" : "sheetId"]: id }),
      });
      if (kind === "export" && result.csv !== undefined) {
        const url = URL.createObjectURL(new Blob([result.csv], { type: "text/csv;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = result.filename || "tabulation-sheet.csv";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setMessage({ text: "CSV downloaded." });
        return;
      }
      try {
        await refresh();
        setMessage({ text: result.message || "Sheet updated." });
      } catch {
        setMessage({ text: "The sheet was updated. Use Refresh to reload the latest data.", error: true });
      }
    });
  }

  const tests = overview?.tests ?? [];
  const sheets = overview?.sheets ?? [];
  const classes = [...new Set(tests.map((test) => test.className).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const term = search.trim().toLowerCase();
  const filteredTests = tests.filter((test) => (!className || test.className === className)
    && [test.name, test.testNo, test.subjectName, test.className].some((value) => value.toLowerCase().includes(term)));
  const filteredSheets = sheets.filter((sheet) => sheetFilter === "all" || sheet.status === sheetFilter);
  const draft = detail?.sheets.find((sheet) => sheet.status === "Draft");
  const preview = detail?.preview;
  const disabled = pending !== null;
  const metrics = [
    { label: "Total sheets", value: overview?.summary.total, icon: Files, tone: "teal" },
    { label: "Draft sheets", value: overview?.summary.drafts, icon: FileSpreadsheet, tone: "blue" },
    { label: "Official sheets", value: overview?.summary.official, icon: FileCheck2, tone: "green" },
    { label: "Drafts with missing marks", value: overview?.summary.missingPending, icon: AlertCircle, tone: "amber" },
  ];

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div>
          <p className={styles.kicker}><FileSpreadsheet size={16} aria-hidden="true" /> Test Management</p>
          <h1>Test Tabulation Sheet</h1>
          <p className={styles.heroDescription}>Review marks for a single test, flag missing scores, and save a versioned result sheet.</p>
        </div>
        <div className={styles.heroArt} aria-hidden="true"><FileSpreadsheet /><i /><i /></div>
        <button className={`${styles.button} ${styles.heroButton}`} disabled={disabled} onClick={() => void run("refresh", refresh)} type="button">
          <RefreshCw size={16} className={pending === "refresh" ? styles.spin : undefined} /> {pending === "refresh" ? "Refreshing…" : "Refresh"}
        </button>
      </header>

      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <div className={styles.metric} key={label}>
            <span className={styles.metricIcon} data-tone={tone}><Icon size={19} aria-hidden="true" /></span>
            <div><span>{label}</span><strong>{value ?? "—"}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.notice}>
        <Info size={18} aria-hidden="true" />
        <p><strong>Internal school record.</strong> Refresh a draft to capture the latest marks. Administrator approval locks the saved rows and future changes require a new version.</p>
      </div>

      {loadError && <p role="alert" className={styles.error}>{loadError}</p>}
      <div className={styles.feedback}>
        {message && <p role={message.error ? "alert" : "status"} className={message.error ? styles.error : styles.success}>{message.text}</p>}
      </div>

      <section className={styles.panel} aria-labelledby="test-picker-heading">
        <div className={styles.panelHead}>
          <div><h2 id="test-picker-heading">Choose a test</h2><p>{campus || "All campuses"} · {overview ? `${filteredTests.length} of ${tests.length} tests` : "Test register"}</p></div>
          <div className={styles.controls}>
            <label className={styles.search}><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search tests" placeholder="Search tests or subjects" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <select aria-label="Filter by class" value={className} onChange={(event) => setClassName(event.target.value)}>
              <option value="">All classes</option>
              {classes.map((name) => <option key={name}>{name}</option>)}
            </select>
          </div>
        </div>
        <div className={styles.tableScroll} role="region" aria-label="Available tests" tabIndex={0}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Test</th><th scope="col">Class &amp; subject</th><th scope="col">Test date</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {filteredTests.map((test) => (
                <tr key={test.id} className={detail?.test.id === test.id ? styles.selectedRow : undefined}>
                  <td><strong>{test.name}</strong><small>{test.testNo}</small></td>
                  <td><strong>{test.className}</strong><small>{test.subjectName}</small></td>
                  <td>{formatDate(test.assessmentDate)}</td>
                  <td><Badge label={test.status} tone={["Published", "Approved", "Locked"].includes(test.status) ? "green" : "neutral"} /></td>
                  <td><button className={styles.button} disabled={disabled} onClick={() => openTest(test.id)} type="button">
                    {pending === `test-${test.id}` ? "Opening…" : "Open preview"} <ArrowRight size={15} />
                  </button></td>
                </tr>
              ))}
              {!filteredTests.length && <tr><td className={styles.empty} colSpan={5}>{loadError ? "Tests could not be loaded." : !overview ? "Loading tests…" : tests.length ? "No tests match your filters." : "No tests are ready for tabulation."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {detail && preview && (
        <section className={styles.panel} aria-labelledby="tabulation-preview">
          <div className={styles.panelHead}>
            <div>
              <h2 id="tabulation-preview" ref={previewHeading} tabIndex={-1}>{detail.test.name} · Live preview</h2>
              <p>{detail.test.className}{detail.test.sectionNames && ` · Sections ${detail.test.sectionNames}`} · {detail.test.subjectName}</p>
              <p>Max {detail.test.maxMarks} · Pass {detail.test.passMarks} · {detail.scaleName || "No grading scale assigned"}</p>
            </div>
            <div className={styles.controls}>
              <button className={`${styles.button} ${styles.primary}`} disabled={disabled || !preview.total} onClick={() => act("generate-draft", detail.test.id)} type="button">
                <Save size={15} /> {pending === "generate-draft" ? "Saving…" : draft ? "Refresh draft" : detail.sheets.length ? "Generate new version" : "Generate draft"}
              </button>
              {overview?.userRole === "admin" && <button className={styles.button} disabled={disabled || !draft?.hasSnapshot} onClick={() => draft && act("approve-sheet", draft.id)} type="button">
                <CheckCircle2 size={15} /> {pending === "approve-sheet" ? "Approving…" : "Approve draft"}
              </button>}
            </div>
          </div>
          <div className={styles.previewStats}>
            <span>Scores entered <b>{preview.entered}/{preview.total}</b></span>
            <span>Missing <b>{preview.missing}</b></span>
            <span>Pass <b>{preview.passCount}</b></span>
            <span>Fail <b>{preview.failCount}</b></span>
            <span>Special status <b>{preview.specialCount}</b></span>
            <label><input type="checkbox" checked={missingOnly} onChange={(event) => setMissingOnly(event.target.checked)} /> Missing marks only</label>
          </div>
          <MarksTable snapshot={preview} maxMarks={detail.test.maxMarks} missingOnly={missingOnly} />
        </section>
      )}

      <section className={styles.panel} aria-labelledby="sheet-history">
        <div className={styles.panelHead}>
          <div><h2 id="sheet-history">Generated sheets</h2><p>View saved results and earlier versions.</p></div>
          <div className={styles.controls}>
            <select aria-label="Filter by sheet status" value={sheetFilter} onChange={(event) => setSheetFilter(event.target.value)}>
              <option value="all">All statuses</option><option value="Draft">Draft</option><option value="Official">Official</option>
            </select>
          </div>
        </div>
        <div className={styles.tableScroll} role="region" aria-label="Saved sheet list" tabIndex={0}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Sheet</th><th scope="col">Test &amp; subject</th><th scope="col">Entered</th><th scope="col">Missing</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
            <tbody>
              {filteredSheets.map((sheet) => (
                <tr key={sheet.id}>
                  <td><strong>{sheet.sheetNo}</strong><small>Version {sheet.version}</small></td>
                  <td><strong>{sheet.testName}</strong><small>{sheet.className} · {sheet.subjectName}</small></td>
                  <td>{sheet.enteredCount}/{sheet.rowCount}</td>
                  <td className={sheet.missingCount ? styles.missingCount : undefined}>{sheet.missingCount}</td>
                  <td><Badge label={sheet.status} tone={sheet.status === "Official" ? "green" : "amber"} />{sheet.approvedBy && <small>{sheet.approvedBy}</small>}</td>
                  <td><div className={styles.rowActions}>
                    <button className={styles.button} disabled={disabled} onClick={(event) => openSheet(sheet.id, event.currentTarget)} type="button">{pending === `sheet-${sheet.id}` ? "Opening…" : "View"}</button>
                    {overview?.userRole === "admin" && sheet.hasSnapshot && <button className={styles.button} disabled={disabled} onClick={() => act("export", sheet.id)} type="button"><Download size={14} /> Export CSV</button>}
                  </div></td>
                </tr>
              ))}
              {!filteredSheets.length && <tr><td className={styles.empty} colSpan={6}>{loadError ? "Sheets could not be loaded." : !overview ? "Loading sheets…" : sheets.length ? "No sheets match this status." : "No sheets generated yet. Open a test to create a draft."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {saved && (
        <section className={`${styles.panel} ${styles.printSheet}`} aria-labelledby="saved-tabulation">
          <div className={styles.panelHead}>
            <div>
              <Badge label={saved.sheet.status === "Official" ? "Official" : "Draft"} tone={saved.sheet.status === "Official" ? "green" : "amber"} />
              <h2 id="saved-tabulation" ref={savedHeading} tabIndex={-1}>{saved.sheet.testName} · Saved sheet</h2>
              <p>{saved.sheet.sheetNo} · Version {saved.sheet.version} · {saved.sheet.className} · {saved.sheet.subjectName}</p>
              <p>{saved.sheet.approvedBy ? `Approved by ${saved.sheet.approvedBy} · ${saved.sheet.approvedAt}` : "Draft · Internal working copy"}{saved.snapshot && ` · ${saved.snapshot.entered}/${saved.snapshot.total} entered · ${saved.snapshot.missing} missing`}</p>
            </div>
            <div className={styles.controls}>
              {saved.canExport && saved.snapshot && <button className={styles.button} disabled={disabled} onClick={() => act("export", saved.sheet.id)} type="button"><Download size={15} /> Export CSV</button>}
              <button className={styles.button} disabled={disabled || !saved.snapshot} onClick={() => window.print()} type="button"><Printer size={15} /> Print</button>
              <button className={styles.button} onClick={() => { setSaved(null); initiator.current?.focus(); }} disabled={disabled} type="button"><X size={15} /> Close</button>
            </div>
          </div>
          {saved.snapshot ? <MarksTable snapshot={saved.snapshot} maxMarks={saved.sheet.maxMarks} saved /> : <p className={styles.empty}>This sheet has no saved rows.</p>}
        </section>
      )}
    </section>
  );
}
