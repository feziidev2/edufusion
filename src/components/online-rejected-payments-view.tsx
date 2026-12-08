"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Bell, Copy, Phone, RefreshCw, ShieldAlert, Ticket, Type, User } from "lucide-react";
import type { PageSpec } from "@/lib/data";

type RejectedRow = {
  id: number;
  reference: string;
  familyCode: string;
  parentName: string;
  parentMobile: string;
  admissionNo: string;
  studentName: string;
  className: string;
  campus: string;
  method: string;
  amount: number;
  status: string;
  provider: string;
  providerReference: string;
  bankReference: string;
  proofNote: string;
  officeNote: string;
  failureReason: string;
  createdAt: string;
  submittedAt: string;
  invoiceNo: string | null;
  invoiceTotal: number | null;
  invoicePaid: number | null;
  invoiceStatus: string | null;
  receiptId: number | null;
};

type Tab = "gateway" | "proofs";

const TABS: Tab[] = ["gateway", "proofs"];

const TAB_LABEL: Record<Tab, string> = {
  gateway: "Gateway Failed",
  proofs: "Rejected Proofs",
};

const TAB_DESC: Record<Tab, string> = {
  gateway: "Online gateway attempts that did not go through. Dues are unchanged; provider settlement verification is required before any status change.",
  proofs: "Manual proof submissions (bank transfer / office instruction) that were rejected. Corrected proof creates a new attempt; the old row stays for audit.",
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

async function postAction(action: string, id: number, extra: Record<string, unknown> = {}) {
  return api("/api/accounting/online-rejected-payments", {
    method: "POST",
    body: JSON.stringify({ action, id, ...extra }),
  });
}

function statusChip(status: string) {
  const tone = status === "Failed" ? "red" : status === "Expired" ? "gray" : "orange";
  return `dpv-chip dpv-chip-${tone}`;
}

export default function OnlineRejectedPaymentsView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<Tab>("gateway");
  const [rows, setRows] = useState<RejectedRow[]>([]);
  const [counts, setCounts] = useState<{ gateway: number; proofs: number }>({ gateway: 0, proofs: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<number | null>(null);
  const busy = (id: number) => busyId === id;

  const [openAction, setOpenAction] = useState<{ type: string; id: number; row: RejectedRow } | null>(null);
  const [actionNote, setActionNote] = useState("");

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 7000);
  };

  const load = async () => {
    setLoading(true);
    try {
      const data = (await api(`/api/accounting/online-rejected-payments?tab=${tab}`)) as {
        rows: RejectedRow[];
        counts: { gateway: number; proofs: number };
      };
      setRows(data.rows ?? []);
      setCounts(data.counts ?? { gateway: 0, proofs: 0 });
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rejected payments could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [tab]);

  const rowForId = (id: number) => rows.find((r) => r.id === id);

  const handleAction = async (type: string, id: number) => {
    const row = rowForId(id);
    if (!row) return;
    setOpenAction({ type, id, row });
    setActionNote("");
  };

  const confirmAction = async () => {
    if (!openAction) return;
    const { type, id, row } = openAction;
    setBusyId(id);
    try {
      if (type === "request-new-proof") {
        await postAction("request-new-proof", id);
        notify(`New attempt created for ${row.reference}. The original is unchanged for audit.`);
      } else if (type === "contact-parent") {
        if (!actionNote.trim()) {
          setError("A contact note is required.");
          setBusyId(null);
          return;
        }
        await postAction("contact-parent", id, { note: actionNote });
        notify(`Parent contact logged for ${row.reference}.`);
      } else if (type === "reconcile") {
        if (!actionNote.trim()) {
          setError("Provider settlement verification note is required.");
          setBusyId(null);
          return;
        }
        await postAction("reconcile", id, { providerNote: actionNote });
        notify(`Reconciled: ${row.reference} now awaits normal verification.`);
      }
      setOpenAction(null);
      setActionNote("");
      setBusyId(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action could not be completed.");
      setBusyId(null);
    }
  };

  const countForTab = (t: Tab) => (t === "gateway" ? counts.gateway : counts.proofs);

  return (
    <section className="dpv-page">
      <div className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={load}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      {error && <div className="dpv-error"><AlertTriangle size={14} /> {error}</div>}

      <div className="dpv-tabs">
        {TABS.map((t) => {
          const active = tab === t;
          const n = countForTab(t);
          return (
            <button
              key={t}
              className={`dpv-tab ${active ? "dpv-tab-active" : ""}`}
              onClick={() => setTab(t)}
            >
              {TAB_LABEL[t]} <span className="dpv-badge">{n}</span>
            </button>
          );
        })}
      </div>

      <div className="dpv-tab-hint">{TAB_DESC[tab]}</div>

      <div className="dpv-table-wrap">
        <table className="dpv-table">
          <thead>
            <tr>
              <th>Parent</th>
              <th>Student</th>
              <th>Reference</th>
              <th>Amount</th>
              <th>Invoice</th>
              <th>Reason</th>
              <th>Status</th>
              <th>Date</th>
              <th className="dpv-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div>
                      <strong>{row.parentName || "—"}</strong><br />
                      <span className="dpv-muted">{row.parentMobile || "—"}</span>
                    </div>
                  </td>
                  <td>
                    <div>
                      <strong>{row.studentName}</strong><br />
                      <span className="dpv-muted">{row.admissionNo} · {row.className}</span>
                    </div>
                  </td>
                  <td>
                    <div className="dpv-ref">
                      {row.reference}
                      <button className="dpv-copy" title="Copy reference" onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(row.reference); notify("Reference copied."); }}>
                        <Copy size={12} />
                      </button>
                    </div>
                  </td>
                  <td><strong>PKR {money(row.amount)}</strong></td>
                  <td>
                    <div>
                      <strong>{row.invoiceNo || "—"}</strong><br />
                      <span className="dpv-muted">{row.invoiceStatus || "—"} · {money(Number(row.invoiceTotal || 0))}</span>
                    </div>
                  </td>
                  <td className="dpv-reason">{row.failureReason || "No reason recorded"}</td>
                  <td><span className={statusChip(row.status)}>{row.status}</span></td>
                  <td>{row.createdAt}</td>
                  <td className="dpv-actions">
                    <div className="dpv-actrow">
                      <button className="btn ghost" disabled={busy(row.id)} onClick={() => handleAction("request-new-proof", row.id)} title="Request new proof">
                        <Ticket size={13} /> New Proof
                      </button>
                      <button className="btn ghost" disabled={busy(row.id)} onClick={() => handleAction("contact-parent", row.id)} title="Contact parent">
                        <Phone size={13} /> Contact
                      </button>
                      <button className="btn ghost" disabled={busy(row.id) || row.method !== "Online Gateway"} onClick={() => handleAction("reconcile", row.id)} title="Reconcile after provider settlement verification">
                        <ShieldAlert size={13} /> Reconcile
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={9}>{loading ? "Loading…" : "No rejected payments found in this tab."}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="dpv-footnote">
        <User size={13} /> Failed gateway transactions are never marked Paid by a manual click. Provider settlement
        verification is required first; only then does the request enter normal verification. A corrected proof is a
        new attempt — the original row stays untouched so the audit trail is unchanged.
      </div>

      {openAction && (
        <div className="dpv-overlay" onClick={() => setOpenAction(null)}>
          <div className="dpv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dpv-modal-head">
              <Ticket size={17} />
              <div>
                <h3>{openAction.type === "request-new-proof" ? "Request New Proof" : openAction.type === "contact-parent" ? "Contact Parent" : "Reconcile Status"}</h3>
                <p className="dpv-muted">{openAction.row.reference} · {openAction.row.studentName} · PKR {money(openAction.row.amount)}</p>
              </div>
            </div>
            <div className="dpv-modal-body">
              {openAction.type === "request-new-proof" && (
                <>
                  <p>This creates a fresh payment attempt for the same student and amount.</p>
                  <p className="dpv-warn"><AlertTriangle size={13} /> The original row is never deleted or edited — it stays in place for audit. The new attempt appears as a Pending request.</p>
                </>
              )}
              {openAction.type === "contact-parent" && (
                <>
                  <p>Log what you discussed with the parent. The note is appended to the request's office history.</p>
                  <textarea
                    className="dpv-textarea"
                    placeholder="What did you discuss with the parent? (call, WhatsApp, meeting…)"
                    value={actionNote}
                    onChange={(e) => setActionNote(e.target.value)}
                    rows={3}
                  />
                </>
              )}
              {openAction.type === "reconcile" && (
                <>
                  <p>Record that you verified the provider settlement. The request moves to <strong>Pending Verification</strong> — it is not marked Paid until the normal verification flow confirms it.</p>
                  <textarea
                    className="dpv-textarea"
                    placeholder="Provider settlement reference, date, gateway confirmation…"
                    value={actionNote}
                    onChange={(e) => setActionNote(e.target.value)}
                    rows={3}
                  />
                </>
              )}
              {error && <div className="dpv-error"><AlertTriangle size={13} /> {error}</div>}
            </div>
            <div className="dpv-modal-foot">
              <button className="btn secondary" onClick={() => setOpenAction(null)}>Cancel</button>
              <button className="btn primary" disabled={busy(openAction.id)} onClick={confirmAction}>
                {busy(openAction.id) ? "Working…" : openAction.type === "request-new-proof" ? "Create New Attempt" : openAction.type === "contact-parent" ? "Log Contact" : "Record Reconciliation"}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="dpv-toast"><Bell size={14} /> {toast}</div>}
    </section>
  );
}
