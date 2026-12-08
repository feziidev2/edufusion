"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight, CircleAlert, CircleCheck, CircleX, Download, FileUp, ListChecks, PlayCircle, Rocket, Upload, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./admission-workspace.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type RowIssue = { level: "error" | "warning"; field: string; message: string };
type DryRunRow = {
  rowNumber: number;
  status: "Valid" | "Warning" | "Error";
  issues: RowIssue[];
  firstName: string;
  lastName: string;
  className: string;
  section: string;
  guardianName: string;
  guardianMobile: string;
  externalReference: string;
};
type DryRunResult = {
  importId: number;
  importReference: string;
  summary: { total: number; valid: number; warning: number; error: number };
  rows: DryRunRow[];
};
type ImportResult = {
  completed: boolean;
  importReference: string;
  imported?: number;
  results?: { rowNumber: number; admissionNo: string; status: string }[];
  error?: string;
};
type AuditImport = {
  id: number;
  importReference: string;
  campus: string;
  status: string;
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  error_rows: number;
  imported_rows: number;
  createdAt: string;
};

/** Keep an unexpected or legacy API response from taking down the review UI. */
function normalizeDryRunResult(payload: unknown): DryRunResult | null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  const rows = Array.isArray(data.rows) ? data.rows as DryRunRow[] : [];
  const suppliedSummary = data.summary && typeof data.summary === "object" ? data.summary as Record<string, unknown> : null;
  const count = (status: DryRunRow["status"]) => rows.filter((row) => row?.status === status).length;
  const numeric = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback;

  if (typeof data.importId !== "number" || typeof data.importReference !== "string") return null;
  return {
    importId: data.importId,
    importReference: data.importReference,
    rows,
    summary: {
      total: numeric(suppliedSummary?.total, rows.length),
      valid: numeric(suppliedSummary?.valid, count("Valid")),
      warning: numeric(suppliedSummary?.warning, count("Warning")),
      error: numeric(suppliedSummary?.error, count("Error")),
    },
  };
}

// Template columns: header label -> canonical field key the API expects.
const COLUMNS: [string, string][] = [
  ["External Reference", "externalReference"],
  ["First Name", "firstName"],
  ["Last Name", "lastName"],
  ["Date of Birth", "dob"],
  ["Gender", "gender"],
  ["Class", "className"],
  ["Section", "section"],
  ["Admission Date", "admissionDate"],
  ["Guardian Name", "guardianName"],
  ["Guardian Relation", "guardianRelation"],
  ["Guardian Mobile", "guardianMobile"],
  ["Address", "address"],
  ["Family Reference", "familyReference"],
  ["Fee Structure Code", "feeStructureCode"],
];
const REQUIRED_KEYS = ["firstName", "gender", "className", "section", "admissionDate", "guardianName", "guardianMobile"];
const TEMPLATE_SAMPLE = ["EXT-1001", "Ahmed", "Ali", "2015-04-12", "Male", "Grade 3", "A", "2026-04-01", "Ali Khan", "Father", "0300-1234567", "Model Town, Lahore", "FAM-1001", "Tuition Fee"];
const DEMO_ROWS = [
  TEMPLATE_SAMPLE,
  ["EXT-1002", "Ayesha", "Khan", "2016-09-22", "Female", "Grade 3", "A", "2026-04-01", "Sara Khan", "Mother", "0301-7654321", "Gulberg, Lahore", "FAM-1002", "Tuition Fee"],
];
const FIELD_GUIDE = [
  { field: "First Name", required: true, example: "Ahmed", note: "Student's first name" },
  { field: "Last Name", required: false, example: "Ali", note: "Student's family name" },
  { field: "Date of Birth", required: false, example: "2015-04-12", note: "Use YYYY-MM-DD" },
  { field: "Gender", required: true, example: "Male", note: "Male, Female, or Other" },
  { field: "Class", required: true, example: "Grade 3", note: "Use an existing class; optional only when Default Class is selected above" },
  { field: "Section", required: true, example: "A", note: "Use an existing section for that class" },
  { field: "Admission Date", required: true, example: "2026-04-01", note: "Use YYYY-MM-DD" },
  { field: "Guardian Name", required: true, example: "Ali Khan", note: "Parent or guardian responsible for the student" },
  { field: "Guardian Relation", required: false, example: "Father", note: "For example: Father, Mother, Guardian" },
  { field: "Guardian Mobile", required: true, example: "0300-1234567", note: "Keep as text so leading zero is retained" },
  { field: "Address", required: false, example: "Model Town, Lahore", note: "Home address" },
  { field: "External Reference", required: false, example: "EXT-1001", note: "Your own unique reference; helps trace a re-import" },
  { field: "Family Reference", required: false, example: "FAM-1001", note: "Use the same value for siblings, if applicable" },
  { field: "Fee Structure Code", required: false, example: "Tuition Fee", note: "Optional fee-plan reference" },
];


const normalizeHeader = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Minimal RFC-4180-style CSV parser (quoted fields, embedded commas/newlines). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
  }
  return rows;
}

/** Wraps fetch so every caller surfaces the server's error message. */
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff" + content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

export default function AdmissionsBulkView({ page }: { page: PageSpec }) {
  const [step, setStep] = useState<"setup" | "review">("setup");
  const [campus, setCampus] = useState("Main Campus");
  const [defaultClass, setDefaultClass] = useState("");
  const [classes, setClasses] = useState<{ name: string }[]>([]);
  const [mappedRows, setMappedRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<{ header: string; key: string | null }[]>([]);
  const [unmapped, setUnmapped] = useState<string[]>([]);
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dryRun, setDryRun] = useState<DryRunResult | null>(null);
  const [mode, setMode] = useState<"Valid Only" | "All Or Nothing">("Valid Only");
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [audit, setAudit] = useState<AuditImport[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadAudit = useCallback(() => {
    api("/api/admissions/bulk")
      .then((data) => setAudit(data as AuditImport[]))
      .catch(() => {});
  }, []);

  useEffect(() => {
    api("/api/classes")
      .then((data) => setClasses((data as { classes: { name: string }[] }).classes.filter((c) => c.name)))
      .catch(() => {});
    loadAudit();
  }, [loadAudit]);

  const handleFile = async (file: File) => {
    setFileError("");
    setImportResult(null);
    setDryRun(null);
    setFileName(file.name);
    const raw = await file.text();
    const table = parseCsv(raw);
    if (!table.length) {
      setFileError("The file is empty.");
      setMappedRows([]);
      return;
    }
    const headers = table[0].map((header) => header.trim());
    const lookup = new Map(COLUMNS.map(([label, key]) => [normalizeHeader(label), key]));
    const headerMap = headers.map((header) => lookup.get(normalizeHeader(header)) || null);
    const mappingInfo = headers.map((header, index) => ({ header, key: headerMap[index] }));
    setMapping(mappingInfo);
    setUnmapped(mappingInfo.filter((entry) => !entry.key).map((entry) => entry.header));

    const requiredKeys = defaultClass ? REQUIRED_KEYS.filter((key) => key !== "className") : REQUIRED_KEYS;
    const missing = requiredKeys.filter((key) => !headerMap.includes(key));
    if (missing.length) {
      const labels = missing.map((key) => COLUMNS.find(([, value]) => value === key)?.[0] ?? key);
      setFileError(`Missing required column(s): ${labels.join(", ")}. Use the template so columns map automatically.`);
      setMappedRows([]);
      return;
    }
    const parsed = table.slice(1).map((cells) => {
      const record: Record<string, string> = {};
      headerMap.forEach((key, index) => {
        if (key) record[key] = (cells[index] ?? "").trim();
      });
      if (!record.className && defaultClass) record.className = defaultClass;
      return record;
    });
    setMappedRows(parsed);
  };

  const runValidation = async () => {
    setError("");
    setImportResult(null);
    if (!mappedRows.length) {
      setFileError("Upload a filled template first.");
      return;
    }
    setBusy(true);
    try {
      const response = await api("/api/admissions/bulk", {
        method: "POST",
        body: JSON.stringify({ action: "dry-run", campus, defaultClass: defaultClass || null, rows: mappedRows }),
      });
      const data = normalizeDryRunResult(response);
      if (!data) throw new Error("The validation service returned an incomplete result. Please try again or contact the administrator.");
      setDryRun(data);
      setStep("review");
      loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Validation failed.");
    } finally {
      setBusy(false);
    }
  };

  const confirmImport = async () => {
    if (!dryRun) return;
    setError("");
    setBusy(true);
    try {
      const data = (await api("/api/admissions/bulk", {
        method: "POST",
        body: JSON.stringify({ action: "import", importId: dryRun.importId, mode }),
      })) as ImportResult;
      setImportResult(data);
      loadAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setStep("setup");
    setDryRun(null);
    setImportResult(null);
    setMappedRows([]);
    setMapping([]);
    setUnmapped([]);
    setFileName("");
    setFileError("");
    setError("");
    if (fileInput.current) fileInput.current.value = "";
  };

  const downloadTemplate = (includeDemoRows = false) => {
    const lines = [
      COLUMNS.map(([label]) => csvCell(label)).join(","),
      ...(includeDemoRows ? DEMO_ROWS : [TEMPLATE_SAMPLE]).map((row) => row.map(csvCell).join(",")),
    ];
    downloadFile(includeDemoRows ? "bulk-admission-excel-demo.csv" : "bulk-admission-template.csv", "text/csv", lines.join("\n"));
  };

  const downloadErrorFile = () => {
    if (!dryRun) return;
    const failing = dryRun.rows.filter((row) => row.status === "Error");
    const lines = [
      "Row Number,Status,Issues,First Name,Last Name,Class,Section,Guardian Name,Guardian Mobile,External Reference".split(",").map(csvCell).join(","),
      ...failing.map((row) =>
        [row.rowNumber, row.status, row.issues.map((issue) => `${issue.field}: ${issue.message}`).join(" | "), row.firstName, row.lastName, row.className, row.section, row.guardianName, row.guardianMobile, row.externalReference]
          .map(csvCell)
          .join(","),
      ),
    ];
    downloadFile(`bulk-admission-errors-${dryRun.importReference}.csv`, "text/csv", lines.join("\n"));
  };

  const importedByAdmission = useMemo(
    () => (importResult?.results || []).filter((result) => result.admissionNo).length,
    [importResult],
  );

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${styles.workspaceFocus}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <FileUp size={17} /> {page.module}
          </p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} onClick={() => downloadTemplate()} type="button">
              <Download size={15} /> CSV template
            </button>
            {step === "review" ? (
              <button className={`${base.secondary} ${tabulation.heroLink}`} onClick={reset} type="button">
                <X size={15} /> Start over
              </button>
            ) : null}
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#bulk-workspace">
              Workspace <ArrowDownRight size={15} />
            </a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <Upload size={44} />
          </div>
          <span>
            <Rocket size={25} />
          </span>
        </div>
      </header>

      {/* ---------------------------------------------------- workflow rail */}
      <nav aria-label="Bulk admission steps">
        <ol className={styles.rail}>
          <li className={`${styles.railItem} ${step === "setup" ? styles.railActive : styles.railDone}`}>
            {step === "review" ? (
              <button className={styles.railButton} disabled={busy} onClick={reset} type="button">
                <span className={styles.railDot}>1</span> Select & Upload
              </button>
            ) : (
              <span><span className={styles.railDot}>1</span> Select & Upload</span>
            )}
          </li>
          <li className={`${styles.railItem} ${step === "review" ? styles.railActive : ""}`}>
            <span><span className={styles.railDot}>2</span> Review & Import</span>
          </li>
        </ol>
      </nav>

      {/* --------------------------------------------------------- notices */}
      {error ? (
        <div className={`${styles.toast} ${styles.toastBad}`} role="alert">
          <span>{error}</span>
          <button className={styles.toastX} onClick={() => setError("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* --------------------------------------------------------- 01 setup */}
      {step === "setup" ? (
        <>
          <form
            className={styles.panel}
            id="bulk-workspace"
            onSubmit={(event) => {
              event.preventDefault();
              runValidation();
            }}
          >
            <div className={styles.panelHead}>
              <div className={styles.panelTitle}>
                <span className={styles.step}>01</span>
                <div>
                  <h2>Campus, default class & file</h2>
                  <p>Download the template, fill one row per student, then upload it as CSV UTF-8.</p>
                </div>
              </div>
              <span className={styles.count}><FileUp size={13} /> {mappedRows.length ? `${mappedRows.length} rows loaded` : "No file yet"}</span>
            </div>

            <div className={styles.controls}>
              <label className={styles.field}>
                <span>Campus</span>
                <input
                  className={styles.input}
                  onChange={(event) => setCampus(event.target.value)}
                  placeholder="e.g. Main Campus"
                  value={campus}
                />
              </label>
              <label className={styles.field}>
                <span>Default class</span>
                <select className={styles.select} onChange={(event) => setDefaultClass(event.target.value)} value={defaultClass}>
                  <option value="">No default (class required in file)</option>
                  {classes.map((klass) => (
                    <option key={klass.name} value={klass.name}>{klass.name}</option>
                  ))}
                </select>
              </label>
              <label className={styles.field} style={{ flex: "1 1 260px" }}>
                <span>CSV file — open the demo in Excel, then Save As CSV UTF-8</span>
                <input
                  className={styles.input}
                  accept=".csv,text/csv"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void handleFile(file);
                  }}
                  ref={fileInput}
                  type="file"
                />
              </label>
            </div>

            {fileError ? <div className={`${styles.note} ${styles.noteBad}`}>{fileError}</div> : null}

            {mappedRows.length ? (
              <div className={styles.note}>
                <strong>{fileName}</strong>: {mappedRows.length} row(s) loaded, {mapping.filter((entry) => entry.key).length}/{COLUMNS.length} columns mapped
                {unmapped.length ? ` — ignored: ${unmapped.join(", ")}` : ""}. Ready to validate.
                {mappedRows.filter((row) => Object.values(row).some((value) => value.startsWith("="))).length ? (
                  <div className={`${styles.note} ${styles.noteBad}`}>
                    {mappedRows.filter((row) => Object.values(row).some((value) => value.startsWith("="))).length} row(s)
                    contain formula-style cells that begin with an equals sign. Those rows will be rejected — paste plain values only.
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className={styles.controls} style={{ marginTop: 13 }}>
              <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || !mappedRows.length} type="submit">
                <PlayCircle size={15} />{busy ? "Validating…" : "Run validation (dry run)"}
              </button>
              <span className={styles.hint} style={{ margin: 0 }}>
                Nothing is imported until you confirm the dry-run results in step 2.
              </span>
            </div>
          </form>

          {/* ------------------------------------------------ 02 guide */}
          <section className={styles.panel}>
            <div className={styles.panelHead}>
              <div className={styles.panelTitle}>
                <span className={styles.step}>02</span>
                <div>
                  <h2>Spreadsheet guide</h2>
                  <p>Replace the two demo rows with one row per student and keep the column headings unchanged.</p>
                </div>
              </div>
              <button className={`${styles.btn} ${styles.btnSmall}`} onClick={() => downloadTemplate(true)} type="button">
                <Download size={14} /> Excel demo (CSV)
              </button>
            </div>
            <p className={styles.hint} style={{ marginTop: 0 }}>
              The CSV opens directly in Microsoft Excel. Save as <strong>CSV UTF-8</strong> before uploading.
            </p>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Column</th>
                    <th scope="col">Required?</th>
                    <th scope="col">Example</th>
                    <th scope="col">What to enter</th>
                  </tr>
                </thead>
                <tbody>
                  {FIELD_GUIDE.map((item) => (
                    <tr key={item.field}>
                      <td><strong>{item.field}</strong></td>
                      <td>
                        <span className={`${styles.tag} ${item.required ? styles.tagOk : styles.tagSlate}`}>
                          {item.required ? "Required" : "Optional"}
                        </span>
                      </td>
                      <td><span className={styles.mono}>{item.example}</span></td>
                      <td>{item.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          {/* ------------------------------------------------ dry-run metrics */}
          {dryRun ? (
            <div className={tabulation.metrics} aria-label="Dry run summary">
              <div>
                <span><Upload size={17} aria-hidden="true" /></span>
                <div><small>Total rows</small><strong>{dryRun.summary.total}</strong></div>
              </div>
              <div>
                <span><CircleCheck size={17} aria-hidden="true" /></span>
                <div><small>Valid</small><strong>{dryRun.summary.valid}</strong></div>
              </div>
              <div>
                <span><CircleAlert size={17} aria-hidden="true" /></span>
                <div><small>Warnings</small><strong>{dryRun.summary.warning}</strong></div>
              </div>
              <div>
                <span><CircleX size={17} aria-hidden="true" /></span>
                <div><small>Errors</small><strong>{dryRun.summary.error}</strong></div>
              </div>
            </div>
          ) : null}

          {dryRun ? (
            <div className={styles.channel}>
              <span className={styles.channelIcon}><ListChecks size={17} /></span>
              <div className={styles.channelText}>
                <b>Dry run {dryRun.importReference}</b>
                <div>{campus || "Main Campus"} · review each row below, then confirm the import.</div>
              </div>
              <span className={`${styles.channelTag} ${dryRun.summary.error ? "" : styles.channelTagOk}`}>
                {dryRun.summary.error ? `${dryRun.summary.error} blocked` : "All rows clear"}
              </span>
            </div>
          ) : null}

          {/* -------------------------------------------- 01 confirm import */}
          {dryRun && !importResult ? (
            <form
              className={styles.panel}
              onSubmit={(event) => {
                event.preventDefault();
                confirmImport();
              }}
            >
              <div className={styles.panelHead}>
                <div className={styles.panelTitle}>
                  <span className={styles.step}>01</span>
                  <div>
                    <h2>Choose import mode & confirm</h2>
                    <p>Valid rows can be imported alone, or the whole file can be blocked until every error is fixed.</p>
                  </div>
                </div>
              </div>
              <div className={styles.controls}>
                <label className={styles.field}>
                  <span>Import mode</span>
                  <select className={styles.select} onChange={(event) => setMode(event.target.value as "Valid Only" | "All Or Nothing")} value={mode}>
                    <option value="Valid Only">Import valid rows only (fix errors later)</option>
                    <option value="All Or Nothing">All or nothing (block until every error is cleared)</option>
                  </select>
                </label>
                <button
                  className={styles.btn}
                  disabled={busy || !dryRun.summary.error}
                  onClick={downloadErrorFile}
                  type="button"
                >
                  <Download size={14} /> Error file ({dryRun.summary.error})
                </button>
                <button
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={busy || dryRun.summary.valid + dryRun.summary.warning === 0}
                  type="submit"
                >
                  <Rocket size={15} />
                  {busy ? "Importing…" : `Confirm import (${dryRun.summary.valid + dryRun.summary.warning} rows)`}
                </button>
              </div>
            </form>
          ) : null}

          {importResult ? (
            <div className={`${styles.panel} ${styles.workspaceFocus}`}>
              <div className={styles.panelHead}>
                <div className={styles.panelTitle}>
                  <span className={styles.step}>01</span>
                  <div>
                    <h2>Import {importResult.importReference}</h2>
                    <p>Same-file retry cannot duplicate students — each row keeps one admission number.</p>
                  </div>
                </div>
                <span className={styles.count}>{importedByAdmission} student(s) created</span>
              </div>
              <div className={`${styles.note} ${importResult.error ? styles.noteBad : ""}`}>
                {importResult.error ? (
                  <strong>{importResult.error}</strong>
                ) : (
                  <>
                    <strong>Import completed.</strong> {importedByAdmission} student(s) created from {importResult.results?.length ?? 0} row(s).
                  </>
                )}
                {importResult.results?.length ? (
                  <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                    {importResult.results.map((result) => (
                      <li key={result.rowNumber}>
                        Row {result.rowNumber}: admission number {result.admissionNo} ({result.status})
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <div className={styles.controls} style={{ marginTop: 13 }}>
                <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={reset} type="button">
                  <FileUp size={15} /> Import another file
                </button>
              </div>
            </div>
          ) : null}

          {/* ------------------------------------------- 02 row-by-row results */}
          {dryRun ? (
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div className={styles.panelTitle}>
                  <span className={styles.step}>02</span>
                  <div>
                    <h2>Per-row validation results</h2>
                    <p>Warnings import with a note; errors must be fixed in the spreadsheet and re-uploaded.</p>
                  </div>
                </div>
                <span className={styles.count}>{dryRun.rows.length} rows</span>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th scope="col">Row</th>
                      <th scope="col">Student</th>
                      <th scope="col">Class / section</th>
                      <th scope="col">Guardian</th>
                      <th scope="col">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dryRun.rows.map((row) => (
                      <tr key={row.rowNumber}>
                        <td className={styles.rowNo}>{row.rowNumber}</td>
                        <td><strong>{[row.firstName, row.lastName].filter(Boolean).join(" ") || "—"}</strong></td>
                        <td>{[row.className, row.section].filter(Boolean).join(" - ") || "—"}</td>
                        <td>{row.guardianName ? `${row.guardianName} (${row.guardianMobile})` : "—"}</td>
                        <td>
                          <span className={`${styles.tag} ${row.status === "Valid" ? styles.tagOk : row.status === "Warning" ? styles.tagWarn : styles.tagBad}`}>
                            {row.status}
                          </span>
                          {row.issues.length ? (
                            <span className={styles.cellIssues}>
                              {row.issues.map((issue, index) => (
                                <small className={issue.level === "error" ? styles.cellError : styles.cellWarn} key={index}>
                                  {issue.level === "error" ? "Blocked" : "Warning"} · {issue.field}: {issue.message}
                                </small>
                              ))}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </>
      )}

      {/* ------------------------------------------------------------- audit */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>{step === "setup" ? "03" : "03"}</span>
            <div>
              <h2>Import audit</h2>
              <p>Recent imports — failed rows can be fixed and re-imported by reference.</p>
            </div>
          </div>
          <span className={styles.count}><ListChecks size={13} /> {audit.length} import(s)</span>
        </div>
        {audit.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Reference</th>
                  <th scope="col">Campus</th>
                  <th scope="col">Status</th>
                  <th scope="col">Rows (valid / warn / error)</th>
                  <th scope="col">Imported</th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((entry) => (
                  <tr key={entry.id}>
                    <td><span className={styles.mono}>{entry.importReference}</span></td>
                    <td>{entry.campus}</td>
                    <td>
                      <span className={`${styles.tag} ${entry.status === "Completed" ? styles.tagOk : entry.status === "Blocked" ? styles.tagBad : styles.tagWarn}`}>
                        {entry.status}
                      </span>
                    </td>
                    <td>{entry.valid_rows} / {entry.warning_rows} / {entry.error_rows} of {entry.total_rows}</td>
                    <td><strong>{entry.imported_rows}</strong></td>
                    <td>{entry.createdAt ? String(entry.createdAt).slice(0, 19).replace("T", " ") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.state}>
            <span className={styles.stateIcon}><ListChecks size={22} /></span>
            <h3>No imports yet</h3>
            <p>Every dry run and confirmed import is recorded here with its reference, so a failed file can be fixed and re-imported without duplicating students.</p>
          </div>
        )}
      </section>
    </section>
  );
}