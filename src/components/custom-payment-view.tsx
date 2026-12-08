"use client";

import { useEffect, useState } from "react";
import {
  BadgeCheck,
  Banknote,
  Building2,
  Eye,
  Layers,
  Printer,
  RotateCcw,
  Search,
  Send,
  Undo2,
  UserRound,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Direct Payment - Custom Payment (PRD: accounting > direct payment > custom payment).
 *
 *   "Payer name*, purpose/fee head*, amount*, date*, payment account*,
 *    method* aur reference enter; student/family link optional.
 *    Preview accounting category > post > receipt. Agar existing
 *    invoice settle ho raha ho to usi invoice par allocate karein;
 *    custom income bana kar dues outstanding na chhorein. Nonstudent
 *    income separate reportable ho."
 *
 * The screen shows the accounting category before anything posts, keeps
 * the money on an open bill whenever the payer's dues match, and keeps
 * the receipts whose payer is not a student apart in the day report.
 */

const METHODS = ["Cash", "Bank Transfer", "Card", "Cheque", "Online Gateway"];

type FeeHead = {
  id: number;
  name: string;
  code: string;
  category: string;
  account: string;
  accountType: string;
  refundable: boolean;
};

type StudentRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  familyCode: string;
};

type OpenInvoice = {
  id: number;
  invoiceNo: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
  heads: string[];
};

type PlanLine = { account: string; side: string; amount: number; note?: string };

type Preview = {
  head: FeeHead;
  mode: "invoice" | "income";
  allocation: {
    lines: { invoiceId: number; invoiceNo: string; dueDate: string; outstanding: number; allocated: number }[];
    applied: number;
    income: number;
  };
  candidateInvoices: { id: number; invoiceNo: string; dueDate: string; outstanding: number }[];
  ledgerPlan: PlanLine[];
};

type Receipt = {
  id: number;
  paymentNo: string;
  payerName: string;
  purpose: string;
  purposeCategory: string;
  purposeAccount: string;
  amount: number;
  mode: string;
  breakdown: string;
  headLines: { invoiceNo: string; allocated: number }[];
  income: number;
  studentName: string;
  receivedAt: string;
  method: string;
  paymentAccount: string;
  reference: string | null;
};

type ReportRow = {
  id: number;
  paymentNo: string;
  payerName: string;
  payerContact: string;
  purpose: string;
  purposeCode: string;
  purposeCategory: string;
  purposeAccount: string;
  accountType: string;
  amount: number;
  invoiceNo: string;
  studentNo: string;
  studentName: string;
  method: string;
  paymentAccount: string;
  reference: string;
  status: string;
  reverseReason: string;
  reversedBy: string;
  reversedAt: string;
  receivedBy: string;
  note: string;
  settlement: boolean;
  nonStudent: boolean;
};

type Report = {
  canDecide: boolean;
  date: string;
  receipts: ReportRow[];
  totals: { method: string; count: number; amount: number }[];
  incomeByHead: { purpose: string; account: string; count: number; amount: number }[];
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

export default function CustomPaymentView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"collect" | "report">("collect");
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 4600);
  };

  /* ---------------- the payer's half ---------------- */
  const [heads, setHeads] = useState<FeeHead[]>([]);
  const [payerName, setPayerName] = useState("");
  const [payerContact, setPayerContact] = useState("");
  const [query, setQuery] = useState("");
  const [studentLink, setStudentLink] = useState<StudentRow | null>(null);
  const [invoices, setInvoices] = useState<OpenInvoice[]>([]);
  const [arrears, setArrears] = useState(0);
  const [studentMsg, setStudentMsg] = useState("");

  const [purposeId, setPurposeId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState("Cash");
  const [accountValue, setAccountValue] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  useEffect(() => {
    api("/api/direct-payment-custom?heads=1")
      .then((data) => setHeads(((data as { heads: FeeHead[] }).heads)))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "The fee heads could not be loaded."));
  }, []);

  const linkStudent = async () => {
    if (!query.trim()) return notify("Type an admission number or a name to link.");
    try {
      const data = (await api(`/api/direct-payment-custom?search=${encodeURIComponent(query.trim())}`)) as {
        student: StudentRow;
        invoices: OpenInvoice[];
        arrears: number;
      };
      setStudentLink(data.student);
      setInvoices(data.invoices);
      setArrears(data.arrears);
      setStudentMsg("");
      setError("");
    } catch (err) {
      setStudentLink(null);
      setInvoices([]);
      setStudentMsg(err instanceof Error ? err.message : "The student could not be found.");
    }
  };

  const clearStudent = () => {
    setStudentLink(null);
    setInvoices([]);
    setArrears(0);
    setStudentMsg("");
    setQuery("");
  };

  // the accounting category redraws itself as the entries fill in
  useEffect(() => {
    if (!purposeId || !(Number(amount) > 0)) return;
    const timer = setTimeout(async () => {
      try {
        const data = (await api("/api/direct-payment-custom", {
          method: "POST",
          body: JSON.stringify({
            kind: "category-preview",
            purposeId: Number(purposeId),
            amount: Number(amount),
            studentNo: studentLink?.admissionNo || "",
          }),
        })) as Preview;
        setPreview(data);
      } catch {
        setPreview(null);
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [purposeId, amount, studentLink]);

  const postPayment = async () => {
    if (!payerName.trim()) return notify("The payer name is required.");
    if (!purposeId) return notify("Choose the purpose / fee head.");
    if (!(Number(amount) > 0)) return notify("Enter the amount.");
    setBusy(true);
    try {
      const data = (await api("/api/direct-payment-custom", {
        method: "POST",
        body: JSON.stringify({
          kind: "collect",
          payerName,
          payerContact,
          purposeId: Number(purposeId),
          amount: Number(amount),
          date,
          method,
          paymentAccount: accountValue,
          reference,
          note,
          studentNo: studentLink?.admissionNo || "",
        }),
      })) as { receipt: Receipt; message: string };
      notify(data.message);
      setReceipt(data.receipt);
      setPreview(null);
      setAmount("");
      setAccountValue("");
      setReference("");
      setNote("");
      // refresh the linked student's bills in place
      if (studentLink) {
        const refreshed = (await api(`/api/direct-payment-custom?search=${encodeURIComponent(studentLink.admissionNo)}`)) as {
          invoices: OpenInvoice[];
          arrears: number;
        };
        setInvoices(refreshed.invoices);
        setArrears(refreshed.arrears);
      }
      refreshReport();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The payment could not be posted.");
    } finally {
      setBusy(false);
    }
  };

  const printReceipt = () => window.print();
  const sendReceipt = async (id: number) => {
    try {
      const data = (await api("/api/direct-payment-custom", {
        method: "POST",
        body: JSON.stringify({ kind: "send", id }),
      })) as { message: string };
      notify(data.message);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The receipt could not be queued.");
    }
  };

  /* ---------------- the day report half ---------------- */
  const [report, setReport] = useState<Report | null>(null);
  const [reportDate, setReportDate] = useState(todayIso());
  const [decideRow, setDecideRow] = useState<ReportRow | null>(null);
  const [decideKind, setDecideKind] = useState<"refund" | "reverse">("refund");
  const [decideReason, setDecideReason] = useState("");

  useEffect(() => {
    let active = true;
    api(`/api/direct-payment-custom?date=${reportDate}`)
      .then((data) => {
        if (active) setReport(data as Report);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "The report could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [reportDate]);

  const refreshReport = async () => {
    try {
      const data = (await api(`/api/direct-payment-custom?date=${reportDate}`)) as Report;
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The report could not be loaded.");
    }
  };

  const decide = async () => {
    if (!decideRow) return notify("Choose the receipt first.");
    setBusy(true);
    try {
      const data = (await api("/api/direct-payment-custom", {
        method: "PUT",
        body: JSON.stringify({ kind: decideKind, id: decideRow.id, reason: decideReason }),
      })) as { message: string };
      notify(data.message);
      setDecideRow(null);
      setDecideReason("");
      refreshReport();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The decision could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const collectedToday = (report?.totals ?? []).reduce((sum, entry) => sum + entry.amount, 0);
  const settledToday = (report?.receipts ?? []).filter((row) => row.settlement && row.status === "Posted").reduce((sum, row) => sum + row.amount, 0);
  const nonStudentToday = (report?.receipts ?? []).filter((row) => row.nonStudent && row.status === "Posted").reduce((sum, row) => sum + row.amount, 0);
  const returnedToday = (report?.receipts ?? []).filter((row) => row.status !== "Posted").reduce((sum, row) => sum + row.amount, 0);

  return (
    <section className="dpv-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
      </section>

      <section className="metric-grid" aria-label="Cashier summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon">
              {index === 0 ? (
                <Banknote size={18} />
              ) : index === 1 ? (
                <Layers size={18} />
              ) : index === 2 ? (
                <UserRound size={18} />
              ) : (
                <Undo2 size={18} />
              )}
            </div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? money(collectedToday) : index === 1 ? money(settledToday) : index === 2 ? money(nonStudentToday) : money(returnedToday)}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Custom payment sections">
        <button className={tab === "collect" ? "active" : ""} onClick={() => setTab("collect")} type="button">
          <Banknote size={14} /> Post Payment
        </button>
        <button className={tab === "report" ? "active" : ""} onClick={() => setTab("report")} type="button">
          <Eye size={14} /> Day Report
        </button>
      </div>

      {tab === "collect" ? (
        <>
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Who is paying</h2>
              <small>The payer need not be a student - the family link is optional.</small>
            </div>
            <div className="dpv-grid">
              <label>
                <span>Payer name <b>*</b></span>
                <input onChange={(event) => setPayerName(event.target.value)} placeholder="e.g. Ali Traders, walk-in guardian" value={payerName} />
              </label>
              <label>
                <span>Payer contact</span>
                <input onChange={(event) => setPayerContact(event.target.value)} placeholder="phone or email, optional" value={payerContact} />
              </label>
              <label>
                <span>Link a student (optional)</span>
                <div className="dpv-search">
                  <input
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") linkStudent();
                    }}
                    placeholder="admission no or name"
                    value={query}
                  />
                  <button className="btn secondary" onClick={linkStudent} type="button"><Search size={14} />Link</button>
                </div>
              </label>
              <label>
                <span>Linked</span>
                {studentLink ? (
                  <button className="btn secondary" onClick={clearStudent} type="button"><UserRound size={14} />{studentLink.studentName} · {studentLink.className} (unlink)</button>
                ) : (
                  <input disabled placeholder="No student linked - the receipt is non-student income" value="" />
                )}
              </label>
            </div>
            {studentMsg ? <p className="dpv-hint"><Undo2 size={13} />{studentMsg}</p> : null}
            {studentLink ? (
              <div className="dpv-strip">
                <span><BadgeCheck size={13} />{studentLink.admissionNo}</span>
                <span>{studentLink.familyCode ? `Family ${studentLink.familyCode}` : "No family linked"}</span>
                <span className={arrears > 0.005 ? "dpv-strip-arrears" : "dpv-strip-clear"}>
                  {arrears > 0.005 ? `Arrears ${money(arrears)}` : "No open arrears"}
                </span>
              </div>
            ) : null}
          </div>

          <div className="dpv-cols">
            <div className="advanced-search dpv-left">
              <div className="advanced-search-head">
                <h2>Enter the payment</h2>
                <small>The accounting category previews before it posts.</small>
              </div>
              <div className="dpv-grid">
                <label className="dpv-wide">
                  <span>Purpose / fee head <b>*</b></span>
                  <select onChange={(event) => { setPurposeId(event.target.value); setPreview(null); }} value={purposeId}>
                    <option value="">— choose the fee head —</option>
                    {heads.map((head) => (
                      <option key={head.id} value={head.id}>{`${head.name}${head.code ? ` (${head.code})` : ""} · ${head.category}`}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Amount <b>*</b></span>
                  <input onChange={(event) => { setAmount(event.target.value); setPreview(null); }} placeholder="e.g. 2500" step="0.01" type="number" value={amount} />
                </label>
                <label>
                  <span>Date <b>*</b></span>
                  <input max={todayIso()} onChange={(event) => setDate(event.target.value)} type="date" value={date} />
                </label>
                <label>
                  <span>Method <b>*</b></span>
                  <select onChange={(event) => { setMethod(event.target.value); setAccountValue(""); setReference(""); setPreview(null); }} value={method}>
                    {METHODS.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Payment account {method === "Cash" ? "" : <b>*</b>}</span>
                  <input
                    disabled={method === "Cash"}
                    onChange={(event) => setAccountValue(event.target.value)}
                    placeholder={method === "Cash" ? "Cash counter" : "e.g. Meezan 0201-***"}
                    value={accountValue}
                  />
                </label>
                <label className="dpv-wide">
                  <span>Reference {method === "Cash" ? "" : <b>*</b>}</span>
                  <input
                    disabled={method === "Cash"}
                    onChange={(event) => setReference(event.target.value)}
                    placeholder={method === "Cash" ? "Not needed for cash" : "e.g. slip or transaction id"}
                    value={reference}
                  />
                </label>
                <label className="dpv-wide">
                  <span>Note</span>
                  <input onChange={(event) => setNote(event.target.value)} value={note} />
                </label>
              </div>

              {preview ? (
                <div className="dpv-preview">
                  <h3>Accounting category preview</h3>
                  <div className="cpv-category">
                    <span><Building2 size={13} />{`${preview.head.code || preview.head.name} · ${preview.head.category || "Fee head"}`}</span>
                    <span className={preview.head.accountType === "Liability" ? "cpv-type-liability" : "cpv-type-revenue"}>{preview.head.accountType}</span>
                    <b>{`${preview.mode === "invoice" ? "Invoice settlement" : "Income"} → ${preview.head.account}`}</b>
                  </div>
                  {preview.allocation.lines.length ? (
                    <div className="dpv-table-wrap">
                      <table className="dpv-table">
                        <thead>
                          <tr>
                            <th>Order</th>
                            <th>Bill settled</th>
                            <th>Due</th>
                            <th>Outstanding</th>
                            <th>Applied now</th>
                            <th>Still open</th>
                          </tr>
                        </thead>
                        <tbody>
                          {preview.allocation.lines.map((line, index) => (
                            <tr key={line.invoiceId}>
                              <td>{index + 1}</td>
                              <td><b>{line.invoiceNo}</b></td>
                              <td>{line.dueDate}</td>
                              <td>{money(line.outstanding)}</td>
                              <td className="dpv-applied">{money(line.allocated)}</td>
                              <td>{money(line.outstanding - line.allocated)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="dpv-hint"><Layers size={13} />No matching open bill - the whole amount posts as income to {preview.head.account}.</p>
                  )}
                  <div className="cpv-plan">
                    {preview.ledgerPlan.map((entry, index) => (
                      <span key={index} className={entry.side === "debit" ? "cpv-debit" : "cpv-credit"}>
                        {`${entry.side === "debit" ? "Dr" : "Cr"} ${entry.account} ${money(entry.amount)}${entry.note ? ` · ${entry.note}` : ""}`}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="student-form-actions dpv-actions">
                <button className="btn primary" disabled={busy || !amount || !purposeId || !payerName.trim()} onClick={postPayment} type="button">
                  <Banknote size={14} />{busy ? "Posting..." : "Post Payment"}
                </button>
                <small><BadgeCheck size={12} />One receipt number per payment; it prints right after.</small>
              </div>
            </div>

            <article className="records-table-card dpv-right">
              <div className="advanced-search-head">
                <h2>{studentLink ? `${studentLink.studentName}'s open bills` : "No student linked"}</h2>
                <small>Money for a head the student owes walks onto that bill - never around it.</small>
              </div>
              <div className="dpv-table-wrap">
                <table className="dpv-table">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Due</th>
                      <th>Outstanding</th>
                      <th>Heads on the bill</th>
                    </tr>
                  </thead>
                  <tbody>
                    {studentLink && invoices.length ? (
                      invoices.map((invoice) => (
                        <tr key={invoice.id}>
                          <td><b>{invoice.invoiceNo}</b></td>
                          <td>{invoice.dueDate}</td>
                          <td><b>{money(invoice.outstanding)}</b></td>
                          <td><small>{invoice.heads.join(", ")}</small></td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={4}>{studentLink ? "No open bill for this student." : "Link a student (or leave it off) - their arrears show here with a matching bill marked."}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </article>
          </div>

          {receipt ? (
            <div className="dpv-receipt-wrap">
              <div className="dpv-print">
                <h3>Receipt {receipt.paymentNo}</h3>
                <div className="dpv-receipt-body">
                  <div className="dpv-receipt-row"><span>Receipt no</span><b>{receipt.paymentNo}</b></div>
                  <div className="dpv-receipt-row"><span>Payer</span><b>{receipt.payerName}</b></div>
                  {receipt.studentName ? <div className="dpv-receipt-row"><span>Student</span><b>{receipt.studentName}</b></div> : null}
                  <div className="dpv-receipt-row"><span>Purpose</span><b>{`${receipt.purpose} · ${receipt.purposeCategory}`}</b></div>
                  <div className="dpv-receipt-row"><span>Received</span><b>{`${money(receipt.amount)} on ${receipt.receivedAt}`}</b></div>
                  <div className="dpv-receipt-row"><span>Method</span><b>{receipt.method === "Cash" ? "Cash counter" : `${receipt.method} · ${receipt.paymentAccount}`}</b></div>
                  {receipt.reference ? <div className="dpv-receipt-row"><span>Reference</span><b>{receipt.reference}</b></div> : null}
                  <div className="dpv-receipt-row"><span>Posted as</span><b>{receipt.breakdown || `${money(receipt.income)} to ${receipt.purposeAccount}`}</b></div>
                </div>
              </div>
              <div className="dpv-print-actions">
                <button className="btn secondary" onClick={printReceipt} type="button"><Printer size={14} />Print</button>
                {receipt.studentName ? (
                  <button className="btn secondary" onClick={() => sendReceipt(receipt.id)} type="button"><Send size={14} />Send to parent</button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === "report" ? (
        <div className="dpv-report">
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Custom payment day report</h2>
              <div className="dpv-report-date">
                <label>
                  <span>Day</span>
                  <input max={todayIso()} min="2000-01-01" onChange={(event) => setReportDate(event.target.value)} type="date" value={reportDate} />
                </label>
              </div>
            </div>
            <div className="dpv-totals">
              {report?.totals.length
                ? report.totals.map((entry) => (
                    <span key={entry.method} className="dpv-total">
                      {`${entry.method}: ${money(entry.amount)} · ${entry.count} receipt(s)`}
                    </span>
                  ))
                : (
                  <span className="dpv-total dpv-total-empty">{`Nothing collected on ${reportDate} yet.`}</span>
                )}
            </div>
            {report?.incomeByHead.length ? (
              <div className="dpv-totals">
                {report.incomeByHead.map((entry) => (
                  <span key={`${entry.purpose}-${entry.account}`} className="dpv-total cpv-income-chip">
                    {`Income ${entry.purpose} → ${entry.account}: ${money(entry.amount)}`}
                  </span>
                ))}
                {report.receipts.some((row) => row.nonStudent) ? (
                  <span className="dpv-total cpv-nonstudent">{`Non-student income: ${money(nonStudentToday)}`}</span>
                ) : null}
              </div>
            ) : null}
            {report && !report.canDecide ? (
              <small className="dpv-hint"><BadgeCheck size={12} />Refunds and reversals need the admin permission.</small>
            ) : null}
          </div>

          <article className="records-table-card">
            <div className="advanced-search-head">
              <h2>Receipts of the day</h2>
              <small>Every payer, every head; returns carry their reason.</small>
            </div>
            {decideRow ? (
              <div className="advanced-search dpv-decide">
                <div className="advanced-search-head">
                  <h2>{`${decideKind === "refund" ? "Refund" : "Reverse"} receipt ${decideRow.paymentNo} of ${money(decideRow.amount)}`}</h2>
                  <button className="btn secondary" onClick={() => setDecideRow(null)} type="button">Close</button>
                </div>
                <div className="dpv-grid">
                  <label className="dpv-wide">
                    <span>Reason <b>*</b></span>
                    <input onChange={(event) => setDecideReason(event.target.value)} placeholder="e.g. deposit returned; wrong entry" value={decideReason} />
                  </label>
                </div>
                <div className="student-form-actions dpv-actions">
                  <button className="btn primary" disabled={busy || !decideReason} onClick={decide} type="button">
                    <RotateCcw size={14} />{busy ? "Posting..." : decideKind === "refund" ? "Post refund" : "Post reversal"}
                  </button>
                  <small>{decideRow.settlement ? "The settled invoice recalculates the moment this posts." : "The income comes back out of the head's own account."}</small>
                </div>
              </div>
            ) : null}
            <div className="dpv-table-wrap">
              <table className="dpv-table">
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Payer</th>
                    <th>Purpose &amp; category</th>
                    <th>Amount</th>
                    <th>Method &amp; account</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {report?.receipts.length ? (
                    report.receipts.map((row) => (
                      <tr key={row.paymentNo}>
                        <td>
                          <b>{row.paymentNo}</b>
                          <small>{`by ${row.receivedBy}`}</small>
                        </td>
                        <td>
                          <b>{row.payerName}</b>
                          {row.studentNo ? (
                            <small>{`student ${row.studentNo} · ${row.invoiceNo || "no open bill"}`}</small>
                          ) : (
                            <small className="dpv-warn">non-student</small>
                          )}
                        </td>
                        <td>
                          <b>{row.purpose}</b>
                          <small>{`${row.purposeCategory || "fee head"} → ${row.purposeAccount} (${row.accountType})`}</small>
                        </td>
                        <td><b>{money(row.amount)}</b></td>
                        <td>
                          {row.method}
                          <small>{row.method === "Cash" ? "Cash counter" : `${row.paymentAccount}${row.reference ? ` · ${row.reference}` : ""}`}</small>
                        </td>
                        <td>
                          <span className={`dpv-chip ${row.status === "Posted" ? "dpv-chip-green" : "dpv-chip-red"}`}>{row.status}</span>
                          {row.status !== "Posted" ? <small className="dpv-warn">{`${row.reverseReason} · ${row.reversedBy}`}</small> : null}
                        </td>
                        <td>
                          {row.status === "Posted" && report?.canDecide ? (
                            <div className="dpv-actions">
                              <button className="btn secondary" onClick={() => { setDecideRow(row); setDecideKind("refund"); setDecideReason(""); }} type="button"><Undo2 size={13} />Refund</button>
                              <button className="btn secondary" onClick={() => { setDecideRow(row); setDecideKind("reverse"); setDecideReason(""); }} type="button"><RotateCcw size={13} />Reverse</button>
                            </div>
                          ) : (
                            <small>-</small>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan={7}>No receipts for this day yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </article>
        </div>
      ) : null}

      {toast ? <div className="toast">{toast}</div> : null}

      <p className="dpv-footnote">
        <Building2 size={13} />
        A payment for a bill walks onto that bill; a payment without one posts to the head&apos;s own account;
        non-student income is kept apart in the day report, and a return is its own admin decision with its own reason.
      </p>
    </section>
  );
}
