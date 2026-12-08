"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Info,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";
import reportStyles from "./student-voucher-report-view.module.css";

/**
 * Print Fee Vouchers > Voucher Reports > Student Voucher Report.
 *
 *   "Period/class/status filter > invoice/voucher number, student, issued
 *    date, billed, paid, balance, last printed date aur print count >
 *    drill down > export. Not Printed, Printed, Paid aur Overdue filters
 *    hon."
 *
 * A read-only register of the voucher history: one row per invoice with
 * its voucher beside it - the voucher number, how many times that SAME
 * voucher printed, the last print date and the live billed/paid/balance.
 * The four report filters answer the office's questions (which bills have
 * no paper out, which have paper out, which are settled, which are past
 * due with a balance). Details drill down into the invoice's charges,
 * payments and the voucher's bookkeeping; export carries exactly the
 * filtered rows to CSV. The report never prints a voucher and never
 * writes a single row - printing stays in the Vouchers screens.
 */

type ReportRow = {
  invoiceId: number;
  invoiceNo: string;
  voucherNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sessionName: string;
  campus: string;
  issueDate: string;
  dueDate: string;
  status: string;
  voucherState: string;
  billed: number;
  paid: number;
  credits: number;
  balance: number;
  printCount: number;
  lastPrinted: string;
  lastLayout: string;
  overdueFlag: boolean;
};

type Detail = {
  invoice: {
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
    balance: number;
    status: string;
    voidReason: string;
  };
  voucher: {
    voucherNo: string;
    copies: number;
    printCount: number;
    lastPrinted: string | null;
    lastPrintedBy: string;
    lastOutstanding: number;
    lastLayout: string;
    issued: string;
  } | null;
  charges: {
    feeHead: string;
    chargeType: string;
    serviceMonth: string;
    servicePeriod: string;
    quantity: number;
    unitAmount: number;
    amount: number;
    discountAmount: number;
    netAmount: number;
  }[];
  payments: {
    amount: number;
    method: string;
    reference: string;
    status: string;
    receivedAt: string;
  }[];
};

type Listing = {
  options: { periods: string[]; classes: string[]; filters: string[] };
  rows: ReportRow[];
  counters: {
    invoices: number;
    printed: number;
    notPrinted: number;
    paid: number;
    overdue: number;
    billed: number;
    paidAmount: number;
    balance: number;
  };
  userRole: string;
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string) {
  const response = await fetch(url, { cache: "no-store" });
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

function voucherChip(state: string) {
  return state === "Printed" ? "dpv-chip dpv-chip-purple" : "dpv-chip dpv-chip-gray";
}

const EMPTY_FILTERS = { period: "", class: "", filter: "All", search: "" };

export default function StudentVoucherReportView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 9000);
  };

  /* ---------------- the register ---------------- */
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchText, setSearchText] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const listingRequest = useRef(0);

  const load = useCallback(async (apply: typeof filters) => {
    const request = ++listingRequest.current;
    setLoading(true);
    setError("");
    const params = new URLSearchParams();
    Object.entries(apply).forEach(([key, value]) => {
      if (value && (key !== "filter" || value !== "All")) params.set(key, value);
    });
    const query = params.toString();
    try {
      const data = (await api(`/api/print-fee-vouchers/student-voucher-report${query ? `?${query}` : ""}`)) as Listing;
      if (request === listingRequest.current) setListing(data);
    } catch (err) {
      if (request === listingRequest.current) setError(err instanceof Error ? err.message : "The voucher report could not be listed.");
    } finally {
      if (request === listingRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(EMPTY_FILTERS);
  }, [load]);

  const setFilter = (key: keyof typeof filters, value: string) => {
    const next = { ...filters, [key]: value };
    setFilters(next);
    void load(next);
  };

  const applySearch = () => {
    const next = { ...filters, search: searchText.trim() };
    setFilters(next);
    void load(next);
  };

  /* ---------------- drill-down ---------------- */
  const [details, setDetails] = useState<Record<number, Detail | "loading">>({});
  const [openId, setOpenId] = useState<number | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const activeDetail = useRef<number | null>(null);

  useEffect(() => {
    if (openId !== null) detailHeading.current?.focus();
  }, [openId]);

  const closeDetail = () => {
    activeDetail.current = null;
    setOpenId(null);
    detailTrigger.current?.focus();
  };

  const toggleDetail = async (invoiceId: number) => {
    if (openId === invoiceId) {
      closeDetail();
      return;
    }
    activeDetail.current = invoiceId;
    setOpenId(invoiceId);
    /* cached copy shows instantly, then a fresh fetch keeps it live */
    if (details[invoiceId] && details[invoiceId] !== "loading") {
      void api(`/api/print-fee-vouchers/student-voucher-report?detail=${invoiceId}`)
        .then((data) => setDetails((prev) => ({ ...prev, [invoiceId]: data as Detail })))
        .catch(() => undefined);
      return;
    }
    setDetails((prev) => ({ ...prev, [invoiceId]: "loading" }));
    try {
      const data = (await api(`/api/print-fee-vouchers/student-voucher-report?detail=${invoiceId}`)) as Detail;
      setDetails((prev) => ({ ...prev, [invoiceId]: data }));
    } catch (err) {
      notify(err instanceof Error ? err.message : "The detail could not be opened.");
      setDetails((prev) => {
        const next = { ...prev };
        delete next[invoiceId];
        return next;
      });
      if (activeDetail.current === invoiceId) closeDetail();
    }
  };

  /* ---------------- CSV export ---------------- */
  const rows = listing?.rows ?? [];

  const exportCsv = () => {
    if (!rows.length) {
      notify("No rows inside the current filters - nothing to export.");
      return;
    }
    const header = [
      "Invoice No", "Voucher No", "Student", "Admission No", "Class", "Session", "Campus",
      "Issued", "Due", "Status", "Voucher State", "Billed", "Paid", "Credits", "Balance",
      "Print Count", "Last Printed", "Overdue",
    ];
    const lines = rows.map((row) =>
      [
        row.invoiceNo, row.voucherNo, row.studentName, row.admissionNo, row.className, row.sessionName, row.campus,
        row.issueDate, row.dueDate, row.status, row.voucherState,
        row.billed.toFixed(2), row.paid.toFixed(2), row.credits.toFixed(2), row.balance.toFixed(2),
        row.printCount, row.lastPrinted, row.overdueFlag ? "Overdue" : "",
      ]
        .map((value) => {
          const cell = String(value ?? "").replace(/"/g, '""');
          return /[",\n]/.test(cell) ? `"${cell}"` : cell;
        })
        .join(","),
    );
    const blob = new Blob([`\uFEFF${[header.join(","), ...lines].join("\n")}`], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `student-voucher-report-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify(`Exported ${rows.length} row(s) of the filtered voucher report to CSV.`);
  };

  /* ------------- chips under the register head ------------- */
  const chip = (label: string, count: number, tone: string) => (
    <span className={`svr-chip svr-chip-${tone}`}>
      {label}
      <b>{count}</b>
    </span>
  );
  const metricIcons = [FileText, ReceiptText, Info, AlertTriangle];
  const values = listing
    ? [listing.counters.invoices, money(listing.counters.billed), money(listing.counters.paidAmount), money(listing.counters.balance)]
    : [];

  return (
    <section className={`dpv-page ${styles.page} ${reportStyles.page}`}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>{page.module} / Voucher reports</p>
          <h1>{page.title}</h1>
          <p>Track billed amounts, outstanding balances, and print history for each student invoice.</p>
        </div>
        <div className={reportStyles.export}>
          <button className="btn secondary" disabled={loading || !rows.length} onClick={exportCsv} type="button">
            <Download size={17} />Export CSV
          </button>
          <small>{loading ? "Updating results…" : `${rows.length} ${rows.length === 1 ? "invoice" : "invoices"} in this view`}</small>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Voucher report summary">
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

      <section className={`${styles.register} no-print`} aria-labelledby="student-report-register">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><ReceiptText size={20} /></span>
            <div>
              <h2 id="student-report-register">Voucher register</h2>
              <p>Review invoice, payment, and print activity.</p>
            </div>
          </div>
          <button className="btn secondary" disabled={loading} onClick={applySearch} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
        <div className={`dpv-grid ${styles.filters} ${reportStyles.filters}`}>
          <label>
            <span>Period (issue month)</span>
            <select onChange={(e) => setFilter("period", e.target.value)} value={filters.period}>
              <option value="">All periods</option>
              {(listing?.options.periods ?? []).map((option) => (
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
            <span>Report filter</span>
            <select onChange={(e) => setFilter("filter", e.target.value)} value={filters.filter}>
              <option value="All">All invoices</option>
              <option value="Not Printed">Not Printed</option>
              <option value="Printed">Printed</option>
              <option value="Paid">Paid</option>
              <option value="Overdue">Overdue</option>
            </select>
          </label>
          <label className={reportStyles.searchField}>
            <span>Search</span>
            <span className={reportStyles.searchControl}>
              <Search size={14} />
              <input
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applySearch();
                }}
                placeholder="Invoice / voucher / student…"
                type="text"
                value={searchText}
              />
            </span>
          </label>
        </div>
        <div className={styles.filterActions}>
          <button className="btn secondary" disabled={loading} onClick={applySearch} type="button">
            <Search size={13} />Search
          </button>
          {filters.period || filters.class || filters.filter !== "All" || searchText || filters.search ? (
            <button className={styles.reset} onClick={() => {
              setFilters(EMPTY_FILTERS);
              setSearchText("");
              void load(EMPTY_FILTERS);
            }} type="button">Clear filters</button>
          ) : null}
        </div>
        <div className={`svr-chiprow ${reportStyles.statusSummary}`} aria-label="Voucher status counts">
            {chip("Not Printed", listing?.counters.notPrinted ?? 0, "gray")}
            {chip("Printed", listing?.counters.printed ?? 0, "purple")}
            {chip("Paid", listing?.counters.paid ?? 0, "green")}
            {chip("Overdue", listing?.counters.overdue ?? 0, "orange")}
        </div>
        <div className={styles.tableWrap} aria-busy={loading}>
          <table className={`dpv-table ${styles.invoiceTable} ${reportStyles.table}`} role="table" aria-label="Student voucher history">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Invoice / voucher</th>
                <th scope="col" role="columnheader">Student</th>
                <th scope="col" role="columnheader">Issued</th>
                <th scope="col" role="columnheader">Billed</th>
                <th scope="col" role="columnheader">Paid</th>
                <th scope="col" role="columnheader">Balance</th>
                <th scope="col" role="columnheader">Print history</th>
                <th scope="col" role="columnheader">State</th>
                <th scope="col" role="columnheader">Details</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.length ? (
                rows.map((row) => (
                  <tr key={row.invoiceId} role="row" data-active={openId === row.invoiceId}>
                    <td role="cell" className={styles.invoiceCell}>
                      <b>{row.invoiceNo}</b>
                      <small className={row.voucherNo ? "svr-vno" : "svr-vnone"}>
                        {row.voucherNo || "no voucher issued"}
                      </small>
                    </td>
                    <td role="cell" className={styles.studentCell}>
                      <b>{row.studentName}</b>
                      <small>
                        {row.admissionNo || "-"} · {row.className || "-"}
                      </small>
                    </td>
                    <td role="cell"><span className={styles.cellLabel}>Issued</span>{row.issueDate}</td>
                    <td role="cell"><span className={styles.cellLabel}>Billed</span><b>{money(row.billed)}</b></td>
                    <td role="cell"><span className={styles.cellLabel}>Paid</span>{money(row.paid)}{row.credits ? <small> + {money(row.credits)} cr</small> : null}</td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Balance</span>
                      <b className={row.balance > 0.005 && row.status !== "Paid" && row.status !== "Voided" ? "pfv-paycol" : ""}>
                        {money(row.balance)}
                      </b>
                      {row.overdueFlag ? <small className="svr-overdue">overdue</small> : null}
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Print history</span>
                      {row.printCount} {row.printCount === 1 ? "print" : "prints"}
                      {row.lastPrinted || row.lastLayout ? <small>{[row.lastPrinted, row.lastLayout].filter(Boolean).join(" · ")}</small> : null}
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel}>State</span>
                      <span className={voucherChip(row.voucherState)}>{row.voucherState}</span>
                      <small><span className={statusChip(row.status)}>{row.status}</span></small>
                    </td>
                    <td role="cell" className={styles.actionCell}>
                      <button
                        className="btn secondary dpv-smallbtn"
                        disabled={details[row.invoiceId] === "loading"}
                        aria-expanded={openId === row.invoiceId}
                        aria-controls={openId === row.invoiceId ? "student-report-detail" : undefined}
                        onClick={(event) => {
                          detailTrigger.current = event.currentTarget;
                          void toggleDetail(row.invoiceId);
                        }}
                        type="button"
                      >
                        {openId === row.invoiceId ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        {openId === row.invoiceId ? "Hide" : "Details"}
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr role="row">
                  <td role="cell" colSpan={9} className={styles.empty}>
                    {loading ? "Loading invoices…" : listing ? "No invoices match these filters." : "Voucher report unavailable."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* -------- drill-down blocks -------- */}
      {rows.map((row) =>
        openId === row.invoiceId ? (
          <section className={`${styles.preview} ${reportStyles.detail} no-print`} key={`d-${row.invoiceId}`} id="student-report-detail" aria-labelledby="student-report-detail-heading">
            <div className={styles.sectionHead}>
              <div className={styles.headingGroup}>
                <span className={styles.sectionIcon}><FileText size={19} /></span>
                <div>
                  <h2 id="student-report-detail-heading" tabIndex={-1} ref={detailHeading}>Invoice details</h2>
                  <p>{row.invoiceNo} · {row.studentName}</p>
                </div>
              </div>
              <button className="btn secondary" onClick={closeDetail} type="button">Close details</button>
            </div>
            {details[row.invoiceId] === "loading" || !details[row.invoiceId] ? (
              <p className="dpv-footnote">Opening the detail…</p>
            ) : null}
            {details[row.invoiceId] && details[row.invoiceId] !== "loading" ? (
              (() => {
                const detail = details[row.invoiceId] as Detail;
                return (
                  <>
                    <dl className="svr-infogrid">
                      <div><dt>Invoice</dt><dd><b>{detail.invoice.invoiceNo}</b></dd></div>
                      <div><dt>Issued / Due</dt><dd>{detail.invoice.issueDate} / {detail.invoice.dueDate}</dd></div>
                      <div><dt>Status</dt><dd><span className={statusChip(detail.invoice.status)}>{detail.invoice.status}</span></dd></div>
                      <div><dt>Billed / Paid / Balance</dt><dd>{money(detail.invoice.total)} / {money(detail.invoice.paid)} / <b>{money(detail.invoice.balance)}</b></dd></div>
                      <div>
                        <dt>Voucher</dt>
                        <dd>
                          {detail.voucher ? (
                            <>
                              <b>{detail.voucher.voucherNo}</b>
                              <small>
                                {" "}· first issued {detail.voucher.issued} · {detail.voucher.printCount} print(s)
                                {detail.voucher.lastPrinted ? ` · last ${detail.voucher.lastPrinted} by ${detail.voucher.lastPrintedBy}` : ""}
                                {" "}· last outstanding PKR {money(detail.voucher.lastOutstanding)} ({detail.voucher.lastLayout})
                              </small>
                            </>
                          ) : (
                            <small className="svr-vnone">no voucher issued for this invoice yet</small>
                          )}
                        </dd>
                      </div>
                    </dl>

                    <div className={reportStyles.detailTable}>
                      <table className="dpv-table">
                        <thead>
                          <tr><th colSpan={6}>Charges</th></tr>
                          <tr><th>Fee head</th><th>Period</th><th>Qty</th><th>Unit</th><th>Discount</th><th>Net</th></tr>
                        </thead>
                        <tbody>
                          {detail.charges.length ? (
                            detail.charges.map((charge, index) => (
                              <tr key={index}>
                                <td><b>{charge.feeHead}</b><small>{charge.chargeType}</small></td>
                                <td>
                                  {charge.serviceMonth || "-"}
                                  {charge.servicePeriod ? <small>{charge.servicePeriod}</small> : null}
                                </td>
                                <td>{charge.quantity}</td>
                                <td>{money(charge.unitAmount)}</td>
                                <td>{charge.discountAmount ? money(charge.discountAmount) : "-"}</td>
                                <td><b>{money(charge.netAmount)}</b></td>
                              </tr>
                            ))
                          ) : (
                            <tr><td colSpan={6}>No stored charge lines - the invoice total is authoritative.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className={reportStyles.detailTable}>
                      <table className="dpv-table">
                        <thead>
                          <tr><th colSpan={5}>Payments</th></tr>
                          <tr><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>Received</th></tr>
                        </thead>
                        <tbody>
                          {detail.payments.length ? (
                            detail.payments.map((payment, index) => (
                              <tr key={index}>
                                <td><b>PKR {money(payment.amount)}</b></td>
                                <td>{payment.method}</td>
                                <td>{payment.reference || "-"}</td>
                                <td><span className={statusChip(payment.status)}>{payment.status}</span></td>
                                <td>{payment.receivedAt || "-"}</td>
                              </tr>
                            ))
                          ) : (
                            <tr><td colSpan={5}>No payment received against this invoice - the balance stands.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                  </>
                );
              })()
            ) : null}
          </section>
        ) : null,
      )}
      <p className={styles.note}><ShieldCheck size={17} /><span>This report is read-only. Use Student Vouchers to print or reprint a voucher.</span></p>
    </section>
  );
}
