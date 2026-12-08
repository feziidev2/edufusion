"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  BookOpenText,
  CheckCircle2,
  FileStack,
  Info,
  Landmark,
  Pencil,
  Plus,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
  Trash2,
  Wallet,
  XCircle,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./fee-increment-view.module.css";
import ui from "./accounts-settlement-view.module.css";

/**
 * Accounts Settlement (PRD: accounting > accounts settlement).
 *
 *   "Student/family/staff ya cashier account*, cutoff*, reason* choose >
 *    ledger reconcile > unmatched items, advance, refundable deposit aur
 *    balance inspect > proposed allocation/credit/write-off/refund/cash
 *    handover lines prepare > approver authorize > post linked entries >
 *    settlement statement. Balanced offset account required; write-off
 *    ko cash payment na dikhayein. Closed-period changes next open
 *    period mein linked adjustment se hon."
 *
 * The screen stages the same flow the API posts: reconcile the account
 * at a cutoff, inspect what it owes / holds / disagrees on with the
 * ledger, draft the settlement lines against the LIVE books, and hand
 * the settlement to an approver whose authorize posts every line's
 * linked entries under one settlement reference. An allocation rides the
 * advance (no cash receipt), a write-off debits Write-Off Expense (never
 * a cash leg), and a closed-period cutoff still posts here - described
 * as the linked adjustment carried into the open period.
 */

type ReconItem = {
  invoiceId: number;
  invoiceNo: string;
  studentName: string;
  total: number;
  paid: number;
  credits: number;
  outstanding: number;
};

type AdvanceRow = {
  advanceId: number;
  advanceNo: string;
  studentName: string;
  raw: number;
  unspent: number;
};

type Recon = {
  accountType: string;
  accountRef: string;
  accountKey: string;
  cutoff: string;
  closedPeriod: boolean;
  balance: number;
  items: ReconItem[];
  settledCount: number;
  unmatched?: (ReconItem & { status: string })[];
  advance: { unspent: number; refundable: number; rows: AdvanceRow[] };
  ledger: { position: number; advanceHeld?: number; difference?: number };
  note?: string;
};

type SettlementLine = {
  lineNo: number;
  lineType: string;
  targetInvoiceNo: string;
  targetAdvanceNo: string;
  targetRef: string;
  amount: number;
  postedResult: string;
};

type LedgerEntryRow = {
  txnType: string;
  accountCode: string;
  debit: string;
  credit: string;
  invoiceId: number | null;
  admissionNo: string | null;
  description: string;
};

type SettlementRow = {
  id: number;
  settlementNo: string;
  accountType: string;
  accountRef: string;
  accountName: string;
  campus: string;
  cutoff: string;
  offsetAccount: string;
  reason: string;
  status: string;
  totalAmount: number;
  notes: string;
  requestedBy: string;
  submittedAt: string;
  authorizedBy: string;
  authorizedAt: string;
  decisionReason: string;
  createdAt: string;
  lines: SettlementLine[];
  entries: LedgerEntryRow[];
  closedPeriod: boolean;
};

type LineDraft = {
  lineType: string;
  targetInvoiceId: number;
  targetAdvanceId: number;
  targetRef: string;
  amount: string;
};

type Listing = {
  options: {
    campuses: string[];
    students: { admissionNo: string; fullName: string; grade: string; campus: string }[];
    families: { familyCode: string; members: number }[];
    staff: { email: string; name: string; role: string }[];
    offsetAccounts: string[];
    lineTypes: string[];
  };
  rows: SettlementRow[];
  counters: { total: number; pending: number; posted: number; postedAmount: number; closedPeriodPosted: number };
  userRole: string;
};

const LINE_TYPES = ["Allocation", "Credit", "Write-Off", "Refund", "Cash Handover"] as const;

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

async function reconcileAccount(accountType: string, accountRef: string, cutoff: string) {
  const query = new URLSearchParams({ action: "reconcile", accountType, accountRef, cutoff });
  return (await api(`/api/accounts-settlement?${query}`)) as Recon;
}

function statusTone(status: string) {
  if (status === "Posted") return "green";
  if (status === "Pending Approval") return "amber";
  if (status === "Rejected") return "red";
  return "slate";
}

export default function AccountsSettlementView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 10000);
  };

  /* ---------------- the register ---------------- */
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = (await api("/api/accounts-settlement")) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settlement register could not be listed.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, []);

  const isAdmin = listing?.userRole === "admin";

  /* ---------------- the reconcile picker ---------------- */
  const [reconType, setReconType] = useState("Student");
  const [reconRef, setReconRef] = useState("");
  const [reconLabel, setReconLabel] = useState("");
  const [cutoff, setCutoff] = useState(today());
  const [recon, setRecon] = useState<Recon | null>(null);
  const [reconBusy, setReconBusy] = useState(false);

  const setAccountRef = (value: string, label: string) => {
    setReconRef(value);
    setReconLabel(label);
  };

  const runReconcile = async () => {
    if (!reconType || (!reconRef && reconType !== "Cashier")) {
      notify("Choose the account to reconcile first.");
      return;
    }
    setReconBusy(true);
    try {
      const ref = reconType === "Cashier" ? reconRef || "main counter" : reconRef;
      setRecon(await reconcileAccount(reconType, ref, cutoff));
      resetForm();
      setError("");
    } catch (err) {
      setRecon(null);
      notify(err instanceof Error ? err.message : "The account could not be reconciled.");
    } finally {
      setReconBusy(false);
    }
  };

  const round = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

  /* ---------------- the line builder ---------------- */
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [offsetAccount, setOffsetAccount] = useState("Main Bank Account");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");

  const [newType, setNewType] = useState<string>("Credit");
  const [newInvoiceId, setNewInvoiceId] = useState(0);
  const [newAdvanceId, setNewAdvanceId] = useState(0);
  const [newAmount, setNewAmount] = useState("");
  const [newTargetRef, setNewTargetRef] = useState("");

  /* what earlier draft lines already consumed, so the form never
     proposes more than the books still hold */
  const usedOutstanding = useMemo(() => {
    const invoicesUsed = new Map<number, number>();
    const advancesUsed = new Map<number, number>();
    for (const line of lines) {
      if (line.lineType === "Credit" || line.lineType === "Write-Off" || line.lineType === "Allocation") {
        invoicesUsed.set(line.targetInvoiceId, round((invoicesUsed.get(line.targetInvoiceId) || 0) + (Number(line.amount) || 0)));
      }
      if (line.lineType === "Allocation" || line.lineType === "Refund") {
        advancesUsed.set(line.targetAdvanceId, round((advancesUsed.get(line.targetAdvanceId) || 0) + (Number(line.amount) || 0)));
      }
    }
    return { invoices: invoicesUsed, advances: advancesUsed };
  }, [lines]);

  const needInvoice = newType === "Credit" || newType === "Write-Off" || newType === "Allocation";
  const needAdvance = newType === "Allocation" || newType === "Refund";

  const invoiceAvailable = (id: number) =>
    round((recon?.items.find((item) => item.invoiceId === id)?.outstanding || 0) - (usedOutstanding.invoices.get(id) || 0));
  const advanceAvailable = (id: number) =>
    round((recon?.advance.rows.find((row) => row.advanceId === id)?.unspent || 0) - (usedOutstanding.advances.get(id) || 0));

  const addLineDisabled =
    reconBusy ||
    (needInvoice && !newInvoiceId) ||
    (needAdvance && !newAdvanceId) ||
    !(Number(newAmount) > 0);

  const addLine = () => {
    const amount = round(Number(newAmount) || 0);
    if (amount <= 0) {
      notify("The line amount must be more than zero.");
      return;
    }
    if (needInvoice) {
      const available = invoiceAvailable(newInvoiceId);
      if (amount > available + 0.005) {
        notify(`That invoice owes only PKR ${money(available)} left of its balance after the lines above.`);
        return;
      }
    }
    if (needAdvance) {
      const available = advanceAvailable(newAdvanceId);
      if (amount > available + 0.005) {
        notify(`That advance holds only PKR ${money(available)} unspent after the lines above.`);
        return;
      }
    }
    if (newType === "Cash Handover") {
      const available = round(recon?.balance || 0);
      const used = round(lines.filter((l) => l.lineType === "Cash Handover").reduce((sum, l) => sum + (Number(l.amount) || 0), 0));
      if (amount > round(available - used) + 0.005) {
        notify(`Only PKR ${money(round(available - used))} of collected cash is still in hand.`);
        return;
      }
    }
    setLines((prev) => [
      ...prev,
      {
        lineType: newType,
        targetInvoiceId: needInvoice ? newInvoiceId : 0,
        targetAdvanceId: needAdvance ? newAdvanceId : 0,
        targetRef: newTargetRef,
        amount: String(amount),
      },
    ]);
    setNewAmount("");
    setNewTargetRef("");
    setNewInvoiceId(0);
    setNewAdvanceId(0);
  };

  const linesTotal = round(lines.reduce((sum, line) => sum + (Number(line.amount) || 0), 0));

  /* ---------------- save the draft ---------------- */
  const [editingId, setEditingId] = useState<number | null>(null);

  const resetForm = (keepRecon = true) => {
    setEditingId(null);
    setLines([]);
    setReason("");
    setNotes("");
    setOffsetAccount("Main Bank Account");
    setNewInvoiceId(0);
    setNewAdvanceId(0);
    setNewAmount("");
    setNewTargetRef("");
    if (!keepRecon) {
      setRecon(null);
      setReconRef("");
      setReconLabel("");
    }
  };

  const submitDraft = async (submitAfter: boolean) => {
    if (!recon) {
      notify("Reconcile the account first - the lines are drawn against its live books.");
      return;
    }
    if (!lines.length) {
      notify("Prepare at least one settlement line.");
      return;
    }
    if (!reason.trim()) {
      notify("Write the reason - every settlement carries one.");
      return;
    }
    setBusy(true);
    try {
      const payload = {
        accountType: recon.accountType,
        accountRef: recon.accountRef,
        cutoff: recon.cutoff,
        offsetAccount,
        reason,
        notes,
        lines: lines.map((line) => ({
          lineType: line.lineType,
          targetInvoiceId: line.targetInvoiceId,
          targetAdvanceId: line.targetAdvanceId,
          targetRef: line.targetRef,
          amount: Number(line.amount) || 0,
        })),
      };
      if (editingId) {
        const data = (await api("/api/accounts-settlement", {
          method: "POST",
          body: JSON.stringify({ kind: "edit", id: editingId, ...payload }),
        })) as { message: string };
        notify(data.message);
      } else {
        const data = (await api("/api/accounts-settlement", {
          method: "POST",
          body: JSON.stringify({ kind: "create", ...payload }),
        })) as { message: string };
        notify(data.message);
        if (submitAfter) {
          const created = data as unknown as { id: number };
          const submitted = (await api("/api/accounts-settlement", {
            method: "POST",
            body: JSON.stringify({ kind: "submit", id: created.id }),
          })) as { message: string };
          notify(submitted.message);
        }
      }
      if (submitAfter && !editingId) {
        /* submitted fresh - form resets */
        resetForm();
      } else {
        resetForm(true);
      }
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The settlement could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (kind: string, id: number, reasonText = "") => {
    setBusy(true);
    try {
      const data = (await api("/api/accounts-settlement", {
        method: "POST",
        body: JSON.stringify({ kind, id, reason: reasonText }),
      })) as { message: string };
      notify(data.message);
      setBusy(false);
      resetForm(true);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The action failed.");
      setBusy(false);
    }
  };

  const startEdit = async (row: SettlementRow) => {
    setReconBusy(true);
    try {
      const books = await reconcileAccount(row.accountType, row.accountRef, row.cutoff);
      const withTargets = row.lines.map((line) => ({
        lineType: line.lineType,
        targetInvoiceId: books.items.find((item) => item.invoiceNo === line.targetInvoiceNo)?.invoiceId ?? 0,
        targetAdvanceId: books.advance.rows.find((advance) => advance.advanceNo === line.targetAdvanceNo)?.advanceId ?? 0,
        targetRef: line.targetRef || "",
        amount: String(line.amount),
      }));
      resetForm();
      setRecon(books);
      setReconType(row.accountType);
      setAccountRef(row.accountRef, row.accountName);
      setCutoff(row.cutoff);
      setEditingId(row.id);
      setOffsetAccount(row.offsetAccount);
      setReason(row.reason);
      setNotes(row.notes || "");
      setLines(withTargets);
      requestAnimationFrame(() => document.getElementById("settlement-draft")?.scrollIntoView({ block: "start" }));
    } catch (err) {
      notify(err instanceof Error ? err.message : "The draft account could not be reconciled.");
    } finally {
      setReconBusy(false);
    }
  };

  /* ---------------- the statement ---------------- */
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [rejectFor, setRejectFor] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const accountOptions = useMemo(() => {
    if (!listing) return { students: [], families: [], staff: [] };
    return {
      students: listing.options.students,
      families: listing.options.families,
      staff: listing.options.staff,
    };
  }, [listing]);

  const counters = listing?.counters;
  const missingDraftTargets = lines.some((line) => (
    (["Allocation", "Credit", "Write-Off"].includes(line.lineType) && !line.targetInvoiceId)
    || (["Allocation", "Refund"].includes(line.lineType) && !line.targetAdvanceId)
  ));
  const metrics = [
    { label: "Settlements", value: counters?.total, tone: "violet", Icon: FileStack },
    { label: "Pending approval", value: counters?.pending, tone: "amber", Icon: AlertTriangle },
    { label: "Posted amount", value: counters && `PKR ${money(counters.postedAmount)}`, tone: "mint", Icon: Wallet },
    { label: "Closed-period postings", value: counters?.closedPeriodPosted, tone: "blue", Icon: Landmark },
  ];
  const cashAccount = recon?.accountType === "Cashier";
  const ledgerDifference = recon?.ledger.difference;
  const unmatched = recon?.unmatched ?? [];

  return (
    <section className={`${styles.page} ${ui.page}`}>
      <header className={`${styles.hero} ${ui.hero}`}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>{page.title}</h1>
          <p>Reconcile an account, prepare settlement lines, and review posted entries.</p>
        </div>
        <div aria-hidden="true" className={ui.heroArt}><span><Scale size={34} strokeWidth={1.5} /></span></div>
        <button className={`btn secondary ${styles.refresh}`} disabled={loading} onClick={() => load()} type="button">
          <RefreshCw size={15} /> Refresh
        </button>
      </header>

      <section aria-label="Settlement summary" className={styles.metrics}>
        {metrics.map(({ label, value, tone, Icon }) => (
          <article className={`${styles.metric} ${ui.metric}`} data-tone={tone} key={label}>
            <span className={styles.metricIcon}><Icon size={17} /></span>
            <div><strong>{value ?? "—"}</strong><h2>{label}</h2></div>
          </article>
        ))}
      </section>

      {error && <p className={styles.feedback} data-tone="error" role="alert"><AlertTriangle size={15} />{error}</p>}
      {toast && <p className={styles.feedback} role="status"><Info size={15} />{toast}</p>}

      <section className={styles.panel} aria-labelledby="settlement-reconcile">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><BookOpenText size={18} /></span>
          <div>
            <h2 id="settlement-reconcile">Reconcile an account</h2>
            <p>Check open items and ledger balances at a cutoff date.</p>
          </div>
        </div>
        <form className={`${styles.fields} ${ui.accountFields}`} onSubmit={(event) => { event.preventDefault(); void runReconcile(); }}>
          <label>
            <span>Account type</span>
            <select
              disabled={reconBusy}
              onChange={(e) => {
                setReconType(e.target.value);
                setReconRef("");
                setReconLabel("");
              }}
              value={reconType}
            >
              <option value="Student">Student account</option>
              <option value="Family">Family account</option>
              <option value="Staff">Staff account</option>
              <option value="Cashier">Cashier account</option>
            </select>
          </label>
          <label>
            <span>Account *</span>
            {reconType === "Student" ? (
              <select
                disabled={reconBusy}
                onChange={(e) => {
                  const pick = accountOptions.students.find((s) => s.admissionNo === e.target.value);
                  setAccountRef(e.target.value, pick ? `${pick.fullName} · ${pick.grade}` : "");
                }}
                value={reconRef}
              >
                <option value="">Choose the student…</option>
                {accountOptions.students.map((student) => (
                  <option key={student.admissionNo} value={student.admissionNo}>
                    {student.fullName} · {student.grade} · {student.admissionNo}
                  </option>
                ))}
              </select>
            ) : reconType === "Family" ? (
              <select disabled={reconBusy} onChange={(e) => setAccountRef(e.target.value, `Family ${e.target.value}`)} value={reconRef}>
                <option value="">Choose the family…</option>
                {accountOptions.families.map((family) => (
                  <option key={family.familyCode} value={family.familyCode}>
                    {family.familyCode} · {family.members} student(s)
                  </option>
                ))}
              </select>
            ) : reconType === "Staff" ? (
              <select
                disabled={reconBusy}
                onChange={(e) => {
                  const pick = accountOptions.staff.find((s) => s.email === e.target.value);
                  setAccountRef(e.target.value, pick ? `${pick.name} · ${pick.role}` : "");
                }}
                value={reconRef}
              >
                <option value="">Choose the staff member…</option>
                {accountOptions.staff.map((staff) => (
                  <option key={staff.email} value={staff.email}>
                    {staff.name} · {staff.role}
                  </option>
                ))}
              </select>
            ) : (
              <input
                disabled={reconBusy}
                onChange={(e) => setAccountRef(e.target.value, e.target.value)}
                placeholder="e.g. main counter / cashier email"
                type="text"
                value={reconRef}
              />
            )}
            {reconLabel ? <small className={ui.fieldNote}>{reconLabel}</small> : null}
          </label>
          <label>
            <span>Cutoff date *</span>
            <input disabled={reconBusy} onChange={(e) => setCutoff(e.target.value)} max={today()} type="date" value={cutoff} />
          </label>
          <button className="btn primary" disabled={reconBusy || !cutoff || (!reconRef && reconType !== "Cashier")} type="submit">
            <BookOpenText size={15} />{reconBusy ? "Reconciling…" : "Reconcile"}
          </button>
        </form>
      </section>

      {recon && (
        <div className={ui.workspace}>
          <section className={styles.panel} aria-labelledby="settlement-ledger">
            <div className={styles.panelHeading}>
              <span className={styles.panelIcon}><Scale size={18} /></span>
              <div>
                <h2 id="settlement-ledger">Ledger snapshot</h2>
                <p>{recon.accountKey} · Cutoff {recon.cutoff}</p>
              </div>
            </div>
            {recon.closedPeriod && (
              <p className={styles.feedback} data-tone="warning"><Landmark size={15} />Closed-period cutoff. Authorized entries post in the open period as linked adjustments.</p>
            )}
            <dl className={ui.balances}>
              <div>
                <dt>{cashAccount ? "Cash collected after handovers" : "Open balance"}</dt>
                <dd>PKR {money(recon.balance)}</dd>
                {!cashAccount && <small>{recon.items.length} open · {recon.settledCount} settled</small>}
              </div>
              {!cashAccount && (
                <div>
                  <dt>Unspent advance</dt>
                  <dd>PKR {money(recon.advance.unspent)}</dd>
                  <small>Refundable deposit · PKR {money(recon.advance.refundable)}</small>
                </div>
              )}
              <div>
                <dt>{cashAccount ? "Cash ledger" : "Fee receivable ledger"}</dt>
                <dd>PKR {money(recon.ledger.position)}</dd>
                {!cashAccount && <small>Advance held · PKR {money(recon.ledger.advanceHeld ?? 0)}</small>}
              </div>
            </dl>
            {typeof ledgerDifference === "number" && (
              <p className={styles.feedback} data-tone={ledgerDifference ? "warning" : undefined}>
                {ledgerDifference ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
                {recon.note || (ledgerDifference ? `Ledger difference · PKR ${money(Math.abs(ledgerDifference))}` : "Ledger and documents agree.")}
              </p>
            )}
            {!cashAccount && (
              <div className={ui.ledgerLists}>
                <details className={styles.batchDetails} open={recon.items.length > 0}>
                  <summary>Open invoices · {recon.items.length}</summary>
                  {recon.items.length ? (
                    <ul>
                      {recon.items.map((item) => (
                        <li className={ui.ledgerRow} key={item.invoiceId}>
                          <div><b>{item.invoiceNo}</b><small>{item.studentName}</small></div>
                          <strong>PKR {money(item.outstanding)} due</strong>
                          <small>Total {money(item.total)} · Paid {money(item.paid)} · Credits {money(item.credits)}</small>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={ui.muted}>No open invoices at this cutoff.</p>}
                </details>
                {recon.advance.rows.length > 0 && (
                  <details className={styles.batchDetails}>
                    <summary>Advance records · {recon.advance.rows.length}</summary>
                    <ul>
                      {recon.advance.rows.map((row) => (
                        <li className={ui.ledgerRow} key={row.advanceId}>
                          <div><b>{row.advanceNo}</b><small>{row.studentName}</small></div>
                          <strong>PKR {money(row.unspent)} unspent</strong>
                          <small>Received · PKR {money(row.raw)}</small>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {unmatched.length > 0 && (
                  <details className={styles.batchDetails}>
                    <summary>Unmatched invoices · {unmatched.length}</summary>
                    <ul>
                      {unmatched.map((item) => (
                        <li className={ui.ledgerRow} key={item.invoiceId}>
                          <div><b>{item.invoiceNo}</b><small>{item.studentName} · {item.status}</small></div>
                          <strong>PKR {money(item.outstanding)}</strong>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </section>

          <section className={styles.panel} aria-labelledby="settlement-draft">
            <div className={styles.panelHeading}>
              <span className={styles.panelIcon}><Pencil size={17} /></span>
              <div>
                <h2 id="settlement-draft">{editingId ? "Edit settlement draft" : "Prepare settlement"}</h2>
                <p>{editingId ? `Draft #${editingId} · Saving replaces its lines.` : "Choose a line type and add each amount against the reconciled account."}</p>
              </div>
            </div>
            <div className={`${styles.fields} ${ui.lineFields}`}>
              <label>
                <span>Line type</span>
                <select
                  onChange={(e) => {
                    setNewType(e.target.value);
                    setNewInvoiceId(0);
                    setNewAdvanceId(0);
                  }}
                  value={newType}
                >
                  {LINE_TYPES.map((type) => (
                    <option
                      disabled={type === "Cash Handover" && recon.accountType !== "Cashier"}
                      key={type}
                      value={type}
                    >
                      {type}
                      {type === "Cash Handover" && recon.accountType !== "Cashier" ? " (cashier only)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {needInvoice ? (
                <label>
                  <span>Open invoice</span>
                  <select onChange={(e) => setNewInvoiceId(Number(e.target.value) || 0)} value={newInvoiceId}>
                    <option value={0}>Choose the invoice…</option>
                    {recon.items.map((item) => {
                      const left = invoiceAvailable(item.invoiceId);
                      return (
                        <option disabled={left <= 0.005} key={item.invoiceId} value={item.invoiceId}>
                          {item.invoiceNo} · owes {money(item.outstanding)}
                          {left !== item.outstanding ? ` · ${money(left)} still free` : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}
              {needAdvance ? (
                <label>
                  <span>Advance</span>
                  <select onChange={(e) => setNewAdvanceId(Number(e.target.value) || 0)} value={newAdvanceId}>
                    <option value={0}>Choose the advance…</option>
                    {recon.advance.rows.map((row) => {
                      const left = advanceAvailable(row.advanceId);
                      return (
                        <option disabled={left <= 0.005} key={row.advanceId} value={row.advanceId}>
                          {row.advanceNo} · unspent {money(row.unspent)}
                          {left !== row.unspent ? ` · ${money(left)} still free` : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}
              {newType === "Cash Handover" ? (
                <label>
                  <span>Reference (optional)</span>
                  <input onChange={(e) => setNewTargetRef(e.target.value)} placeholder="e.g. day-end counter handover" type="text" value={newTargetRef} />
                </label>
              ) : null}
              <label>
                <span>Amount (PKR) *</span>
                <input min={0} step="0.01" onChange={(e) => setNewAmount(e.target.value)} type="number" value={newAmount} />
                <small className={ui.fieldNote}>
                  {needInvoice && newInvoiceId
                    ? `max ${money(invoiceAvailable(newInvoiceId))}`
                    : needAdvance && newAdvanceId
                      ? `max ${money(advanceAvailable(newAdvanceId))}`
                      : newType === "Cash Handover"
                        ? `max ${money(round(recon.balance - lines.filter((l) => l.lineType === "Cash Handover").reduce((sum, l) => sum + (Number(l.amount) || 0), 0)))}`
                        : ""}
                </small>
              </label>
              <div className={ui.addAction}>
                <button className="btn secondary" disabled={addLineDisabled} onClick={addLine} type="button">
                  <Plus size={14} />
                  Add line
                </button>
              </div>
            </div>
            {lines.length > 0 && (
              <ul className={ui.draftLines}>
                {lines.map((line, index) => {
                  const invoice = recon.items.find((item) => item.invoiceId === line.targetInvoiceId);
                  const advance = recon.advance.rows.find((row) => row.advanceId === line.targetAdvanceId);
                  const target = [invoice?.invoiceNo, advance?.advanceNo, line.targetRef].filter(Boolean).join(" · ");
                  return (
                    <li key={`${line.lineType}-${index}`}>
                      <div><b>{line.lineType}</b>{target && <small>{target}</small>}</div>
                      <strong>PKR {money(Number(line.amount))}</strong>
                      <button aria-label={`Remove ${line.lineType} line ${index + 1}`} className="btn secondary" onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))} type="button">
                        <Trash2 size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {missingDraftTargets && (
              <p className={styles.feedback} data-tone="warning">
                <AlertTriangle size={15} />A saved target is unavailable at this cutoff. Remove the affected line before saving.
              </p>
            )}
            <div className={ui.total}><span>Draft total</span><strong>PKR {money(linesTotal)}</strong></div>
            <div className={styles.fields}>
              <label>
                <span>Offset account</span>
                <select onChange={(e) => setOffsetAccount(e.target.value)} value={offsetAccount}>
                  {(listing?.options.offsetAccounts ?? []).map((account) => <option key={account}>{account}</option>)}
                </select>
              </label>
              <label>
                <span>Reason *</span>
                <input onChange={(e) => setReason(e.target.value)} placeholder="e.g. Unused advance returned" type="text" value={reason} />
              </label>
              <label className={ui.full}>
                <span>Notes <small>(optional)</small></span>
                <input onChange={(e) => setNotes(e.target.value)} placeholder="Context for the approver" type="text" value={notes} />
              </label>
            </div>
            <p className={styles.hint}><ShieldCheck size={15} />Authorization posts the linked ledger entries.</p>
            <div className={ui.actions}>
              <button className="btn secondary" disabled={busy} onClick={() => resetForm()} type="button">Clear</button>
              <button className={`btn ${editingId ? "primary" : "secondary"}`} disabled={busy || missingDraftTargets || !reason.trim() || !lines.length} onClick={() => submitDraft(false)} type="button">
                {editingId ? "Save changes" : "Save draft"}
              </button>
              {!editingId && (
                <button className="btn primary" disabled={busy || !reason.trim() || !lines.length} onClick={() => submitDraft(true)} type="button">
                  <Send size={14} /> Save &amp; submit for approval
                </button>
              )}
            </div>
          </section>
        </div>
      )}

      <section className={styles.panel} aria-labelledby="settlement-register">
        <div className={styles.panelHeading}>
          <span className={styles.panelIcon}><FileStack size={18} /></span>
          <div>
            <h2 id="settlement-register">Settlement register</h2>
            <p>Review drafts, approvals, and linked ledger entries.</p>
          </div>
        </div>
        {listing?.rows.length ? (
          <div className={ui.register}>
            {listing.rows.map((row) => (
              <article className={`${styles.batchCard} ${ui.record}`} data-expanded={expandedId === row.id} key={row.id}>
                <div className={styles.batchHead}>
                  <div><h3>{row.settlementNo}</h3><p>{row.accountName} · {row.accountType}</p></div>
                  <span className={styles.badge} data-tone={statusTone(row.status)}>{row.status}</span>
                </div>
                <dl className={ui.recordMeta}>
                  <div><dt>Cutoff</dt><dd>{row.cutoff}</dd></div>
                  <div><dt>Settlement total</dt><dd>PKR {money(row.totalAmount)}</dd></div>
                </dl>
                <p>{row.reason}</p>
                {row.closedPeriod && <span className={styles.badge} data-tone="amber">Closed-period adjustment</span>}
                {row.status === "Posted" && <p className={ui.approval}><BadgeCheck size={13} />Posted {row.authorizedAt} · {row.authorizedBy}</p>}
                {row.status === "Rejected" && row.decisionReason && <p className={styles.feedback} data-tone="error">{row.decisionReason}</p>}

                <div className={ui.actions}>
                  <button aria-expanded={expandedId === row.id} className="btn secondary" disabled={busy} onClick={() => setExpandedId(expandedId === row.id ? null : row.id)} type="button">
                    <FileStack size={14} /> {expandedId === row.id ? "Hide statement" : "View statement"}
                  </button>
                  {row.status === "Draft" && (
                    <>
                      <button className="btn secondary" disabled={busy || reconBusy} onClick={() => startEdit(row)} type="button"><Pencil size={13} /> Edit</button>
                      {isAdmin && <button className="btn secondary" disabled={busy} onClick={() => act("discard", row.id)} type="button"><Trash2 size={13} /> Discard</button>}
                      <button className="btn primary" disabled={busy} onClick={() => act("submit", row.id)} type="button"><Send size={13} /> Submit</button>
                    </>
                  )}
                  {row.status === "Pending Approval" && isAdmin && (
                    <>
                      <button className="btn primary" disabled={busy} onClick={() => act("authorize", row.id)} type="button"><ShieldCheck size={13} /> Authorize</button>
                      <button className="btn secondary" disabled={busy} onClick={() => { setRejectFor(row.id); setRejectReason(""); }} type="button"><XCircle size={13} /> Reject</button>
                    </>
                  )}
                </div>
                {rejectFor === row.id && (
                  <div className={`${styles.fields} ${ui.rejection}`}>
                    <label><span>Rejection reason</span><input onChange={(e) => setRejectReason(e.target.value)} type="text" value={rejectReason} /></label>
                    <div className={ui.actions}>
                      <button className="btn secondary" onClick={() => setRejectFor(null)} type="button">Cancel</button>
                      <button className="btn primary" disabled={busy || !rejectReason.trim()} onClick={() => { void act("reject", row.id, rejectReason.trim()); setRejectFor(null); setRejectReason(""); }} type="button">Confirm rejection</button>
                    </div>
                  </div>
                )}
                {expandedId === row.id && (
                  <div className={ui.statement}>
                    <div>
                      <h4>Settlement statement</h4>
                      <p>{row.accountRef} · {row.campus} · Offset account {row.offsetAccount}</p>
                      <p>Requested {row.submittedAt || row.createdAt}{row.requestedBy && ` · ${row.requestedBy}`}</p>
                      {row.notes && <p>{row.notes}</p>}
                    </div>
                    <div>
                      <h4>Settlement lines</h4>
                      <ul className={ui.statementList}>
                        {row.lines.map((line) => (
                          <li className={ui.ledgerRow} key={line.lineNo}>
                            <div>
                              <b>{line.lineNo}. {line.lineType}</b>
                              <small>{[line.targetInvoiceNo, line.targetAdvanceNo, line.targetRef].filter(Boolean).join(" · ")}</small>
                            </div>
                            <strong>PKR {money(line.amount)}</strong>
                            <small>{row.status === "Posted" ? line.postedResult || "Posted" : "Awaiting posting"}</small>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h4>Linked ledger entries</h4>
                      {row.entries.length ? (
                        <ul className={ui.statementList}>
                          {row.entries.map((entry, index) => (
                            <li className={ui.ledgerRow} key={index}>
                              <b>{entry.accountCode}</b>
                              <strong>{Number(entry.debit) ? `Debit ${money(Number(entry.debit))}` : `Credit ${money(Number(entry.credit))}`}</strong>
                              <small>{entry.description}</small>
                            </li>
                          ))}
                        </ul>
                      ) : <p>Ledger entries appear after authorization.</p>}
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : (
          <p className={styles.empty}>{loading ? "Loading settlements…" : error ? "The register could not be loaded." : "No settlements yet. Reconcile an account to prepare one."}</p>
        )}
      </section>
    </section>
  );
}
