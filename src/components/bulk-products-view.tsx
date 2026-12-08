"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, CircleAlert, ClipboardCheck, Download, FileSpreadsheet, PackagePlus, RefreshCw, Upload, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { MAX_IMPORT_ROWS, PRODUCT_COLUMNS, parseProductCsv, reviewProductImport, type ImportMode, type ImportOptions, type ProductColumn } from "@/lib/product-import";
import shared from "./detailed-income-report-view.module.css";
import styles from "./bulk-products-view.module.css";

type Mapping = Partial<Record<ProductColumn, number>>;
type Result = {
  imported: number; updated: number; skipped: number;
  details: { row: number; sku: string; action: string }[];
  rejected: { row: number; sku: string; error: string }[];
};
const endpoint = "/api/inventory/bulk-products";
const maxFileBytes = 5 * 1024 * 1024;
const labelByStatus = { new: "New", update: "Update", skip: "Skip", invalid: "Rejected" };
const template = PRODUCT_COLUMNS.map(({ label }) => label).join(",") + "\r\n";

async function request<T>(body?: object, signal?: AbortSignal) {
  const response = await fetch(endpoint, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The import request failed.");
  return data as T;
}

function spreadsheetText(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

export default function BulkProductsView({ page }: { page: PageSpec }) {
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [loadError, setLoadError] = useState("");
  const [checking, setChecking] = useState(true);
  const [mode, setMode] = useState<ImportMode>("skip");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [overrides, setOverrides] = useState<{ signature: string; cells: Mapping }>({ signature: "", cells: {} });
  const [previewFilter, setPreviewFilter] = useState("all");
  const [error, setError] = useState("");
  const [importError, setImportError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const resultPanel = useRef<HTMLElement>(null);
  const posting = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setChecking(true);
    setLoadError("");
    try {
      const catalogue = await request<ImportOptions>(undefined, signal);
      if (!signal?.aborted) setOptions(catalogue);
    } catch (failure) {
      if (!signal?.aborted) setLoadError(failure instanceof Error ? failure.message : "Could not load inventory options.");
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load catalogue options on mount.
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const locked = busy || reading;
  const prepared = useMemo(() => {
    if (csv.length > maxFileBytes) return { rows: [], error: "Split this import into files of 5 MB or less." };
    try {
      return { rows: parseProductCsv(csv), error: "" };
    } catch (failure) {
      return { rows: [], error: failure instanceof Error ? failure.message : "Could not parse this CSV." };
    }
  }, [csv]);
  const header = prepared.rows[0]?.cells ?? [];
  const bodyRows = prepared.rows.slice(1);
  const signature = JSON.stringify(header);
  const automatic = Object.fromEntries(PRODUCT_COLUMNS.map(({ key, aliases }) =>
    [key, header.findIndex((title) => (aliases as readonly string[]).includes(title.toLowerCase().replace(/[^a-z0-9]/g, "")))],
  )) as Mapping;
  const mapping = { ...automatic, ...(overrides.signature === signature ? overrides.cells : {}) };
  const missing = PRODUCT_COLUMNS.filter(({ key, required }) => required && (mapping[key] ?? -1) < 0).map(({ label }) => label);
  const usedColumns = Object.values(mapping).filter((index) => index >= 0);
  const duplicates = new Set(usedColumns).size < usedColumns.length;
  const mappingError = missing.length ? "Map these required columns: " + missing.join(", ") + "." :
    duplicates ? "Use a different source column for each field." : "";
  const oversize = bodyRows.length > MAX_IMPORT_ROWS;
  const reviewed = options && !mappingError && !oversize ? reviewProductImport(bodyRows.map(({ row, cells }) => ({
    ...Object.fromEntries(PRODUCT_COLUMNS.map(({ key }) => [key, cells[mapping[key] ?? -1] ?? ""])), row,
  })), options, mode) : [];
  const counts = reviewed.reduce((values, row) => { values[row.status]++; return values; }, { new: 0, update: 0, skip: 0, invalid: 0 });
  const actionable = counts.new + counts.update;
  const filtered = reviewed.filter((row) => previewFilter === "all" || row.status === previewFilter);
  const issue = error || loadError;
  const resultRows = result ? [...result.details, ...result.rejected.map(({ row, sku, error }) => ({ row, sku, action: "Rejected · " + error }))].sort((a, b) => a.row - b.row) : [];

  function downloadTemplate() {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([template], { type: "text/csv;charset=utf-8" }));
    link.href = url;
    link.download = "products-bulk-template.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function clear() {
    setCsv("");
    setFileName("");
    setOverrides({ signature: "", cells: {} });
    setPreviewFilter("all");
    setResult(null);
    setError("");
    setImportError("");
    if (fileInput.current) fileInput.current.value = "";
  }

  async function readFile(file?: File) {
    if (!file || locked) return;
    setDragging(false);
    if (!/\.(csv|xlsx)$/i.test(file.name) || file.size > maxFileBytes) {
      setError("Choose a CSV or Excel (.xlsx) file up to 5 MB.");
      return;
    }
    setReading(true);
    setError("");
    try {
      let content: string;
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import("read-excel-file/browser");
        const rows = await readSheet(file);
        content = rows.map((row) => row.map((cell) =>
          spreadsheetText(cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? "")),
        ).join(",")).join("\n");
      } else {
        content = await file.text();
      }
      setCsv(content);
      setFileName(file.name);
      setOverrides({ signature: "", cells: {} });
      setPreviewFilter("all");
      setResult(null);
      setImportError("");
    } catch {
      setError("This file could not be read. Choose a valid CSV or Excel (.xlsx) file.");
    } finally {
      setReading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function runImport() {
    if (!actionable || posting.current || locked || checking || loadError) return;
    posting.current = true;
    setBusy(true);
    setImportError("");
    setResult(null);
    try {
      const invalid = reviewed.filter((row) => row.status === "invalid").map(({ row, input, note }) => ({ row, sku: input.sku, error: note }));
      const data = await request<Result>({
        kind: "import", mode, rows: reviewed.filter((row) => row.status !== "invalid").map(({ input, row }) => ({ ...input, row })),
      });
      setResult({ ...data, rejected: [...data.rejected, ...invalid] });
      await load();
      resultPanel.current?.focus({ preventScroll: true });
      resultPanel.current?.scrollIntoView({ block: "start" });
    } catch (failure) {
      setImportError(failure instanceof Error ? failure.message : "Import failed.");
    } finally {
      setBusy(false);
      posting.current = false;
    }
  }

  return (
    <section className={shared.page + " " + styles.page}>
      <header className={shared.hero + " " + styles.hero}>
        <div>
          <p className={shared.eyebrow}><FileSpreadsheet size={16} />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={shared.intro}>Import a product list, review what will change, and post opening stock for new SKUs.</p>
          <div className={shared.actions}>
            <button type="button" className={shared.jump} onClick={downloadTemplate}><Download size={16} />Download CSV template</button>
            <Link className={shared.export} href="/inventory/products-and-stock">Products &amp; Stock <ArrowUpRight size={15} /></Link>
          </div>
        </div>
        <div className={shared.heroSummary + " " + styles.scope}>
          <span className={shared.heroIcon}><Upload size={18} /></span>
          <div><p>Import file</p><strong>CSV or Excel (.xlsx)</strong><small>Up to {MAX_IMPORT_ROWS.toLocaleString()} rows · 5 MB</small></div>
        </div>
      </header>

      <section className={shared.transactions} aria-labelledby="import-source">
        <div className={shared.tableHeading}>
          <div><h2 id="import-source">Choose your data</h2><p>Upload a file or paste CSV below.</p></div>
          <button className={shared.receiptButton} type="button" disabled={locked || checking} onClick={() => void load()}><RefreshCw size={14} />Refresh catalogue</button>
        </div>
        <div className={styles.setup}>
          <div className={styles.upload} data-dragging={dragging}
            onDragOver={(event) => { event.preventDefault(); if (!locked) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => { event.preventDefault(); setDragging(false); void readFile(event.dataTransfer.files[0]); }}>
            <span className={styles.uploadIcon}><Upload size={22} /></span>
            <strong>{reading ? "Reading file…" : fileName || "Drop a file here"}</strong>
            <input ref={fileInput} type="file" accept=".csv,.xlsx,text/csv" className={shared.srOnly} tabIndex={-1}
              aria-label="Upload product file" disabled={locked} onChange={(event) => void readFile(event.target.files?.[0])} />
            <button type="button" className={shared.receiptButton} disabled={locked} onClick={() => fileInput.current?.click()}>Choose file</button>
          </div>
          <fieldset className={styles.modes} disabled={locked}>
            <legend>When a SKU already exists</legend>
            <label><input type="radio" name="product-import-mode" checked={mode === "skip"} onChange={() => { setMode("skip"); setResult(null); }} /><span><strong>Skip existing SKUs</strong><small>Leave those product records as they are.</small></span></label>
            <label><input type="radio" name="product-import-mode" checked={mode === "update"} onChange={() => { setMode("update"); setResult(null); }} /><span><strong>Update product details</strong><small>Update prices and other details. Existing stock stays the same.</small></span></label>
          </fieldset>
        </div>
        <div className={styles.paste}>
          <label>Paste CSV<textarea rows={3} value={csv} disabled={locked} placeholder={template.trim()} onChange={(event) => {
            setCsv(event.target.value); setFileName(""); setResult(null); setError(""); setImportError("");
          }} /></label>
          <div className={styles.sourceFoot}>
            <details><summary>Catalogue values and required columns</summary>
              <p>Required columns · {PRODUCT_COLUMNS.filter(({ required }) => required).map(({ label }) => label).join(", ")}</p>
              <p>In Excel, format the SKU column as Text to keep leading zeros.</p>
              {options && <dl><div><dt>Active stores</dt><dd>{options.stores.join(", ") || "None"}</dd></div>
                <div><dt>Active categories</dt><dd>{options.categories.join(", ") || "None"}</dd></div>
                <div><dt>Units</dt><dd>{options.units.join(", ")}</dd></div></dl>}
            </details>
            <button type="button" className={shared.receiptButton} disabled={locked || (!csv && !error)} onClick={clear}><X size={14} />Clear</button>
          </div>
          {issue && <p className={styles.error} role="alert">{issue}</p>}
        </div>
      </section>

      <section className={shared.transactions} aria-labelledby="import-preview">
        <div className={shared.tableHeading}>
          <div><h2 id="import-preview">Review and import</h2><p>{bodyRows.length ? bodyRows.length + " data rows" : "Preview the file before saving any products."}</p></div>
          {reviewed.length > 0 && <label className={styles.filter}>Show <select value={previewFilter} onChange={(event) => setPreviewFilter(event.target.value)}>
            <option value="all">All rows</option><option value="new">New</option><option value="update">Updates</option><option value="skip">Skipped</option><option value="invalid">Rejected</option>
          </select></label>}
        </div>
        {header.length > 0 && <details className={styles.mapping} open={mappingError ? true : undefined}>
          <summary>Column mapping</summary>
          <div className={styles.mapFields}>{PRODUCT_COLUMNS.map(({ key, label, required }) => <label key={key}>{label}{required ? "" : " (optional)"}
            <select disabled={locked} value={mapping[key] ?? -1} onChange={(event) => {
              const value = Number(event.target.value);
              setOverrides({ signature, cells: { ...(overrides.signature === signature ? overrides.cells : {}), [key]: value } });
              setResult(null);
            }}><option value={-1}>Unmapped</option>{header.map((name, index) => <option key={index} value={index}>{name || "Column " + (index + 1)}</option>)}</select>
          </label>)}</div>
        </details>}
        {(prepared.error || (header.length > 0 && mappingError) || oversize) &&
          <p className={styles.previewError} role="alert"><CircleAlert size={16} />{prepared.error || (oversize ? "Split this into imports of no more than " + MAX_IMPORT_ROWS + " rows." : mappingError)}</p>}
        {reviewed.length > 0 && <div className={styles.stats} aria-label="Preview totals">
          {Object.entries(counts).map(([status, count]) => <div key={status}><span className={styles.tag} data-status={status}>{labelByStatus[status as keyof typeof labelByStatus]}</span><strong>{count}</strong></div>)}
        </div>}
        {filtered.length ? <div className={shared.tableWrap + " " + styles.tableWrap} role="region" aria-label="Import preview table" tabIndex={0}>
          <table className={shared.table + " " + styles.previewTable}><thead><tr><th>Row / Status</th><th>Product</th><th>Category / Unit</th><th>Price (PKR)</th><th>Opening stock</th><th>Store</th><th>Validation</th></tr></thead>
            <tbody>{filtered.map(({ row, input, status, note }) => <tr key={row}>
              <td>{row} <span className={styles.tag} data-status={status}>{labelByStatus[status]}</span></td>
              <td><strong>{input.name || "—"}</strong><small>{input.sku || "—"}</small></td>
              <td>{input.category || "—"}<small>{input.unit}</small></td><td>{input.sellingPrice || "—"}</td>
              <td>{status === "update" || status === "skip" ? "—" : input.stock || "—"}</td><td>{input.store || "—"}</td><td>{note}</td>
            </tr>)}</tbody>
          </table>
        </div> : !prepared.error && !oversize && !mappingError && <p className={shared.empty}>{checking ? "Loading inventory options…" : reviewed.length ? "No rows match this view." : "No rows to preview."}</p>}
        {importError && <p className={styles.previewError} role="alert">{importError}</p>}
        <div className={styles.importFoot}>
          <p>{counts.invalid ? counts.invalid + " rejected rows will be left out of the import." : "New products receive one opening stock entry."}</p>
          <button className={shared.generate} type="button" disabled={!actionable || locked || checking || !!loadError} onClick={() => void runImport()}>
            <ArrowRight size={15} />{busy ? "Importing…" : actionable ? "Import " + actionable + (actionable === 1 ? " row" : " rows") : "Import products"}
          </button>
        </div>
      </section>

      {result && <section className={shared.transactions} aria-labelledby="import-result" ref={resultPanel} tabIndex={-1}>
        <div className={shared.tableHeading}><div><h2 id="import-result"><ClipboardCheck size={17} />Import result</h2>
          <p>{result.imported} added · {result.updated} updated · {result.skipped} skipped · {result.rejected.length} rejected</p>
        </div><Link className={shared.receiptButton} href="/inventory/products-and-stock"><PackagePlus size={15} />View stock register</Link></div>
        <div className={shared.tableWrap + " " + styles.tableWrap} role="region" aria-label="Import results table" tabIndex={0}>
          <table className={shared.table + " " + styles.resultTable}><thead><tr><th>Row</th><th>SKU</th><th>Outcome</th></tr></thead>
            <tbody>{resultRows.map(({ row, sku, action }) => <tr key={row}><td>{row}</td><td><strong>{sku || "—"}</strong></td><td>{action}</td></tr>)}</tbody>
          </table>
        </div>
      </section>}
    </section>
  );
}
