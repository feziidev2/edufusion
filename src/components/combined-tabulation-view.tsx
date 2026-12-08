"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Download, FileCheck2, FileSpreadsheet, Files, Info, Layers3, Printer, RefreshCw, Save, Search, X } from "lucide-react";
import Link from "next/link";
import { useCampusValue } from "@/lib/campus-context";
import styles from "./tabulation-workspace.module.css";

const endpoint = "/api/test-management/tabulation-sheet/for-combined-result";

type Scheme = { id: number; schemeNo: string; name: string; className: string; term: string; campus: string; academicYearName: string; status: string; version: number };
type SheetRow = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; enteredCount: number; testCount: number; combinedPercentage: number | null; grade: string; result: string; missingTests: string[] };
type Snapshot = { rows: SheetRow[]; total: number; entered: number; missing: number; passCount: number; failCount: number; specialCount: number };
type Sheet = { id: number; sheetNo: string; schemeName: string; className: string; term: string; rowCount: number; enteredCount: number; missingCount: number; status: string; version: number; approvedBy: string; approvedAt: string; hasSnapshot: boolean };
type Rules = { missingTestRule: string; absentRule: string; exemptRule: string; withheldRule: string; roundingPolicy: string };
type Overview = { schemes: Scheme[]; sheets: Sheet[]; summary: { drafts: number; official: number; total: number; schemes: number }; userRole: string };
type Preview = { scheme: Scheme; preview: Snapshot; rules: Rules; scaleName: string; tests: { id: number; name: string; weight: number }[]; sheets: Sheet[] };
type SavedSheet = { sheet: Sheet; snapshot: Snapshot | null; canExport: boolean };
type Action = "generate-draft" | "approve-sheet" | "export";

async function request<T>(query = "", options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + query, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new Error(data?.error || "The tabulation request failed. Please try again.");
  return data;
}

function Badge({ label, tone = "neutral" }: { label: string; tone?: "neutral" | "green" | "amber" | "red" }) {
  return <span className={styles.badge} data-tone={tone}>{label}</span>;
}

function ResultsTable({ snapshot, missingOnly = false, saved = false }: { snapshot: Snapshot; missingOnly?: boolean; saved?: boolean }) {
  const rows = missingOnly ? snapshot.rows.filter((row) => row.missingTests.length) : snapshot.rows;
  return (
    <div className={styles.tableScroll} role="region" aria-label={saved ? "Saved results" : "Live results"} tabIndex={0}>
      <table className={styles.table}>
        <thead><tr><th scope="col">Student</th><th scope="col">Admission no.</th><th scope="col">Tests entered</th><th scope="col">Combined %</th><th scope="col">Grade</th><th scope="col">Result</th><th scope="col">Missing tests</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.studentId} className={row.missingTests.length ? styles.missingRow : undefined}>
              <td><strong>{row.fullName}</strong><small>{[row.section && `Section ${row.section}`, row.rollNumber && `Roll ${row.rollNumber}`].filter(Boolean).join(" · ")}</small></td>
              <td>{row.admissionNo || "—"}</td>
              <td>{row.enteredCount}/{row.testCount}</td>
              <td>{row.combinedPercentage === null ? "—" : `${row.combinedPercentage}%`}</td>
              <td>{row.grade || "—"}</td>
              <td><Badge label={row.result} tone={row.result === "Pass" ? "green" : ["Fail", "Not Entered"].includes(row.result) ? "red" : row.result === "Computed" ? "neutral" : "amber"} /></td>
              <td>{row.missingTests.length ? <span className={styles.missingCount}>{row.missingTests.join(", ")}</span> : "—"}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className={styles.empty}>{missingOnly ? "No students have missing tests." : "No students are on this scheme roster."}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export default function TabulationCombinedView() {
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
      setDetail(updated.schemes.some((scheme) => scheme.id === detail.scheme.id)
        ? await request<Preview>(`?schemeId=${detail.scheme.id}`) : null);
    }
    if (saved) setSaved(await request<SavedSheet>(`?sheetId=${saved.sheet.id}`));
  }

  function openScheme(id: number) {
    void run(`scheme-${id}`, async () => {
      const preview = await request<Preview>(`?schemeId=${id}`);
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
        body: JSON.stringify({ kind, [kind === "generate-draft" ? "schemeId" : "sheetId"]: id }),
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

  const schemes = overview?.schemes ?? [];
  const sheets = overview?.sheets ?? [];
  const classes = [...new Set(schemes.map((scheme) => scheme.className).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const term = search.trim().toLowerCase();
  const filteredSchemes = schemes.filter((scheme) => (!className || scheme.className === className)
    && [scheme.name, scheme.schemeNo, scheme.term, scheme.className, scheme.academicYearName, scheme.campus].some((value) => value.toLowerCase().includes(term)));
  const filteredSheets = sheets.filter((sheet) => sheetFilter === "all" || sheet.status === sheetFilter);
  const draft = detail?.sheets.find((sheet) => sheet.status === "Draft");
  const preview = detail?.preview;
  const hasSchemes = Boolean(schemes.length);
  const disabled = pending !== null;
  const metrics = [
    { label: "Ready schemes", value: overview?.summary.schemes, icon: Layers3, tone: "teal" },
    { label: "Draft sheets", value: overview?.summary.drafts, icon: FileSpreadsheet, tone: "blue" },
    { label: "Official sheets", value: overview?.summary.official, icon: FileCheck2, tone: "green" },
    { label: "Total sheets", value: overview?.summary.total, icon: Files, tone: "teal" },
  ];

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div>
          <p className={styles.kicker}><FileSpreadsheet size={16} aria-hidden="true" /> Test Management</p>
          <h1>Combined Results Tabulation</h1>
          <p className={styles.heroDescription}>Review weighted marks across tests and save a versioned result sheet.</p>
        </div>
        <div className={styles.heroArt} aria-hidden="true"><Layers3 /><i /><i /></div>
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
        <p><strong>Internal school record.</strong> The preview uses the scheme’s test weights and grading rules. Administrator approval locks the saved rows and future changes require a new version.</p>
      </div>

      {loadError && <p role="alert" className={styles.error}>{loadError}</p>}
      <div className={styles.feedback}>
        {message && <p role={message.error ? "alert" : "status"} className={message.error ? styles.error : styles.success}>{message.text}</p>}
      </div>

      <section className={styles.panel} aria-labelledby="scheme-picker-heading">
        <div className={styles.panelHead}>
          <div><h2 id="scheme-picker-heading">Choose a combined scheme</h2><p>{campus || "All campuses"}{hasSchemes && ` · ${filteredSchemes.length} of ${schemes.length} schemes`}</p></div>
          {hasSchemes && <div className={styles.controls}>
            <label className={styles.search}><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search schemes" placeholder="Search schemes" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <select aria-label="Filter by class" value={className} onChange={(event) => setClassName(event.target.value)}>
              <option value="">All classes</option>
              {classes.map((name) => <option key={name}>{name}</option>)}
            </select>
          </div>}
        </div>
        {hasSchemes ? <div className={styles.tableScroll} role="region" aria-label="Available schemes" tabIndex={0}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Scheme</th><th scope="col">Class &amp; term</th><th scope="col">Campus</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {filteredSchemes.map((scheme) => (
                <tr key={scheme.id} className={detail?.scheme.id === scheme.id ? styles.selectedRow : undefined}>
                  <td><strong>{scheme.name}</strong><small>{scheme.schemeNo} · v{scheme.version}</small></td>
                  <td><strong>{scheme.className}</strong><small>{[scheme.term, scheme.academicYearName].filter(Boolean).join(" · ")}</small></td>
                  <td>{scheme.campus || "All campuses"}</td>
                  <td><Badge label={scheme.status} tone={scheme.status === "Published" ? "green" : "neutral"} /></td>
                  <td><button className={styles.button} disabled={disabled} onClick={() => openScheme(scheme.id)} type="button">
                    {pending === `scheme-${scheme.id}` ? "Opening…" : "Open preview"} <ArrowRight size={15} />
                  </button></td>
                </tr>
              ))}
              {!filteredSchemes.length && <tr><td className={styles.empty} colSpan={5}>No schemes match your filters.</td></tr>}
            </tbody>
          </table>
        </div> : (
          <div className={styles.schemeEmpty}>
            <span className={styles.metricIcon}><Layers3 size={19} aria-hidden="true" /></span>
            <div>
              <strong>{loadError ? "Schemes could not be loaded" : overview ? "No schemes ready for tabulation" : "Loading schemes…"}</strong>
              {overview && <p>{campus ? `Approve or publish a combined grading scheme for ${campus} to begin.` : "Approve or publish a combined grading scheme to begin."}</p>}
            </div>
            {overview?.userRole === "admin" && <Link className={styles.inlineLink} href="/test-management/assign-grades/for-combined-result">Open Assign Grades <ArrowRight size={14} /></Link>}
          </div>
        )}
      </section>

      {detail && preview && (
        <section className={styles.panel} aria-labelledby="tabulation-preview">
          <div className={styles.panelHead}>
            <div>
              <h2 id="tabulation-preview" ref={previewHeading} tabIndex={-1}>{detail.scheme.name} · Live preview</h2>
              <p>{[detail.scheme.className, detail.scheme.term, detail.scheme.campus, detail.scaleName || "No grading scale assigned"].filter(Boolean).join(" · ")}</p>
            </div>
            <div className={styles.controls}>
              <button className={`${styles.button} ${styles.primary}`} disabled={disabled || !preview.total || !detail.tests.length} onClick={() => act("generate-draft", detail.scheme.id)} type="button">
                <Save size={15} /> {pending === "generate-draft" ? "Saving…" : draft ? "Refresh draft" : detail.sheets.length ? "Generate new version" : "Generate draft"}
              </button>
              {overview?.userRole === "admin" && <button className={styles.button} disabled={disabled || !draft?.hasSnapshot} onClick={() => draft && act("approve-sheet", draft.id)} type="button">
                <CheckCircle2 size={15} /> {pending === "approve-sheet" ? "Approving…" : "Approve draft"}
              </button>}
            </div>
          </div>
          <details className={styles.schemeRules}>
            <summary>Test weights and scheme rules</summary>
            <dl>
              {detail.tests.map((test) => <div key={test.id}><dt>{test.name}</dt><dd>{test.weight}% weight</dd></div>)}
              <div><dt>Missing tests</dt><dd>{detail.rules.missingTestRule}</dd></div>
              <div><dt>Absent</dt><dd>{detail.rules.absentRule}</dd></div>
              <div><dt>Exempt</dt><dd>{detail.rules.exemptRule}</dd></div>
              <div><dt>Withheld</dt><dd>{detail.rules.withheldRule}</dd></div>
              <div><dt>Rounding</dt><dd>{detail.rules.roundingPolicy}</dd></div>
            </dl>
          </details>
          <div className={styles.previewStats}>
            <span>Computed <b>{preview.entered}/{preview.total}</b></span>
            <span>Missing <b>{preview.missing}</b></span>
            <span>Pass <b>{preview.passCount}</b></span>
            <span>Fail <b>{preview.failCount}</b></span>
            <span>Special status <b>{preview.specialCount}</b></span>
            <label><input type="checkbox" checked={missingOnly} onChange={(event) => setMissingOnly(event.target.checked)} /> Missing tests only</label>
          </div>
          <ResultsTable snapshot={preview} missingOnly={missingOnly} />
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
            <thead><tr><th scope="col">Sheet</th><th scope="col">Scheme &amp; class</th><th scope="col">Computed</th><th scope="col">Missing</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
            <tbody>
              {filteredSheets.map((sheet) => (
                <tr key={sheet.id}>
                  <td><strong>{sheet.sheetNo}</strong><small>Version {sheet.version}</small></td>
                  <td><strong>{sheet.schemeName}</strong><small>{sheet.className} · {sheet.term}</small></td>
                  <td>{sheet.enteredCount}/{sheet.rowCount}</td>
                  <td className={sheet.missingCount ? styles.missingCount : undefined}>{sheet.missingCount}</td>
                  <td><Badge label={sheet.status} tone={sheet.status === "Official" ? "green" : "amber"} />{sheet.approvedBy && <small>{sheet.approvedBy}</small>}</td>
                  <td><div className={styles.rowActions}>
                    <button className={styles.button} disabled={disabled} onClick={(event) => openSheet(sheet.id, event.currentTarget)} type="button">{pending === `sheet-${sheet.id}` ? "Opening…" : "View"}</button>
                    {overview?.userRole === "admin" && sheet.hasSnapshot && <button className={styles.button} disabled={disabled} onClick={() => act("export", sheet.id)} type="button"><Download size={14} /> Export CSV</button>}
                  </div></td>
                </tr>
              ))}
              {!filteredSheets.length && <tr><td className={styles.empty} colSpan={6}>{loadError ? "Sheets could not be loaded." : !overview ? "Loading sheets…" : sheets.length ? "No sheets match this status." : "No sheets generated yet. Open a scheme to create a draft."}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {saved && (
        <section className={`${styles.panel} ${styles.printSheet}`} aria-labelledby="saved-tabulation">
          <div className={styles.panelHead}>
            <div>
              <Badge label={saved.sheet.status === "Official" ? "Official" : "Draft"} tone={saved.sheet.status === "Official" ? "green" : "amber"} />
              <h2 id="saved-tabulation" ref={savedHeading} tabIndex={-1}>{saved.sheet.schemeName} · Saved sheet</h2>
              <p>{saved.sheet.sheetNo} · Version {saved.sheet.version} · {saved.sheet.className} · {saved.sheet.term}</p>
              <p>{saved.sheet.approvedBy ? `Approved by ${saved.sheet.approvedBy} · ${saved.sheet.approvedAt}` : "Draft · Internal working copy"}{saved.snapshot && ` · ${saved.snapshot.entered}/${saved.snapshot.total} computed · ${saved.snapshot.missing} missing`}</p>
            </div>
            <div className={styles.controls}>
              {saved.canExport && saved.snapshot && <button className={styles.button} disabled={disabled} onClick={() => act("export", saved.sheet.id)} type="button"><Download size={15} /> Export CSV</button>}
              <button className={styles.button} disabled={disabled || !saved.snapshot} onClick={() => window.print()} type="button"><Printer size={15} /> Print</button>
              <button className={styles.button} onClick={() => { setSaved(null); initiator.current?.focus(); }} disabled={disabled} type="button"><X size={15} /> Close</button>
            </div>
          </div>
          {saved.snapshot ? <ResultsTable snapshot={saved.snapshot} saved /> : <p className={styles.empty}>This sheet has no saved rows.</p>}
        </section>
      )}
    </section>
  );
}
