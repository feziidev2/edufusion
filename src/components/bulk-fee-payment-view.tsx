"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  CheckCircle2,
  ClipboardList,
  Download,
  FileSpreadsheet,
  ReceiptText,
  RotateCcw,
  ShieldCheck,
  Undo2,
  Upload,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./bulk-fee-payment-view.module.css";

/**
 * Bulk Fee Payment (PRD: accounting > bulk fee payment).
 *
 *   "Template columns: student/admission ID, invoice number, paid amount,
 *    date, method, receiving account, bank/external reference. Upload >
 *    match invoices > duplicates/overpayments/unmatched rows flag >
 *    preview totals > confirm valid rows > individual payments/receipts
 *    create. File batch aur row reference idempotent hon; error rows
 *    export. Posted rows rollback ke bajaye approved reversal."
 *
 * Upload Excel or CSV (or paste CSV text). The file is parsed against real
 * invoices: every row lands Valid / Warning / Error with the reason -
 * unmatched invoices, student mismatches, bad amounts, unknown methods,
 * duplicate bank references and overpayments all flag. Confirming posts
 * one receipt + one fee_payments row per valid row. The same file always
 * resolves to the same batch (idempotent), a bank reference posts exactly
 * once, error rows export as CSV, and posted money leaves the books only
 * through an approved reversal - never a rollback delete.
 */

type BatchRow = {
  id: number;
  rowNo: number;
  externalReference: string;
  admissionIn: string;
  invoiceIn: string;
  amount: number;
  paymentDate: string;
  methodIn: string;
  receivingAccount: string;
  bankReference: string;
  matchedAdmissionNo: string;
  studentName: string;
  className: string;
  invoiceTotal: number;
  invoicePaid: number;
  rowStatus: "Valid" | "Warning" | "Error";
  issues: string[] | string;
  paymentNo: string;
  paymentId: number;
  processedAt: string;
  reversedAt: string;
};

type Batch = {
  id: number;
  batchReference: string;
  campus: string;
  fileName: string;
  status: string;
  totalRows: number;
  validRows: number;
  warningRows: number;
  errorRows: number;
  postedRows: number;
  reversedRows: number;
  totalAmount: number;
  postedAmount: number;
  reversedAmount: number;
  notes: string;
  createdBy: string;
  createdAt: string;
  confirmedAt: string;
  confirmedBy: string;
  reverseReason: string;
  rows: BatchRow[];
};

type Listing = {
  options: {
    campuses: string[];
    methods: string[];
    templateHeader: string;
  };
  batches: Batch[];
  counters: { batches: number; pending: number; receipts: number; postedAmount: number; reversedAmount: number };
  userRole: string;
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function issuesOf(row: BatchRow): string[] {
  if (Array.isArray(row.issues)) return row.issues;
  try {
    const parsed = JSON.parse(row.issues || "[]");
    return Array.isArray(parsed) ? parsed : [String(parsed)];
  } catch {
    return row.issues ? [String(row.issues)] : [];
  }
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

function statusChip(status: string) {
  if (status === "Completed") return "dpv-chip dpv-chip-green";
  if (status === "Completed With Errors") return "dpv-chip dpv-chip-blue-fiv";
  if (status === "Pending Confirmation") return "dpv-chip dpv-chip-orange";
  if (status === "Reversed") return "dpv-chip dpv-chip-gray";
  return "dpv-chip dpv-chip-red";
}

function rowChip(status: string) {
  if (status === "Valid") return "dpv-chip dpv-chip-green";
  if (status === "Warning") return "dpv-chip dpv-chip-orange";
  return "dpv-chip dpv-chip-red";
}

function toCsv(lines: string[][]) {
  return lines
    .map((line) => line.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
}

function downloadCsv(fileName: string, lines: string[][]) {
  const csv = toCsv(lines);
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export default function BulkFeePaymentView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 9000);
  };

  /* ---------------- listing ---------------- */
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = (await api("/api/bulk-fee-payment")) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The bulk payment data could not be listed.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, []);

  /* ---------------- upload ---------------- */
  const [campus, setCampus] = useState("");
  const [fileName, setFileName] = useState("");
  const [csvText, setCsvText] = useState("");
  const [readingFile, setReadingFile] = useState(false);
  const [fileError, setFileError] = useState("");
  const [notes, setNotes] = useState("");
  const [parsedBatchId, setParsedBatchId] = useState<number | null>(null);

  const parsedBatch = useMemo(
    () => listing?.batches.find((b) => b.id === parsedBatchId) ?? null,
    [listing, parsedBatchId],
  );

  const onFile = async (file: File | null) => {
    if (!file) return;
    setFileName("");
    setCsvText("");
    setParsedBatchId(null);
    setFileError("");
    setReadingFile(true);
    try {
      if (file.name.toLowerCase().endsWith(".xlsx")) {
        const { readSheet } = await import("read-excel-file/browser");
        const rows = await readSheet(file, { dateFormat: "yyyy-mm-dd" });
        setCsvText(toCsv(rows.map((row) => row.map((cell) =>
          cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? ""),
        ))));
      } else {
        setCsvText(await file.text());
      }
      setFileName(file.name);
    } catch {
      setFileError("The file could not be read. Choose a valid Excel (.xlsx) or CSV file.");
    } finally {
      setReadingFile(false);
    }
  };

  const parseFile = async () => {
    setBusy(true);
    try {
      const data = (await api("/api/bulk-fee-payment", {
        method: "POST",
        body: JSON.stringify({ kind: "parse", campus, fileName, csvText, notes }),
      })) as { message: string; batchId: number; alreadyExists?: boolean };
      notify(data.message);
      setParsedBatchId(data.batchId);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The file could not be parsed.");
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- actions ---------------- */
  const [reverseFor, setReverseFor] = useState<number | null>(null);
  const [reverseReason, setReverseReason] = useState("");

  const act = async (kind: "confirm" | "discard" | "reverse", batch: Batch) => {
    setBusy(true);
    try {
      const data = (await api("/api/bulk-fee-payment", {
        method: "POST",
        body: JSON.stringify({ kind, batchId: batch.id, reason: reverseReason }),
      })) as { message: string };
      notify(data.message);
      setReverseFor(null);
      setReverseReason("");
      if (parsedBatchId === batch.id && kind !== "confirm") setParsedBatchId(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The action failed.");
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- exports ---------------- */
  const exportErrors = (batch: Batch) => {
    const flagged = batch.rows.filter((r) => r.rowStatus !== "Valid");
    const lines = [
      ["Row No", "Student/Admission ID", "Invoice Number", "Paid Amount", "Date", "Method", "Receiving Account", "Bank/External Reference", "Status", "Issues"],
      ...flagged.map((r) => [
        String(r.rowNo), r.admissionIn, r.invoiceIn, String(r.amount), r.paymentDate, r.methodIn,
        r.receivingAccount, r.bankReference, r.rowStatus, issuesOf(r).join(" | "),
      ]),
    ];
    downloadCsv(`bulk-payment-errors-${batch.batchReference}.csv`, lines);
    notify(`${flagged.length} flagged row(s) exported - fix them and upload the corrected file fresh.`);
  };

  const downloadTemplate = () => {
    const header = listing?.options.templateHeader ?? "Student/Admission ID,Invoice Number,Paid Amount,Date,Method,Receiving Account,Bank/External Reference";
    downloadCsv("bulk-fee-payment-template.csv", [
      header.split(","),
      ["EF-2026-0001", "INV-2026-0002", "5000", "2026-11-05", "Bank Transfer", "Main Bank Account", "CHLN-881234"],
      ["EF-2026-0002", "INV-2026-0003", "2500", "2026-11-05", "Cash", "Cash Counter", ""],
    ]);
  };

  const isAdmin = listing?.userRole === "admin";
  const currentStep = parsedBatch?.confirmedAt ? "post" : parsedBatch ? "review" : "upload";
  const metrics = [
    { icon: ClipboardList, value: listing?.counters.batches, color: "teal" },
    { icon: Upload, value: listing?.counters.pending, color: "amber" },
    { icon: Wallet, value: listing?.counters.receipts, color: "violet" },
    { icon: Banknote, value: listing ? money(listing.counters.postedAmount) : undefined, color: "blue" },
  ];

  return (
    <section className={`dpv-page ${styles.page}`}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>{page.title}</h1>
          <p className={styles.subtitle}>Match a batch of Excel or CSV payments to invoices, then review the results before posting.</p>
        </div>
        <ol className={styles.workflow} aria-label="Payment workflow">
          <li aria-current={currentStep === "upload" ? "step" : undefined}><Upload size={21} /><span>Upload</span></li>
          <li aria-current={currentStep === "review" ? "step" : undefined}><ClipboardList size={21} /><span>Review</span></li>
          <li aria-current={currentStep === "post" ? "step" : undefined}><ReceiptText size={21} /><span>Post</span></li>
        </ol>
      </header>

      <section className={styles.metrics} aria-label="Bulk payment summary">
        {page.metrics.map((metric, index) => {
          const { icon: MetricIcon, value, color } = metrics[index];
          return (
            <article className={styles.metric} key={metric.label}>
              <div className={styles.metricIcon} data-color={color}><MetricIcon size={19} /></div>
              <div>
                <span>{metric.label}</span>
                <strong>{value ?? "—"}</strong>
              </div>
            </article>
          );
        })}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className="form-message saved" role="status">{toast}</div> : null}

      <div className={styles.workspace}>
        <section className={styles.panel} aria-label="Upload the payment file">
          <div className={styles.sectionHeading}>
            <div className={styles.sectionIcon}><Upload size={20} /></div>
            <div>
              <h2>Upload the payment file</h2>
              <p>Upload a file and choose the campus to match against.</p>
            </div>
          </div>
          <div className={styles.filePicker} data-selected={Boolean(fileName && fileName !== "pasted.csv")}>
            <div className={styles.fileIcon}><FileSpreadsheet size={23} /></div>
            <div className={styles.fileCopy}>
              <strong>{readingFile ? "Reading payment file…" : fileName && fileName !== "pasted.csv" ? fileName : "Choose a payment file"}</strong>
              <small>Excel .xlsx or CSV · Up to 500 payment rows</small>
            </div>
            <span className={styles.browse} aria-hidden="true">Browse files</span>
            <input
              accept=".xlsx,.csv,text/csv"
              aria-label="Choose a payment file"
              disabled={busy || readingFile}
              onChange={(e) => onFile(e.target.files?.[0] ?? null)}
              type="file"
            />
          </div>
          {fileError ? <div className="form-message error" role="alert">{fileError}</div> : null}
          <div className="dpv-grid">
            <label>
              <span>Campus *</span>
              <select onChange={(e) => setCampus(e.target.value)} value={campus}>
                <option value="">Choose campus…</option>
                {(listing?.options.campuses ?? []).map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Notes <small className={styles.optional}>optional</small></span>
              <input onChange={(e) => setNotes(e.target.value)} placeholder="e.g. November bank statement" type="text" value={notes} />
            </label>
          </div>
          <details className={styles.csv}>
            <summary>Paste or edit CSV text</summary>
            <label>
              <span>CSV text</span>
              <textarea
                disabled={busy || readingFile}
                onChange={(e) => {
                  setCsvText(e.target.value);
                  if (!fileName) setFileName("pasted.csv");
                  setParsedBatchId(null);
                  setFileError("");
                }}
                placeholder={listing?.options.templateHeader ?? "Student/Admission ID,Invoice Number,Paid Amount,Date,Method,Receiving Account,Bank/External Reference"}
                rows={4}
                value={csvText}
              />
            </label>
          </details>
          <div className={styles.uploadActions}>
            <button
              className="btn primary"
              disabled={busy || readingFile || !campus || !csvText.trim()}
              onClick={parseFile}
              type="button"
            >
              Parse &amp; match invoices <ArrowRight size={16} />
            </button>
          </div>
        </section>
        <aside className={styles.resources} aria-label="Templates and posting rules">
          <div className={styles.template}>
            <div className={styles.sectionIcon}><FileSpreadsheet size={23} /></div>
            <h2>Payment template</h2>
            <p>Enter one payment per row on the <b>Payments</b> tab. The <b>Example</b> tab shows how to fill it in.</p>
            <a className={`btn primary ${styles.templateDownload}`} download href="/bulk-fee-payment-template.xlsx">
              <Download size={16} />Download Excel Template
            </a>
            <button className={styles.csvDownload} onClick={downloadTemplate} type="button">
              <Download size={14} />Download CSV template
            </button>
          </div>
          <div className={styles.postingNote}>
            <ShieldCheck size={19} />
            <div>
              <strong>Admin approval before posting</strong>
              <p>Matching only creates a preview. Each bank reference can post once. Posted payments require an approved reversal.</p>
            </div>
          </div>
        </aside>
      </div>

      {/* -------- preview of the parsed batch -------- */}
      {parsedBatch ? (
        <>
          <div className={styles.panel}>
            <div className={styles.historyHeading}>
              <h2>Preview - batch {parsedBatch.batchReference}</h2>
              <small>
                {parsedBatch.totalRows} row(s) · {parsedBatch.validRows} valid · {parsedBatch.warningRows} flagged · {parsedBatch.errorRows} error · postable PKR {money(parsedBatch.totalAmount)}
              </small>
            </div>
            <div className="dpv-table-wrap">
              <table className="dpv-table">
                <thead>
                  <tr><th>Row</th><th>Invoice / Student</th><th>Amount</th><th>Status &amp; flags</th></tr>
                </thead>
                <tbody>
                  {parsedBatch.rows.map((row) => (
                    <tr key={row.id}>
                      <td><b>#{row.rowNo}</b><small>{row.methodIn}{row.receivingAccount ? ` · ${row.receivingAccount}` : ""}{row.bankReference ? ` · ref ${row.bankReference}` : ""}</small></td>
                      <td>
                        <b>{row.invoiceIn}</b>
                        <small>{row.rowStatus === "Error" ? (row.admissionIn ? `${row.admissionIn} - unmatched` : "unmatched") : `${row.studentName ?? "—"} · ${row.className ?? "—"} · ${row.matchedAdmissionNo ?? ""}`}</small>
                        {row.rowStatus !== "Error" ? <small>bill PKR {money(row.invoiceTotal)} · paid PKR {money(row.invoicePaid)}</small> : null}
                      </td>
                      <td><b>{money(row.amount)}</b><small>{row.paymentDate || "—"}</small></td>
                      <td>
                        <span className={rowChip(row.rowStatus)}>{row.rowStatus}</span>
                        {row.paymentNo ? <small><CheckCircle2 size={11} /> {row.paymentNo}{row.reversedAt ? " (reversed)" : ""}</small> : null}
                        <ul className="bfp-issues">
                          {issuesOf(row).map((issue, i) => (
                            <li key={i}><AlertTriangle size={10} />{issue}</li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="student-form-actions dpv-actions cpv-margin">
              <button
                className="btn primary"
                disabled={busy || parsedBatch.status !== "Pending Confirmation" || !isAdmin}
                onClick={() => act("confirm", parsedBatch)}
                type="button"
              >
                <Banknote size={14} />Confirm &amp; post {parsedBatch.validRows + parsedBatch.warningRows} valid row(s)
              </button>
              {parsedBatch.errorRows ? (
                <button className="btn secondary" onClick={() => exportErrors(parsedBatch)} type="button">
                  <Download size={14} />Export {parsedBatch.errorRows} error row(s)
                </button>
              ) : null}
              {isAdmin && parsedBatch.status === "Pending Confirmation" ? (
                <button className="btn secondary" disabled={busy} onClick={() => act("discard", parsedBatch)} type="button">
                  Discard (nothing posted)
                </button>
              ) : null}
              {!isAdmin && parsedBatch.status === "Pending Confirmation" ? (
                <small className="dpv-warn"><ShieldCheck size={12} />Admin confirmation required.</small>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      {/* -------- the batch trail -------- */}
      <section className={styles.panel} aria-label="Payment file batches">
        <div className={styles.historyHeading}>
          <div className={styles.sectionHeading}>
            <div className={styles.sectionIcon}><ClipboardList size={20} /></div>
            <div>
              <h2>Payment file batches</h2>
              <p>Review uploads, receipts, and batch decisions.</p>
            </div>
          </div>
          <button className="btn secondary" disabled={loading} onClick={load} type="button">
            <RotateCcw size={15} />Refresh
          </button>
        </div>
        <div className="dpv-table-wrap">
          <table className="dpv-table">
            <thead>
              <tr><th>Batch</th><th>Rows</th><th>Receipts</th><th>Decision</th></tr>
            </thead>
            <tbody>
              {listing?.batches.length ? (
                listing.batches.map((batch) => {
                  const postedLeft = batch.rows.filter((r) => r.paymentNo && !r.reversedAt).length;
                  return (
                    <tr key={batch.id}>
                      <td>
                        <b>{batch.batchReference}</b>
                        <span className={statusChip(batch.status)}>{batch.status}</span>
                        <small>{batch.campus}{batch.fileName ? ` · ${batch.fileName}` : ""}</small>
                        <small>uploaded by {batch.createdBy || "—"} · {batch.createdAt}</small>
                        {batch.confirmedAt ? <small>confirmed by {batch.confirmedBy} · {batch.confirmedAt}</small> : null}
                      </td>
                      <td>
                        <small>{batch.totalRows} total · {batch.validRows} valid · {batch.warningRows} flagged · {batch.errorRows} error</small>
                        <small>file total PKR {money(batch.totalAmount)}</small>
                        <button className="bfp-linkbtn" onClick={() => exportErrors(batch)} type="button">
                          <Download size={11} />Export flagged rows
                        </button>
                      </td>
                      <td>
                        <small>{batch.postedRows} posted · PKR {money(batch.postedAmount)}</small>
                        {batch.reversedRows ? <small>{batch.reversedRows} reversed · PKR {money(batch.reversedAmount)}</small> : null}
                        {batch.rows.filter((r) => r.paymentNo).slice(0, 3).map((r) => (
                          <small key={r.id}><ArrowRight size={10} />{`${r.invoiceIn}: ${money(r.amount)} → ${r.paymentNo}${r.reversedAt ? " (reversed)" : ""}`}</small>
                        ))}
                      </td>
                      <td>
                        {batch.status === "Pending Confirmation" && isAdmin ? (
                          <div className="dpv-btnrow">
                            <button className="btn primary" disabled={busy} onClick={() => act("confirm", batch)} type="button">Confirm &amp; post</button>
                            <button className="btn secondary" disabled={busy} onClick={() => act("discard", batch)} type="button">Discard</button>
                          </div>
                        ) : null}
                        {batch.status !== "Pending Confirmation" && batch.status !== "Reversed" && postedLeft > 0 && isAdmin ? (
                          reverseFor === batch.id ? (
                            <div className="bfp-reversebox">
                              <input onChange={(e) => setReverseReason(e.target.value)} placeholder="Reason for the approved reversal…" type="text" value={reverseReason} />
                              <div className="dpv-btnrow">
                                <button className="btn secondary" disabled={busy || !reverseReason.trim()} onClick={() => act("reverse", batch)} type="button">
                                  <Undo2 size={13} />Approve reversal
                                </button>
                                <button className="btn secondary" onClick={() => { setReverseFor(null); setReverseReason(""); }} type="button">Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <button className="btn secondary" onClick={() => setReverseFor(batch.id)} type="button">
                              <Undo2 size={13} />Approved reversal
                            </button>
                          )
                        ) : null}
                        {!isAdmin && batch.status === "Pending Confirmation" ? (
                          <small className="dpv-warn"><ShieldCheck size={12} />Admin confirmation required.</small>
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={4}>
                    <div className={styles.empty}>
                      <div className={styles.sectionIcon}><ReceiptText size={20} /></div>
                      <strong>{listing ? "No payment batches yet" : loading ? "Loading batches…" : "Batch history unavailable"}</strong>
                      {listing ? <p>Matched payment files will appear here.</p> : null}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}
