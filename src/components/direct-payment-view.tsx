"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Banknote,
  Eye,
  Landmark,
  Printer,
  RotateCcw,
  Search,
  Send,
  Undo2,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Direct Payment - Student Payment (PRD: accounting > direct payment > student payment).
 *
 *   "Student/admission number search > open invoices/arrears load >
 *    allocation order preview > received amount*, date*,
 *    cash/bank/gateway method*, receiving account*, reference* for
 *    noncash enter > Confirm Collection. Underpayment allowed policy
 *    ke mutabiq; overpayment explicitly advance banaye. Unique receipt
 *    number > print/send > cashier collection report update.
 *    Refund/reversal separate permission aur reason ke saath."
 *
 * The screen keeps the order of the money visible: search a student,
 * read the arrears, watch the allocation walk the oldest bills first,
 * then confirm - and the receipt prints with its own number, right
 * where the cashier collects.
 */

const METHODS = ["Cash", "Bank Transfer", "Card", "Cheque", "Online Gateway"];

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
  className: string;
  dueDate: string;
  issueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
};

type Allocation = {
  lines: { invoiceId: number; invoiceNo: string; dueDate: string; outstanding: number; allocated: number }[];
  applied: number;
  extra: number;
};

type Preview = { arrears: number; allocation: Allocation };

type Receipt = {
  id: number;
  paymentNo: string;
  amount: number;
  applied: number;
  advance: number;
  method: string;
  receivingAccount: string;
  reference: string | null;
  breakdown: string;
  studentName: string;
  admissionNo: string;
  className: string;
  receivedAt: string;
  advanceId: number | null;
};

type ReportRow = {
  id: number;
  paymentNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  amount: number;
  applied: number;
  advance: number;
  advanceId: number;
  method: string;
  receivingAccount: string;
  reference: string;
  breakdown: string;
  status: string;
  reverseReason: string;
  reversedBy: string;
  reversedAt: string;
  receivedBy: string;
  receivedDate: string;
  note: string;
};

type Report = {
  canDecide: boolean;
  date: string;
  receipts: ReportRow[];
  totals: { method: string; count: number; amount: number }[];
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

export default function DirectPaymentView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"collect" | "report">("collect");
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 4600);
  };

  /* ---------------- the collector's half ---------------- */
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [student, setStudent] = useState<StudentRow | null>(null);
  const [invoices, setInvoices] = useState<OpenInvoice[]>([]);
  const [arrears, setArrears] = useState(0);
  const [unappliedCredits, setUnappliedCredits] = useState<{ advanceNo: string; unapplied: number }[]>([]);
  const [policy, setPolicy] = useState({ allowPartial: true, minimumPartAmount: 0 });

  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState("Cash");
  const [account, setAccount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [postExtra, setPostExtra] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const search = async () => {
    if (!query.trim()) return notify("Type an admission number or a name.");
    setSearching(true);
    try {
      const data = (await api(`/api/direct-payment-student?search=${encodeURIComponent(query.trim())}`)) as {
        student: StudentRow;
        invoices: OpenInvoice[];
        arrears: number;
        unappliedCredits: { advanceNo: string; unapplied: number }[];
        policy: { allowPartial: boolean; minimumPartAmount: number };
      };
      setStudent(data.student);
      setInvoices(data.invoices);
      setArrears(data.arrears);
      setUnappliedCredits(data.unappliedCredits);
      setPolicy(data.policy);
      setPreview(null);
      setReceipt(null);
      setAmount("");
      setPostExtra(false);
      setError("");
    } catch (err) {
      setStudent(null);
      setInvoices([]);
      setPreview(null);
      setError(err instanceof Error ? err.message : "The student could not be found.");
    } finally {
      setSearching(false);
    }
  };

  // the allocation order redraws itself as the amount changes; the
  // clear itself lives in the change handler, the effect only fetches
  useEffect(() => {
    if (!student || !(Number(amount) > 0)) return;
    const timer = setTimeout(async () => {
      try {
        const data = (await api("/api/direct-payment-student", {
          method: "POST",
          body: JSON.stringify({ kind: "allocation-preview", admissionNo: student.admissionNo, amount: Number(amount) }),
        })) as Preview;
        setPreview(data);
      } catch {
        setPreview(null);
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [student, amount]);

  const extra = preview ? preview.allocation.extra : 0;

  const confirmCollection = async () => {
    if (!student) return notify("Search the student first.");
    if (!(Number(amount) > 0)) return notify("Enter the received amount.");
    setBusy(true);
    try {
      const data = (await api("/api/direct-payment-student", {
        method: "POST",
        body: JSON.stringify({
          kind: "collect",
          admissionNo: student.admissionNo,
          amount: Number(amount),
          date,
          method,
          receivingAccount: account,
          reference,
          note,
          postExtraAsAdvance: postExtra,
        }),
      })) as { receipt: Receipt; message: string };
      notify(data.message);
      setReceipt(data.receipt);
      setPreview(null);
      setAmount("");
      setPostExtra(false);
      setAccount("");
      setReference("");
      setNote("");
      // refresh the arrears in place: the settled bills may now be paid
      const refreshed = (await api(`/api/direct-payment-student?search=${encodeURIComponent(student.admissionNo)}`)) as {
        invoices: OpenInvoice[];
        arrears: number;
      };
      setInvoices(refreshed.invoices);
      setArrears(refreshed.arrears);
      refreshReport();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The collection could not be confirmed.", );
    } finally {
      setBusy(false);
    }
  };

  const printReceipt = () => window.print();
  const sendReceipt = async (id: number) => {
    try {
      const data = (await api("/api/direct-payment-student", {
        method: "POST",
        body: JSON.stringify({ kind: "send", id }),
      })) as { message: string };
      notify(data.message);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The receipt could not be queued.");
    }
  };

  /* ---------------- the cashier's report half ---------------- */
  const [report, setReport] = useState<Report | null>(null);
  const [reportDate, setReportDate] = useState(todayIso());
  const [decideRow, setDecideRow] = useState<ReportRow | null>(null);
  const [decideKind, setDecideKind] = useState<"refund" | "reverse">("refund");
  const [decideReason, setDecideReason] = useState("");

  useEffect(() => {
    let active = true;
    api(`/api/direct-payment-student?date=${reportDate}`)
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
      const data = (await api(`/api/direct-payment-student?date=${reportDate}`)) as Report;
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The report could not be loaded.");
    }
  };

  const decide = async () => {
    if (!decideRow) return notify("Choose the receipt first.");
    setBusy(true);
    try {
      const data = (await api("/api/direct-payment-student", {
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

  const todayCollection = (report?.totals ?? []).reduce((sum, entry) => sum + entry.amount, 0);
  const receiptsToday = (report?.receipts ?? []).filter((row) => row.status === "Posted").length;
  const advanceToday = (report?.receipts ?? []).reduce((sum, row) => sum + (row.status === "Posted" ? row.advance : 0), 0);
  const returned = (report?.receipts ?? []).filter((row) => row.status !== "Posted").reduce((sum, row) => sum + row.amount, 0);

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
                <BadgeCheck size={18} />
              ) : index === 2 ? (
                <Landmark size={18} />
              ) : (
                <Undo2 size={18} />
              )}
            </div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? money(todayCollection) : index === 1 ? receiptsToday : index === 2 ? money(advanceToday) : money(returned)}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Direct payment sections">
        <button className={tab === "collect" ? "active" : ""} onClick={() => setTab("collect")} type="button">
          <Banknote size={14} /> Collect
        </button>
        <button className={tab === "report" ? "active" : ""} onClick={() => setTab("report")} type="button">
          <Eye size={14} /> Cashier Report
        </button>
      </div>

      {tab === "collect" ? (
        <>
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Find the student</h2>
              <small>Search by admission number or name - the arrears load with the allocation order.</small>
            </div>
            <div className="dpv-search">
              <input
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") search();
                }}
                placeholder="e.g. EF-2026-0001 or a name"
                value={query}
              />
              <button className="btn primary" disabled={searching} onClick={search} type="button">
                <Search size={14} /> {searching ? "Searching..." : "Search"}
              </button>
            </div>
          </div>

          {student ? (
            <>
              <div className="dpv-strip">
                <span><Users size={13} />{student.studentName} · {student.className} {student.sectionName}</span>
                <span><BadgeCheck size={13} />{student.admissionNo}</span>
                <span>{student.familyCode ? `Family ${student.familyCode}` : "No family linked"}</span>
                <span className={arrears > 0.005 ? "dpv-strip-arrears" : "dpv-strip-clear"}>
                  {arrears > 0.005 ? `Arrears ${money(arrears)}` : "No open arrears"}
                </span>
                {unappliedCredits.map((credit) => (
                  <span key={credit.advanceNo} className="dpv-strip-credit">
                    {`${credit.advanceNo}: ${money(credit.unapplied)} unapplied credit`}
                  </span>
                ))}
              </div>

              <div className="dpv-cols">
                <article className="records-table-card dpv-left">
                  <div className="advanced-search-head">
                    <h2>Open invoices</h2>
                    <small>Oldest due first - the order the money will walk.</small>
                  </div>
                  <div className="dpv-table-wrap">
                    <table className="dpv-table">
                      <thead>
                        <tr>
                          <th>Invoice</th>
                          <th>Issued</th>
                          <th>Due</th>
                          <th>Total</th>
                          <th>Paid</th>
                          <th>Outstanding</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoices.length ? (
                          invoices.map((invoice) => (
                            <tr key={invoice.id}>
                              <td><b>{invoice.invoiceNo}</b></td>
                              <td>{invoice.issueDate}</td>
                              <td>{invoice.dueDate}</td>
                              <td>{money(invoice.total)}</td>
                              <td>{money(invoice.paid)}</td>
                              <td><b>{money(invoice.outstanding)}</b></td>
                              <td>{invoice.status}</td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={7}>No open invoice. A fresh advance can be taken from Manage Advance Fee.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </article>

                <div className="advanced-search dpv-right">
                  <div className="advanced-search-head">
                    <h2>Receive the payment</h2>
                    <small>The allocation order previews as you type the amount.</small>
                  </div>
                  <div className="dpv-grid">
                    <label>
                      <span>Received amount <b>*</b></span>
                      <input onChange={(event) => { setAmount(event.target.value); setPreview(null); }} placeholder="e.g. 5000" step="0.01" type="number" value={amount} />
                    </label>
                    <label>
                      <span>Date <b>*</b></span>
                      <input max={todayIso()} onChange={(event) => setDate(event.target.value)} type="date" value={date} />
                    </label>
                    <label>
                      <span>Method <b>*</b></span>
                      <select onChange={(event) => { setMethod(event.target.value); setAccount(""); setReference(""); }} value={method}>
                        {METHODS.map((name) => (
                          <option key={name} value={name}>{name}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Receiving account {method === "Cash" ? "" : <b>*</b>}</span>
                      <input
                        disabled={method === "Cash"}
                        onChange={(event) => setAccount(event.target.value)}
                        placeholder={method === "Cash" ? "Cash counter" : "e.g. Meezan 0201-***"}
                        value={account}
                      />
                    </label>
                    <label className="dpv-wide">
                      <span>Reference {method === "Cash" ? "" : <b>*</b>}</span>
                      <input
                        disabled={method === "Cash"}
                        onChange={(event) => setReference(event.target.value)}
                        placeholder={method === "Cash" ? "Not needed for cash" : "e.g. slip or tract id"}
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
                      <h3>Allocation order preview</h3>
                      <div className="dpv-table-wrap">
                        <table className="dpv-table">
                          <thead>
                            <tr>
                              <th>Order</th>
                              <th>Invoice</th>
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
                          <tfoot>
                            <tr>
                              <td colSpan={4}><b>{`Arrears ${money(preview.arrears)} · applied ${money(preview.allocation.applied)}`}</b></td>
                              <td className="dpv-applied"><b>{money(preview.allocation.applied)}</b></td>
                              <td><b>{money(preview.arrears - preview.allocation.applied)}</b></td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                      {extra > 0.005 ? (
                        <label className="dpv-extra">
                          <AlertTriangle size={14} />
                          <span>{`${money(extra)} would overflow the arrears.`}</span>
                          <input checked={postExtra} onChange={(event) => setPostExtra(event.target.checked)} type="checkbox" />
                          <small>Post the extra as an advance (Manage Advance Fee shows the credit)</small>
                        </label>
                      ) : postExtra ? (
                        <label className="dpv-extra">
                          <AlertTriangle size={14} />
                          <span>The amount now fits the arrears - the advance checkbox is out.</span>
                          <input checked={postExtra} onChange={(event) => setPostExtra(event.target.checked)} type="checkbox" />
                          <small>Post the extra as an advance (Manage Advance Fee shows the credit)</small>
                        </label>
                      ) : null}
                      {Number(amount) < preview.arrears - 0.005 && !policy.allowPartial ? (
                        <p className="dpv-hint"><AlertTriangle size={13} />This school only accepts full payments.</p>
                      ) : null}
                      {Number(amount) < preview.arrears - 0.005 && policy.allowPartial && Number(amount) < Math.min(policy.minimumPartAmount, preview.arrears) - 0.005 ? (
                        <p className="dpv-hint"><AlertTriangle size={13} />{`A part payment must be at least ${money(policy.minimumPartAmount)}.`}</p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="student-form-actions dpv-actions">
                    <button className="btn primary" disabled={busy || !amount} onClick={confirmCollection} type="button">
                      <Banknote size={14} />{busy ? "Confirming..." : "Confirm Collection"}
                    </button>
                    <small><BadgeCheck size={12} />One receipt number per collection; it prints right after.</small>
                  </div>
                </div>
              </div>

              {receipt ? (
                <div className="dpv-receipt-wrap">
                  <div className="dpv-print">
                    <h3>Receipt {receipt.paymentNo}</h3>
                    <div className="dpv-receipt-body">
                      <div className="dpv-receipt-row"><span>Receipt no</span><b>{receipt.paymentNo}</b></div>
                      <div className="dpv-receipt-row"><span>Student</span><b>{`${receipt.studentName} (${receipt.admissionNo}) · ${receipt.className}`}</b></div>
                      <div className="dpv-receipt-row"><span>Received</span><b>{`${money(receipt.amount)} on ${receipt.receivedAt}`}</b></div>
                      <div className="dpv-receipt-row"><span>Method</span><b>{receipt.method === "Cash" ? "Cash counter" : `${receipt.method} · ${receipt.receivingAccount}`}</b></div>
                      {receipt.reference ? <div className="dpv-receipt-row"><span>Reference</span><b>{receipt.reference}</b></div> : null}
                      <div className="dpv-receipt-row"><span>Settled</span><b>{receipt.breakdown}</b></div>
                      {receipt.advance > 0.005 ? <div className="dpv-receipt-row"><span>Advance held</span><b>{money(receipt.advance)}</b></div> : null}
                    </div>
                  </div>
                  <div className="dpv-print-actions">
                    <button className="btn secondary" onClick={printReceipt} type="button"><Printer size={14} />Print</button>
                    <button className="btn secondary" onClick={() => sendReceipt(receipt.id)} type="button"><Send size={14} />Send to parent</button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {tab === "report" ? (
        <div className="dpv-report">
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Cashier collection report</h2>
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
            {report && !report.canDecide ? (
              <small className="dpv-hint"><BadgeCheck size={12} />Refunds and reversals need the admin permission.</small>
            ) : null}
          </div>

          <article className="records-table-card">
            <div className="advanced-search-head">
              <h2>Receipts of the day</h2>
              <small>Unique numbers, one row per collection; returns carry their reason.</small>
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
                    <input onChange={(event) => setDecideReason(event.target.value)} placeholder="e.g. wrong entry; parent overpaid and wants cash back" value={decideReason} />
                  </label>
                </div>
                <div className="student-form-actions dpv-actions">
                  <button className="btn primary" disabled={busy || !decideReason} onClick={decide} type="button">
                    <RotateCcw size={14} />{busy ? "Posting..." : decideKind === "refund" ? "Post refund" : "Post reversal"}
                  </button>
                  <small>{decideRow.advance > 0.005 ? "The untouched advance part of this receipt is returned with it; an applied advance must first be cleared." : "The settled invoices recalculate the moment this posts."}</small>
                </div>
              </div>
            ) : null}
            <div className="dpv-table-wrap">
              <table className="dpv-table">
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Student</th>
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
                          <b>{row.studentName}</b>
                          <small>{`${row.admissionNo} · ${row.className}`}</small>
                        </td>
                        <td>
                          <b>{money(row.amount)}</b>
                          <small>{row.advance > 0.005 ? `${money(row.advance)} of it as advance` : row.breakdown}</small>
                        </td>
                        <td>
                          {row.method}
                          <small>{row.method === "Cash" ? "Cash counter" : `${row.receivingAccount}${row.reference ? ` · ${row.reference}` : ""}`}</small>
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
                    <tr><td colSpan={6}>No collections for this day yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </article>
        </div>
      ) : null}

      {toast ? <div className="toast">{toast}</div> : null}

      <p className="dpv-footnote">
        <Landmark size={13} />
        Every collection leaves one receipt number and a balanced ledger entry; a refund or reversal is its own
        admin decision with its own reason, and the money goes out the door it came in.
      </p>
    </section>
  );
}
