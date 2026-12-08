"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft,
  BadgeCheck,
  Banknote,
  CircleDollarSign,
  Eye,
  Landmark,
  ListChecks,
  Lock,
  Send,
  ShieldCheck,
  Undo2,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Manage Advance Fee (PRD: accounting > manage advance fee).
 *
 *   "Family/student*, amount*, date*, payment method*, account*,
 *    reference aur purpose enter > actual receipt verify > post
 *    advance receipt. Unapplied credit show > eligible invoice select
 *    > allocation preview > Apply. Same advance twice use na ho.
 *    Refund unused advance approval aur bank/cash outflow ke saath ho;
 *    application of advance nayi cash receipt nahi."
 *
 * The screen keeps the rules visible:
 *
 *   - a receipt entered here is only holded - verifying the actual
 *     receipt is what posts it and opens the credit,
 *   - the unapplied credit is shown at every step, applying it walks
 *     the selected invoices and never makes a second cash receipt,
 *   - a refund waits for approval and banks or pays out from what is
 *     still unapplied, once.
 */

const STATUS_CHIP: Record<string, string> = {
  "Pending Verification": "afc-chip-grey",
  Active: "afc-chip-green",
  Refunded: "afc-chip-blue",
};

type Family = {
  familyCode: string;
  campus: string;
  students: { admissionNo: string; studentName: string; className: string; sectionName: string }[];
};

type Advance = {
  id: number;
  advanceNo: string;
  familyCode: string;
  admissionNo: string | null;
  studentName: string;
  campus: string;
  sessionName: string;
  amount: number;
  unapplied: number;
  refunded: number;
  method: string;
  bankAccount: string;
  reference: string;
  purpose: string;
  notes: string;
  status: string;
  receivedBy: string;
  receivedAt: string;
  postedAt: string;
  postedBy: string;
  refundStatus: string;
  refundAmount: number;
  refundMethod: string;
  refundChannel: string;
  refundReason: string;
  refundRequestedBy: string;
  refundRequestedAt: string;
  refundDecidedBy: string;
  refundDecidedAt: string;
};

type Application = {
  id: number;
  advanceId: number;
  invoiceId: number;
  invoiceNo: string;
  admissionNo: string | null;
  amount: number;
  appliedAt: string;
  appliedBy: string;
  advanceNo: string;
  familyCode: string;
};

type LedgerRow = {
  id: number;
  txnType: string;
  txnRef: string;
  accountCode: string;
  debit: number;
  credit: number;
  invoiceId: number;
  description: string;
  createdAt: string;
  createdBy: string;
};

type EligibleInvoice = {
  id: number;
  invoiceNo: string;
  studentName: string;
  className: string;
  dueDate: string;
  outstanding: number;
  status: string;
};

type Allocation = {
  lines: { invoiceId: number; invoiceNo: string; outstanding: number; allocated: number }[];
  total: number;
  leftover: number;
};

function money(value: number) {
  return value.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

function todayIso() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const RECEIPT_METHODS = ["Cash", "Bank Transfer", "Cheque", "Card", "Online"];
const REFUND_METHODS = ["Cash", "Bank Transfer", "Cheque"];

export default function ManageAdvanceFeeView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"receipt" | "apply" | "refund" | "ledger">("receipt");
  const [families, setFamilies] = useState<Family[]>([]);
  const [advances, setAdvances] = useState<Advance[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (text: string, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4200);
  };

  const refresh = async () => {
    try {
      const data = (await api("/api/manage-advance-fee")) as {
        families: Family[];
        advances: Advance[];
        applications: Application[];
        ledger: LedgerRow[];
      };
      setFamilies(data.families);
      setAdvances(data.advances);
      setApplications(data.applications);
      setLedger(data.ledger);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The advance data could not be loaded.");
    }
  };

  useEffect(() => {
    let active = true;
    api("/api/manage-advance-fee")
      .then((data) => {
        if (!active) return;
        const loaded = data as {
          families: Family[];
          advances: Advance[];
          applications: Application[];
          ledger: LedgerRow[];
        };
        setFamilies(loaded.families);
        setAdvances(loaded.advances);
        setApplications(loaded.applications);
        setLedger(loaded.ledger);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "The advance data could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  /* ---------------- the receipt form ---------------- */
  const [receiptFamily, setReceiptFamily] = useState("");
  const [receiptStudent, setReceiptStudent] = useState("");
  const [receiptAmount, setReceiptAmount] = useState("");
  const [receiptDate, setReceiptDate] = useState(todayIso());
  const [receiptMethod, setReceiptMethod] = useState("Cash");
  const [receiptAccount, setReceiptAccount] = useState("");
  const [receiptReference, setReceiptReference] = useState("");
  const [receiptPurpose, setReceiptPurpose] = useState("");
  const [receiptNotes, setReceiptNotes] = useState("");

  const receiptFamilyData = families.find((family) => family.familyCode === receiptFamily) ?? null;

  const resetReceipt = () => {
    setReceiptFamily("");
    setReceiptStudent("");
    setReceiptAmount("");
    setReceiptDate(todayIso());
    setReceiptMethod("Cash");
    setReceiptAccount("");
    setReceiptReference("");
    setReceiptPurpose("");
    setReceiptNotes("");
  };

  const submitReceipt = async () => {
    if (!receiptFamily) return notify("Choose the family first.", "error");
    if (!receiptStudent) return notify("Choose the student the money is taken for.", "error");
    try {
      const result = (await api("/api/manage-advance-fee", {
        method: "POST",
        body: JSON.stringify({
          kind: "receipt",
          familyCode: receiptFamily,
          admissionNo: receiptStudent || null,
          amount: Number(receiptAmount),
          receivedAt: receiptDate,
          method: receiptMethod,
          bankAccount: receiptAccount,
          reference: receiptReference,
          purpose: receiptPurpose,
          notes: receiptNotes,
        }),
      })) as { message: string };
      notify(result.message);
      resetReceipt();
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The receipt could not be saved.", "error");
    }
  };

  /* ---------------- the apply tab ---------------- */
  const [applyAdvanceId, setApplyAdvanceId] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [invoices, setInvoices] = useState<EligibleInvoice[]>([]);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceError, setInvoiceError] = useState("");
  const invoiceRequest = useRef<AbortController | null>(null);
  const [allocation, setAllocation] = useState<Allocation | null>(null);
  const [applyNote, setApplyNote] = useState("");

  const applyAdvance = advances.find((advance) => advance.id === applyAdvanceId) ?? null;
  const applyCandidates = advances.filter((advance) => advance.status === "Active" && advance.unapplied > 0.005);

  const loadInvoices = async (advanceId: number) => {
    invoiceRequest.current?.abort();
    setInvoices([]);
    setSelected([]);
    setAllocation(null);
    setApplyNote("");
    setInvoiceError("");
    setInvoiceLoading(Boolean(advanceId));
    if (!advanceId) return;
    const controller = new AbortController();
    invoiceRequest.current = controller;
    try {
      const data = (await api("/api/manage-advance-fee", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({ kind: "eligible-invoices", advanceId }),
      })) as { invoices: EligibleInvoice[] };
      if (!controller.signal.aborted) setInvoices(data.invoices);
    } catch (err) {
      if (!controller.signal.aborted) {
        setInvoiceError(err instanceof Error ? err.message : "The invoices could not be loaded.");
      }
    } finally {
      if (!controller.signal.aborted) setInvoiceLoading(false);
    }
  };

  const previewAllocation = async () => {
    if (!selected.length) return notify("Select the invoices to settle first.", "error");
    try {
      const data = (await api("/api/manage-advance-fee", {
        method: "POST",
        body: JSON.stringify({ kind: "apply-preview", advanceId: applyAdvanceId, invoiceIds: selected }),
      })) as { allocation: Allocation; note: string };
      setAllocation(data.allocation);
      setApplyNote(data.note);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The allocation could not be previewed.", "error");
    }
  };

  const applyNow = async () => {
    if (!selected.length) return notify("Select the invoices to settle first.", "error");
    setBusy(true);
    try {
      const result = (await api("/api/manage-advance-fee", {
        method: "POST",
        body: JSON.stringify({ kind: "apply", advanceId: applyAdvanceId, invoiceIds: selected }),
      })) as { message: string };
      notify(result.message);
      setApplyAdvanceId(0);
      setAllocation(null);
      setInvoices([]);
      setSelected([]);
      setApplyNote("");
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The credit could not be applied.", "error");
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- the refund tab ---------------- */
  const [refundAdvanceId, setRefundAdvanceId] = useState(0);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundMethod, setRefundMethod] = useState("Bank Transfer");
  const [refundChannel, setRefundChannel] = useState("");
  const [refundReason, setRefundReason] = useState("");

  const refundAdvance = advances.find((advance) => advance.id === refundAdvanceId) ?? null;

  const openRefundForm = (advance: Advance) => {
    setRefundAdvanceId(advance.id);
    setRefundAmount(String(advance.unapplied));
    setRefundMethod(advance.method === "Cash" ? "Bank Transfer" : advance.method === "Cheque" ? "Cheque" : "Bank Transfer");
    setRefundChannel("");
    setRefundReason("");
    setTab("refund");
  };

  const requestRefund = async () => {
    if (!refundAdvance) return notify("Choose the advance to refund from.", "error");
    try {
      const result = (await api("/api/manage-advance-fee", {
        method: "POST",
        body: JSON.stringify({
          kind: "refund-request",
          advanceId: refundAdvance.id,
          amount: refundAmount === "" ? null : Number(refundAmount),
          refundMethod,
          refundChannel,
          reason: refundReason,
        }),
      })) as { message: string };
      notify(result.message);
      setRefundAdvanceId(0);
      setRefundAmount("");
      setRefundReason("");
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The refund request could not be saved.", "error");
    }
  };

  /* ---------------- decisions ---------------- */
  const verifyReceipt = async (advance: Advance) => {
    if (!window.confirm(`Verify the actual receipt of ${advance.advanceNo} for ${money(advance.amount)}? Posting it opens the credit.`)) return;
    try {
      const result = (await api("/api/manage-advance-fee", {
        method: "PUT",
        body: JSON.stringify({ kind: "verify", id: advance.id }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The receipt could not be verified.", "error");
    }
  };

  const discardReceipt = async (advance: Advance) => {
    if (!window.confirm(`Discard receipt ${advance.advanceNo}? It was never posted.`)) return;
    try {
      const result = (await api(`/api/manage-advance-fee?id=${advance.id}`, { method: "DELETE" })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The receipt could not be discarded.", "error");
    }
  };

  const decideRefund = async (advance: Advance, approve: boolean) => {
    if (approve && !window.confirm(`Approve the refund of ${money(advance.refundAmount)} from ${advance.advanceNo}? ${advance.refundMethod === "Cash" ? "Cash" : "Bank"} leaves the books.`)) return;
    try {
      const result = (await api("/api/manage-advance-fee", {
        method: "PUT",
        body: JSON.stringify({ kind: approve ? "refund-approve" : "refund-reject", id: advance.id }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The decision could not be saved.", "error");
    }
  };

  const unappliedTotal = advances.reduce((sum, advance) => sum + (advance.status === "Active" ? advance.unapplied : 0), 0);
  const pendingCount = advances.filter((advance) => advance.status === "Pending Verification").length;
  const appliedThisMonth = applications
    .filter((application) => (application.appliedAt || "").startsWith(todayIso().slice(0, 7)))
    .reduce((sum, application) => sum + application.amount, 0);
  const refundAwaiting = advances.filter((advance) => advance.refundStatus === "Requested").length;
  const applicationsByAdvance = new Map<number, Application[]>();
  for (const application of applications) {
    const list = applicationsByAdvance.get(application.advanceId) ?? [];
    list.push(application);
    applicationsByAdvance.set(application.advanceId, list);
  }

  return (
    <section className="afc-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
      </section>

      <section className="metric-grid" aria-label="Advance fee summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon">
              {index === 0 ? (
                <CircleDollarSign size={18} />
              ) : index === 1 ? (
                <Eye size={18} />
              ) : index === 2 ? (
                <ArrowRightLeft size={18} />
              ) : (
                <Undo2 size={18} />
              )}
            </div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? money(unappliedTotal) : index === 1 ? pendingCount : index === 2 ? money(appliedThisMonth) : refundAwaiting}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Advance fee sections">
        <button className={tab === "receipt" ? "active" : ""} onClick={() => setTab("receipt")} type="button">
          <Banknote size={14} /> New Receipt
        </button>
        <button className={tab === "apply" ? "active" : ""} onClick={() => setTab("apply")} type="button">
          <ArrowRightLeft size={14} /> Apply Credit
        </button>
        <button className={tab === "refund" ? "active" : ""} onClick={() => setTab("refund")} type="button">
          <Undo2 size={14} /> Refunds {refundAwaiting ? `(${refundAwaiting})` : ""}
        </button>
        <button className={tab === "ledger" ? "active" : ""} onClick={() => setTab("ledger")} type="button">
          <ListChecks size={14} /> Ledger &amp; History
        </button>
      </div>

      {tab === "receipt" ? (
        <>
          <div className="advanced-search afc-form">
            <div className="advanced-search-head">
              <h2>{pendingCount ? "Hold a new receipt" : "Enter an advance receipt"}</h2>
              <small>The money is held, not spent: verification posts it.</small>
            </div>
            <div className="afc-grid">
              <label>
                <span>Family <b>*</b></span>
                <select
                  onChange={(event) => {
                    const chosen = families.find((family) => family.familyCode === event.target.value);
                    setReceiptFamily(event.target.value);
                    // the account anchors on a child; default to the first
                    setReceiptStudent(chosen?.students[0]?.admissionNo ?? "");
                  }}
                  value={receiptFamily}
                >
                  <option value="">Select a family</option>
                  {families.map((family) => (
                    <option key={family.familyCode} value={family.familyCode}>
                      {`${family.familyCode} - ${family.students.length} active child(ren)`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Student <b>*</b></span>
                <select disabled={!receiptFamilyData} onChange={(event) => setReceiptStudent(event.target.value)} value={receiptStudent}>
                  {(receiptFamilyData?.students ?? []).map((student) => (
                    <option key={student.admissionNo} value={student.admissionNo}>
                      {`${student.studentName} - ${student.className} ${student.sectionName}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Amount <b>*</b></span>
                <input onChange={(event) => setReceiptAmount(event.target.value)} placeholder="e.g. 25000" step="0.01" type="number" value={receiptAmount} />
              </label>
              <label>
                <span>Date <b>*</b></span>
                <input max={todayIso()} onChange={(event) => setReceiptDate(event.target.value)} type="date" value={receiptDate} />
              </label>
              <label>
                <span>Payment method <b>*</b></span>
                <select onChange={(event) => setReceiptMethod(event.target.value)} value={receiptMethod}>
                  {RECEIPT_METHODS.map((method) => (
                    <option key={method} value={method}>{method}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Account {receiptMethod === "Cash" ? "" : <b>*</b>}</span>
                <input
                  disabled={receiptMethod === "Cash"}
                  onChange={(event) => setReceiptAccount(event.target.value)}
                  placeholder={receiptMethod === "Cash" ? "Cash box - no account needed" : "e.g. Meezan 0201-***  - the money went in here"}
                  value={receiptAccount}
                />
              </label>
              <label>
                <span>Reference</span>
                <input onChange={(event) => setReceiptReference(event.target.value)} placeholder="e.g. slip 45, tracker id" value={receiptReference} />
              </label>
              <label className="afc-wide">
                <span>Purpose</span>
                <input onChange={(event) => setReceiptPurpose(event.target.value)} placeholder="e.g. held against next term" value={receiptPurpose} />
              </label>
              <label className="afc-wide">
                <span>Notes</span>
                <input onChange={(event) => setReceiptNotes(event.target.value)} value={receiptNotes} />
              </label>
            </div>
            <div className="student-form-actions afc-actions">
              <button className="btn primary" onClick={submitReceipt} type="button">
                <Banknote size={14} />Save as Holded Receipt
              </button>
            </div>
          </div>

          <article className="records-table-card">
            <div className="advanced-search-head">
              <h2>Receipts &amp; unapplied credit</h2>
            </div>
            <div className="afc-table-wrap">
              <table className="afc-table">
                <thead>
                  <tr>
                    <th>Advance</th>
                    <th>Family / student</th>
                    <th>Amount</th>
                    <th>Unapplied / refunded</th>
                    <th>Method &amp; account</th>
                    <th>State</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {advances.length ? (
                    advances.map((advance) => (
                      <tr key={advance.advanceNo}>
                        <td>
                          <b>{advance.advanceNo}</b>
                          <small>{`received ${advance.receivedAt || "-"}`}</small>
                        </td>
                        <td>
                          <b>{advance.studentName || advance.familyCode}</b>
                          <small>{advance.studentName ? advance.familyCode : ""}</small>
                        </td>
                        <td>{money(advance.amount)}</td>
                        <td>
                          {advance.status === "Pending Verification" ? (
                            <small>not posted yet</small>
                          ) : (
                            <span>
                              {money(advance.unapplied)}
                              {advance.refunded > 0 ? <small>{` Â· ${money(advance.refunded)} refunded`}</small> : null}
                            </span>
                          )}
                        </td>
                        <td>
                          {advance.method}
                          {advance.bankAccount ? <small>{` Â· ${advance.bankAccount}`}</small> : null}
                        </td>
                        <td>
                          <span className={`afc-chip ${STATUS_CHIP[advance.status] ?? "afc-chip-grey"}`}>{advance.status}</span>
                          {advance.refundStatus === "Requested" ? <small className="afc-warn">refund waiting</small> : null}
                        </td>
                        <td>
                          <div className="afc-actions">
                            {advance.status === "Pending Verification" ? (
                              <>
                                <button className="btn primary" onClick={() => verifyReceipt(advance)} type="button"><ShieldCheck size={13} />Verify &amp; post</button>
                                <button className="btn secondary" onClick={() => discardReceipt(advance)} type="button"><X size={13} />Discard</button>
                              </>
                            ) : null}
                            {advance.status === "Active" && advance.unapplied > 0.005 ? (
                              <>
                                <button
                                  className="btn secondary"
                                  onClick={() => {
                                    setApplyAdvanceId(advance.id);
                                    loadInvoices(advance.id);
                                    setTab("apply");
                                  }}
                                  type="button"
                                >
                                  <ArrowRightLeft size={13} />Apply credit
                                </button>
                                {advance.refundStatus === "Requested" ? (
                                  <button className="btn secondary" onClick={() => setRefundAdvanceId(advance.id)} type="button"><Eye size={13} />View refund request</button>
                                ) : advance.refundStatus === "Approved" ? (
                                  <small className="afc-ok">refund approved</small>
                                ) : (
                                  <button className="btn secondary" onClick={() => openRefundForm(advance)} type="button"><Undo2 size={13} />Refund</button>
                                )}
                              </>
                            ) : null}
                          </div>
                          <div className="afc-applied-mini">
                            {(applicationsByAdvance.get(advance.id) ?? []).map((application) => (
                              <small key={application.id}>{`${application.invoiceNo} - ${money(application.amount)}`}</small>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={7}>No advance receipts yet. Enter one above - the money waits as unapplied credit until it is verified and then applied.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </article>
        </>
      ) : null}

      {tab === "apply" ? (
        <div className="afc-apply">
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Apply an advance to invoices</h2>
              <small>Selecting settles the credit - it makes no new cash receipt.</small>
            </div>
            <div className="afc-grid">
              <label className="afc-wide">
                <span>Advance with unapplied credit <b>*</b></span>
                <select disabled={busy} onChange={(event) => { const id = Number(event.target.value); setApplyAdvanceId(id); loadInvoices(id); }} value={applyAdvanceId}>
                  <option value="0">Select an advance</option>
                  {applyCandidates.map((advance) => (
                    <option key={advance.id} value={advance.id}>
                      {`${advance.advanceNo} - ${advance.studentName || advance.familyCode} - unapplied ${money(advance.unapplied)}`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {applyAdvance ? (
              <div className="afc-advance-banner">
                <span><Users size={13} />{applyAdvance.familyCode}</span>
                <span><BadgeCheck size={13} />{applyAdvance.method}</span>
                <span className="afc-banner-amount">{`unapplied ${money(applyAdvance.unapplied)}`}</span>
              </div>
            ) : null}
            {applyAdvance && invoiceLoading ? <p className="afc-hint" role="status">Loading unpaid invoices…</p> : null}
            {applyAdvance && invoiceError ? (
              <div className="form-message error" role="alert">
                {invoiceError} <button className="btn secondary" onClick={() => void loadInvoices(applyAdvance.id)} type="button">Retry</button>
              </div>
            ) : null}
            {applyAdvance && !invoiceLoading && !invoiceError && !invoices.length ? (
              <p className="afc-hint" role="status">
                This student has no issued invoice with an outstanding balance. The advance will be available when an unpaid invoice is issued.
              </p>
            ) : null}
            {invoices.length ? (
              <div className="afc-table-wrap">
                <table className="afc-table">
                  <thead>
                    <tr>
                      <th>Settle</th>
                      <th>Invoice</th>
                      <th>Student</th>
                      <th>Due</th>
                      <th>Status</th>
                      <th>Outstanding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((invoice) => (
                      <tr key={invoice.id}>
                        <td>
                          <input
                            checked={selected.includes(invoice.id)}
                            onChange={(event) =>
                              setSelected((current) =>
                                event.target.checked ? [...current, invoice.id] : current.filter((id) => id !== invoice.id),
                              )
                            }
                            type="checkbox"
                          />
                        </td>
                        <td><b>{invoice.invoiceNo}</b></td>
                        <td>
                          {invoice.studentName}
                          <small>{` Â· ${invoice.className}`}</small>
                        </td>
                        <td>{invoice.dueDate}</td>
                        <td>{invoice.status}</td>
                        <td><b>{money(invoice.outstanding)}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {applyAdvance && invoices.length ? (
              <div className="student-form-actions afc-actions">
                <button className="btn secondary" disabled={!selected.length || busy} onClick={previewAllocation} type="button">
                  <Eye size={14} />Preview allocation
                </button>
              </div>
            ) : null}
            {allocation ? (
              <div className="afc-allocation">
                <h3>Allocation preview</h3>
                <div className="afc-table-wrap">
                  <table className="afc-table">
                    <thead>
                      <tr>
                        <th>Invoice</th>
                        <th>Outstanding</th>
                        <th>Applied now</th>
                        <th>Left after</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allocation.lines.map((line) => (
                        <tr key={line.invoiceId}>
                          <td><b>{line.invoiceNo}</b></td>
                          <td>{money(line.outstanding)}</td>
                          <td className="afc-applied">{money(line.allocated)}</td>
                          <td>{money(line.outstanding - line.allocated)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td><b>Total</b></td>
                        <td></td>
                        <td className="afc-applied"><b>{money(allocation.total)}</b></td>
                        <td><b>{`unapplied left ${money(allocation.leftover)}`}</b></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                {applyNote ? <p className="afc-hint">{applyNote}</p> : null}
                <div className="student-form-actions afc-actions">
                  <button className="btn primary" disabled={busy} onClick={applyNow} type="button">
                    <Send size={14} />{busy ? "Applying..." : "Apply"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {tab === "refund" ? (
        <div className="afc-refund">
          {refundAdvance ? (
            <div className="advanced-search afc-refund-form">
              <div className="advanced-search-head">
                <h2>{`Request the refund of unused credit from ${refundAdvance.advanceNo}`}</h2>
                <button className="btn secondary" onClick={() => setRefundAdvanceId(0)} type="button"><X size={14} />Cancel</button>
              </div>
              <div className="afc-advance-banner">
                <span><Users size={13} />{refundAdvance.familyCode}</span>
                <span><BadgeCheck size={13} />{refundAdvance.studentName || "family credit"}</span>
                <span className="afc-banner-amount">{`unapplied ${money(refundAdvance.unapplied)}`}</span>
              </div>
              <div className="afc-grid">
                <label>
                  <span>Refund amount <b>*</b></span>
                  <input onChange={(event) => setRefundAmount(event.target.value)} step="0.01" type="number" value={refundAmount} />
                  <small>{`unapplied credit caps this at ${money(refundAdvance.unapplied)}`}</small>
                </label>
                <label>
                  <span>Pays out by <b>*</b></span>
                  <select onChange={(event) => { setRefundMethod(event.target.value); setRefundChannel(""); }} value={refundMethod}>
                    {REFUND_METHODS.map((method) => (
                      <option key={method} value={method}>{method}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{refundMethod === "Cash" ? "Cash counter" : "Account / cheque"}</span>
                  <input
                    disabled={refundMethod === "Cash"}
                    onChange={(event) => setRefundChannel(event.target.value)}
                    placeholder={refundMethod === "Cash" ? "paid from the cash box" : "e.g. Meezan 0201-*** or cheque 1234"}
                    value={refundChannel}
                  />
                </label>
                <label className="afc-wide">
                  <span>Reason <b>*</b></span>
                  <input onChange={(event) => setRefundReason(event.target.value)} placeholder="e.g. family is leaving the school" value={refundReason} />
                </label>
              </div>
              <div className="student-form-actions afc-actions">
                <button className="btn primary" onClick={requestRefund} type="button">
                  <Send size={14} />Request refund approval
                </button>
                <small><Lock size={12} />The outflow only posts when someone approves.</small>
              </div>
            </div>
          ) : null}

          <article className="records-table-card">
            <div className="advanced-search-head">
              <h2>Refund requests &amp; decisions</h2>
            </div>
            <div className="afc-table-wrap">
              <table className="afc-table">
                <thead>
                  <tr>
                    <th>Advance</th>
                    <th>Family / student</th>
                    <th>Requested</th>
                    <th>Amount &amp; channel</th>
                    <th>Reason</th>
                    <th>State</th>
                    <th>Decision</th>
                  </tr>
                </thead>
                <tbody>
                  {advances.filter((advance) => advance.refundStatus).length ? (
                    advances
                      .filter((advance) => advance.refundStatus)
                      .map((advance) => (
                        <tr key={advance.advanceNo}>
                          <td><b>{advance.advanceNo}</b></td>
                          <td>
                            <b>{advance.studentName || advance.familyCode}</b>
                            <small>{advance.studentName ? advance.familyCode : ""}</small>
                          </td>
                          <td>
                            {advance.refundRequestedAt || "-"}
                            <small>{` Â· ${advance.refundRequestedBy}`}</small>
                          </td>
                          <td>
                            <b>{money(advance.refundAmount)}</b>
                            <small>{` ${advance.refundMethod}${advance.refundChannel ? ` Â· ${advance.refundChannel}` : ""}`}</small>
                          </td>
                          <td>{advance.refundReason}</td>
                          <td>
                            <span className={`afc-chip ${advance.refundStatus === "Requested" ? "afc-chip-amber" : advance.refundStatus === "Approved" ? "afc-chip-green" : "afc-chip-red"}`}>
                              {advance.refundStatus}
                            </span>
                          </td>
                          <td>
                            {advance.refundStatus === "Requested" ? (
                              <div className="afc-actions">
                                <button className="btn primary" onClick={() => decideRefund(advance, true)} type="button"><ShieldCheck size={13} />Approve</button>
                                <button className="btn secondary" onClick={() => decideRefund(advance, false)} type="button">Reject</button>
                              </div>
                            ) : (
                              <small>{advance.refundDecidedAt ? `${advance.refundDecidedAt} Â· ${advance.refundDecidedBy}` : "-"}</small>
                            )}
                          </td>
                        </tr>
                      ))
                  ) : (
                    <tr>
                      <td colSpan={7}>No refund requests. A refund of unused credit is requested here and pays out only after approval.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </article>
        </div>
      ) : null}

      {tab === "ledger" ? (
        <div className="afc-ledger">
          <article className="records-table-card">
            <div className="advanced-search-head">
              <h2>Advance applications</h2>
              <small>Where the credit went - and no second receipt was made for any of it.</small>
            </div>
            <div className="afc-table-wrap">
              <table className="afc-table">
                <thead>
                  <tr>
                    <th>Advance</th>
                    <th>Invoice</th>
                    <th>Student</th>
                    <th>Amount</th>
                    <th>Applied at</th>
                    <th>By</th>
                  </tr>
                </thead>
                <tbody>
                  {applications.length ? (
                    applications.map((application) => (
                      <tr key={application.id}>
                        <td><b>{application.advanceNo}</b></td>
                        <td>{application.invoiceNo}</td>
                        <td>{application.admissionNo}</td>
                        <td><b>{money(application.amount)}</b></td>
                        <td>{application.appliedAt}</td>
                        <td>{application.appliedBy}</td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan={6}>No applications yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </article>
          <article className="records-table-card">
            <div className="advanced-search-head">
              <h2>Advance ledger trail</h2>
              <small>Every move of the credit, balanced.</small>
            </div>
            <div className="afc-table-wrap">
              <table className="afc-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Type</th>
                    <th>Reference</th>
                    <th>Account</th>
                    <th>Debit</th>
                    <th>Credit</th>
                    <th>Description</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.length ? (
                    ledger.map((row) => (
                      <tr key={row.id}>
                        <td>{row.createdAt}</td>
                        <td>{row.txnType}</td>
                        <td>{row.txnRef}</td>
                        <td>{row.accountCode}</td>
                        <td className={row.debit ? "afc-applied" : ""}>{row.debit ? money(row.debit) : "-"}</td>
                        <td>{row.credit ? money(row.credit) : "-"}</td>
                        <td>{row.description}</td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan={7}>No advance ledger entries yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </article>
        </div>
      ) : null}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}

      <p className="afc-footnote">
        <Landmark size={13} />
        The unapplied credit belongs to the family until it is applied or refunded. Applying moves the credit against
        invoices without a second receipt; a refund leaves the books only through approval, as a bank or cash outflow.
      </p>
    </section>
  );
}
