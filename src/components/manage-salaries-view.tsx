"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Download,
  FileText,
  Info,
  RefreshCw,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./manage-salaries-view.module.css";

/**
 * Salary & Loan Management > Manage Salaries (PRD).
 *
 *   "Draft/Approved/Partially Paid/Paid payroll filter > payslip
 *    inspect > approve > record bank/cash payment with date/account/
 *    reference > issue payslip. Bulk bank export permission-based.
 *    Part-paid amount aur remaining payable show; generated salary
 *    automatically paid na ho. Posted payroll correction linked
 *    adjustment ho."
 */

type Run = {
  id: number;
  period: string;
  campus: string;
  departmentId: number | null;
  departmentName: string;
  status: string;
  rawStatus: string;
  generatedBy: string;
  generatedAt: string;
  approvedBy: string;
  approvedAt: string;
  adjustmentOf: number | null;
  payslipIssued: boolean;
  lineCount: number;
  netTotal: number;
  paidAmount: number;
  remaining: number;
};

type Line = {
  id: number;
  staffId: number;
  employeeId: string;
  name: string;
  department: string;
  baseSalary: number;
  allowances: number;
  overtime: number;
  attendanceDeduction: number;
  loanInstallment: number;
  manualAdjustment: number;
  arrears: number;
  gross: number;
  deductions: number;
  net: number;
  flags: string;
  status: string;
  payslip: { payslipNo: string; issuedAt: string; issuedBy: string } | null;
};

type Payment = {
  id: number;
  staffId: number | null;
  amount: number;
  paymentDate: string;
  accountName: string;
  method: string;
  reference: string;
  createdBy: string;
  createdAt: string;
};

type Detail = {
  detail: {
    id: number;
    period: string;
    campus: string;
    departmentId: number | null;
    departmentName: string;
    status: string;
    generatedBy: string;
    generatedAt: string;
    approvedBy: string;
    approvedAt: string;
    adjustmentOf: number | null;
    payslipIssued: boolean;
  };
  lines: Line[];
  payments: Payment[];
  totals: { total: number; paid: number; remaining: number };
  userRole: string;
};

type Listing = {
  rows: Run[];
  options: {
    accounts: { id: number; name: string; accountType: string; accountReference: string }[];
    departments: { id: number; name: string; code: string; campus: string }[];
    campuses: string[];
    periods: string[];
    statuses: string[];
  };
  userRole: string;
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data;
}

function statusChip(status: string) {
  if (status === "Paid") return "dpv-chip dpv-chip-green";
  if (status === "Partially Paid") return "dpv-chip dpv-chip-orange";
  if (status === "Approved") return "dpv-chip dpv-chip-blue";
  if (status === "HR Review") return "dpv-chip dpv-chip-blue";
  return "dpv-chip dpv-chip-gray";
}

const EMPTY_PAY = { amount: "", paymentDate: new Date().toISOString().slice(0, 10), accountId: 0, method: "Bank Transfer", reference: "", staffId: 0 };

export default function ManageSalariesView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 14000);
  };

  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState({ status: "", campus: "", period: "" });
  const [periods, setPeriods] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const listingRequest = useRef(0);

  const load = useCallback(async (apply: typeof filters) => {
    const request = ++listingRequest.current;
    setLoading(true);
    const params = new URLSearchParams();
    Object.entries(apply).forEach(([k, v]) => { if (v) params.set(k, v); });
    try {
      const data = (await api(`/api/salary-management/manage${params.toString() ? "?" + params.toString() : ""}`)) as Listing;
      if (request !== listingRequest.current) return;
      setListing(data);
      if (params.size === 0) setPeriods(data.options.periods);
      setError("");
    } catch (err) {
      if (request === listingRequest.current) {
        setError(err instanceof Error ? err.message : "The salary management screen could not be loaded.");
      }
    } finally {
      if (request === listingRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load({ status: "", campus: "", period: "" });
  }, [load]);

  const setFilter = (key: keyof typeof filters, value: string) => {
    const next = { ...filters, [key]: value };
    setFilters(next);
    void load(next);
  };

  /* ---------------- detail ---------------- */
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | "loading" | null>(null);
  const [payForm, setPayForm] = useState(EMPTY_PAY);
  const [adjustNote, setAdjustNote] = useState("");
  const [showAdjust, setShowAdjust] = useState(false);
  const detailRequest = useRef(0);
  const selectedRun = useRef<number | null>(null);
  const detailPanel = useRef<HTMLDivElement>(null);
  const adjustmentPanel = useRef<HTMLDivElement>(null);
  const detailReady = Boolean(detail && detail !== "loading");

  useEffect(() => {
    if (openId !== null) detailPanel.current?.scrollIntoView({ block: "nearest" });
  }, [openId]);

  useEffect(() => {
    if (showAdjust && detailReady) adjustmentPanel.current?.scrollIntoView({ block: "center" });
  }, [showAdjust, detailReady]);

  const openDetail = (run: Run, adjust = false) => {
    if (openId === run.id && adjust) { setShowAdjust(true); return; }
    const request = ++detailRequest.current;
    setShowAdjust(adjust);
    setAdjustNote("");
    setPayForm(EMPTY_PAY);
    if (openId === run.id) {
      selectedRun.current = null;
      setOpenId(null);
      setDetail(null);
      return;
    }
    selectedRun.current = run.id;
    setOpenId(run.id);
    setDetail("loading");
    void api(`/api/salary-management/manage?detail=${run.id}`)
      .then((d) => { if (request === detailRequest.current) setDetail(d as Detail); })
      .catch((err) => {
        if (request !== detailRequest.current) return;
        notify(err instanceof Error ? err.message : "The payroll detail could not be opened.");
        selectedRun.current = null;
        setDetail(null);
        setOpenId(null);
      });
  };

  const refreshDetail = (runId: number) => {
    if (selectedRun.current === runId) {
      const request = ++detailRequest.current;
      void api(`/api/salary-management/manage?detail=${runId}`)
        .then((d) => { if (request === detailRequest.current) setDetail(d as Detail); })
        .catch(() => undefined);
    }
    void load(filters);
  };

  const isAdmin = listing?.userRole === "admin";

  /* ---------------- actions ---------------- */
  const recordPayment = async (runId: number) => {
    if (!payForm.amount || !payForm.paymentDate) { notify("Amount aur payment date required hain."); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/manage", {
        method: "POST",
        body: JSON.stringify({
          kind: "payment",
          runId,
          staffId: payForm.staffId || null,
          amount: Number(payForm.amount),
          paymentDate: payForm.paymentDate,
          accountId: payForm.accountId || null,
          method: payForm.method,
          reference: payForm.reference,
        }),
      })) as { message?: string };
      notify(data.message || "Payment recorded.");
      setPayForm(EMPTY_PAY);
      refreshDetail(runId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The payment could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  const issuePayslip = async (runId: number, staffId?: number) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/manage", {
        method: "POST",
        body: JSON.stringify({ kind: staffId ? "issue-payslip" : "issue-all-payslips", runId, staffId }),
      })) as { message?: string };
      notify(data.message || "Payslip issued.");
      refreshDetail(runId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The payslip could not be issued.");
    } finally {
      setBusy(false);
    }
  };

  const createAdjustment = async (runId: number) => {
    if (!adjustNote.trim()) { notify("Correction note required hai."); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/manage", {
        method: "POST",
        body: JSON.stringify({ kind: "adjustment", runId, note: adjustNote.trim() }),
      })) as { message?: string };
      notify(data.message || "Adjustment draft created.");
      setShowAdjust(false);
      setAdjustNote("");
      await load(filters);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The adjustment could not be created.");
    } finally {
      setBusy(false);
    }
  };

  const rows = listing?.rows ?? [];
  const openRun = rows.find((run) => run.id === openId);
  const d = detail === "loading" ? null : detail;
  const approved = rows.filter((run) => run.status === "Approved").length;
  const partial = rows.filter((run) => run.status === "Partially Paid").length;
  const paid = rows.filter((run) => run.status === "Paid").length;
  const settlement = rows.reduce((total, run) => {
    if (["Approved", "Partially Paid", "Paid"].includes(run.status)) {
      total.paid += run.paidAmount;
      total.remaining += run.remaining;
    }
    return total;
  }, { paid: 0, remaining: 0 });
  const payable = settlement.paid + settlement.remaining;
  const paidPercent = payable > 0 ? Math.round(settlement.paid / payable * 100) : 0;
  const metrics = [
    { label: "Payroll runs", value: rows.length, detail: "Matching current filters", icon: ClipboardList, tone: "blue" },
    { label: "Approved · unpaid", value: approved, detail: "Ready for payment", icon: BadgeCheck, tone: "violet" },
    { label: "Partially paid", value: partial, detail: "Balance still open", icon: Wallet, tone: "amber" },
    { label: "Paid", value: paid, detail: "Fully settled", icon: Banknote, tone: "green" },
  ];

  return (
    <section className={`dpv-page ${styles.page}`}>
      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><Wallet size={15} />{page.module}</p>
          <h1>{page.title}</h1>
          <p>Review payroll runs, record payments, and issue payslips.</p>
        </div>
        <div className={styles.settlement}>
          <div className={styles.settlementHead}>
            <h2><Banknote size={17} /> Payroll settlement</h2>
            {listing && payable > 0 ? <span>{paidPercent}% paid</span> : null}
          </div>
          <progress className={styles.progress} value={paidPercent} max={100} aria-label="Percentage of approved payroll paid for current filters" />
          <dl>
            <div><dt>Paid</dt><dd>{listing ? `PKR ${money(settlement.paid)}` : "—"}</dd></div>
            <div><dt>Remaining payable</dt><dd>{listing ? `PKR ${money(settlement.remaining)}` : "—"}</dd></div>
          </dl>
        </div>
      </section>

      <section className={styles.metrics} aria-label="Salary management summary">
        {metrics.map(({ label, value, detail, icon: Icon, tone }) => (
          <article className={styles.metric} data-tone={tone} key={label}>
            <span className={styles.metricIcon}><Icon size={19} /></span>
            <div><p>{label}</p><strong>{listing ? value : "—"}</strong><small>{detail}</small></div>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className={`form-message saved ${styles.feedback}`} role="status">{toast}</div> : null}

      <section className={`${styles.register} no-print`} aria-labelledby="payroll-register-title" aria-busy={loading}>
        <div className={styles.registerHead}>
          <div className={styles.registerTitle}>
            <span className={styles.registerIcon}><ClipboardList size={20} /></span>
            <div>
              <h2 id="payroll-register-title">Payroll register</h2>
              {listing ? <p>{rows.length} {rows.length === 1 ? "run" : "runs"}</p> : null}
            </div>
          </div>
          <button className={`btn secondary ${styles.refresh}`} disabled={loading} onClick={() => void load(filters)} type="button">
            <RefreshCw className={loading ? styles.spinning : undefined} size={15} />
            Refresh
          </button>
        </div>
        <div className={styles.filters}>
          <SlidersHorizontal size={17} className={styles.filterIcon} aria-hidden="true" />
          <label>
            <span>Status</span>
            <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All statuses</option>
              {(listing?.options.statuses ?? []).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Campus</span>
            <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All campuses</option>
              {(listing?.options.campuses ?? []).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Period</span>
            <select onChange={(e) => setFilter("period", e.target.value)} value={filters.period}>
              <option value="">All periods</option>
              {periods.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </label>
          {Object.values(filters).some(Boolean) ? (
            <button className={styles.clearFilters} onClick={() => {
              const reset = { status: "", campus: "", period: "" };
              setFilters(reset);
              void load(reset);
            }} type="button">Clear filters</button>
          ) : null}
        </div>
        <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Payroll runs table">
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Run / Period</th>
                <th>Campus · Dept</th>
                <th>Employees</th>
                <th>Net total</th>
                <th>Paid / Remaining</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((run) => (
                  <tr key={run.id} className={openId === run.id ? styles.selectedRow : undefined}>
                    <td>
                      <div className={styles.runTitle}><b>{run.period}</b><span>#{run.id}</span></div>
                      <small>{run.generatedBy} · {run.generatedAt}</small>
                      {run.adjustmentOf ? <small>adjustment of #{run.adjustmentOf}</small> : null}
                    </td>
                    <td>
                      <small>{run.campus}</small>
                      <small>{run.departmentName || "All departments"}</small>
                    </td>
                    <td>{run.lineCount}</td>
                    <td className={styles.amount}><b>PKR {money(run.netTotal)}</b></td>
                    <td>
                      <small><b className={styles.paidAmount}>PKR {money(run.paidAmount)}</b> paid</small>
                      <small><b className={styles.amount}>PKR {money(run.remaining)}</b> remaining</small>
                    </td>
                    <td>
                      <span className={statusChip(run.status)}>{run.status}</span>
                      {run.payslipIssued ? <small>payslips issued</small> : null}
                    </td>
                    <td>
                      <div className="dpv-btnrow">
                        <button className={`btn secondary dpv-smallbtn ${styles.inspect}`} disabled={busy} onClick={() => openDetail(run)} aria-expanded={openId === run.id} aria-controls={openId === run.id ? `payroll-run-${run.id}` : undefined} type="button">
                          {openId === run.id ? "Hide" : "Inspect"}
                        </button>
                        {run.status === "Approved" || run.status === "Partially Paid" ? (
                          isAdmin ? (
                            <a
                              className="btn secondary dpv-smallbtn"
                              href={`/api/salary-management/manage?export=${run.id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <Download size={12} />
                              Bank export
                            </a>
                          ) : null
                        ) : null}
                        {run.status === "Paid" || run.status === "Partially Paid" ? (
                          <button className="btn secondary dpv-smallbtn" onClick={() => openDetail(run, true)} disabled={busy} type="button">
                            <FileText size={12} />
                            Adjust
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={styles.empty} colSpan={7}>
                  <ClipboardList size={26} />
                  <strong>{loading ? "Loading payroll runs…" : error ? "Payroll runs unavailable" : "No matching payroll runs"}</strong>
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <details className={styles.guidance}>
        <summary><Info size={17} /><span>Record payments after payroll approval</span><ChevronDown size={16} /></summary>
        <p>Record bank or cash payments with the date, account, and reference. Partial payments leave the remaining balance open. Issue payslips separately. Administrators can export bank files. Use a linked adjustment draft to correct a posted run.</p>
      </details>

      {/* -------- detail block -------- */}
      {openRun ? (
        <div className={`advanced-search no-print ${styles.detail}`} id={`payroll-run-${openRun.id}`} ref={detailPanel}>
          <div className="advanced-search-head">
            <h2>Payroll run #{openRun.id}</h2>
            <span className={statusChip(openRun.status)}>{openRun.status}</span>
          </div>
          {d ? (
            <>
              <dl className="svr-infogrid">
                <div><dt>Period</dt><dd><b>{d.detail.period}</b></dd></div>
                <div><dt>Campus</dt><dd>{d.detail.campus}</dd></div>
                <div><dt>Department</dt><dd>{d.detail.departmentName || "All departments"}</dd></div>
                <div><dt>Status</dt><dd><span className={statusChip(d.detail.status)}>{d.detail.status}</span></dd></div>
                <div><dt>Generated by</dt><dd>{d.detail.generatedBy} {d.detail.generatedAt}</dd></div>
                <div><dt>Approved by</dt><dd>{d.detail.approvedBy ? `${d.detail.approvedBy} ${d.detail.approvedAt}` : "-"}</dd></div>
                <div><dt>Net total</dt><dd><b>PKR {money(d.totals.total)}</b></dd></div>
                <div><dt>Paid</dt><dd>PKR {money(d.totals.paid)}</dd></div>
                <div><dt>Remaining payable</dt><dd><b>PKR {money(d.totals.remaining)}</b></dd></div>
              </dl>

              <div className={`${styles.tableScroll} dpv-table-wrap`} tabIndex={0} role="region" aria-label="Employee salary breakdown">
                <table className="dpv-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Base</th>
                      <th>Allow.</th>
                      <th>OT</th>
                      <th>Att. ded.</th>
                      <th>Loan</th>
                      <th>Adj.</th>
                      <th>Arrears</th>
                      <th>Net</th>
                      <th>Flags</th>
                      <th>Payslip</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.lines.map((l) => (
                      <tr key={l.id}>
                        <td>
                          <b>{l.name}</b>
                          <small>{l.employeeId} · {l.department}</small>
                        </td>
                        <td>{money(l.baseSalary)}</td>
                        <td>{money(l.allowances)}</td>
                        <td>{money(l.overtime)}</td>
                        <td>{money(l.attendanceDeduction)}</td>
                        <td>{money(l.loanInstallment)}</td>
                        <td>{money(l.manualAdjustment)}</td>
                        <td>{money(l.arrears)}</td>
                        <td><b>{money(l.net)}</b></td>
                        <td>
                          {l.flags ? <span className="dpv-chip dpv-chip-orange">{l.flags}</span> : <span className="dpv-chip dpv-chip-green">clean</span>}
                        </td>
                        <td>
                          {l.payslip ? (
                            <span className="dpv-chip dpv-chip-green">
                              <CheckCircle2 size={11} /> {l.payslip.payslipNo}
                            </span>
                          ) : (
                            <button
                              className="btn secondary dpv-smallbtn"
                              disabled={busy || !(d.detail.status === "Approved" || d.detail.status === "Partially Paid" || d.detail.status === "Paid")}
                              onClick={() => void issuePayslip(d.detail.id, l.staffId)}
                              type="button"
                            >
                              <FileText size={12} />
                              Issue
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="dpv-btnrow">
                <button
                  className="btn primary dpv-smallbtn"
                  disabled={busy || d.lines.every((l) => l.payslip)}
                  onClick={() => void issuePayslip(d.detail.id)}
                  type="button"
                >
                  <FileText size={12} />
                  Issue all payslips
                </button>
              </div>

              {/* -------- payment form -------- */}
              <div className="advanced-search no-print" style={{ marginTop: 14 }}>
                <div className="advanced-search-head">
                  <h3>Record bank / cash payment</h3>
                  <small>Record a full or partial payment.</small>
                </div>
                <div className="dpv-grid ame-form">
                  <label>
                    <span>Amount (PKR) *</span>
                    <input onChange={(e) => setPayForm((p) => ({ ...p, amount: e.target.value }))} type="number" value={payForm.amount} />
                  </label>
                  <label>
                    <span>Payment date *</span>
                    <input onChange={(e) => setPayForm((p) => ({ ...p, paymentDate: e.target.value }))} type="date" value={payForm.paymentDate} />
                  </label>
                  <label>
                    <span>Account</span>
                    <select onChange={(e) => setPayForm((p) => ({ ...p, accountId: Number(e.target.value) || 0 }))} value={payForm.accountId}>
                      <option value={0}>Choose account…</option>
                      {(listing?.options.accounts ?? []).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.accountType})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Method</span>
                    <select onChange={(e) => setPayForm((p) => ({ ...p, method: e.target.value }))} value={payForm.method}>
                      {["Cash", "Bank Transfer", "Cheque", "Mobile Wallet"].map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Reference</span>
                    <input onChange={(e) => setPayForm((p) => ({ ...p, reference: e.target.value }))} placeholder="bank txn / cheque no." type="text" value={payForm.reference} />
                  </label>
                  <label>
                    <span>Employee (optional)</span>
                    <select onChange={(e) => setPayForm((p) => ({ ...p, staffId: Number(e.target.value) || 0 }))} value={payForm.staffId}>
                      <option value={0}>Whole run</option>
                      {d.lines.map((l) => (
                        <option key={l.staffId} value={l.staffId}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="dpv-btnrow">
                  <button
                    className="btn primary"
                    disabled={busy || !(d.detail.status === "Approved" || d.detail.status === "Partially Paid")}
                    onClick={() => void recordPayment(d.detail.id)}
                    type="button"
                  >
                    <Banknote size={14} />
                    Record payment
                  </button>
                </div>
              </div>

              {/* -------- payments list -------- */}
              {d.payments.length ? (
                <div className={`${styles.tableScroll} dpv-table-wrap`} style={{ marginTop: 14 }} tabIndex={0} role="region" aria-label="Payment history">
                  <table className="dpv-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Account · Method</th>
                        <th>Amount</th>
                        <th>Reference</th>
                        <th>By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.payments.map((p) => (
                        <tr key={p.id}>
                          <td>{p.paymentDate}</td>
                          <td>
                            <small>{p.accountName || "-"}</small>
                            <small>{p.method}</small>
                          </td>
                          <td><b>{money(p.amount)}</b></td>
                          <td>{p.reference || "-"}</td>
                          <td>{p.createdBy}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="dpv-footnote">No payment recorded yet - run is unpaid.</p>
              )}

              {/* -------- adjustment -------- */}
              {showAdjust ? (
                <div className="advanced-search no-print" style={{ marginTop: 14 }} ref={adjustmentPanel}>
                  <div className="advanced-search-head">
                    <h3>Linked adjustment (correction)</h3>
                    <small>Describe the correction to create a linked draft.</small>
                  </div>
                  <input
                    onChange={(e) => setAdjustNote(e.target.value)}
                    placeholder="Correction reason (wrong amount, missing employee, ...)"
                    type="text"
                    value={adjustNote}
                  />
                  <div className="dpv-btnrow">
                    <button className="btn primary" disabled={busy || !adjustNote.trim()} onClick={() => void createAdjustment(d.detail.id)} type="button">
                      Create adjustment draft
                    </button>
                    <button className="btn secondary" onClick={() => setShowAdjust(false)} type="button">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <p className="dpv-footnote">Opening the payroll detail…</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
