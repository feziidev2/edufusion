"use client";

import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import {
  ArrowRight,
  BadgeCheck,
  Banknote,
  ChevronDown,
  ClipboardList,
  Clock3,
  DoorOpen,
  HandCoins,
  ListFilter,
  Plus,
  RefreshCw,
  Save,
  Wallet,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./loan-management-view.module.css";

/**
 * Salary & Loan Management > Loan Management (PRD).
 *
 *   "Employee, request amount, purpose, issue date, repayment start,
 *    installment amount/count, terms aur attachment > request >
 *    approval > actual disbursement record > employee loan balance
 *    create. Payroll monthly installment allocate kare, remaining
 *    principal reduce ho. Skip/extra repayment/prepayment separately
 *    approved. Employee exit par settlement preview; outstanding
 *    balance disappear na ho."
 */

type Loan = {
  id: number;
  staffId: number;
  employeeId: string;
  employeeName: string;
  department: string;
  campus: string;
  amount: number;
  purpose: string;
  issueDate: string;
  repaymentStart: string;
  installmentAmount: number;
  installmentCount: number;
  terms: string;
  attachmentName: string;
  status: string;
  approvedBy: string;
  approvedAt: string;
  rejectionReason: string;
  disbursedBy: string;
  disbursedAt: string;
  disbursementReference: string;
  principal: number;
  disbursedAmount: number;
  repaidAmount: number;
  remainingAmount: number;
  repaymentCount: number;
  createdBy: string;
  createdAt: string;
};

type Repayment = {
  id: number;
  loanId: number;
  staffId: number;
  employeeName: string;
  loanAmount: number;
  amount: number;
  repaymentDate: string;
  repaymentType: string;
  status: string;
  approvedBy: string;
  approvedAt: string;
  note: string;
  createdBy: string;
  createdAt: string;
};

type Listing = {
  loans: Loan[];
  repayments: Repayment[];
  options: { staff: { id: number; employeeId: string; name: string; campus: string; status: string }[]; departments: { id: number; name: string; code: string }[]; campuses: string[] };
  settlements: { id: number; staffId: number; employeeName: string; employeeId: string; exitDate: string; outstanding: number; settlementAmount: number; note: string; createdAt: string }[];
  counters: { total: number; requested: number; approved: number; active: number; closed: number; rejected: number; outstandingTotal: number };
  userRole: string;
};

const EMPTY_REQ = {
  staffId: 0,
  amount: "",
  purpose: "",
  issueDate: new Date().toISOString().slice(0, 10),
  repaymentStart: new Date().toISOString().slice(0, 7),
  installmentAmount: "",
  installmentCount: "",
  terms: "",
  attachmentName: "",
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
  if (status === "Active" || status === "Disbursed") return "dpv-chip dpv-chip-blue";
  if (status === "Approved") return "dpv-chip dpv-chip-orange";
  if (status === "Closed" || status === "Settled") return "dpv-chip dpv-chip-green";
  if (status === "Rejected") return "dpv-chip dpv-chip-red";
  return "dpv-chip dpv-chip-gray";
}

function LoanDialog({ title, description, feedback, busy, onClose, children }: {
  title: string;
  description: string;
  feedback: string | null;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      aria-labelledby={titleId}
      className={styles.dialog}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onClose={onClose}
      ref={showDialog}
    >
      <div className={styles.dialogHeader}>
        <div>
          <h2 id={titleId}>{title}</h2>
          <p>{description}</p>
        </div>
        <button aria-label="Close dialog" className={styles.closeButton} disabled={busy} onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">
          <X size={19} />
        </button>
      </div>
      {feedback ? <div className="form-message error" role="alert">{feedback}</div> : null}
      {children}
    </dialog>
  );
}

export default function LoanManagementView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const notify = (message: string) => setToast(message);

  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(null), 14000);
    return () => clearTimeout(timeout);
  }, [toast]);

  const [listing, setListing] = useState<Listing | null>(null);
  const [form, setForm] = useState(EMPTY_REQ);
  const [busy, setBusy] = useState(false);
  const [filterStatus, setFilterStatus] = useState("");
  const [filterStaff, setFilterStaff] = useState(0);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (filterStatus) params.set("status", filterStatus);
      if (filterStaff) params.set("staffId", String(filterStaff));
      const data = (await api(`/api/salary-management/loan${params.toString() ? "?" + params.toString() : ""}`)) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The loan screen could not be loaded.");
    }
  }, [filterStatus, filterStaff]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const setField = (key: keyof typeof EMPTY_REQ, value: string | number) => setForm((p) => ({ ...p, [key]: value }));

  const submitRequest = async () => {
    if (!form.staffId || !form.amount || !form.purpose || !form.installmentAmount || !form.installmentCount) {
      setDialogError("Enter an employee, amount, purpose, installment amount, and installment count.");
      return;
    }
    setDialogError(null);
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/loan", {
        method: "POST",
        body: JSON.stringify({ kind: "request", staffId: form.staffId, amount: Number(form.amount), purpose: form.purpose, issueDate: form.issueDate, repaymentStart: form.repaymentStart, installmentAmount: Number(form.installmentAmount), installmentCount: Number(form.installmentCount), terms: form.terms, attachmentName: form.attachmentName }),
      })) as { message?: string };
      notify(data.message || "Loan requested.");
      setForm(EMPTY_REQ);
      setRequestOpen(false);
      await load();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "The loan request could not be submitted.");
    } finally {
      setBusy(false);
    }
  };

  const action = async (kind: string, loanId: number, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/loan", { method: "POST", body: JSON.stringify({ kind, loanId, ...extra }) })) as { message?: string };
      notify(data.message || "Updated.");
      await load();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "The action could not be completed.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  /* disburse dialog */
  const [disburseLoan, setDisburseLoan] = useState<Loan | null>(null);
  const [disburseForm, setDisburseForm] = useState({ disbursementDate: new Date().toISOString().slice(0, 10), reference: "", amount: "" });
  const doDisburse = async () => {
    if (!disburseLoan) return;
    setDialogError(null);
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/loan", {
        method: "POST",
        body: JSON.stringify({ kind: "disburse", loanId: disburseLoan.id, disbursementDate: disburseForm.disbursementDate, reference: disburseForm.reference, amount: disburseForm.amount ? Number(disburseForm.amount) : undefined }),
      })) as { message?: string };
      notify(data.message || "Disbursed.");
      setDisburseLoan(null);
      await load();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "The disbursement could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  /* repayment dialog */
  const [repayLoan, setRepayLoan] = useState<Loan | null>(null);
  const [repayForm, setRepayForm] = useState({ amount: "", repaymentDate: new Date().toISOString().slice(0, 10), repaymentType: "Installment", note: "" });
  const doRepayment = async () => {
    if (!repayLoan) return;
    setDialogError(null);
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/loan", {
        method: "POST",
        body: JSON.stringify({ kind: "repayment", loanId: repayLoan.id, amount: Number(repayForm.amount), repaymentDate: repayForm.repaymentDate, repaymentType: repayForm.repaymentType, note: repayForm.note }),
      })) as { message?: string };
      notify(data.message || "Repayment recorded.");
      setRepayLoan(null);
      await load();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "The repayment could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  const [settleStaff, setSettleStaff] = useState(0);
  const [settlePreview, setSettlePreview] = useState<{ outstanding: number; loans: { id: number; remaining: number; purpose: string }[] } | null>(null);
  const [settleForm, setSettleForm] = useState({ exitDate: new Date().toISOString().slice(0, 10), settlementAmount: "", note: "" });
  const [settleFeedback, setSettleFeedback] = useState<{ message: string; error: boolean } | null>(null);
  const [settleAmountInvalid, setSettleAmountInvalid] = useState(false);
  const settlementAmount = settleForm.settlementAmount ? Number(settleForm.settlementAmount) : undefined;
  const settlementAmountError = settleAmountInvalid
    ? "Enter a positive amount with up to two decimal places."
    : settlePreview && settlementAmount !== undefined && settlementAmount > settlePreview.outstanding
      ? "The settlement amount cannot exceed the outstanding balance."
      : "";
  const canRecordSettlement = Boolean(settlePreview && settlePreview.outstanding > 0 && !settlementAmountError);

  const clearSettlementPreview = () => {
    setSettlePreview(null);
    setSettleFeedback(null);
  };

  const previewSettle = async () => {
    if (busy || !settleStaff || !settleForm.exitDate) return;
    clearSettlementPreview();
    setBusy(true);
    try {
      const data = (await api(`/api/salary-management/loan?settlementPreview=1&staffId=${settleStaff}&exitDate=${settleForm.exitDate}`)) as { outstanding: number; loans: { id: number; remaining: number; purpose: string }[] };
      setSettlePreview({ outstanding: data.outstanding, loans: data.loans });
    } catch (err) {
      setSettleFeedback({ message: err instanceof Error ? err.message : "The settlement preview could not be loaded.", error: true });
    } finally {
      setBusy(false);
    }
  };
  const doSettle = async () => {
    if (busy || !settleStaff || !canRecordSettlement) return;
    setSettleFeedback(null);
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/loan", {
        method: "POST",
        body: JSON.stringify({ kind: "settle", staffId: settleStaff, exitDate: settleForm.exitDate, settlementAmount, note: settleForm.note }),
      })) as { message?: string };
      setSettlePreview(null);
      setSettleFeedback({ message: data.message || "Settlement recorded.", error: false });
      setSettleForm((p) => ({ ...p, settlementAmount: "", note: "" }));
      await load();
    } catch (err) {
      setSettleFeedback({ message: err instanceof Error ? err.message : "The settlement could not be recorded.", error: true });
    } finally {
      setBusy(false);
    }
  };

  const approveRepayment = async (repaymentId: number) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/loan", { method: "POST", body: JSON.stringify({ kind: "approve-repayment", repaymentId }) })) as { message?: string };
      notify(data.message || "Repayment approved.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The repayment could not be approved.");
    } finally {
      setBusy(false);
    }
  };

  const rows = listing?.loans ?? [];
  const repayments = listing?.repayments ?? [];
  const isFiltered = Boolean(filterStatus || filterStaff);
  const summary = [
    { label: "Total loans", value: listing?.counters.total, detail: isFiltered ? "Matching current filters" : "All recorded loans", Icon: HandCoins, tone: styles.mint },
    { label: "Active loans", value: listing?.counters.active, detail: "Disbursed or in repayment", Icon: BadgeCheck, tone: styles.blue },
    { label: "Pending requests", value: listing?.counters.requested, detail: "Awaiting approval", Icon: Clock3, tone: styles.amber },
  ];

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><Wallet size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={styles.intro}>Manage employee loan requests, disbursements, and payroll repayments.</p>
          <div className={styles.heroActions}>
            <button className={styles.createButton} disabled={!listing || busy} onClick={() => { setDialogError(null); setRequestOpen(true); }} type="button">
              <Plus size={17} aria-hidden="true" /> New loan request
            </button>
            <button className={styles.refreshButton} disabled={busy} onClick={() => void load()} type="button">
              <RefreshCw size={15} aria-hidden="true" /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.balance}>
          <span className={styles.balanceIcon}><Banknote size={22} aria-hidden="true" /></span>
          <span className={styles.balanceLabel}>Outstanding balance</span>
          <div className={styles.balanceValue}><small>PKR</small><strong>{listing ? money(listing.counters.outstandingTotal) : "—"}</strong></div>
          <span className={styles.balanceDetail}>{isFiltered ? "Across matching active loans" : "Across active loans"}</span>
        </div>
      </header>

      <section className={styles.summary} aria-label="Loan summary">
        {summary.map(({ label, value, detail, Icon, tone }) => (
          <article className={styles.metric} key={label}>
            <span className={`${styles.metricIcon} ${tone}`}><Icon size={21} aria-hidden="true" /></span>
            <div>
              <span className={styles.metricLabel}>{label}</span>
              <strong>{value ?? "—"}</strong>
              <small>{detail}</small>
            </div>
          </article>
        ))}
      </section>

      <details className={styles.workflow}>
        <summary>
          <span className={styles.workflowTitle}><ClipboardList size={18} aria-hidden="true" /> Loan workflow</span>
          <span className={styles.steps}>
            Request <ArrowRight size={13} aria-hidden="true" /> Approval <ArrowRight size={13} aria-hidden="true" /> Disbursement <ArrowRight size={13} aria-hidden="true" /> Repayment
          </span>
          <ChevronDown className={styles.chevron} size={16} aria-hidden="true" />
        </summary>
        <p>Disbursement creates the loan balance. Payroll preview pulls in installments for active loans. An approved skip sets that month’s installment to zero. Skips, extra payments, and prepayments require separate approval. Use the exit settlement preview to review outstanding balances before recording a settlement.</p>
      </details>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className={`form-message saved ${styles.notice}`} role="status">{toast}</div> : null}

      {requestOpen ? (
        <LoanDialog busy={busy} description="Choose an employee and enter the loan and repayment terms." feedback={dialogError} onClose={() => setRequestOpen(false)} title="New loan request">
          <form onSubmit={(event) => { event.preventDefault(); void submitRequest(); }}>
            <div className={styles.fields}>
              <label>
                <span>Employee *</span>
                <select onChange={(e) => setField("staffId", Number(e.target.value) || 0)} value={form.staffId}>
                  <option value={0}>Choose employee…</option>
                  {(listing?.options.staff ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.employeeId}) · {s.campus}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Request amount (PKR) *</span>
                <input onChange={(e) => setField("amount", e.target.value)} placeholder="0.00" step="any" type="number" value={form.amount} />
              </label>
              <label>
                <span>Purpose *</span>
                <input onChange={(e) => setField("purpose", e.target.value)} placeholder="e.g. medical, education, emergency" type="text" value={form.purpose} />
              </label>
              <label>
                <span>Issue date *</span>
                <input onChange={(e) => setField("issueDate", e.target.value)} type="date" value={form.issueDate} />
              </label>
              <label>
                <span>Repayment start (YYYY-MM) *</span>
                <input onChange={(e) => setField("repaymentStart", e.target.value)} placeholder="2026-12" type="text" value={form.repaymentStart} />
              </label>
              <label>
                <span>Installment amount *</span>
                <input onChange={(e) => setField("installmentAmount", e.target.value)} placeholder="0.00" step="any" type="number" value={form.installmentAmount} />
              </label>
              <label>
                <span>Installment count *</span>
                <input onChange={(e) => setField("installmentCount", e.target.value)} placeholder="12" type="number" value={form.installmentCount} />
              </label>
              <label>
                <span>Terms</span>
                <input onChange={(e) => setField("terms", e.target.value)} placeholder="e.g. 0% interest, monthly" type="text" value={form.terms} />
              </label>
              <label>
                <span>Attachment (name)</span>
                <input onChange={(e) => setField("attachmentName", e.target.value)} placeholder="e.g. loan-request-form.pdf" type="text" value={form.attachmentName} />
              </label>
            </div>
            <div className={styles.formActions}>
              <button className="btn primary" disabled={busy} type="submit">
                <Save size={14} />
                Submit request
              </button>
              <button className="btn secondary" onClick={() => setForm(EMPTY_REQ)} type="button">Clear</button>
            </div>
          </form>
        </LoanDialog>
      ) : null}

      <section aria-labelledby="loan-register" className={`${styles.panel} no-print`}>
        <div className={styles.registerHeader}>
          <div className={styles.sectionTitle}>
            <span className={styles.sectionIcon}><ListFilter size={19} aria-hidden="true" /></span>
            <div>
              <h2 id="loan-register">Loan register</h2>
              <p>{listing ? `${rows.length} ${rows.length === 1 ? "loan" : "loans"}${isFiltered ? " matching filters" : " on record"}` : "Employee loan records"}</p>
            </div>
          </div>
          <div className={styles.filters}>
            <label>
              <span>Status</span>
              <select onChange={(e) => setFilterStatus(e.target.value)} value={filterStatus}>
                <option value="">All statuses</option>
                {["Requested", "Approved", "Disbursed", "Active", "Closed", "Rejected", "Settled"].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Employee</span>
              <select onChange={(e) => setFilterStaff(Number(e.target.value) || 0)} value={filterStaff}>
                <option value={0}>All employees</option>
                {(listing?.options.staff ?? []).map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.employeeId})</option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <div className={styles.tableWrap} role="region" aria-label="Loan register table" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Loan / Employee</th>
                <th>Amount (PKR)</th>
                <th>Installment</th>
                <th>Repayment balance</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((loan) => (
                  <tr key={loan.id}>
                    <td>
                      <b>#{loan.id} · {loan.employeeName}</b>
                      <small>{loan.employeeId} · {loan.department}</small>
                      <small>{loan.purpose}</small>
                      <small>issue {loan.issueDate} · start {loan.repaymentStart}</small>
                      {loan.attachmentName ? <small>attachment: {loan.attachmentName}</small> : null}
                    </td>
                    <td><b>{money(loan.amount)}</b></td>
                    <td>
                      <small>PKR {money(loan.installmentAmount)} × {loan.installmentCount}</small>
                    </td>
                    <td>
                      <b className={styles.remaining}>{money(loan.remainingAmount)} remaining</b>
                      {loan.principal > 0 ? (
                        <progress aria-label={`Principal repaid for loan ${loan.id}`} className={styles.progress} max={loan.principal} value={loan.repaidAmount} />
                      ) : null}
                      <small>{money(loan.repaidAmount)} repaid / {money(loan.principal)}</small>
                    </td>
                    <td>
                      <span className={statusChip(loan.status)}>{loan.status}</span>
                      {loan.approvedBy ? <small>approved by {loan.approvedBy}</small> : null}
                      {loan.disbursedBy ? <small>disbursed by {loan.disbursedBy}</small> : null}
                    </td>
                    <td>
                      <div className="dpv-btnrow">
                        {loan.status === "Requested" ? (
                          <>
                            <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void action("approve", loan.id)} type="button">
                              <BadgeCheck size={12} /> Approve
                            </button>
                            <button className="btn secondary dpv-smallbtn" onClick={() => {
                              const r = prompt("Rejection reason:");
                              if (r) void action("reject", loan.id, { reason: r });
                            }} type="button">
                              Reject
                            </button>
                          </>
                        ) : null}
                        {loan.status === "Approved" ? (
                          <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => { setDialogError(null); setDisburseLoan(loan); setDisburseForm({ disbursementDate: new Date().toISOString().slice(0, 10), reference: "", amount: String(loan.amount) }); }} type="button">
                            <Banknote size={12} /> Disburse
                          </button>
                        ) : null}
                        {(loan.status === "Disbursed" || loan.status === "Active") ? (
                          <>
                            <button className="btn secondary dpv-smallbtn" disabled={busy} onClick={() => { setDialogError(null); setRepayLoan(loan); setRepayForm({ amount: String(loan.installmentAmount), repaymentDate: new Date().toISOString().slice(0, 10), repaymentType: "Installment", note: "" }); }} type="button">
                              <HandCoins size={12} /> Repay
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={styles.empty} colSpan={6}>{listing ? "No loans match the current filters." : error ? "Loan records are unavailable." : "Loading loan records…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="loan-repayments" className={`${styles.panel} no-print`}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><HandCoins size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="loan-repayments">Repayments</h2>
            <p>Review repayment history and approve pending entries.</p>
          </div>
        </div>
        <div className={styles.tableWrap} role="region" aria-label="Repayments table" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Loan / Employee</th>
                <th>Type</th>
                <th>Amount (PKR)</th>
                <th>Date</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {repayments.length ? (
                repayments.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>#{r.loanId} · {r.employeeName}</b>
                      <small>loan PKR {money(r.loanAmount)}</small>
                    </td>
                    <td><span className="dpv-chip dpv-chip-gray">{r.repaymentType}</span></td>
                    <td><b>{money(r.amount)}</b></td>
                    <td>{r.repaymentDate}</td>
                    <td>
                      <span className={r.status === "Posted" ? "dpv-chip dpv-chip-green" : r.status === "Approved" ? "dpv-chip dpv-chip-blue" : "dpv-chip dpv-chip-orange"}>{r.status}</span>
                    </td>
                    <td>
                      {r.status === "Pending" ? (
                        <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void approveRepayment(r.id)} type="button">
                          <BadgeCheck size={12} /> Approve & post
                        </button>
                      ) : (
                        <small className="svr-never">posted</small>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={styles.empty} colSpan={6}>{listing ? "No repayments recorded." : error ? "Repayment records are unavailable." : "Loading repayments…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="loan-settlement" className={`${styles.panel} no-print`}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><DoorOpen size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="loan-settlement">Employee exit settlement</h2>
            <p>Preview the employee’s outstanding loans before recording a settlement.</p>
          </div>
        </div>
        <div className={styles.fields}>
          <label>
            <span>Employee</span>
            <select disabled={busy} onChange={(e) => {
              setSettleStaff(Number(e.target.value) || 0);
              clearSettlementPreview();
            }} value={settleStaff}>
              <option value={0}>Choose employee…</option>
              {(listing?.options.staff ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.employeeId})</option>
              ))}
            </select>
          </label>
          <label>
            <span>Exit date</span>
            <input disabled={busy} onInput={(e) => {
              const exitDate = e.currentTarget.value;
              setSettleForm((p) => ({ ...p, exitDate }));
              clearSettlementPreview();
            }} type="date" value={settleForm.exitDate} />
          </label>
          <label>
            <span>Settlement amount (PKR, optional)</span>
            <input aria-invalid={Boolean(settlementAmountError)} disabled={busy} min="0.01" onChange={(e) => {
              const amount = e.target.value;
              setSettleAmountInvalid(!e.target.validity.valid);
              setSettleForm((p) => ({ ...p, settlementAmount: amount }));
              setSettleFeedback(null);
            }} placeholder="Leave blank to settle the full balance" step="0.01" type="number" value={settleForm.settlementAmount} />
          </label>
          <label>
            <span>Note</span>
            <input disabled={busy} onChange={(e) => {
              const note = e.target.value;
              setSettleForm((p) => ({ ...p, note }));
              setSettleFeedback(null);
            }} placeholder="Settlement note" type="text" value={settleForm.note} />
          </label>
        </div>
        {settlePreview ? (
          <div className={styles.settlementPreview} aria-live="polite">
            <p><b>Outstanding balance · PKR {money(settlePreview.outstanding)}</b></p>
            {canRecordSettlement ? (
              <p>Balance after settlement · PKR {money(settlePreview.outstanding - (settlementAmount ?? settlePreview.outstanding))}</p>
            ) : null}
            {settlePreview.outstanding <= 0 ? <p>This employee has no outstanding loan balance.</p> : null}
            <ul>
              {settlePreview.loans.map((l) => (
                <li key={l.id}>Loan #{l.id} · {l.purpose} · remaining PKR {money(l.remaining)}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className={styles.settlementHint}>Select the employee and exit date, then click Preview to enable recording.</p>
        )}
        {settlementAmountError ? <div className="form-message error" role="alert">{settlementAmountError}</div> : null}
        {settleFeedback ? (
          <div className={`form-message ${settleFeedback.error ? "error" : "saved"}`} role={settleFeedback.error ? "alert" : "status"}>{settleFeedback.message}</div>
        ) : null}
        <div className={styles.formActions}>
          <button className="btn secondary" disabled={busy || !settleStaff || !settleForm.exitDate} onClick={() => void previewSettle()} type="button">
            <ClipboardList size={14} /> Preview
          </button>
          <button className="btn primary" disabled={busy || !canRecordSettlement} onClick={() => void doSettle()} type="button">
            <Save size={14} /> Record settlement
          </button>
        </div>
      </section>

      {disburseLoan ? (
        <LoanDialog
          busy={busy}
          description={`Approved amount PKR ${money(disburseLoan.amount)}. Disbursement creates the loan balance.`}
          feedback={dialogError}
          onClose={() => setDisburseLoan(null)}
          title={`Disburse loan #${disburseLoan.id} · ${disburseLoan.employeeName}`}
        >
          <div className={styles.fields}>
            <label>
              <span>Disbursement date *</span>
              <input onChange={(e) => setDisburseForm((p) => ({ ...p, disbursementDate: e.target.value }))} type="date" value={disburseForm.disbursementDate} />
            </label>
            <label>
              <span>Amount</span>
              <input onChange={(e) => setDisburseForm((p) => ({ ...p, amount: e.target.value }))} type="number" value={disburseForm.amount} />
            </label>
            <label>
              <span>Reference</span>
              <input onChange={(e) => setDisburseForm((p) => ({ ...p, reference: e.target.value }))} placeholder="cheque / txn no." type="text" value={disburseForm.reference} />
            </label>
          </div>
          <div className={styles.formActions}>
            <button className="btn primary" disabled={busy} onClick={() => void doDisburse()} type="button">Disburse</button>
            <button className="btn secondary" disabled={busy} onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">Cancel</button>
          </div>
        </LoanDialog>
      ) : null}

      {repayLoan ? (
        <LoanDialog
          busy={busy}
          description={`Remaining balance PKR ${money(repayLoan.remainingAmount)}. Skips, extra payments, and prepayments require approval.`}
          feedback={dialogError}
          onClose={() => setRepayLoan(null)}
          title={`Repay loan #${repayLoan.id} · ${repayLoan.employeeName}`}
        >
          <div className={styles.fields}>
            <label>
              <span>Type</span>
              <select onChange={(e) => setRepayForm((p) => ({ ...p, repaymentType: e.target.value }))} value={repayForm.repaymentType}>
                {["Installment", "Skip", "Extra", "Prepayment"].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Amount (PKR)</span>
              <input onChange={(e) => setRepayForm((p) => ({ ...p, amount: e.target.value }))} type="number" value={repayForm.amount} />
            </label>
            <label>
              <span>Date</span>
              <input onChange={(e) => setRepayForm((p) => ({ ...p, repaymentDate: e.target.value }))} type="date" value={repayForm.repaymentDate} />
            </label>
            <label>
              <span>Note</span>
              <input onChange={(e) => setRepayForm((p) => ({ ...p, note: e.target.value }))} placeholder="reason" type="text" value={repayForm.note} />
            </label>
          </div>
          <div className={styles.formActions}>
            <button className="btn primary" disabled={busy} onClick={() => void doRepayment()} type="button">Record repayment</button>
            <button className="btn secondary" disabled={busy} onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">Cancel</button>
          </div>
        </LoanDialog>
      ) : null}
    </section>
  );
}
