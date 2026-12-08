"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Info,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";
import reportStyles from "./student-voucher-report-view.module.css";
import familyStyles from "./family-voucher-report-view.module.css";

/**
 * Print Fee Vouchers > Voucher Reports > Family Voucher Report.
 *
 *   "Period/family/status filter > family voucher ID, children count,
 *    underlying invoices, total billed/paid/balance > expand child
 *    details > export. Family total aur child total reconcile; vouchers
 *    ko invoice se alag revenue count na karein."
 *
 * A read-only register of the family packets: one row per family with
 * its voucher beside it - the packet number, the children it covered,
 * the bills underneath and the live billed / paid / balance. Every row
 * carries a reconcile badge: the family total is the sum of the child
 * totals, and the money is counted ONCE at the invoice level - a family
 * voucher is printed paper, never separate revenue. Child details drill
 * down with each child's invoices, charges and payments; export carries
 * the invoice-level lines so the reconciliation survives in the CSV.
 */

type Row = {
  familyCode: string;
  campus: string;
  children: number;
  invoiceCount: number;
  invoices: {
    invoiceId: number;
    invoiceNo: string;
    admissionNo: string;
    studentName: string;
    grade: string;
    issueDate: string;
    dueDate: string;
    subtotal: number;
    discount: number;
    total: number;
    paid: number;
    credits: number;
    balance: number;
    status: string;
  }[];
  childTotals: { admissionNo: string; studentName: string; grade: string; billed: number; paid: number; balance: number; invoices: number }[];
  billed: number;
  paid: number;
  credits: number;
  balance: number;
  childBilledSum: number;
  reconciled: boolean;
  packet: { voucherNo: string; childrenCount: number; printCount: number; lastLayout: string } | null;
  voucherState: string;
};

type ChildDetail = {
  admissionNo: string;
  studentName: string;
  grade: string;
  invoices: {
    invoiceId: number;
    invoiceNo: string;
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
    charges: { feeHead: string; netAmount: number }[];
    payments: { amount: number; method: string; reference: string; status: string; receivedAt: string }[];
  }[];
  billed: number;
  paid: number;
  credits: number;
  balance: number;
};

type Detail = {
  family: { familyCode: string; campus: string; childCount: number; invoiceCount: number };
  packet: {
    voucherNo: string;
    issued: string;
    copies: number;
    printCount: number;
    lastPrinted: string | null;
    lastPrintedBy: string;
    lastPayable: number;
    lastLayout: string;
  } | null;
  children: ChildDetail[];
  reconcile: {
    childBilledSum: number;
    childPaidSum: number;
    childCreditsSum: number;
    childBalanceSum: number;
    familyBilled: number;
    familyPaid: number;
    familyCredits: number;
    familyBalance: number;
    matches: boolean;
    note: string;
  };
};

type Listing = {
  options: { periods: string[]; families: { familyCode: string; members: number }[]; statuses: string[] };
  rows: Row[];
  counters: {
    families: number;
    children: number;
    invoices: number;
    billed: number;
    paid: number;
    balance: number;
    packetPrinted: number;
    packetNotPrinted: number;
    reconciled: boolean;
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

const EMPTY_FILTERS = { period: "", family: "", status: "", search: "" };

export default function FamilyVoucherReportView({ page }: { page: PageSpec }) {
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
      if (value) params.set(key, value);
    });
    const query = params.toString();
    try {
      const data = (await api(`/api/print-fee-vouchers/family-voucher-report${query ? `?${query}` : ""}`)) as Listing;
      if (request === listingRequest.current) setListing(data);
    } catch (err) {
      if (request === listingRequest.current) setError(err instanceof Error ? err.message : "The family voucher report could not be listed.");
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
  const [details, setDetails] = useState<Record<string, Detail | "loading">>({});
  const [openCode, setOpenCode] = useState<string | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const activeDetail = useRef<string | null>(null);

  useEffect(() => {
    if (openCode !== null) detailHeading.current?.focus();
  }, [openCode]);

  const closeDetail = () => {
    activeDetail.current = null;
    setOpenCode(null);
    detailTrigger.current?.focus();
  };

  const toggleDetail = (code: string) => {
    if (openCode === code) {
      closeDetail();
      return;
    }
    activeDetail.current = code;
    setOpenCode(code);
    /* cached copy shows instantly, then a fresh fetch keeps it live */
    if (details[code] && details[code] !== "loading") {
      void api(`/api/print-fee-vouchers/family-voucher-report?detail=${encodeURIComponent(code)}`)
        .then((data) => setDetails((prev) => ({ ...prev, [code]: data as Detail })))
        .catch(() => undefined);
      return;
    }
    setDetails((prev) => ({ ...prev, [code]: "loading" }));
    void api(`/api/print-fee-vouchers/family-voucher-report?detail=${encodeURIComponent(code)}`)
      .then((data) => setDetails((prev) => ({ ...prev, [code]: data as Detail })))
      .catch((err) => {
        notify(err instanceof Error ? err.message : "The family detail could not be opened.");
        setDetails((prev) => {
          const next = { ...prev };
          delete next[code];
          return next;
        });
        if (activeDetail.current === code) closeDetail();
      });
  };

  /* ---------------- CSV export: invoice-level lines ---------------- */
  const rows = useMemo(() => listing?.rows ?? [], [listing]);

  const exportCsv = () => {
    if (!rows.length) {
      notify("No rows inside the current filters - nothing to export.");
      return;
    }
    /* one line per underlying invoice, with the family + packet columns - so
       summing the lines per family reproduces the family totals exactly */
    const header = [
      "Family", "Family Voucher", "Children", "Admission No", "Student", "Grade",
      "Invoice No", "Issued", "Due", "Status", "Billed", "Paid", "Credits", "Balance",
    ];
    const lines: string[] = [];
    (rows as Row[]).forEach((row) => {
      row.invoices.forEach((inv) => {
        lines.push(
          [
            row.familyCode, row.packet?.voucherNo ?? "", row.children, inv.admissionNo,
            inv.studentName, inv.grade, inv.invoiceNo, inv.issueDate, inv.dueDate, inv.status,
            inv.total.toFixed(2), inv.paid.toFixed(2), inv.credits.toFixed(2), inv.balance.toFixed(2),
          ]
            .map((value) => {
              const cell = String(value ?? "").replace(/"/g, '""');
              return /[",\n]/.test(cell) ? `"${cell}"` : cell;
            })
            .join(","),
        );
      });
    });
    const blob = new Blob([`\uFEFF${[header.join(","), ...lines].join("\n")}`], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `family-voucher-report-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    notify(`Exported ${lines.length} invoice line(s) of ${rows.length} family(ies) - family totals reconcile by construction.`);
  };

  /* ---------------- reconcile matrix for the banner ---------------- */
  const reconcileMatrix = useMemo(() => {
    const sum = (pick: (row: Row) => number) => round(rows.reduce((acc, row) => acc + pick(row), 0));
    const childrenSum = sum((row) => row.childTotals.reduce((a, c) => a + c.billed, 0));
    const familySum = sum((row) => row.billed);
    const paidSum = sum((row) => row.paid);
    const childPaidSum = sum((row) => row.childTotals.reduce((a, c) => a + c.paid, 0));
    const balanceSum = sum((row) => row.balance);
    const childBalanceSum = sum((row) => row.childTotals.reduce((a, c) => a + c.balance, 0));
    return { childrenSum, familySum, paidSum, childPaidSum, balanceSum, childBalanceSum };
  }, [rows]);

  function round(value: number) {
    return Math.round(value * 100) / 100;
  }

  /* ------------- chips under the register head ------------- */
  const chip = (label: string, count: number, tone: string) => (
    <span className={`svr-chip svr-chip-${tone}`}>
      {label}
      <b>{count}</b>
    </span>
  );
  const metricIcons = [Users, FileText, CheckCircle2, AlertTriangle];
  const values = listing ? [listing.counters.families, listing.counters.invoices, money(listing.counters.paid), money(listing.counters.balance)] : [];
  const comparisons = [
    { label: "Billed", family: reconcileMatrix.familySum, children: reconcileMatrix.childrenSum },
    { label: "Paid", family: reconcileMatrix.paidSum, children: reconcileMatrix.childPaidSum },
    { label: "Balance", family: reconcileMatrix.balanceSum, children: reconcileMatrix.childBalanceSum },
  ];
  const reconciled = listing?.counters.reconciled && comparisons.every(({ family, children }) => family === children);

  return (
    <section className={`dpv-page ${styles.page} ${reportStyles.page} ${familyStyles.page}`}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>{page.module} / Voucher reports</p>
          <h1>{page.title}</h1>
          <p>Review family voucher history and reconcile balances against each child’s invoices.</p>
        </div>
        <div className={reportStyles.export}>
          <button className="btn secondary" disabled={loading || !rows.length} onClick={exportCsv} type="button">
            <Download size={17} />Export CSV
          </button>
          <small>{loading ? "Updating results…" : `${rows.length} ${rows.length === 1 ? "family" : "families"} in this view`}</small>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Family voucher report summary">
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

      <section className={`${styles.register} no-print`} aria-labelledby="family-report-register">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><Users size={19} /></span>
            <div>
              <h2 id="family-report-register">Family register</h2>
              <p>Review voucher packets and their underlying invoices.</p>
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
            <span>Family</span>
            <select onChange={(e) => setFilter("family", e.target.value)} value={filters.family}>
              <option value="">All families</option>
              {(listing?.options.families ?? []).map((option) => (
                <option key={option.familyCode} value={option.familyCode}>
                  {option.familyCode} · {option.members} member(s)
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
          <label className={reportStyles.searchField}>
            <span>Search</span>
            <span className={reportStyles.searchControl}>
              <Search size={14} />
              <input
                onChange={(e) => setSearchText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applySearch();
                }}
                placeholder="Family / voucher / student…"
                type="text"
                value={searchText}
              />
            </span>
          </label>
        </div>
        <div className={styles.filterActions}>
          <button className="btn secondary" disabled={loading} onClick={applySearch} type="button">
            <Search size={13} />
            Search
          </button>
          {Object.values(filters).some(Boolean) || searchText ? (
            <button className={styles.reset} onClick={() => {
              setFilters(EMPTY_FILTERS);
              setSearchText("");
              void load(EMPTY_FILTERS);
            }} type="button">Clear filters</button>
          ) : null}
        </div>

        {rows.length ? (
          <details className={familyStyles.reconciliation} data-mismatch={!reconciled} open={!reconciled}>
            <summary>
              <span>Family reconciliation</span>
              <span className={reconciled ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-red"}>
                {reconciled ? "Totals match" : "Review mismatches"}
              </span>
            </summary>
            <div className={familyStyles.comparisons}>
              {comparisons.map(({ label, family, children }) => (
                <div className={familyStyles.comparison} key={label}>
                  <div><strong>{label} (PKR)</strong><span>{family === children ? "Matches" : "Mismatch"}</span></div>
                  <dl>
                    <div><dt>Family totals</dt><dd>{money(family)}</dd></div>
                    <div><dt>Child totals</dt><dd>{money(children)}</dd></div>
                  </dl>
                </div>
              ))}
            </div>
          </details>
        ) : null}
        <div className={`svr-chiprow ${reportStyles.statusSummary}`} aria-label="Packet status counts">
            {chip("Children", listing?.counters.children ?? 0, "purple")}
            {chip("Printed", listing?.counters.packetPrinted ?? 0, "green")}
            {chip("Not Printed", listing?.counters.packetNotPrinted ?? 0, "orange")}
        </div>
        <div className={styles.tableWrap} aria-busy={loading}>
          <table className={`dpv-table ${styles.invoiceTable} ${reportStyles.table} ${familyStyles.table}`} role="table" aria-label="Family voucher history">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Family / voucher</th>
                <th scope="col" role="columnheader">Children</th>
                <th scope="col" role="columnheader">Invoices</th>
                <th scope="col" role="columnheader">Billed</th>
                <th scope="col" role="columnheader">Paid</th>
                <th scope="col" role="columnheader">Balance</th>
                <th scope="col" role="columnheader">State</th>
                <th scope="col" role="columnheader">Details</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.length ? (
                rows.map((row) => (
                  <tr role="row" key={row.familyCode} data-active={openCode === row.familyCode}>
                    <td role="cell" className={familyStyles.familyCell}>
                      <b>{row.familyCode}</b>
                      <small className={row.packet ? "svr-vno" : "svr-vnone"}>
                        {row.packet ? row.packet.voucherNo : "no packet issued"}
                      </small>
                      <small>{row.campus || "-"}</small>
                    </td>
                    <td role="cell" className={familyStyles.childrenCell}><span className={styles.cellLabel}>Children</span>{row.children}</td>
                    <td role="cell" className={familyStyles.invoices}>
                      <span className={styles.cellLabel}>Invoices</span>
                      {row.invoices.map((inv) => (
                        <div className={familyStyles.invoice} key={inv.invoiceId}>
                          <div><b>{inv.studentName}</b><small>{inv.invoiceNo}</small></div>
                          <div><span className={statusChip(inv.status)}>{inv.status}</span><small>{money(inv.balance)}</small></div>
                        </div>
                      ))}
                    </td>
                    <td role="cell"><span className={styles.cellLabel}>Billed</span><b>{money(row.billed)}</b></td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Paid</span>
                      {money(row.paid)}
                      {row.credits ? <small> + {money(row.credits)} cr</small> : null}
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Balance</span>
                      <b className={row.balance > 0.005 ? "pfv-paycol" : ""}>{money(row.balance)}</b>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel}>State</span>
                      <span className={row.voucherState === "Printed" ? "dpv-chip dpv-chip-purple" : "dpv-chip dpv-chip-gray"}>
                        {row.voucherState}
                      </span>
                      <small>prints {row.packet?.printCount ?? 0}{row.packet ? ` · ${row.packet.lastLayout}` : ""}</small>
                      {!row.reconciled ? <small className="svr-overdue">child total mismatch</small> : null}
                    </td>
                    <td role="cell" className={styles.actionCell}>
                      <button
                        className="btn secondary dpv-smallbtn"
                        disabled={details[row.familyCode] === "loading"}
                        aria-expanded={openCode === row.familyCode}
                        aria-controls={openCode === row.familyCode ? "family-report-detail" : undefined}
                        onClick={(event) => {
                          detailTrigger.current = event.currentTarget;
                          toggleDetail(row.familyCode);
                        }}
                        type="button"
                      >
                        {openCode === row.familyCode ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        {openCode === row.familyCode ? "Hide" : "Details"}
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr role="row">
                  <td role="cell" colSpan={8} className={styles.empty}>
                    {loading ? "Loading families…" : listing ? "No families match these filters." : "Family voucher report unavailable."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* -------- drill-down blocks -------- */}
      {rows.map((row) =>
        openCode === row.familyCode ? (
          <section className={`${styles.preview} ${reportStyles.detail} no-print`} key={`d-${row.familyCode}`} id="family-report-detail" aria-labelledby="family-report-detail-heading">
            <div className={styles.sectionHead}>
              <div className={styles.headingGroup}>
                <span className={styles.sectionIcon}><FileText size={19} /></span>
                <div>
                  <h2 id="family-report-detail-heading" tabIndex={-1} ref={detailHeading}>Child and invoice details</h2>
                  <p>{row.familyCode}</p>
                </div>
              </div>
              <button className="btn secondary" onClick={closeDetail} type="button">Close details</button>
            </div>
            {details[row.familyCode] && details[row.familyCode] !== "loading" ? (
              (() => {
                const detail = details[row.familyCode] as Detail;
                return (
                  <>
                    <dl className="svr-infogrid">
                      <div><dt>Family</dt><dd><b>{detail.family.familyCode}</b><small>{detail.family.campus}</small></dd></div>
                      <div><dt>Children / Bills</dt><dd>{detail.family.childCount} / {detail.family.invoiceCount}</dd></div>
                      <div>
                        <dt>Family voucher</dt>
                        <dd>
                          {detail.packet ? (
                            <>
                              <b>{detail.packet.voucherNo}</b>
                              <small>
                                {" "}· first issued {detail.packet.issued} · {detail.packet.printCount} print(s)
                                {detail.packet.lastPrinted ? ` · last ${detail.packet.lastPrinted} by ${detail.packet.lastPrintedBy}` : ""}
                                {" "}· last payable PKR {money(detail.packet.lastPayable)} ({detail.packet.lastLayout})
                              </small>
                            </>
                          ) : (
                            <small className="svr-vnone">no packet issued for this family yet</small>
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Reconcile</dt>
                        <dd>
                          <span className={detail.reconcile.matches ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-red"}>
                            {detail.reconcile.matches ? "matches" : "MISMATCH"}
                          </span>
                          <small>family billed {money(detail.reconcile.familyBilled)} = child sum {money(detail.reconcile.childBilledSum)}</small>
                        </dd>
                      </div>
                    </dl>

                    {detail.children.map((child) => (
                      <div className="fvr-child" key={child.admissionNo}>
                        <div className="fvr-childhead">
                          <b>{child.studentName}</b>
                          <small>
                            {child.admissionNo} · {child.grade || "-"} · {child.invoices.length} bill(s) · billed{" "}
                            <b>{money(child.billed)}</b> · paid <b>{money(child.paid)}</b> · balance{" "}
                            <b className={child.balance > 0.005 ? "pfv-paycol" : ""}>{money(child.balance)}</b>
                          </small>
                        </div>
                        <div className={`${reportStyles.detailTable} ${familyStyles.childTable}`}>
                          <table className="dpv-table">
                            <thead>
                              <tr><th>Invoice</th><th>Issued / Due</th><th>Charges</th><th>Total</th><th>Paid</th><th>Balance</th><th>Status</th>{child.invoices.some((inv) => inv.payments.length) ? <th>Payments</th> : null}</tr>
                            </thead>
                            <tbody>
                              {child.invoices.map((inv) => (
                                <tr key={inv.invoiceId}>
                                  <td><b>{inv.invoiceNo}</b></td>
                                  <td>{inv.issueDate} / {inv.dueDate}</td>
                                  <td>
                                    {inv.charges.length
                                      ? inv.charges.map((c, i) => (
                                          <small key={i} className="fvr-chargeline">
                                            {c.feeHead}: {money(c.netAmount)}
                                          </small>
                                        ))
                                      : <small>-</small>}
                                  </td>
                                  <td><b>{money(inv.total)}</b></td>
                                  <td>
                                    {money(inv.paid)}
                                    {inv.credits ? <small> + {money(inv.credits)} cr</small> : null}
                                  </td>
                                  <td><b>{money(inv.balance)}</b></td>
                                  <td><span className={statusChip(inv.status)}>{inv.status}</span></td>
                                  {child.invoices.some((pInv) => pInv.payments.length) ? (
                                    <td>
                                      {inv.payments.length
                                        ? inv.payments.map((p, i) => (
                                            <small key={i} className="fvr-chargeline">
                                              {money(p.amount)} {p.method}{p.reference ? ` · ${p.reference}` : ""} · {p.status}
                                            </small>
                                          ))
                                        : <small>-</small>}
                                    </td>
                                  ) : null}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}

                    <small className="dpv-warn">
                      <Info size={12} />
                      {detail.reconcile.note} To issue or reprint this family&rsquo;s packet, open Print Fee Vouchers &gt; Family Vouchers.
                    </small>
                  </>
                );
              })()
            ) : (
              <p className="dpv-footnote">Opening the family detail…</p>
            )}
          </section>
        ) : null,
      )}
      <p className={styles.note}><ShieldCheck size={17} /><span>Amounts are counted once per invoice. Use Family Vouchers to print or reprint a packet.</span></p>
    </section>
  );
}
