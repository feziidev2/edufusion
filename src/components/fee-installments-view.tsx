"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  BadgeCheck,
  BellRing,
  CalendarClock,
  CircleSlash,
  FileSignature,
  Paperclip,
  ShieldCheck,
  Trash2,
  Undo2,
  UserRound,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Fee Installments (PRD: accounting > fee installments).
 *
 *   "Issued unpaid invoice select > installment count*, dates* aur
 *    amounts* enter > sum remaining balance se match > authorized
 *    approval > schedule save. Original total unchanged; installment
 *    reminders apni due dates par. Paid installments edit na hon;
 *    schedule revision history ho. Overdue reporting installment due
 *    dates follow kare, poore future balance ko overdue na bole."
 *
 * The screen keeps the sum honest against the remaining balance, keeps
 * the money that already landed on a line out of the editor's hands,
 * and keeps every version of the plan as the history.
 */

type Candidate = {
  id: number;
  invoiceNo: string;
  studentName: string;
  className: string;
  campus: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
  scheduleVersion: number | null;
  scheduleStatus: string | null;
};

type InvoiceCard = {
  id: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  familyCode: string;
  campus: string;
  sessionName: string;
  issueDate: string;
  dueDate: string;
  total: number;
  paid: number;
  outstanding: number;
  status: string;
};

type ScheduleLine = { id: number; seq: number; dueDate: string; amount: number; paid: number; status: string };

type DraftLine = { dueDate: string; amount: string; locked: boolean; status: string; paid: number };

type HistoryRow = {
  id: number;
  version: number;
  status: string;
  lineCount: number;
  originalTotal: string;
  balanceTotal: string;
  approvedBy: string;
  approvedAt: string;
  note: string;
  createdBy: string;
  createdAt: string;
  lines: ScheduleLine[];
  canDelete: boolean;
  restoresVersion: number | null;
  requiresDueDate: boolean;
};

type Detail = {
  invoice: InvoiceCard;
  schedule: HistoryRow | null;
  lines: ScheduleLine[];
  history: HistoryRow[];
  canDecide: boolean;
  today: string;
};

type TrackerLine = ScheduleLine & {
  scheduleId: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  invoiceId: number;
};

type Tracker = {
  date: string;
  today: string;
  canDecide: boolean;
  groups: { overdue: TrackerLine[]; dueToday: TrackerLine[]; thisWeek: TrackerLine[]; later: TrackerLine[] };
  counts: { schedules: number; overdue: number; dueToday: number; thisWeek: number; later: number; remindersToday: number };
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

function addMonthsIso(isoDate: string, months: number) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1 + months, d));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

export default function FeeInstallmentsView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"schedules" | "tracker">("schedules");
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 4800);
  };

  /* ---------------- choosing the invoice ---------------- */
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ invoice: InvoiceCard; version: HistoryRow } | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const openDeleteDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  /* ---------------- the draft editor ---------------- */
  const [rows, setRows] = useState<DraftLine[]>([]);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);

  /* ---------------- the tracker half ---------------- */
  const [tracker, setTracker] = useState<Tracker | null>(null);
  const [trackerDate, setTrackerDate] = useState(todayIso());

  const search = async () => {
    if (!query.trim()) return notify("Type an invoice, admission number or name.");
    try {
      const data = (await api(`/api/fee-installments?search=${encodeURIComponent(query.trim())}`)) as { candidates: Candidate[] };
      setCandidates(data.candidates);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Nothing matched.");
    }
  };

  const openInvoice = async (invoiceId: number) => {
    try {
      const data = (await api(`/api/fee-installments?invoice=${invoiceId}`)) as Detail;
      setDetail(data);
      setRows([]);
      setNote("");
      setEditing(false);
      setError("");
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That invoice could not open.");
    }
  };

  // fresh plan: the whole bill split evenly (with the paid prefix repeated the
  // save reconstructs paid + remaining, so the lines walk the invoice total)
  const startFresh = (count: number) => {
    if (!detail) return;
    const n = Math.max(1, Math.min(count, 36));
    const per = Math.floor((detail.invoice.total / n) * 100) / 100;
    const built: DraftLine[] = [];
    let left = detail.invoice.total;
    for (let i = 0; i < n; i += 1) {
      const amount = i === n - 1 ? left : per;
      left = Math.round((left - amount) * 100) / 100;
      built.push({ dueDate: addMonthsIso(todayIso(), i + 1), amount: amount.toFixed(2), locked: false, status: "", paid: 0 });
    }
    setRows(built);
    setEditing(true);
  };

  // revision: the paid prefix repeats, the tail is the editor's business
  const startRevise = () => {
    if (!detail?.schedule) return;
    setRows(
      detail.schedule.lines.map((line) => ({
        dueDate: line.dueDate,
        amount: line.amount.toFixed(2),
        locked: line.paid > 0.005,
        status: line.status,
        paid: line.paid,
      })),
    );
    setEditing(true);
  };

  const draftSum = rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const totalTarget = detail ? detail.invoice.total : 0;
  const sumMatches = Math.abs(draftSum - totalTarget) <= 0.005;

  const saveDraft = async () => {
    if (!detail) return notify("Open an invoice first.");
    setBusy(true);
    try {
      const data = (await api("/api/fee-installments", {
        method: "POST",
        body: JSON.stringify({
          kind: "draft",
          invoiceId: detail.invoice.id,
          lines: rows.map((row) => ({ dueDate: row.dueDate, amount: Number(row.amount) })),
          note,
        }),
      })) as { message: string };
      notify(data.message);
      setEditing(false);
      await openInvoice(detail.invoice.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The schedule could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const approve = async (scheduleId: number) => {
    setBusy(true);
    try {
      const data = (await api("/api/fee-installments", {
        method: "POST",
        body: JSON.stringify({ kind: "approve", scheduleId }),
      })) as { message: string };
      notify(data.message);
      await openInvoice(detail!.invoice.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The approval could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const deleteVersion = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!deleteTarget || busy) return;
    const { invoice, version } = deleteTarget;
    const invoiceId = invoice.id;
    const fields = new FormData(event.currentTarget);
    const reason = String(fields.get("reason") ?? "").trim();
    const originalDueDate = fields.get("originalDueDate") || undefined;
    if (!reason) {
      setDeleteError("Enter a reason for deleting this version.");
      return;
    }

    setDeleteError("");
    setBusy(true);
    try {
      const data = (await api("/api/fee-installments", {
        method: "DELETE",
        body: JSON.stringify({ invoiceId, scheduleId: version.id, reason, originalDueDate }),
      })) as { message: string };
      setDeleteTarget(null);
      notify(data.message);
      const updated = await openInvoice(invoiceId);
      if (updated) {
        setCandidates((current) => current.map((candidate) => candidate.id === invoiceId ? {
          ...candidate,
          dueDate: updated.invoice.dueDate,
          scheduleVersion: updated.schedule?.version ?? null,
          scheduleStatus: updated.schedule?.status ?? null,
        } : candidate));
      } else {
        setDetail(null);
      }
      await refreshTracker();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "The schedule could not be deleted.");
    } finally {
      setBusy(false);
    }
  };

  const setRow = (index: number, patch: Partial<DraftLine>) => {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const addRow = () => {
    if (!rows.length) return;
    setRows((current) => {
      const last = current[current.length - 1];
      return [...current, { dueDate: addMonthsIso(last.dueDate, 1), amount: "", locked: false, status: "", paid: 0 }];
    });
  };

  const dropRow = (index: number) => {
    if (rows[index].locked) return notify("A paid installment cannot be dropped.");
    setRows((current) => current.filter((_, i) => i !== index));
  };

  /* ---------------- tracker ---------------- */
  useEffect(() => {
    let active = true;
    api(`/api/fee-installments?date=${trackerDate}`)
      .then((data) => {
        if (active) setTracker(data as Tracker);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "The tracker could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [trackerDate]);

  const refreshTracker = async () => {
    try {
      const data = (await api(`/api/fee-installments?date=${trackerDate}`)) as Tracker;
      setTracker(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The tracker could not be loaded.");
    }
  };

  const remind = async (installmentId: number) => {
    try {
      const data = (await api("/api/fee-installments", {
        method: "POST",
        body: JSON.stringify({ kind: "remind", installmentId }),
      })) as { message: string };
      notify(data.message);
      refreshTracker();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The reminder could not be queued.");
    }
  };

  const trackerGroups: { key: string; title: string; tone: string; lines: TrackerLine[] }[] = [
    { key: "overdue", title: "Overdue", tone: "dpv-chip-red", lines: tracker?.groups.overdue ?? [] },
    { key: "dueToday", title: "Due today", tone: "dpv-chip-green", lines: tracker?.groups.dueToday ?? [] },
    { key: "thisWeek", title: "Next 7 days", tone: "dpv-chip-blue-fiv", lines: tracker?.groups.thisWeek ?? [] },
    { key: "later", title: "Later", tone: "dpv-total-empty", lines: tracker?.groups.later ?? [] },
  ];

  return (
    <section className="dpv-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
      </section>

      <section className="metric-grid" aria-label="Installments summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon">
              {index === 0 ? (
                <FileSignature size={18} />
              ) : index === 1 ? (
                <CircleSlash size={18} />
              ) : index === 2 ? (
                <CalendarClock size={18} />
              ) : (
                <BellRing size={18} />
              )}
            </div>
            <span>{metric.label}</span>
            <strong>
              {index === 0
                ? tracker?.counts.schedules ?? 0
                : index === 1
                  ? tracker?.counts.overdue ?? 0
                  : index === 2
                    ? tracker?.counts.thisWeek ?? 0
                    : tracker?.counts.remindersToday ?? 0}
            </strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Fee installment sections">
        <button className={tab === "schedules" ? "active" : ""} onClick={() => setTab("schedules")} type="button">
          <FileSignature size={14} /> Schedules
        </button>
        <button className={tab === "tracker" ? "active" : ""} onClick={() => setTab("tracker")} type="button">
          <CalendarClock size={14} /> Tracker &amp; Reminders
        </button>
      </div>

      {tab === "schedules" ? (
        <>
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Find the issued, unpaid invoice</h2>
              <small>Search by invoice number, admission number or student name.</small>
            </div>
            <div className="dpv-search">
              <input
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") search();
                }}
                placeholder="e.g. INV-2026-0002 or EF-2026-0001"
                value={query}
              />
              <button className="btn primary" onClick={search} type="button">Search</button>
            </div>
            <div className="dpv-table-wrap cpv-margin">
              <table className="dpv-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Student</th>
                    <th>Due</th>
                    <th>Outstanding</th>
                    <th>Plan on it</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.length ? (
                    candidates.map((candidate) => (
                      <tr key={candidate.id}>
                        <td><b>{candidate.invoiceNo}</b><small>{candidate.className}</small></td>
                        <td>{candidate.studentName}<small>{candidate.campus}</small></td>
                        <td>{candidate.dueDate}<small>{candidate.status}</small></td>
                        <td><b>{money(candidate.outstanding)}</b><small>{`total ${money(candidate.total)} · paid ${money(candidate.paid)}`}</small></td>
                        <td>
                          {candidate.scheduleStatus ? (
                            <span className="dpv-chip dpv-chip-green">{`v${candidate.scheduleVersion} ${candidate.scheduleStatus}`}</span>
                          ) : (
                            <small>none yet</small>
                          )}
                        </td>
                        <td><button className="btn secondary" disabled={busy} onClick={() => openInvoice(candidate.id)} type="button">Open</button></td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan={6}>Search to list the unpaid invoices.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {detail ? (
            <div className="dpv-cols">
              <div className="advanced-search dpv-left">
                <div className="advanced-search-head">
                  <h2>{editing ? "Plan the installments" : "Installment plan"}</h2>
                  <small>Sum must match the remaining balance; the invoice total never changes.</small>
                </div>

                {editing ? (
                  <>
                    <div className="dpv-table-wrap">
                      <table className="dpv-table">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Due date <b>*</b></th>
                            <th>Amount <b>*</b></th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row, index) => (
                            <tr key={index} className={row.locked ? "fiv-locked" : ""}>
                              <td>{index + 1}{row.locked ? <span className="dpv-chip dpv-chip-green">paid</span> : null}</td>
                              <td><input disabled={row.locked} onChange={(event) => setRow(index, { dueDate: event.target.value })} type="date" value={row.dueDate} /></td>
                              <td><input disabled={row.locked} onChange={(event) => setRow(index, { amount: event.target.value })} type="number" step="0.01" value={row.amount} /></td>
                              <td>
                                {row.paid > 0.005 ? <small className="dpv-warn">{`${money(row.paid)} already on it`}</small> : (
                                  <button className="btn secondary" onClick={() => dropRow(index)} type="button"><Undo2 size={12} /></button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="dpv-strip cpv-margin">
                      {detail.invoice.paid <= 0.005 ? (
                        <button className="btn secondary" onClick={() => startFresh(rows.length + 1)} type="button">Add installment</button>
                      ) : null}
                      <button className="btn secondary" onClick={addRow} type="button">Extend last</button>
                      <span className={sumMatches ? "dpv-strip-clear" : "dpv-strip-arrears"}>
                        {sumMatches
                          ? `Sum ${money(draftSum)} matches the bill total ${money(totalTarget)} (paid ${money(detail.invoice.paid)} + remaining ${money(detail.invoice.outstanding)})`
                          : `Sum ${money(draftSum)} ≠ bill total ${money(totalTarget)}`}
                      </span>
                    </div>
                    <div className="dpv-grid cpv-margin">
                      <label className="dpv-wide">
                        <span>Note</span>
                        <input onChange={(event) => setNote(event.target.value)} placeholder="e.g. parent requested 3 monthly parts" value={note} />
                      </label>
                    </div>
                    <div className="dpv-grid">
                      {detail.invoice.paid <= 0.005 ? (
                        <label>
                          <span>Regenerate evenly</span>
                          <input
                            onChange={(event) => {
                              const count = Number(event.target.value);
                              if (count >= 2 && count <= 36) startFresh(count);
                            }}
                            placeholder="count"
                            type="number"
                            value=""
                          />
                        </label>
                      ) : (
                        <p className="dpv-hint"><CircleSlash size={13} />Money is already on the line(s) - the paid prefix carries over; edit the tail only.</p>
                      )}
                    </div>
                    <div className="student-form-actions dpv-actions">
                      <button className="btn primary" disabled={busy || !sumMatches || !rows.length} onClick={saveDraft} type="button">
                        <Paperclip size={14} />Save for approval
                      </button>
                      <button className="btn secondary" onClick={() => setEditing(false)} type="button">Close editor</button>
                      <small><ShieldCheck size={12} />Saving is only a draft; an admin approves it.</small>
                    </div>
                  </>
                ) : (
                  <>
                    {detail.schedule ? (
                      <div className="dpv-table-wrap">
                        <table className="dpv-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              <th>Due date</th>
                              <th>Amount</th>
                              <th>Covered</th>
                              <th>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detail.schedule.lines.map((line) => (
                              <tr key={line.id}>
                                <td>{line.seq}</td>
                                <td>{line.dueDate}</td>
                                <td><b>{money(line.amount)}</b></td>
                                <td>{money(line.paid)}</td>
                                <td>
                                  <span className={`dpv-chip ${line.status === "Paid" ? "dpv-chip-green" : line.status === "Partial" ? "dpv-chip-red" : "dpv-chip-gray"}`}>{line.status}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                          <tfoot>
                            <tr>
                              <td colSpan={2}><b>{`Plan v${detail.schedule.version} · ${detail.schedule.status}`}</b></td>
                              <td><b>{money(detail.schedule.lines.reduce((sum, line) => sum + line.amount, 0))}</b></td>
                              <td colSpan={2}><small>{detail.schedule.approvedBy ? `approved by ${detail.schedule.approvedBy}` : "awaiting approval"}</small></td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    ) : (
                      <p className="dpv-hint"><CalendarClock size={13} />No installment plan on this invoice yet.</p>
                    )}
                    <div className="student-form-actions dpv-actions cpv-margin">
                      {detail.schedule?.status === "Approved" ? (
                        <button className="btn primary" onClick={startRevise} type="button"><FileSignature size={14} />Revise schedule</button>
                      ) : null}
                      {detail.schedule?.status === "Pending Approval" ? (
                        <>
                          <button className="btn primary" disabled={busy || !detail.canDecide} onClick={() => approve(detail.schedule!.id)} type="button">
                            <ShieldCheck size={14} />Approve v{detail.schedule.version}
                          </button>
                          {!detail.canDecide ? <small><ShieldCheck size={12} />Approval needs the admin permission.</small> : null}
                          <button className="btn secondary" onClick={startRevise} type="button"><FileSignature size={14} />Edit draft</button>
                        </>
                      ) : null}
                      {!detail.schedule ? (
                        <button className="btn primary" onClick={() => startFresh(3)} type="button"><Paperclip size={14} />New schedule (3 parts)</button>
                      ) : null}
                    </div>
                  </>
                )}
              </div>

              <article className="records-table-card dpv-right">
                <div className="advanced-search-head">
                  <h2>{detail.invoice.invoiceNo}</h2>
                  <small>{`${detail.invoice.studentName} · ${detail.invoice.className} · ${detail.invoice.campus}`}</small>
                </div>
                <div className="dpv-strip">
                  <span><BadgeCheck size={13} />{detail.invoice.admissionNo}</span>
                  <span><UserRound size={13} />{detail.invoice.familyCode ? `Family ${detail.invoice.familyCode}` : "No family linked"}</span>
                </div>
                <div className="dpv-receipt-body cpv-margin">
                  <div className="dpv-receipt-row"><span>Original total</span><b>{money(detail.invoice.total)} — stays as issued</b></div>
                  <div className="dpv-receipt-row"><span>Received</span><b>{money(detail.invoice.paid)}</b></div>
                  <div className="dpv-receipt-row"><span>Remaining balance</span><b>{money(detail.invoice.outstanding)}</b></div>
                  <div className="dpv-receipt-row"><span>Present due date</span><b>{detail.invoice.dueDate}</b></div>
                  <div className="dpv-receipt-row"><span>Status</span><b>{detail.invoice.status}</b></div>
                </div>

                <h3 className="cpv-h3">Revision history</h3>
                {detail.history.length ? (
                  <div className="dpv-table-wrap">
                    <table className="dpv-table dpv-installment-history">
                      <thead>
                        <tr>
                          <th>Version</th>
                          <th>Status</th>
                          <th>Plan</th>
                          <th>By</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.history.map((row) => (
                          <tr key={row.id}>
                            <td>
                              <b>v{row.version}</b>
                              {row.canDelete && (
                                <button
                                  aria-label={`Delete schedule v${row.version}`}
                                  className="btn danger"
                                  disabled={busy || editing}
                                  onClick={() => {
                                    setDeleteError("");
                                    setDeleteTarget({ invoice: detail.invoice, version: row });
                                  }}
                                  type="button"
                                >
                                  <Trash2 size={13} />Delete
                                </button>
                              )}
                            </td>
                            <td><span className={`dpv-chip ${row.status === "Approved" ? "dpv-chip-green" : row.status === "Pending Approval" ? "dpv-chip-red" : "dpv-chip-gray"}`}>{row.status}</span></td>
                            <td>
                              <b>{money(Number(row.balanceTotal))}</b>
                              <small>{`${row.lineCount} installment(s) · saved ${row.createdAt}${row.approvedAt ? ` · approved ${row.approvedAt}` : ""}`}</small>
                            </td>
                            <td>
                              <small>{row.approvedBy || row.createdBy}{row.note ? ` · ${row.note}` : ""}</small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="dpv-hint"><Wallet size={13} />No revisions yet.</p>
                )}
              </article>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === "tracker" ? (
        <div className="dpv-report">
          <div className="advanced-search">
            <div className="advanced-search-head">
              <h2>Installment tracker</h2>
              <div className="dpv-report-date">
                <label>
                  <span>Day</span>
                  <input min="2000-01-01" onChange={(event) => setTrackerDate(event.target.value)} type="date" value={trackerDate} />
                </label>
              </div>
            </div>
            <p className="dpv-hint">
              <CircleSlash size={13} />
              Overdue follows each installment&apos;s own due date - the future balance stays future.
            </p>
          </div>

          {trackerGroups.map((group) => (
            <article className="records-table-card" key={group.key}>
              <div className="advanced-search-head">
                <h2>{group.title}</h2>
                <span className={`dpv-chip ${group.tone}`}>{`${group.lines.length} line(s)`}</span>
              </div>
              <div className="dpv-table-wrap">
                <table className="dpv-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Invoice</th>
                      <th>Student</th>
                      <th>Due</th>
                      <th>Amount</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.lines.length ? (
                      group.lines.map((line) => (
                        <tr key={`${line.scheduleId}-${line.seq}`}>
                          <td>{line.seq}</td>
                          <td><b>{line.invoiceNo}</b><small>{line.className}</small></td>
                          <td>{line.studentName}<small>{line.admissionNo}</small></td>
                          <td>{line.dueDate}{line.status === "Partial" ? <small className="dpv-warn">{`${money(line.paid)} already on it`}</small> : null}</td>
                          <td><b>{money(line.amount - line.paid)}</b><small>{`of ${money(line.amount)}`}</small></td>
                          <td>
                            <button className="btn secondary" onClick={() => remind(line.id)} type="button">
                              <BellRing size={13} />Remind
                            </button>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={6}>Nothing here.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      {deleteTarget && (
        <dialog
          aria-labelledby="installment-delete-title"
          className="fee-installment-delete-dialog"
          onCancel={(event) => { if (busy) event.preventDefault(); }}
          onClose={() => setDeleteTarget(null)}
          ref={openDeleteDialog}
        >
          <form className="xml-modal form-modal" onSubmit={deleteVersion}>
            <div className="xml-modal-head">
              <div>
                <h2 id="installment-delete-title">Delete installment schedule v{deleteTarget.version.version}?</h2>
                <p>{deleteTarget.invoice.invoiceNo}</p>
              </div>
            </div>
            <div className="form-modal-body student-form">
              {deleteTarget.version.restoresVersion ? (
                <p>Version v{deleteTarget.version.restoresVersion} will become active again.</p>
              ) : deleteTarget.version.status === "Approved" ? (
                <p>The invoice’s original due date will be restored.</p>
              ) : null}
              <label>
                Reason for deletion
                <textarea disabled={busy} maxLength={255} name="reason" required rows={3} />
              </label>
              {deleteTarget.version.requiresDueDate && (
                <label>
                  Original invoice due date
                  <input disabled={busy} min="1000-01-01" name="originalDueDate" required type="date" />
                </label>
              )}
              {deleteError && <div className="form-message error" role="alert">{deleteError}</div>}
            </div>
            <div className="xml-modal-foot">
              <button className="btn secondary" disabled={busy} onClick={() => setDeleteTarget(null)} type="button">Cancel</button>
              <button className="btn danger" disabled={busy} type="submit">{busy ? "Deleting…" : "Delete schedule"}</button>
            </div>
          </form>
        </dialog>
      )}

      {toast ? <div className="toast">{toast}</div> : null}

      <p className="dpv-footnote">
        <ShieldCheck size={13} />
        A plan always sums to the remaining balance; paid lines repeat untouched revision after revision;
        the due date follows the earliest unpaid installment, and reminders go out on those dates.
      </p>
    </section>
  );
}
