"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  Filter,
  Info,
  Landmark,
  Printer,
  RefreshCw,
  ShieldCheck,
  Users,
  XCircle,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";
import familyStyles from "./family-vouchers-view.module.css";

/**
 * Print Fee Vouchers > Family Vouchers (PRD: accounting > print fee vouchers).
 *
 *   "Family select karain > session/month/invoice-status filter > family ke
 *    saare bachon ki issued bills ek PACKED voucher mein: cover page family
 *    summary + har bill ki apni page. Copies, bank details aur QR payment
 *    reference preview > print/download. Print se nayi fee create na ho.
 *    Reprint same voucher ID with latest balances and an as-of timestamp;
 *    paid/voided clearly stamped."
 *
 * The packet covers the WHOLE family: a summary cover the office stamps,
 * then one bill page per child invoice, then the bank block closes the
 * packet with the family-level payable the counter scans against. Every
 * print re-reads the books - the packet is a VIEW of live invoices, and a
 * settled child's page carries its own PAID / VOIDED stamp instead of an
 * amount payable.
 */

type FamilyCharge = {
  feeHead: string;
  chargeType: string;
  serviceMonth: string;
  servicePeriod: string;
  quantity: number;
  unitAmount: number;
  amount: number;
  discountAmount: number;
  netAmount: number;
};

type FamilyPayment = {
  amount: number;
  method: string;
  reference: string;
  status: string;
  receivedAt: string;
};

type FamilyInvoice = {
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
  voidReason: string;
  charges: FamilyCharge[];
  payments: FamilyPayment[];
};

type FamilyPacket = {
  voucher: {
    id: number;
    voucherNo: string;
    copyDate: string;
    copies: number;
    printCount: number;
    lastPrintedAt: string | null;
    lastPrintedBy: string | null;
    lastPayable: number;
    lastLayout: string;
  };
  family: { familyCode: string; campus: string; sessionName: string; childrenCount: number };
  children: { admissionNo: string; studentName: string; className: string }[];
  invoices: FamilyInvoice[];
  totals: { subtotal: number; discount: number; total: number; paid: number; credits: number; payable: number };
  asOf: string;
};

type Row = {
  familyCode: string;
  campus: string;
  children: number;
  invoices: {
    invoiceId: number;
    invoiceNo: string;
    studentName: string;
    className: string;
    total: number;
    paid: number;
    credits: number;
    outstanding: number;
    status: string;
  }[];
  invoiceCount: number;
  payable: number;
  voucher: {
    id: number;
    voucherNo: string;
    copies: number;
    printCount: number;
    lastPrintedAt: string | null;
    lastPrintedBy: string | null;
    lastPayable: number;
    lastLayout: string;
  } | null;
};

type Listing = {
  options: {
    sessions: string[];
    months: string[];
    families: { familyCode: string; members: number }[];
    statuses: string[];
  };
  rows: Row[];
  counters: { familiesFound: number; vouchersIssued: number; reprints: number; payable: number };
  userRole: string;
};

/** The paying-at-the-bank block on the packet cover. */
const BANK = {
  payee: "EduFusion School System",
  bankName: "Meezan Bank Ltd. - Jinnah Road Branch",
  accountNo: "0912-0101994521",
  accountTitle: "EduFusion School System",
};

const COPY_LABELS = ["Bank Copy", "School Copy", "Family Copy"];
const LAYOUTS = ["Standard", "Detailed"];
const EMPTY_FILTERS = { familyCode: "", session: "", month: "", status: "" };

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

function statusChip(status: string) {
  if (status === "Paid") return "dpv-chip dpv-chip-green";
  if (status === "Voided") return "dpv-chip dpv-chip-red";
  if (status === "Overdue") return "dpv-chip dpv-chip-orange";
  if (status === "Partially Paid") return "dpv-chip dpv-chip-blue";
  return "dpv-chip dpv-chip-gray";
}

export default function FamilyVouchersView({ page }: { page: PageSpec }) {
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
      const data = (await api(`/api/print-fee-vouchers/family-vouchers${query ? `?${query}` : ""}`, { cache: "no-store" })) as Listing;
      if (request !== listingRequest.current) return;
      setListing(data);
      if (refresh) notify("Family register refreshed.");
    } catch (err) {
      if (request === listingRequest.current) {
        setError(err instanceof Error ? err.message : "The family voucher register could not be listed.");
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

  /* ---------------- the packet preview ---------------- */
  const [packet, setPacket] = useState<FamilyPacket | null>(null);
  const [copies, setCopies] = useState(1);
  const [layout, setLayout] = useState("Standard");
  const [qr, setQr] = useState("");
  const docsRef = useRef<HTMLDivElement | null>(null);
  const previewHeading = useRef<HTMLHeadingElement | null>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);

  const openPacket = async (familyCode: string) => {
    setBusy(true);
    try {
      const data = (await api("/api/print-fee-vouchers/family-vouchers", {
        method: "POST",
        body: JSON.stringify({ kind: "issue", familyCode }),
      })) as FamilyPacket;
      setPacket(data);
      setCopies(Math.max(1, Math.min(3, data.voucher.copies || 1)));
      setLayout(data.voucher.lastLayout || "Standard");
      notify(
        `Family voucher ${data.voucher.voucherNo} previewed - ${data.children.length} child(ren), ${data.invoices.length} bill(s), family payable PKR ${money(data.totals.payable)} as of ${data.asOf.slice(0, 16)}.` +
          (data.voucher.printCount ? ` Reprint #${data.voucher.printCount + 1} of the same voucher ID.` : ""),
      );
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The family voucher could not be prepared.");
    } finally {
      setBusy(false);
    }
  };

  /* the payment reference the bank scans - family level */
  useEffect(() => {
    let active = true;
    const payload = packet
      ? `EFFVCH:${packet.voucher.voucherNo}|FAM:${packet.family.familyCode}|PAYABLE:${packet.totals.payable.toFixed(2)}`
      : "";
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
  }, [packet]);

  useEffect(() => {
    if (packet) previewHeading.current?.focus();
  }, [packet]);

  const logPrint = async () => {
    if (!packet) return;
    try {
      const data = (await api("/api/print-fee-vouchers/family-vouchers", {
        method: "POST",
        body: JSON.stringify({
          kind: "print-log",
          voucherId: packet.voucher.id,
          copies,
          layout,
          payable: packet.totals.payable,
        }),
      })) as { message?: string };
      if (data.message) notify(data.message);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The print could not be recorded.");
    }
  };

  const printPacket = () => {
    if (!packet) {
      notify("Open a family voucher first - the print area is the packet itself.");
      return;
    }
    void logPrint().then(() => window.print());
  };

  const downloadPacket = () => {
    if (!packet || !docsRef.current) {
      notify("Open a family voucher first - the download is the packet itself.");
      return;
    }
    const rules: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          const textRule = (rule as CSSStyleRule).cssText || "";
          if (textRule.includes("pfv-") || textRule.includes("ffv-") || textRule.includes("@media print")) rules.push(textRule);
        }
      } catch {
        /* a cross-origin stylesheet cannot be read - skip it */
      }
    }
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Family Voucher ${packet.voucher.voucherNo} - ${packet.family.familyCode}</title><style>${rules.join("\n")}</style></head><body class="pfv-body"><div id="pfv-print-area">${docsRef.current.outerHTML}</div></body></html>`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `family-voucher-${packet.voucher.voucherNo}.html`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify(`Family voucher ${packet.voucher.voucherNo} downloaded as HTML.`);
  };

  const isAdmin = listing?.userRole === "admin";
  const values = listing
    ? [listing.counters.familiesFound, listing.counters.vouchersIssued, listing.counters.reprints, money(listing.counters.payable)]
    : [];
  const metricIcons = [Users, Copy, Printer, Landmark];

  /* -------- the cover page -------- */
  const renderCover = () => {
    if (!packet) return null;
    const settledFamily = packet.totals.payable <= 0;
    return (
      <div className="pfv-doc ffv-cover">
        <div className="pfv-letterhead">
          <div>
            <span className="pfv-school">{BANK.payee}</span>
            <small>
              {packet.family.campus || "Main Campus"}
              {packet.family.sessionName ? ` · Session ${packet.family.sessionName}` : ""}
            </small>
            <b>FAMILY FEE VOUCHER</b>
          </div>
          <div className="pfv-vno">
            <b>{packet.voucher.voucherNo}</b>
            <small>Family {packet.family.familyCode}</small>
            <small>
              {COPY_LABELS[0]}
              &nbsp;· print run {packet.voucher.printCount + 1}
            </small>
          </div>
        </div>

        <dl className="pfv-infogrid">
          <div><dt>Family</dt><dd><b>{packet.family.familyCode}</b></dd></div>
          <div><dt>Children</dt><dd>{packet.children.length}</dd></div>
          <div><dt>Open bills</dt><dd>{packet.invoices.length}</dd></div>
          <div><dt>Balance as of</dt><dd>{packet.asOf.slice(0, 16)}</dd></div>
        </dl>

        <div className={styles.paperTable}>
          <table className="pfv-chartable">
            <thead>
              <tr><th>Child</th><th>Class</th><th>Invoices</th><th>Total</th><th>Paid · Credits</th><th>Outstanding</th></tr>
            </thead>
            <tbody>
              {packet.children.map((child) => {
                const childBills = packet.invoices.filter((inv) => inv.admissionNo === child.admissionNo);
                return (
                  <tr key={child.admissionNo}>
                    <td>
                      <b>{child.studentName}</b>
                      <small>{child.admissionNo}</small>
                    </td>
                    <td>{child.className || "-"}</td>
                    <td>
                      {childBills.length
                        ? childBills.map((inv) => (
                            <span className="ffv-invtag" key={inv.invoiceId}>
                              {inv.invoiceNo}
                            </span>
                          ))
                        : "-"}
                    </td>
                    <td>{money(childBills.reduce((sum, inv) => sum + inv.total, 0))}</td>
                    <td>
                      {money(childBills.reduce((sum, inv) => sum + inv.paid, 0))} ·{" "}
                      {money(childBills.reduce((sum, inv) => sum + inv.credits, 0))}
                    </td>
                    <td>
                      <b>{money(childBills.reduce((sum, inv) => sum + (inv.status === "Paid" || inv.status === "Voided" ? 0 : inv.outstanding), 0))}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="pfv-totals">
          <div><span>All bills total</span><b>PKR {money(packet.totals.total)}</b></div>
          <div><span>Paid to date</span><b>PKR {money(packet.totals.paid)}</b></div>
          <div><span>Credits applied</span><b>PKR {money(packet.totals.credits)}</b></div>
          <div className="pfv-payable">
            <span>{settledFamily ? "Nothing payable - family settled" : "FAMILY PAYABLE NOW"}</span>
            <b>{settledFamily ? "PKR 0.00" : `PKR ${money(packet.totals.payable)}`}</b>
          </div>
        </div>

        <p className="pfv-footnote">
          Family voucher {packet.voucher.voucherNo} covers {packet.children.length} child(ren) and {packet.invoices.length} open bill(s)
          as of {packet.asOf}. Bill pages follow inside the packet. Printing never creates or changes a fee: the books move only at the
          counter, and every print re-reads the LIVE balances.
        </p>
      </div>
    );
  };

  /* -------- one page per child invoice -------- */
  const renderBillPage = (inv: FamilyInvoice) => {
    const settled = inv.status === "Paid";
    const voided = inv.status === "Voided";
    const detailed = layout === "Detailed";
    return (
      <div className="pfv-doc ffv-bill" key={inv.invoiceId}>
        <div className="pfv-letterhead">
          <div>
            <span className="pfv-school ffv-smallhead">{BANK.payee}</span>
            <small>
              Family {packet?.family.familyCode} · packet {packet?.voucher.voucherNo}
            </small>
            <b>BILL PAGE</b>
          </div>
          <div className="pfv-vno">
            <b>{inv.invoiceNo}</b>
            <small>{inv.studentName}</small>
            <small>
              {inv.className || "-"} · {inv.admissionNo || "-"}
            </small>
          </div>
        </div>

        {settled || voided ? (
          <div className={voided ? "pfv-stamp pfv-voided" : "pfv-stamp pfv-paid"}>
            {voided ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
            {voided ? "VOIDED" : "PAID"}
            <small>
              {voided
                ? `Voided bill - reason: ${inv.voidReason || "bill reversed"}. Do not deposit.`
                : `Fully settled - ${money(inv.paid)} received on invoice ${inv.invoiceNo}.`}
            </small>
          </div>
        ) : null}

        <dl className="pfv-infogrid">
          <div><dt>Student</dt><dd><b>{inv.studentName}</b></dd></div>
          <div><dt>Class</dt><dd>{inv.className || "-"}</dd></div>
          <div><dt>Issued / Due</dt><dd>{inv.issueDate} / {inv.dueDate}</dd></div>
          <div><dt>Status</dt><dd><span className={statusChip(inv.status)}>{inv.status}</span></dd></div>
        </dl>

        <div className={styles.paperTable}>
          <table className="pfv-chartable">
            <thead>
              <tr><th>Fee head</th><th>Period</th><th>Qty</th><th>Unit</th><th>Discount</th><th>Net</th></tr>
            </thead>
            <tbody>
              {inv.charges.length ? (
                inv.charges.map((charge, index) => (
                  <tr key={index}>
                    <td>
                      <b>{charge.feeHead}</b>
                      <small>{charge.chargeType}</small>
                    </td>
                    <td>
                      {charge.serviceMonth || "-"}
                      {detailed ? <small>{charge.servicePeriod}</small> : null}
                    </td>
                    <td>{charge.quantity}</td>
                    <td>{money(charge.unitAmount)}</td>
                    <td>{charge.discountAmount ? money(charge.discountAmount) : "-"}</td>
                    <td><b>{money(charge.netAmount)}</b></td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6}>No stored charge lines - the invoice total is authoritative.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="ffv-billtotals">
          <div><span>Invoice total</span><b>PKR {money(inv.total)}</b></div>
          <div><span>Paid to date</span><b>PKR {money(inv.paid)}</b></div>
          <div><span>Credits applied</span><b>PKR {money(inv.credits)}</b></div>
          <div>
            <span className={settled || voided ? "" : "ffv-paycol"}>
              {settled ? "Paid in full" : voided ? "Not payable" : "PAYABLE"}
            </span>
            <b>{settled || voided ? "PKR 0.00" : `PKR ${money(inv.outstanding)}`}</b>
          </div>
        </div>

        {detailed && inv.payments.length ? (
          <div className={styles.paperTable}>
            <table className="pfv-paytable">
              <thead>
                <tr><th>Payment</th><th>Method</th><th>Reference</th><th>Status</th><th>Received</th></tr>
              </thead>
              <tbody>
                {inv.payments.map((payment, index) => (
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

        <p className="pfv-footnote">
          Bill page {((packet?.invoices.findIndex((i) => i.invoiceId === inv.invoiceId)) ?? -1) + 2} of{" "}
          {(packet?.invoices.length ?? 0) + 1} · packet {packet?.voucher.voucherNo} · balance as of {packet?.asOf.slice(0, 16)}.
        </p>
      </div>
    );
  };

  /* -------- the bank block closes the packet -------- */
  const renderBankBlock = () => {
    if (!packet) return null;
    return (
      <div className="pfv-doc ffv-bankpage">
        <b className="ffv-banhead"><Landmark size={14} /> {BANK.bankName}</b>
        <div className="pfv-bank">
          <small>Account title: {BANK.accountTitle}</small>
          <small>Account #: {BANK.accountNo}</small>
          <small className="pfv-qrnote">
            Deposit the <b>FAMILY PAYABLE</b> against packet <b>{packet.voucher.voucherNo}</b> (family {packet.family.familyCode}). The
            bank keeps its copy; the family copy is the receipt of the full packet.
          </small>
        </div>
        <div className="pfv-refqr">
          {qr ? (
            /* eslint-disable-next-line @next/next/no-img-element -- the QR is a generated data URL, an optimized remote loader cannot serve it */
            <img alt={`Family payment reference QR for ${packet.voucher.voucherNo}`} src={qr} />
          ) : null}
          <small>Family payment reference (scan at the counter or the office app)</small>
        </div>
      </div>
    );
  };

  return (
    <section className={`dpv-page pfv-page ${styles.page} ${familyStyles.page}`}>
      <header className={`${styles.hero} no-print`}>
        <div>
          <p className={styles.eyebrow}>{page.module} / Print fee vouchers</p>
          <h1>{page.title}</h1>
          <p>Review every child’s invoice and print one voucher packet for the family.</p>
        </div>
        <div className={`${styles.ticket} ${familyStyles.packetTicket}`}>
          <span className={styles.ticketIcon}><Copy size={26} /></span>
          <div>
            <strong>Family packet</strong>
            <small>Cover · Child invoices · Bank page</small>
          </div>
        </div>
      </header>

      <section className={`${styles.metrics} no-print`} aria-label="Family voucher summary">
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

      <section className={`${styles.register} no-print`} aria-labelledby="family-register-heading">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><Users size={19} /></span>
            <div>
              <h2 id="family-register-heading">Family register</h2>
              <p role="status">{loading ? "Loading families…" : listing ? `${listing.rows.length} ${listing.rows.length === 1 ? "family" : "families"} in this view` : "Find a family by code, billing period, or invoice status."}</p>
            </div>
          </div>
          <button className="btn secondary" disabled={busy || loading} onClick={() => void load(filters, true)} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
        <div className={`dpv-grid ${styles.filters} ${familyStyles.filters}`}>
          <label>
            <span>Family</span>
            <select onChange={(e) => setFilter("familyCode", e.target.value)} value={filters.familyCode}>
              <option value="">All families</option>
              {(listing?.options.families ?? []).map((family) => (
                <option key={family.familyCode} value={family.familyCode}>
                  {family.familyCode} · {family.members} member(s)
                </option>
              ))}
            </select>
          </label>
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
            <button className={styles.reset} disabled={busy || loading} onClick={() => {
              setFilters(EMPTY_FILTERS);
              void load(EMPTY_FILTERS);
            }} type="button">Clear filters</button>
          ) : null}
        </div>
        <div className={styles.tableWrap} aria-busy={loading}>
          <table className={`dpv-table ${styles.invoiceTable} ${familyStyles.registerTable}`} role="table" aria-label="Family vouchers">
            <thead role="rowgroup">
              <tr role="row"><th role="columnheader" scope="col">Family</th><th role="columnheader" scope="col">Children · bills</th><th role="columnheader" scope="col">Invoices</th><th role="columnheader" scope="col">Payable (PKR)</th><th role="columnheader" scope="col">Voucher</th><th role="columnheader" scope="col">Actions</th></tr>
            </thead>
            <tbody role="rowgroup">
              {listing?.rows.length ? (
                listing.rows.map((row) => (
                  <tr role="row" key={row.familyCode} data-active={packet?.family.familyCode === row.familyCode}>
                    <td role="cell" className={familyStyles.familyCell}>
                      <b>{row.familyCode}</b>
                      <small>{row.campus || "-"}</small>
                    </td>
                    <td role="cell">
                      {row.children} {row.children === 1 ? "child" : "children"}
                      <small>{row.invoiceCount} {row.invoiceCount === 1 ? "invoice" : "invoices"}</small>
                    </td>
                    <td role="cell" className={familyStyles.invoiceDetail}>
                      <span className={styles.cellLabel} aria-hidden="true">Invoices</span>
                      {row.invoices.map((inv) => (
                        <div className={familyStyles.bill} key={inv.invoiceId}>
                          <div><b>{inv.studentName}</b><small>{inv.invoiceNo}</small></div>
                          <div><span className={statusChip(inv.status)}>{inv.status}</span><small>{money(inv.outstanding)}</small></div>
                        </div>
                      ))}
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">Payable (PKR)</span>
                      <b className={row.payable ? "pfv-paycol" : ""}>{row.payable ? money(row.payable) : "—"}</b>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">Voucher</span>
                      {row.voucher ? (
                        <>
                          <b>{row.voucher.voucherNo}</b>
                          <small>
                            prints {row.voucher.printCount}
                            {row.voucher.lastPrintedAt ? ` · last ${row.voucher.lastPrintedAt}` : ""}
                          </small>
                        </>
                      ) : (
                        <small>No voucher yet</small>
                      )}
                    </td>
                    <td role="cell" className={`${styles.actionCell} ${familyStyles.actionCell}`}>
                      <button className="btn secondary" disabled={busy} onClick={(event) => {
                        previewTrigger.current = event.currentTarget;
                        void openPacket(row.familyCode);
                      }} type="button">
                        {row.voucher ? "Preview packet" : "Issue packet"} <ArrowRight size={14} />
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr role="row">
                  <td role="cell" colSpan={6} className={styles.empty}>{listing ? "No families match these filters." : error ? "Family register unavailable." : "Loading families…"}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {!isAdmin && listing?.rows.length ? (
          <small className="dpv-warn"><Info size={12} />Viewing only - issuing and printing a family voucher needs admin permission.</small>
        ) : null}
      </section>

      {/* -------- 3 · preview + print -------- */}
      {packet ? (
        <section className={`${styles.preview} no-print`} aria-labelledby="family-preview-heading">
          <div className={styles.sectionHead}>
            <div className={styles.headingGroup}>
              <span className={styles.sectionIcon}><Printer size={20} /></span>
              <div>
                <h2 id="family-preview-heading" tabIndex={-1} ref={previewHeading}>Family packet preview</h2>
                <p>{packet.voucher.voucherNo} · {packet.family.familyCode} · <b>PKR {money(packet.totals.payable)}</b> as of {packet.asOf.slice(0, 16)}</p>
              </div>
            </div>
          </div>
          <div className={styles.toolbar}>
            <label>
              <span>Copies</span>
              <select onChange={(e) => setCopies(Number(e.target.value) || 1)} value={copies}>
                <option value={1}>1 · Bank Copy</option>
                <option value={2}>2 · Bank + School</option>
                <option value={3}>3 · Bank + School + Family</option>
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
              <button className="btn primary" disabled={busy || !isAdmin} onClick={printPacket} type="button">
                <Printer size={14} />Print packet
              </button>
              <button className="btn secondary" disabled={!isAdmin} onClick={downloadPacket} type="button">
                <Download size={14} />Download
              </button>
              <button className="btn secondary" onClick={() => {
                setPacket(null);
                previewTrigger.current?.focus();
              }} type="button">Close</button>
            </div>
          </div>
          <p className={familyStyles.copyNote}>Each copy includes the cover, {packet.invoices.length} {packet.invoices.length === 1 ? "invoice page" : "invoice pages"}, and the bank page.</p>
        </section>
      ) : null}

      {packet ? (
        <div className={`pfv-docs ${styles.paper}`} ref={docsRef} id="pfv-print-area">
          {Array.from({ length: copies }, (_copy, copyIndex) => (
            <div className="ffv-copy" key={copyIndex + 1}>
              <div className="ffv-copytag">{COPY_LABELS[copyIndex] ?? `Copy ${copyIndex + 1}`}</div>
              {renderCover()}
              {packet.invoices.map((inv) => renderBillPage(inv))}
              {renderBankBlock()}
            </div>
          ))}
        </div>
      ) : null}
      <p className={`${styles.note} no-print`}>
        <ShieldCheck size={17} />
        <span>Reprints keep the same voucher number and show the latest balances. Paid and voided invoices are stamped on their own pages.</span>
      </p>
    </section>
  );
}
