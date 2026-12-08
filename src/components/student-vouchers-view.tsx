"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Filter,
  Info,
  Landmark,
  Printer,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";

/**
 * Print Fee Vouchers > Student Vouchers (PRD: accounting > print fee vouchers).
 *
 *   "Session/month/class/student aur invoice status select > issued invoice
 *    choose > layout, copies, bank details aur QR payment reference preview >
 *    print/download. Voucher generated from existing invoice; print se nayi
 *    fee create na ho. Reprint same voucher ID with latest balance/as-of
 *    timestamp; paid/voided clearly stamped."
 *
 * Staged the way the API keeps it: the register lists invoices by session /
 * month / class / student / status, an issued invoice becomes a voucher
 * preview with the LIVE balance, and printing or downloading never touches
 * the fee books - vouchers are attested views of invoices, not documents
 * that make new ones. A reprint reuses the SAME voucher number and carries
 * the fresh outstanding with a new as-of stamp; paid and voided bills print
 * clearly stamped instead of payable.
 */

type Charge = {
  feeHead: string;
  chargeType: string;
  serviceMonth: string;
  servicePeriod: string;
  quantity: number;
  unitAmount: number;
  amount: number;
  discountAmount: number;
  taxName: string;
  taxAmount: number;
  netAmount: number;
};

type Payment = {
  amount: number;
  method: string;
  reference: string;
  status: string;
  receivedAt: string;
  notes: string;
};

type VoucherDoc = {
  voucher: {
    id: number;
    voucherNo: string;
    copyDate: string;
    copies: number;
    printCount: number;
    lastPrintedAt: string | null;
    lastPrintedBy: string | null;
    lastOutstanding: number;
    lastLayout: string;
  };
  invoice: {
    id: number;
    invoiceNo: string;
    admissionNo: string;
    studentName: string;
    className: string;
    sessionName: string;
    campus: string;
    issueDate: string;
    dueDate: string;
    subtotal: number;
    discount: number;
    taxAmount: number;
    total: number;
    paid: number;
    credits: number;
    outstanding: number;
    status: string;
    voidReason: string;
  };
  charges: Charge[];
  payments: Payment[];
  stamp: string;
  asOf: string;
};

type Row = {
  invoiceId: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sessionName: string;
  campus: string;
  issueDate: string;
  dueDate: string;
  subtotal: number;
  discount: number;
  taxAmount: number;
  total: number;
  paid: number;
  credits: number;
  outstanding: number;
  status: string;
  voucher: {
    id: number;
    voucherNo: string;
    copies: number;
    printCount: number;
    lastPrintedAt: string | null;
    lastPrintedBy: string | null;
    lastOutstanding: number;
    lastLayout: string;
  } | null;
};

type Listing = {
  options: {
    sessions: string[];
    months: string[];
    classes: string[];
    students: { admissionNo: string; studentName: string }[];
    statuses: string[];
  };
  rows: Row[];
  counters: { invoicesFound: number; vouchersIssued: number; reprints: number; payable: number };
  userRole: string;
};

/** The paying-at-the-bank block — module constants until the school
    enters its own bundle/tags in settings; shown as-printed on the paper. */
const BANK = {
  payee: "EduFusion School System",
  bankName: "Meezan Bank Ltd. - Jinnah Road Branch",
  accountNo: "0912-0101994521",
  accountTitle: "EduFusion School System",
};

const COPY_LABELS = ["Bank Copy", "School Copy", "Student Copy"];
const LAYOUTS = ["Standard", "Detailed"];
const EMPTY_FILTERS = { session: "", month: "", class: "", admissionNo: "", status: "" };

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

function qRReference(doc: VoucherDoc) {
  return `EFVCH:${doc.voucher.voucherNo}|INV:${doc.invoice.invoiceNo}|ADMISSION:${doc.invoice.admissionNo}|STAMP:${doc.stamp}|PAYABLE:${doc.invoice.outstanding.toFixed(2)}`;
}

function stampTone(stamp: string) {
  if (stamp === "Paid") return "dpv-chip dpv-chip-green";
  if (stamp === "Voided") return "dpv-chip dpv-chip-red";
  if (stamp === "Overdue") return "dpv-chip dpv-chip-orange";
  if (stamp === "Partially Paid") return "dpv-chip dpv-chip-blue";
  return "dpv-chip dpv-chip-gray";
}

function statusChip(status: string) {
  return stampTone(status);
}

export default function StudentVouchersView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 10000);
  };

  /* ---------------- the register ---------------- */
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [loading, setLoading] = useState(false);
  const appliedFilters = useRef(EMPTY_FILTERS);
  const listingRequest = useRef(0);

  const load = async (apply = appliedFilters.current, refresh = false) => {
    const request = ++listingRequest.current;
    appliedFilters.current = apply;
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    Object.entries(apply).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });
    const query = params.toString();
    try {
      const data = (await api(`/api/print-fee-vouchers/student-vouchers${query ? `?${query}` : ""}`, {
        cache: "no-store",
      })) as Listing;
      if (request !== listingRequest.current) return;
      setListing(data);
      if (refresh) notify("Invoice register refreshed.");
    } catch (err) {
      if (request === listingRequest.current) {
        setError(err instanceof Error ? err.message : "The voucher register could not be listed.");
      }
    } finally {
      if (request === listingRequest.current) setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setFilter = (key: keyof typeof filters, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    void load(EMPTY_FILTERS);
  };

  /* ---------------- the voucher preview ---------------- */
  const [doc, setDoc] = useState<VoucherDoc | null>(null);
  const [copies, setCopies] = useState(1);
  const [layout, setLayout] = useState("Standard");
  const [qr, setQr] = useState("");
  const docsRef = useRef<HTMLDivElement | null>(null);
  const previewHeading = useRef<HTMLHeadingElement | null>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);

  const openVoucher = async (invoiceId: number) => {
    setBusy(true);
    try {
      const data = (await api("/api/print-fee-vouchers/student-vouchers", {
        method: "POST",
        body: JSON.stringify({ kind: "issue", invoiceId }),
      })) as VoucherDoc;
      setDoc(data);
      setCopies(Math.max(1, Math.min(3, data.voucher.copies || 1)));
      setLayout(data.voucher.lastLayout || "Standard");
      notify(
        `Voucher ${data.voucher.voucherNo} previewed - balance PKR ${money(data.invoice.outstanding)} as of ${data.asOf.slice(0, 16)}.` +
          (data.voucher.printCount ? ` Reprint #${data.voucher.printCount + 1} of the same voucher ID.` : ""),
      );
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The voucher could not be prepared.");
    } finally {
      setBusy(false);
    }
  };

  /* the payment reference the bank scans */
  useEffect(() => {
    let active = true;
    const payload = doc ? qRReference(doc) : "";
    const task = payload
      ? QRCode.toDataURL(payload, { width: 190, margin: 1, errorCorrectionLevel: "H" })
      : Promise.resolve("");
    void task
      .then((url) => {
        if (active) setQr(url);
      })
      .catch(() => {
        if (active) setQr("");
      });
    return () => {
      active = false;
    };
  }, [doc]);

  useEffect(() => {
    if (!doc) return;
    previewHeading.current?.focus();
  }, [doc]);

  const logPrint = async () => {
    if (!doc) return;
    try {
      const data = (await api("/api/print-fee-vouchers/student-vouchers", {
        method: "POST",
        body: JSON.stringify({
          kind: "print-log",
          voucherId: doc.voucher.id,
          copies,
          layout,
          outstanding: doc.invoice.outstanding,
        }),
      })) as { message?: string };
      if (data.message) notify(data.message);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The print could not be recorded.");
    }
  };

  const printVoucher = () => {
    if (!doc) {
      notify("Open a voucher first - the print area is the voucher itself.");
      return;
    }
    void logPrint().then(() => window.print());
  };

  const downloadVoucher = () => {
    if (!doc || !docsRef.current) {
      notify("Open a voucher first - the download is the voucher itself.");
      return;
    }
    const rules: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          const textRule = (rule as CSSStyleRule).cssText || "";
          if (textRule.includes("pfv-") || textRule.includes("@media print")) rules.push(textRule);
        }
      } catch {
        /* a cross-origin stylesheet cannot be read - skip it */
      }
    }
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Fee Voucher ${doc.voucher.voucherNo} - ${doc.invoice.studentName}</title><style>${rules.join("\n")}</style></head><body class="pfv-body"><div id="pfv-print-area">${docsRef.current.outerHTML}</div></body></html>`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `fee-voucher-${doc.voucher.voucherNo}.html`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify(`Voucher ${doc.voucher.voucherNo} downloaded as HTML.`);
  };

  const isAdmin = listing?.userRole === "admin";
  const values = listing
    ? [listing.counters.invoicesFound, listing.counters.vouchersIssued, listing.counters.reprints, money(listing.counters.payable)]
    : [];
  const metricIcons = [FileText, Copy, Printer, Landmark];

  const monthLabel = useMemo(() => {
    const options = listing?.options.months ?? [];
    return new Map(options.map((value) => [value, value]));
  }, [listing]);

  /* ---------------- the voucher document ---------------- */
  const renderDoc = (copyN: number) => {
    if (!doc) return null;
    const inv = doc.invoice;
    const settled = doc.stamp === "Paid";
    const voided = doc.stamp === "Voided";
    const detailed = layout === "Detailed";
    return (
      <div className="pfv-doc" data-copy={copyN}>
        <div className="pfv-letterhead">
          <div>
            <span className="pfv-school">{BANK.payee}</span>
            <small>
              {inv.campus || "Main Campus"} · Session {inv.sessionName || "-"}
            </small>
            <b>FEE VOUCHER</b>
          </div>
          <div className="pfv-vno">
            <b>{doc.voucher.voucherNo}</b>
            <small>Invoice {inv.invoiceNo}</small>
            <small>
              {COPY_LABELS[copyN - 1] ?? `Copy ${copyN}`}
              &nbsp;· print run {doc.voucher.printCount + copyN}
            </small>
          </div>
        </div>

        {settled || voided ? (
          <div className={voided ? "pfv-stamp pfv-voided" : "pfv-stamp pfv-paid"}>
            {voided ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
            {voided ? "VOIDED" : "PAID"}
            <small>
              {voided
                ? `This voucher is void - reason: ${inv.voidReason || "bill reversed"}. Do not deposit.`
                : `Fully settled - ${money(inv.paid)} received on invoice ${inv.invoiceNo}.`}
            </small>
          </div>
        ) : null}

        <dl className="pfv-infogrid">
          <div><dt>Student</dt><dd><b>{inv.studentName}</b></dd></div>
          <div><dt>Admission No</dt><dd>{inv.admissionNo || "-"}</dd></div>
          <div><dt>Class</dt><dd>{inv.className || "-"}</dd></div>
          <div><dt>Session</dt><dd>{inv.sessionName || "-"}</dd></div>
          <div><dt>Invoice</dt><dd>{inv.invoiceNo}</dd></div>
          <div><dt>Issued / Due</dt><dd>{inv.issueDate || "-"} / {inv.dueDate || "-"}</dd></div>
          <div><dt>Voucher month</dt><dd>{monthLabel.get(inv.issueDate.slice(0, 7)) || inv.issueDate.slice(0, 7)}</dd></div>
          <div><dt>Balance as of</dt><dd>{doc.asOf.slice(0, 16)}</dd></div>
        </dl>

        <div className={styles.paperTable}>
          <table className="pfv-chartable">
            <thead>
              <tr><th>Fee head</th><th>Period</th><th>Qty</th><th>Unit</th><th>Discount</th><th>Net</th></tr>
            </thead>
            <tbody>
              {doc.charges.map((charge, index) => (
                <tr key={index}>
                  <td>
                    <b>{charge.feeHead}</b>
                    <small>{charge.chargeType}</small>
                  </td>
                  <td>
                    {charge.serviceMonth || charge.servicePeriod}
                    {detailed ? <small>{charge.servicePeriod}</small> : null}
                  </td>
                  <td>{charge.quantity}</td>
                  <td>{money(charge.unitAmount)}</td>
                  <td>{charge.discountAmount ? money(charge.discountAmount) : "-"}</td>
                  <td><b>{money(charge.netAmount)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="pfv-totals">
          <div><span>Subtotal</span><b>PKR {money(inv.subtotal)}</b></div>
          <div><span>Discount</span><b>PKR {money(inv.discount)}</b></div>
          {inv.taxAmount ? <div><span>Tax</span><b>PKR {money(inv.taxAmount)}</b></div> : null}
          <div><span>Invoice total</span><b>PKR {money(inv.total)}</b></div>
          <div><span>Paid to date</span><b>PKR {money(inv.paid)}</b></div>
          <div><span>Credits applied</span><b>PKR {money(inv.credits)}</b></div>
          <div className="pfv-payable">
            <span>{settled ? "Paid in full" : voided ? "Nothing payable - voided bill" : "PAYABLE NOW"}</span>
            <b>{voided ? "—" : `PKR ${money(settled ? 0 : inv.outstanding)}`}</b>
          </div>
        </div>

        {detailed && doc.payments.length ? (
          <div className={styles.paperTable}>
            <table className="pfv-paytable">
              <thead>
                <tr><th>Payment</th><th>Method</th><th>Reference</th><th>Status</th><th>Received</th></tr>
              </thead>
              <tbody>
                {doc.payments.map((payment, index) => (
                  <tr key={index}>
                    <td><b>PKR {money(payment.amount)}</b></td>
                    <td>{payment.method}</td>
                    <td>{payment.reference || "-"}</td>
                    <td><span className={statusChip(payment.status)}>{payment.status}</span></td>
                    <td>{payment.receivedAt || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        <div className="pfv-payblock">
          <div className="pfv-bank">
            <b><Landmark size={13} /> {BANK.bankName}</b>
            <small>Account title: {BANK.accountTitle}</small>
            <small>Account #: {BANK.accountNo}</small>
            <small className="pfv-qrnote">Pay against voucher <b>{doc.voucher.voucherNo}</b> within due date {inv.dueDate || "-"}. Bank keeps its copy; the student copy is the receipt.</small>
          </div>
          <div className="pfv-refqr">
            {qr ? (
              /* eslint-disable-next-line @next/next/no-img-element -- the QR is a generated data URL, an optimized remote loader cannot serve it */
              <img alt={`Payment reference QR for ${doc.voucher.voucherNo}`} src={qr} />
            ) : null}
            <small>Payment reference (scan at the counter or the office app)</small>
          </div>
        </div>

        <p className="pfv-footnote">
          Generated from invoice {inv.invoiceNo} on {doc.voucher.copyDate} at {doc.asOf} · voucher ID {doc.voucher.voucherNo} ·
          {doc.voucher.printCount
            ? ` print #${doc.voucher.printCount + 1} (voucher issued earlier; balances are LIVE at print time · last shown PKR ${money(doc.voucher.lastOutstanding)})`
            : " first print"}
          . Printing a voucher never creates or changes a fee: the books move only at the counter.
        </p>
      </div>
    );
  };

  return (
    <section className={`dpv-page pfv-page ${styles.page}`}>
      <header className={`${styles.hero} no-print`}>
        <div>
          <p className={styles.eyebrow}>{page.module} / Print fee vouchers</p>
          <h1>{page.title}</h1>
          <p>Find an invoice, review the voucher, and print the copies you need.</p>
        </div>
        <div className={styles.ticket}>
          <span className={styles.ticketIcon}><FileText size={26} /></span>
          <div>
            <strong>Voucher copies</strong>
            <small>Bank · School · Student</small>
          </div>
        </div>
      </header>

      <section className={`${styles.metrics} no-print`} aria-label="Voucher summary">
        {page.metrics.map((metric, index) => {
          const Icon = metricIcons[index];
          return (
            <article className={styles.metric} key={metric.label}>
              <span className={styles.metricIcon} data-tone={metric.tone}><Icon size={18} /></span>
              <div><span>{metric.label}</span><strong>{values[index] ?? "—"}</strong></div>
            </article>
          );
        })}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className="form-message saved" role="status">{toast}</div> : null}

      {/* -------- filters + the invoice register -------- */}
      <section className={`${styles.register} no-print`} aria-labelledby="voucher-register-heading">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><Filter size={19} /></span>
            <div>
              <h2 id="voucher-register-heading">Invoice register</h2>
              <p role="status">{loading ? "Loading invoices…" : listing ? `${listing.rows.length} invoices in this view` : "Find an invoice by student, class, or billing period."}</p>
            </div>
          </div>
          <button className="btn secondary" disabled={busy || loading} onClick={() => void load(filters, true)} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
        <div className={`dpv-grid ${styles.filters}`}>
          <label>
            <span>Session</span>
            <select onChange={(e) => setFilter("session", e.target.value)} value={filters.session}>
              <option value="">All sessions</option>
              {(listing?.options.sessions ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Month (issue date)</span>
            <select onChange={(e) => setFilter("month", e.target.value)} value={filters.month}>
              <option value="">All months</option>
              {(listing?.options.months ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Class</span>
            <select onChange={(e) => setFilter("class", e.target.value)} value={filters.class}>
              <option value="">All classes</option>
              {(listing?.options.classes ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Student</span>
            <select onChange={(e) => setFilter("admissionNo", e.target.value)} value={filters.admissionNo}>
              <option value="">All students</option>
              {(listing?.options.students ?? []).map((student) => (
                <option key={student.admissionNo} value={student.admissionNo}>
                  {student.studentName} · {student.admissionNo}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Invoice status</span>
            <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All statuses</option>
              {(listing?.options.statuses ?? []).map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
        </div>
        <div className={styles.filterActions}>
          <button className="btn primary" disabled={busy || loading} onClick={() => void load(filters)} type="button">
            <Filter size={14} />Apply filters
          </button>
          {Object.values(filters).some(Boolean) ? (
            <button className={styles.reset} disabled={busy || loading} onClick={clearFilters} type="button">Clear filters</button>
          ) : null}
        </div>
        <div className={styles.tableWrap} aria-busy={loading}>
          <table className={`dpv-table ${styles.invoiceTable}`} role="table" aria-label="Student invoices">
            <thead role="rowgroup">
              <tr role="row"><th role="columnheader" scope="col">Invoice</th><th role="columnheader" scope="col">Student · class</th><th role="columnheader" scope="col">Issued / Due</th><th role="columnheader" scope="col">Total</th><th role="columnheader" scope="col">Paid · Credits</th><th role="columnheader" scope="col">Outstanding</th><th role="columnheader" scope="col">Voucher</th><th role="columnheader" scope="col">Actions</th></tr>
            </thead>
            <tbody role="rowgroup">
              {listing?.rows.length ? (
                listing.rows.map((row) => (
                  <tr role="row" key={row.invoiceId} data-active={doc?.invoice.id === row.invoiceId}>
                    <td role="cell" className={styles.invoiceCell}>
                      <b>{row.invoiceNo}</b>
                      <small><span className={statusChip(row.status)}>{row.status}</span></small>
                    </td>
                    <td role="cell" className={styles.studentCell}>
                      <b>{row.studentName}</b>
                      <small>{row.className || "-"} · {row.admissionNo || "-"}</small>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">Issued / Due</span>
                      <b>{row.issueDate}</b>
                      <small>due {row.dueDate}</small>
                    </td>
                    <td role="cell"><span className={styles.cellLabel} aria-hidden="true">Total</span>{money(row.total)}<small>subtotal {money(row.subtotal)}</small></td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">Paid</span>
                      {money(row.paid)}
                      <small>credits {money(row.credits)}</small>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">Outstanding</span>
                      <b className={row.status === "Paid" || row.status === "Voided" ? "" : "pfv-paycol"}>{row.status === "Paid" || row.status === "Voided" ? "—" : money(row.outstanding)}</b>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">Voucher</span>
                      {row.voucher ? (
                        <>
                          <b>{row.voucher.voucherNo}</b>
                          <small>
                            prints {row.voucher.printCount}
                            {row.voucher.lastPrintedAt ? ` · last ${row.voucher.lastPrintedAt.slice(0, 16)}` : ""}
                          </small>
                        </>
                      ) : (
                        <small>No voucher yet</small>
                      )}
                    </td>
                    <td role="cell" className={styles.actionCell}>
                      <button className="btn secondary" disabled={busy} onClick={(event) => {
                        previewTrigger.current = event.currentTarget;
                        void openVoucher(row.invoiceId);
                      }} type="button">
                        {row.voucher ? "Preview voucher" : "Issue voucher"} <ArrowRight size={14} />
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr role="row">
                  <td role="cell" colSpan={8} className={styles.empty}>{listing ? "No invoices match these filters." : error ? "Invoice register unavailable." : "Loading invoices…"}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {!isAdmin && listing?.rows.length ? (
          <small className="dpv-warn"><Info size={12} />Viewing only - issuing and printing a voucher records a print and needs admin permission.</small>
        ) : null}
      </section>

      {/* -------- 3 · preview + print -------- */}
      {doc ? (
        <section className={`${styles.preview} no-print`} aria-labelledby="voucher-preview-heading">
          <div className={styles.sectionHead}>
            <div className={styles.headingGroup}>
              <span className={styles.sectionIcon}><Printer size={20} /></span>
              <div>
                <h2 id="voucher-preview-heading" tabIndex={-1} ref={previewHeading}>Voucher preview</h2>
                <p>{doc.voucher.voucherNo} · Invoice {doc.invoice.invoiceNo} · <b>PKR {money(doc.invoice.outstanding)}</b> as of {doc.asOf.slice(0, 16)}</p>
              </div>
            </div>
          </div>
          <div className={styles.toolbar}>
            <label>
              <span>Copies</span>
              <select onChange={(e) => setCopies(Number(e.target.value) || 1)} value={copies}>
                <option value={1}>1 · Bank Copy</option>
                <option value={2}>2 · Bank + School</option>
                <option value={3}>3 · Bank + School + Student</option>
              </select>
            </label>
            <label>
              <span>Layout</span>
              <select onChange={(e) => setLayout(e.target.value)} value={layout}>
                {LAYOUTS.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
            </label>
            <div className={styles.previewActions}>
              <button className="btn primary" disabled={busy || !isAdmin} onClick={printVoucher} type="button">
                <Printer size={14} />Print
              </button>
              <button className="btn secondary" disabled={!isAdmin} onClick={downloadVoucher} type="button">
                <Download size={14} />Download
              </button>
              <button className="btn secondary" onClick={() => {
                setDoc(null);
                previewTrigger.current?.focus();
              }} type="button">
                Close
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {doc ? (
        <div className={`pfv-docs ${styles.paper}`} ref={docsRef} id="pfv-print-area">
          {Array.from({ length: copies }, (_unused, index) => (
            <div className="pfv-copy" key={index + 1}>
              {renderDoc(index + 1)}
            </div>
          ))}
        </div>
      ) : null}
      <p className={`${styles.note} no-print`}>
        <ShieldCheck size={17} />
        <span>Reprints keep the same voucher number and show the latest balance. Paid and voided vouchers are stamped.</span>
      </p>
    </section>
  );
}
