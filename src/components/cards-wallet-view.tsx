"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  Check,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Snowflake,
  Undo2,
  Wallet,
  X,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/biometric-devices";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./cards-wallet-view.module.css";

/**
 * Cards & Wallet — the campus spending wallet.
 *
 * Data comes from /api/cards-wallet, a ledger that is deliberately separate
 * from the fee ledger. Top-ups credit only after verification, POS debits
 * are blocked on negative balances and daily limits, refunds credit the
 * original transaction, and replacing a lost card keeps the wallet link
 * and its full history.
 */

const ENDPOINT = "/api/cards-wallet";
const STATUSES = ["All", "Active", "Frozen", "Lost", "Retired"] as const;

type Card = {
  id: number; cardRef: string; holderType: string; holderId: number;
  holderName: string; guardianName: string; campus: string; status: string;
  dailyLimit: number; balance: number; pinRequired: boolean;
  replacedFrom: number; spentToday: number;
};

type Tx = {
  id: number; cardId: number; cardRef: string; holderName: string;
  txType: string; amount: number; method: string; status: string;
  receiptNo: string; referenceId: number; note: string; createdAt: string;
};

type Payload = {
  cards: Card[]; transactions: Tx[];
  summary: { cards: number; active: number; frozen: number; outstanding: number; pendingTopups: number };
  students: { id: number; admissionNo: string; fullName: string; guardianName: string; campus: string }[];
  campuses: string[];
  canManage: boolean;
};

type ModalState =
  | { kind: "issue" }
  | { kind: "top-up" | "pos-debit"; card: Card }
  | null;

function statusTone(status: string) {
  if (status === "Active" || status === "Posted" || status === "Verified") return styles.tagGreen;
  if (status === "Frozen" || status === "Pending") return styles.tagAmber;
  if (status === "Lost" || status === "Rejected") return styles.tagRed;
  return styles.tagSlate;
}

const fmt = (value: number) => `Rs ${value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

function Field({ label, children, span = false }: { label: string; children: ReactNode; span?: boolean }) {
  return (
    <label className={local.field} style={span ? { gridColumn: "1 / -1" } : undefined}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function Dialog({ title, subtitle, onClose, children, footer }: { title: string; subtitle: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={local.modalBackdrop} onClick={onClose}>
      <div className={local.modal} role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className={local.modalHead}>
          <div><h2>{title}</h2><p>{subtitle}</p></div>
          <button className={local.closeBtn} onClick={onClose} type="button" aria-label="Close"><X size={16} /></button>
        </div>
        <div className={local.modalBody}>{children}</div>
        {footer ? <div className={local.modalFoot}>{footer}</div> : null}
      </div>
    </div>
  );
}

export default function CardsWalletView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<(typeof STATUSES)[number]>("All");
  const [openCardId, setOpenCardId] = useState<number | null>(null);

  const [modal, setModal] = useState<ModalState>(null);
  const [formError, setFormError] = useState("");
  const [issueDraft, setIssueDraft] = useState({ studentId: "", dailyLimit: "3000", pinRequired: true });
  const [amountDraft, setAmountDraft] = useState({ amount: "", method: "", note: "" });

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const payload = (await api(ENDPOINT)) as Payload;
      setData((prev) => ({ ...payload, canManage: payload.canManage ?? prev?.canManage ?? false }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Wallet data could not be loaded.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (payload: Record<string, unknown>, closeDialog = false, message?: string) => {
    setBusy(true);
    setError("");
    try {
      const response = (await api(ENDPOINT, { method: "POST", body: JSON.stringify(payload) })) as Payload & { message?: string };
      setData((prev) => ({ ...response, canManage: response.canManage ?? prev?.canManage ?? false }));
      notify(response.message ?? message ?? "Saved.");
      if (closeDialog) setModal(null);
    } catch (err) {
      const text = err instanceof Error ? err.message : "The action could not be completed.";
      setError(text);
      notify(text, "bad");
    } finally {
      setBusy(false);
    }
  };

  const filteredCards = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.cards ?? []).filter((card) => {
      if (statusFilter !== "All" && card.status !== statusFilter) return false;
      if (campus && card.campus && card.campus !== campus) return false;
      if (!term) return true;
      return `${card.cardRef} ${card.holderName} ${card.guardianName} ${card.campus}`.toLowerCase().includes(term);
    });
  }, [data, search, statusFilter, campus]);

  const openCardTxs = useMemo(
    () => (data?.transactions ?? []).filter((tx) => tx.cardId === openCardId),
    [data, openCardId],
  );

  const summary = data?.summary;
  const metrics = [
    { label: "Cards issued", value: summary?.cards ?? 0, icon: CreditCard },
    { label: "Active", value: summary?.active ?? 0, icon: CheckCircle2 },
    { label: "Outstanding value", value: summary ? fmt(summary.outstanding) : "—", icon: Wallet },
    { label: "Pending top-ups", value: summary?.pendingTopups ?? 0, icon: ClipboardList },
  ];

  const submitIssue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!issueDraft.studentId) return setFormError("Choose the student this card belongs to.");
    await run({ kind: "issue-card", studentId: Number(issueDraft.studentId), dailyLimit: Number(issueDraft.dailyLimit) || 0, pinRequired: issueDraft.pinRequired }, true);
  };

  const submitAmount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!modal || (modal.kind !== "top-up" && modal.kind !== "pos-debit")) return;
    const amount = Number(amountDraft.amount);
    if (!amount || amount <= 0) return setFormError("Enter an amount greater than zero.");
    if (modal.kind === "top-up" && !amountDraft.method.trim()) return setFormError("Enter the top-up method.");
    await run(
      modal.kind === "top-up"
        ? { kind: "top-up", cardId: modal.card.id, amount, method: amountDraft.method.trim(), note: amountDraft.note.trim() }
        : { kind: "pos-debit", cardId: modal.card.id, amount, note: amountDraft.note.trim() },
      true,
    );
  };

  const openAmount = (kind: "top-up" | "pos-debit", card: Card) => {
    setFormError("");
    setAmountDraft({ amount: "", method: "", note: "" });
    setModal({ kind, card });
  };

  const canManage = data?.canManage ?? false;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Wallet size={16} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className={base.primary} disabled={!canManage || loading} onClick={() => { setFormError(""); setIssueDraft({ studentId: "", dailyLimit: "3000", pinRequired: true }); setModal({ kind: "issue" }); }} type="button">
              <Plus size={15} /> Issue Card
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><CreditCard size={44} /></div><span><ClipboardList size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Wallet summary">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}><span><Icon size={17} aria-hidden="true" /></span><div><small>{label}</small><strong>{value}</strong></div></div>
        ))}
      </div>

      {!canManage && data ? (
        <div className={local.docNote}>
          <ShieldAlert size={15} />
          <span>You can read the wallet, but issuing cards and moving money is admin-only.</span>
        </div>
      ) : null}

      <section className={styles.panel} id="wallet-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Cardholder filters</h2>
              <p>{filteredCards.length} of {data?.cards.length ?? 0} card(s) shown{campus ? ` · ${campus}` : " · all campuses"}</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input aria-label="Search cards" onChange={(e) => setSearch(e.target.value)} placeholder="Card, holder, guardian…" value={search} />
            </label>
            <div className={styles.segmented} role="radiogroup" aria-label="Status filter">
              {STATUSES.map((status) => (
                <button key={status} type="button" role="radio" aria-checked={statusFilter === status} onClick={() => setStatusFilter(status)}>
                  {status}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Cardholder wallet</h2>
              <p>Select a card to see its ledger. Negative balances are blocked and daily limits apply.</p>
            </div>
          </div>
        </div>

        {loading ? (
          <p className={styles.empty}>Loading wallet…</p>
        ) : !filteredCards.length ? (
          <p className={styles.empty}>
            {data?.cards.length ? "No cards match these filters." : "No wallet cards yet. Issue the first card for an active student."}
          </p>
        ) : (
          <>
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead>
                  <tr><th>Card</th><th>Campus</th><th>Balance</th><th>Daily limit</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {filteredCards.map((card) => {
                    const open = openCardId === card.id;
                    return (
                      <tr key={card.id} onClick={() => setOpenCardId(open ? null : card.id)} style={{ cursor: "pointer" }}>
                        <td>
                          <b>{card.holderName}</b>
                          <small className={local.mono}>{card.cardRef}{card.guardianName ? ` · Guardian: ${card.guardianName}` : ""}{card.pinRequired ? " · PIN at POS" : ""}</small>
                        </td>
                        <td>{card.campus || "—"}</td>
                        <td><b>{fmt(card.balance)}</b></td>
                        <td>{fmt(card.dailyLimit)}<small>{fmt(card.spentToday)} spent today</small></td>
                        <td><span className={`${styles.tag} ${statusTone(card.status)}`}>{card.status}</span></td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className={local.rowActions}>
                            <button className={styles.miniBtn} disabled={!canManage || busy || card.status === "Retired"} onClick={() => openAmount("top-up", card)} type="button"><Plus size={12} /> Top-up</button>
                            <button className={styles.miniBtn} disabled={!canManage || busy || card.status !== "Active"} onClick={() => openAmount("pos-debit", card)} type="button"><Send size={12} /> POS debit</button>
                            {card.status === "Active" ? (
                              <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "freeze", cardId: card.id }, false, `${card.cardRef} frozen.`)} type="button"><Snowflake size={12} /> Freeze</button>
                            ) : null}
                            {card.status === "Frozen" ? (
                              <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "unfreeze", cardId: card.id }, false, `${card.cardRef} unfrozen.`)} type="button"><Snowflake size={12} /> Unfreeze</button>
                            ) : null}
                            {card.status !== "Retired" && card.status !== "Lost" ? (
                              <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "report-lost", cardId: card.id }, false, `${card.cardRef} marked Lost.`)} type="button"><Ban size={12} /> Report lost</button>
                            ) : null}
                            {card.status !== "Retired" ? (
                              <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "replace", cardId: card.id }, false, "Replacement card issued — balance and history carried over.")} type="button"><ArrowRightLeft size={12} /> Replace</button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {openCardId ? (
              <div className={local.tableWrap}>
                <table className={local.table}>
                  <thead><tr><th>Date</th><th>Type / receipt</th><th>Detail</th><th>Amount</th><th>Status</th><th>Actions</th></tr></thead>
                  <tbody>
                    {openCardTxs.length ? openCardTxs.map((tx) => (
                      <tr key={tx.id}>
                        <td>{tx.createdAt}</td>
                        <td><b>{tx.txType}</b><small className={local.mono}>{tx.receiptNo}{tx.referenceId ? ` · ref #${tx.referenceId}` : ""}</small></td>
                        <td>{tx.note || tx.method || "—"}</td>
                        <td className={tx.amount >= 0 ? local.credit : local.debit}>{tx.amount >= 0 ? "+" : ""}{fmt(tx.amount)}</td>
                        <td><span className={`${styles.tag} ${statusTone(tx.status)}`}>{tx.status}</span></td>
                        <td>
                          <div className={local.rowActions}>
                            {tx.status === "Pending" && tx.txType === "Top-up" ? (
                              <>
                                <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "verify-top-up", cardId: tx.cardId, txId: tx.id }, false, "Top-up verified and credited.")} type="button"><Check size={12} /> Verify</button>
                                <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "reject-top-up", cardId: tx.cardId, txId: tx.id }, false, "Top-up rejected.")} type="button"><X size={12} /> Reject</button>
                              </>
                            ) : null}
                            {tx.status === "Posted" && tx.txType !== "Refund" && tx.amount !== 0 ? (
                              <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => void run({ kind: "refund", cardId: tx.cardId, txId: tx.id }, false, "Refund credited to the original transaction.")} type="button"><Undo2 size={12} /> Refund</button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    )) : (
                      <tr><td colSpan={6}><p className={styles.empty}>No transactions on this card yet.</p></td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        )}
      </section>

      <div className={local.docNote}>
        <AlertTriangle size={15} />
        <span>Separate wallet ledger: wallet value is separate from student fee advance. It can fund fees only through an explicit transfer/allocation. Negative balances are blocked and daily limits apply.</span>
      </div>

      {modal?.kind === "issue" ? (
        <Dialog
          title="Issue card"
          subtitle="A wallet card for an active student. Balance starts at zero — top up to fund it."
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} form="cw-issue-form" type="submit"><Plus size={14} /> Issue card</button>
            </>
          )}
        >
          <form id="cw-issue-form" className={local.formGrid} onSubmit={submitIssue}>
            <Field label="Student *" span>
              <select onChange={(e) => setIssueDraft((c) => ({ ...c, studentId: e.target.value }))} value={issueDraft.studentId}>
                <option value="">Choose a student…</option>
                {(data?.students ?? []).map((student) => (
                  <option key={student.id} value={student.id}>
                    {student.fullName} — {student.admissionNo}{student.guardianName ? ` (Guardian: ${student.guardianName})` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Daily limit (Rs)">
              <input inputMode="decimal" onChange={(e) => setIssueDraft((c) => ({ ...c, dailyLimit: e.target.value }))} type="number" value={issueDraft.dailyLimit} />
            </Field>
            <label className={local.checkRow}>
              <input checked={issueDraft.pinRequired} onChange={(e) => setIssueDraft((c) => ({ ...c, pinRequired: e.target.checked }))} type="checkbox" />
              <span>PIN required at POS.</span>
            </label>
          </form>
          {formError ? <p className={local.formError}>{formError}</p> : null}
        </Dialog>
      ) : null}

      {modal?.kind === "top-up" || modal?.kind === "pos-debit" ? (
        <Dialog
          title={modal.kind === "top-up" ? `Top-up ${modal.card.cardRef}` : `POS debit ${modal.card.cardRef}`}
          subtitle={modal.kind === "top-up"
            ? "Recorded as Pending — the balance is credited only after verification."
            : `Balance ${fmt(modal.card.balance)} · limit ${fmt(modal.card.dailyLimit)} with ${fmt(modal.card.spentToday)} spent today.`}
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} form="cw-amount-form" type="submit">
                {modal.kind === "top-up" ? <Plus size={14} /> : <Send size={14} />} {modal.kind === "top-up" ? "Record top-up" : "Post debit"}
              </button>
            </>
          )}
        >
          <form id="cw-amount-form" className={local.formGrid} onSubmit={submitAmount}>
            <Field label="Amount (Rs) *">
              <input autoFocus inputMode="decimal" onChange={(e) => setAmountDraft((c) => ({ ...c, amount: e.target.value }))} type="number" value={amountDraft.amount} />
            </Field>
            {modal.kind === "top-up" ? (
              <Field label="Method *">
                <input list="cw-methods" onChange={(e) => setAmountDraft((c) => ({ ...c, method: e.target.value }))} placeholder="Online payment" value={amountDraft.method} />
                <datalist id="cw-methods"><option value="Online payment" /><option value="Cash at office" /><option value="Bank transfer" /></datalist>
              </Field>
            ) : null}
            <Field label={modal.kind === "top-up" ? "Note" : "Merchant / note"} span>
              <input onChange={(e) => setAmountDraft((c) => ({ ...c, note: e.target.value }))} placeholder={modal.kind === "top-up" ? "Optional" : "Cafeteria"} value={amountDraft.note} />
            </Field>
          </form>
          {formError ? <p className={local.formError}>{formError}</p> : null}
        </Dialog>
      ) : null}
    </section>
  );
}
