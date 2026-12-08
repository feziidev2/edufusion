"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Landmark,
  Loader2,
  Lock,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  PAYMENT_METHODS,
  STATUS_NOTE,
  STATUS_TONE,
  allowedAmount,
  api,
  money,
  round2,
  type PaymentMethod,
} from "@/lib/fee-payments";
import { INVOICE_TONE } from "@/lib/fee-rules";

/**
 * Fee Payment (PRD modules 17-18, the parent facing half).
 *
 * The screen a parent uses to pay the school, and the same screen an
 * accountant uses to see what is waiting to be verified. The office
 * counter itself lives in Accounting > Direct Payment, and both sides
 * read and write the SAME invoices and the SAME payment ledger - a
 * payment made here is in the office ledger the moment it is verified.
 *
 * WHAT THE SCREEN IS CAREFUL ABOUT
 *
 *   - The browser screen is a receipt for the REQUEST, never for the
 *     payment. An online request stays PENDING until the provider
 *     confirms it, and a bank transfer stays PENDING VERIFICATION until
 *     an accountant has looked at it. The wording on screen says so.
 *
 *   - The amount is checked against what is OWED. A part payment has to
 *     clear the school's minimum, and it can never be more than the
 *     payable balance of the chosen bills.
 *
 *   - A failed attempt leaves the dues exactly as they were.
 *
 *   - A refund is a separate request with its own approval.
 */

type Child = {
  id: number;
  admissionNo: string;
  name: string;
  className: string;
  sectionName: string;
  rollNumber: string;
  campus: string;
  familyCode?: string;
};

type FeeHead = { feeType: string; description: string; amount: number; refundable: boolean };

type Invoice = {
  id: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  sessionName: string;
  campus: string;
  issueDate: string;
  dueDate: string;
  total: number;
  paidAmount: number;
  status: string;
  heads: FeeHead[];
  daysOverdue: number;
  lateFee: number;
  payable: number;
  outstanding: number;
};

type RequestRow = {
  id: number;
  reference: string;
  admissionNo: string;
  studentName: string;
  method: string;
  amount: number;
  status: string;
  providerReference: string;
  bankReference: string;
  proofNote: string;
  expiresAt: string;
  failureReason: string;
  createdAt: string;
  verifiedAt: string;
  receiptId: number | null;
};

type ReceiptRow = {
  id: number;
  receiptNo: string;
  requestId: number;
  requestReference: string;
  admissionNo: string;
  studentName: string;
  amount: number;
  method: string;
  bankReference: string;
  breakdown: string;
  issuedAt: string;
  issuedBy: string;
};

type RefundRow = {
  id: number;
  refundNo: string;
  receiptId: number | null;
  invoiceNo: string;
  studentName: string;
  amount: number;
  reason: string;
  status: string;
  requestedBy: string;
  requestedAt: string;
  approvedBy: string;
  approvedAt: string;
  rejectionReason: string;
};

type Settings = {
  currency: string;
  allowPartial: boolean;
  minimumPartAmount: number;
  lateFeeType: string;
  lateFeeValue: number;
  lateFeeGraceDays: number;
  lateFeeLabel: string;
  onlineRequestExpiryHours: number;
};

type Payload = {
  role: string;
  familyCode: string;
  children: Child[];
  invoices: Invoice[];
  requests: RequestRow[];
  receipts: ReceiptRow[];
  refunds: RefundRow[];
  pending: RequestRow[];
  families: { familyCode: string; familyName: string; children: number }[];
  settings: Settings;
  totals: { payable: number; overdue: number; lateFee: number; invoiceCount: number; overdueCount: number };
  today: string;
};

const METHOD_ICON: Record<string, typeof CreditCard> = {
  "Online Gateway": CreditCard,
  "Bank Transfer": Landmark,
  "Office Instruction": Building2,
};

const METHOD_HINT: Record<string, string> = {
  "Online Gateway": "Pay now. The payment becomes payable once the provider confirms it.",
  "Bank Transfer": "Quote the reference on your transfer. An accountant verifies it before the dues change.",
  "Office Instruction": "Pay at the school office. The office confirms the collection for you.",
};

export default function FeePaymentView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [familyCode, setFamilyCode] = useState("");
  const [child, setChild] = useState<string>("");
  const [selected, setSelected] = useState<number[]>([]);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("Online Gateway");
  const [providerReference, setProviderReference] = useState("");
  const [bankReference, setBankReference] = useState("");
  const [proofNote, setProofNote] = useState("");
  const [officeNote, setOfficeNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<ReceiptRow | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [showRefund, setShowRefund] = useState<ReceiptRow | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundReason, setRefundReason] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const params = new URLSearchParams();
      if (familyCode) params.set("familyCode", familyCode);
      const payload = (await api(`/api/fee-payments?${params.toString()}`)) as Payload;
      setData(payload);
      setChild((current) => {
        if (current && payload.children.some((entry) => entry.admissionNo === current)) return current;
        return payload.children[0]?.admissionNo ?? "";
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The fee details could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, [familyCode]);

  useEffect(() => {
    let active = true;
    api(`/api/fee-payments${familyCode ? `?familyCode=${encodeURIComponent(familyCode)}` : ""}`)
      .then((payload) => {
        if (!active) return;
        const result = payload as Payload;
        setData(result);
        setChild((current) => {
          if (current && result.children.some((entry) => entry.admissionNo === current)) return current;
          return result.children[0]?.admissionNo ?? "";
        });
        // A staff member starts on the first family, so the screen is never
        // an empty table.
        setFamilyCode((current) => current || result.families[0]?.familyCode || "");
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "The fee details could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [familyCode]);

  const invoices = useMemo(
    () => (data?.invoices ?? []).filter((invoice) => invoice.admissionNo === child),
    [data, child],
  );

  const selectedInvoices = useMemo(
    () => invoices.filter((invoice) => selected.includes(invoice.id)),
    [invoices, selected],
  );

  const selectedTotal = useMemo(
    () => selectedInvoices.reduce((sum, invoice) => sum + invoice.outstanding, 0),
    [selectedInvoices],
  );

  const amountCheck = useMemo(
    () => allowedAmount(selectedTotal, Number(amount) || 0, (data?.settings ?? { allowPartial: true, minimumPartAmount: 500 }) as never),
    [selectedTotal, amount, data],
  );

  const toggleInvoice = (id: number) => {
    setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
    setError("");
  };

  const payAll = () => {
    setSelected(invoices.filter((invoice) => invoice.outstanding > 0).map((invoice) => invoice.id));
    setAmount(String(selectedTotal || invoices.reduce((sum, invoice) => sum + invoice.outstanding, 0)));
  };

  const submit = async () => {
    if (!child) return setError("Choose the child to pay for.");
    if (!selected.length) return setError("Choose at least one invoice to pay.");
    if (!amountCheck.allowed) return setError(amountCheck.message);

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-payments", {
        method: "POST",
        body: JSON.stringify({
          action: "create-request",
          admissionNo: child,
          method,
          amount: Number(amount),
          invoiceIds: selected,
          providerReference: providerReference.trim(),
          bankReference: bankReference.trim(),
          proofNote: proofNote.trim(),
          officeNote: officeNote.trim(),
        }),
      })) as { reference: string; message: string };
      setMessage(`${result.message}  Reference: ${result.reference}`);
      setSelected([]);
      setAmount("");
      setProviderReference("");
      setBankReference("");
      setProofNote("");
      setOfficeNote("");
      setConfirm(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The request could not be raised.");
    } finally {
      setBusy(false);
    }
  };

  const verify = async (request: RequestRow, outcome: "success" | "failed") => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/fee-payments", {
        method: "POST",
        body: JSON.stringify({
          action: outcome === "success" ? "verify" : "gateway-event",
          requestId: request.id,
          eventKey: `manual-${request.id}-${request.reference}`,
          outcome,
          reason: outcome === "failed" ? "The transfer could not be confirmed." : "",
        }),
      })) as { message: string; receipt?: { receiptNo: string } };
      setMessage(result.message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The payment could not be verified.");
    } finally {
      setBusy(false);
    }
  };

  const requestRefund = async () => {
    if (!showRefund) return;
    if (!refundReason.trim()) return setError("A reason is required for a refund.");
    setBusy(true);
    setError("");
    try {
      const result = (await api("/api/fee-payments", {
        method: "POST",
        body: JSON.stringify({
          action: "request-refund",
          receiptId: showRefund.id,
          amount: Number(refundAmount) || showRefund.amount,
          reason: refundReason.trim(),
        }),
      })) as { message: string };
      setMessage(result.message);
      setShowRefund(null);
      setRefundAmount("");
      setRefundReason("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The refund could not be requested.");
    } finally {
      setBusy(false);
    }
  };

  const isStaff = data?.role !== "parent";
  const currency = data?.settings.currency ?? "PKR";
  const requests = data?.requests ?? [];
  const receipts = data?.receipts ?? [];

  return (
    <div className="fp-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Fee Payment</h1>
          <p>
            Pay the school online, by transfer, or at the office. The dues only change once the payment is verified -
            the screen on its own is never a payment proof.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => load()} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
      </section>

      {error ? (
        <div className="notice ar-notice-error">
          <AlertTriangle size={16} />
          {error}
          <button className="ar-dismiss" onClick={() => setError("")} type="button">
            <X size={14} />
          </button>
        </div>
      ) : null}
      {message ? (
        <div className="notice success">
          <CheckCircle2 size={16} />
          {message}
        </div>
      ) : null}

      {isStaff ? (
        <div className="fp-banner">
          <ShieldCheck size={16} />
          <span>
            You are on the staff side. Cash collection at the counter is recorded in <b>Accounting &gt; Direct Payment</b> -
            the same invoices and the same payment ledger this screen uses. Here you can raise a request and verify one.
          </span>
        </div>
      ) : null}

      {/* ---------------- family + child ---------------- */}
      <section className="fp-people">
        {isStaff && (data?.families.length ?? 0) > 0 ? (
          <label className="fp-family">
            Family
            <select value={familyCode} onChange={(event) => { setFamilyCode(event.target.value); setSelected([]); setAmount(""); }}>
              <option value="">Choose a family</option>
              {(data?.families ?? []).map((family) => (
                <option key={family.familyCode} value={family.familyCode}>
                  {family.familyName} ({family.children} child{family.children === 1 ? "" : "ren"})
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div className="fp-children">
          {(data?.children ?? []).map((entry) => {
            const bills = (data?.invoices ?? []).filter((invoice) => invoice.admissionNo === entry.admissionNo);
            const outstanding = bills.reduce((sum, invoice) => sum + invoice.outstanding, 0);
            const on = child === entry.admissionNo;
            return (
              <button className={`fp-child ${on ? "on" : ""}`} key={entry.admissionNo} onClick={() => { setChild(entry.admissionNo); setSelected([]); setAmount(""); }} type="button">
                <span className="fp-avatar">{entry.name.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span>
                <span className="fp-child-text">
                  <b>{entry.name}</b>
                  <small>
                    {entry.className}
                    {entry.sectionName ? ` - ${entry.sectionName}` : ""} Â· {entry.admissionNo}
                  </small>
                </span>
                <span className={`fp-child-due ${outstanding > 0 ? "due" : "clear"}`}>
                  {outstanding > 0 ? money(outstanding, currency) : "No dues"}
                </span>
              </button>
            );
          })}
          {!(data?.children ?? []).length ? (
            <div className="empty-state">No child is linked to this account yet.</div>
          ) : null}
        </div>
      </section>

      <div className="fp-layout">
        <div className="fp-main">
          {/* ---------------- invoices ---------------- */}
          <section className="fp-card">
            <header className="fp-card-head">
              <div>
                <h2>
                  <Receipt size={17} /> Unpaid invoices
                </h2>
                <p>Fee heads, due dates and the late fee on each bill.</p>
              </div>
              {invoices.length ? (
                <button className="btn secondary" onClick={payAll} type="button">
                  <Wallet size={14} />Select all payable
                </button>
              ) : null}
            </header>

            {invoices.length ? (
              <div className="fp-invoices">
                {invoices.map((invoice) => {
                  const on = selected.includes(invoice.id);
                  const settled = invoice.outstanding <= 0;
                  return (
                    <article className={`fp-invoice ${on ? "on" : ""} ${settled ? "settled" : ""}`} key={invoice.id}>
                      <label className="fp-invoice-check">
                        <input type="checkbox" checked={on} disabled={settled} onChange={() => toggleInvoice(invoice.id)} />
                      </label>
                      <div className="fp-invoice-main">
                        <div className="fp-invoice-top">
                          <b>{invoice.invoiceNo}</b>
                          <span className={`ar-chip ar-${INVOICE_TONE[invoice.status] ?? "gray"}`}>
                            {invoice.status}
                          </span>
                          {invoice.daysOverdue > 0 && invoice.total > 0 ? (
                            <span className="ar-chip ar-red">
                              <AlertTriangle size={10} /> {invoice.daysOverdue} day(s) late
                            </span>
                          ) : null}
                          {invoice.lateFee > 0 ? <span className="ar-chip ar-orange">Late fee {money(invoice.lateFee, currency)}</span> : null}
                        </div>
                        <div className="fp-heads">
                          {invoice.heads.map((head) => (
                            <span className="fp-head" key={head.feeType}>
                              <b>{head.feeType}</b>
                              <em>{money(head.amount, currency)}</em>
                            </span>
                          ))}
                          {!invoice.heads.length ? <span className="fp-head">No fee head on this bill</span> : null}
                        </div>
                        <div className="fp-invoice-meta">
                          <span>
                            <CalendarClock size={12} /> Due {invoice.dueDate}
                          </span>
                          <span>Issued {invoice.issueDate}</span>
                          <span>{invoice.sessionName}</span>
                        </div>
                      </div>
                      <div className="fp-invoice-amount">
                        <b>{money(invoice.outstanding, currency)}</b>
                        <small>{invoice.outstanding > 0 ? "payable now" : "settled"}</small>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="empty-state">No invoice is open for this child.</div>
            )}
          </section>

          {/* ---------------- amount + method ---------------- */}
          {selected.length ? (
            <section className="fp-card">
              <header className="fp-card-head">
                <div>
                  <h2>
                    <CreditCard size={17} /> How much, and how
                  </h2>
                  <p>The amount is checked against the payable balance before the request is raised.</p>
                </div>
              </header>

              <div className="fp-amount">
                <div className="fp-amount-field">
                  <label>
                    Amount to pay
                    <div className="fp-amount-input">
                      <span>{currency}</span>
                      <input
                        type="number"
                        step="0.01"
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                        placeholder={selectedTotal.toFixed(2)}
                      />
                    </div>
                  </label>
                  <div className="fp-amount-actions">
                    <button className="btn secondary" onClick={() => setAmount(selectedTotal.toFixed(2))} type="button">
                      Pay in full
                    </button>
                    <button
                      className="btn secondary"
                      onClick={() => {
                        const half = Math.max(data?.settings.minimumPartAmount ?? 0, round2(selectedTotal / 2));
                        setAmount(half.toFixed(2));
                      }}
                      type="button"
                    >
                      Half
                    </button>
                  </div>
                  <p className={`fp-amount-note ${amountCheck.allowed ? "" : "bad"}`}>
                    {amountCheck.allowed
                      ? `Between ${money(amountCheck.min, currency)} and ${money(amountCheck.max, currency)}.`
                      : amountCheck.message}
                  </p>
                </div>

                <div className="fp-balance">
                  <h3>Balance after this payment</h3>
                  <dl>
                    <div>
                      <dt>Selected bills</dt>
                      <dd>{money(selectedTotal, currency)}</dd>
                    </div>
                    <div>
                      <dt>Paying now</dt>
                      <dd>{money(Number(amount) || 0, currency)}</dd>
                    </div>
                    <div className="rest">
                      <dt>Still due</dt>
                      <dd>{money(Math.max(0, round2(selectedTotal - (Number(amount) || 0))), currency)}</dd>
                    </div>
                  </dl>
                </div>
              </div>

              <div className="fp-methods">
                {PAYMENT_METHODS.map((entry) => {
                  const Icon = METHOD_ICON[entry];
                  return (
                    <button className={`fp-method ${method === entry ? "on" : ""}`} key={entry} onClick={() => setMethod(entry)} type="button">
                      <span className="fp-method-icon">
                        <Icon size={17} />
                      </span>
                      <b>{entry}</b>
                      <small>{METHOD_HINT[entry]}</small>
                    </button>
                  );
                })}
              </div>

              <div className="fp-method-detail">
                {method === "Online Gateway" ? (
                  <>
                    <label>
                      Provider reference
                      <input
                        value={providerReference}
                        onChange={(event) => setProviderReference(event.target.value)}
                        placeholder="Filled by the gateway, or type it if you have it"
                      />
                    </label>
                    <p className="fp-hint">
                      <Lock size={13} /> The request is created with a unique reference and stays <b>Pending</b> until the
                      provider confirms it. The browser screen alone is not a payment proof.
                    </p>
                  </>
                ) : null}
                {method === "Bank Transfer" ? (
                  <>
                    <label>
                      Transfer reference
                      <input
                        value={bankReference}
                        onChange={(event) => setBankReference(event.target.value)}
                        placeholder="The number on your transfer receipt"
                      />
                    </label>
                    <label>
                      Proof note
                      <input
                        value={proofNote}
                        onChange={(event) => setProofNote(event.target.value)}
                        placeholder="Which account you paid from, when you sent it"
                      />
                    </label>
                    <p className="fp-hint">
                      <Lock size={13} /> The request stays <b>Pending Verification</b> until an accountant verifies the
                      transfer. The dues do not change before that.
                    </p>
                  </>
                ) : null}
                {method === "Office Instruction" ? (
                  <>
                    <label>
                      Note for the office
                      <input
                        value={officeNote}
                        onChange={(event) => setOfficeNote(event.target.value)}
                        placeholder="Anything the counter should know"
                      />
                    </label>
                    <p className="fp-hint">
                      <Lock size={13} /> Bring the reference to the counter. The office records the collection in
                      Accounting &gt; Direct Payment, on the same invoice.
                    </p>
                  </>
                ) : null}
              </div>

              <div className="fp-submit-bar">
                <div>
                  <strong>
                    {money(Number(amount) || 0, currency)} for {selectedInvoices.length} bill(s)
                  </strong>
                  <span>{method}</span>
                </div>
                <button className="btn primary" disabled={busy || !amountCheck.allowed} onClick={() => setConfirm(true)} type="button">
                  {busy ? <Loader2 size={15} /> : <Send size={15} />}Raise the payment request
                </button>
              </div>
            </section>
          ) : null}

          {/* ---------------- requests ---------------- */}
          <section className="fp-card">
            <header className="fp-card-head">
              <div>
                <h2>
                  <RefreshCw size={17} /> Payment requests
                </h2>
                <p>A request is a request. It only becomes a payment when it is verified.</p>
              </div>
            </header>
            {requests.length ? (
              <div className="fp-requests">
                {requests.map((request) => (
                  <article className="fp-request" key={request.id}>
                    <div className="fp-request-main">
                      <div className="fp-request-top">
                        <b>{request.reference}</b>
                        <span className={`ar-chip ar-${STATUS_TONE[request.status] ?? "gray"}`}>{request.status}</span>
                      </div>
                      <span className="fp-request-amount">{money(request.amount, currency)}</span>
                      <div className="fp-request-meta">
                        <span>{request.studentName}</span>
                        <span>{request.method}</span>
                        <span>raised {request.createdAt}</span>
                        {request.bankReference ? <span>transfer ref {request.bankReference}</span> : null}
                        {request.receiptId ? <span>receipt issued</span> : null}
                      </div>
                      <p className="fp-request-note">
                        {request.failureReason || STATUS_NOTE[request.status] || ""}
                        {request.status === "Pending" && request.expiresAt ? ` Expires ${request.expiresAt}.` : ""}
                      </p>
                    </div>
                    {isStaff && (request.status === "Pending" || request.status === "Pending Verification") ? (
                      <div className="fp-request-actions">
                        <button className="btn primary" disabled={busy} onClick={() => verify(request, "success")} type="button">
                          <CheckCircle2 size={14} />Verify
                        </button>
                        <button className="btn secondary" disabled={busy} onClick={() => verify(request, "failed")} type="button">
                          <X size={14} />Reject
                        </button>
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-state">No payment request yet.</div>
            )}
          </section>
        </div>

        {/* ---------------- rail ---------------- */}
        <aside className="fp-rail">
          <div className="fp-rail-card">
            <h3>
              <Wallet size={15} /> Payable now
            </h3>
            <b className="fp-rail-total">{money(data?.totals.payable ?? 0, currency)}</b>
            <dl>
              <div>
                <dt>Open bills</dt>
                <dd>{data?.totals.invoiceCount ?? 0}</dd>
              </div>
              <div>
                <dt>Overdue bills</dt>
                <dd>{data?.totals.overdueCount ?? 0}</dd>
              </div>
              <div>
                <dt>Late fee</dt>
                <dd>{money(data?.totals.lateFee ?? 0, currency)}</dd>
              </div>
            </dl>
            {data?.totals.overdueCount ? (
              <p className="fp-rail-warn">
                <AlertTriangle size={13} /> {money(data?.totals.overdue, currency)} is past its due date.
              </p>
            ) : null}
          </div>

          <div className="fp-rail-card">
            <h3>
              <Receipt size={15} /> Receipts
            </h3>
            {receipts.length ? (
              <ul className="fp-receipts">
                {receipts.map((row) => (
                  <li key={row.id}>
                    <button onClick={() => setReceipt(row)} type="button">
                      <b>{row.receiptNo}</b>
                      <span>
                        {money(row.amount, currency)} Â· {row.studentName}
                      </span>
                      <em>{row.issuedAt}</em>
                    </button>
                    {isStaff ? (
                      <button className="fp-refund-link" onClick={() => { setShowRefund(row); setRefundAmount(String(row.amount)); }} type="button">
                        <RotateCcw size={12} />Refund
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tt-muted">No receipt yet.</p>
            )}
          </div>

          {(data?.refunds.length ?? 0) > 0 ? (
            <div className="fp-rail-card">
              <h3>
                <RotateCcw size={15} /> Refunds
              </h3>
              <ul className="fp-refunds">
                {(data?.refunds ?? []).map((row) => (
                  <li key={row.id}>
                    <b>{row.refundNo}</b>
                    <span>
                      {money(row.amount, currency)} Â· {row.status}
                    </span>
                    <em>{row.reason}</em>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {isStaff && (data?.pending.length ?? 0) > 0 ? (
            <div className="fp-rail-card">
              <h3>
                <ShieldCheck size={15} /> Verification desk
              </h3>
              <p className="tt-muted">{data?.pending.length} request(s) waiting to be verified.</p>
            </div>
          ) : null}
        </aside>
      </div>

      {/* ---------------- confirm ---------------- */}
      {confirm ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Confirm payment request">
            <h2>Raise the payment request</h2>
            <p className="ar-conflict-line">
              {money(Number(amount) || 0, currency)} by {method} against {selectedInvoices.length} bill(s) for{" "}
              {selectedInvoices[0]?.studentName}. You will get a unique reference to quote.
            </p>
            <ul className="fp-confirm-list">
              {selectedInvoices.map((invoice) => (
                <li key={invoice.id}>
                  <span>{invoice.invoiceNo}</span>
                  <b>{money(invoice.outstanding, currency)}</b>
                </li>
              ))}
            </ul>
            <p className="fp-hint">
              <Lock size={13} /> {method === "Online Gateway"
                ? "The request stays Pending until the provider confirms it."
                : "The request stays Pending Verification until an accountant verifies it."}
            </p>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setConfirm(false)} type="button">
                Cancel
              </button>
              <button className="btn primary" disabled={busy} onClick={submit} type="button">
                {busy ? <Loader2 size={15} /> : <Send size={15} />}Confirm the request
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------------- receipt ---------------- */}
      {receipt ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal fp-receipt" role="dialog" aria-modal="true" aria-label="Receipt">
            <header>
              <div>
                <h2>{receipt.receiptNo}</h2>
                <p>EduFusion Suite Â· {receipt.issuedAt}</p>
              </div>
              <button className="tt-icon-btn" onClick={() => setReceipt(null)} title="Close" type="button">
                <X size={16} />
              </button>
            </header>
            <dl>
              <div>
                <dt>Student</dt>
                <dd>{receipt.studentName}</dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>{money(receipt.amount, currency)}</dd>
              </div>
              <div>
                <dt>Method</dt>
                <dd>{receipt.method}</dd>
              </div>
              <div>
                <dt>Request</dt>
                <dd>{receipt.requestReference}</dd>
              </div>
              {receipt.bankReference ? (
                <div>
                  <dt>Transfer ref</dt>
                  <dd>{receipt.bankReference}</dd>
                </div>
              ) : null}
              <div>
                <dt>Issued by</dt>
                <dd>{receipt.issuedBy || "Accountant"}</dd>
              </div>
            </dl>
            {receipt.breakdown ? <p className="fp-receipt-breakdown">{receipt.breakdown}</p> : null}
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => window.print()} type="button">
                <Printer size={15} />Print
              </button>
              <button className="btn primary" onClick={() => setReceipt(null)} type="button">
                Done
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------------- refund ---------------- */}
      {showRefund ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Request a refund">
            <h2>Request a refund</h2>
            <p className="ar-conflict-line">
              A refund is a separate workflow. It needs an approval before it is paid, and the invoice balance only
              changes when it is.
            </p>
            <label>
              Amount
              <input type="number" step="0.01" value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} />
            </label>
            <label>
              Reason
              <input value={refundReason} onChange={(event) => setRefundReason(event.target.value)} placeholder="Why the money is going back" />
            </label>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setShowRefund(null)} type="button">
                Cancel
              </button>
              <button className="btn primary" disabled={busy || !refundReason.trim()} onClick={requestRefund} type="button">
                {busy ? <Loader2 size={15} /> : <RotateCcw size={15} />}Request the refund
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
