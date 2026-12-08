"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Link2,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-admit-cards-wa-view.module.css";

/**
 * Exam Management > Send Admit Cards Via WA.
 *
 * issued cards > consented guardians > secure link / template message >
 * send > batch log with honest failed state. Revoked or expired links stop
 * resolving; a card regenerated at a newer timetable revision resolves as
 * REVISED for the guardian.
 *
 * Visual layer: a WhatsApp-green dispatch console with a chat-bubble hero,
 * recipient roster, compose desk, send log and a live link inspector.
 */

type Exam = { id: number; examNo: string; name: string; examType: string; className: string; sectionNames: string; term: string; assessmentDate: string; status: string; cardsTotal: number };
type Recipient = {
  cardId: number; studentId: number; admissionNo: string; fullName: string; section: string; rollNumber: string;
  verifyCode: string; status: string; cardRevision: number; outdated: boolean;
  guardianName: string; guardianMobile: string; eligible: boolean; reason: string;
};
type Batch = {
  id: number; batchNo: string; examId: number; examNo: string; examName: string; className: string; assessmentDate: string;
  messageKind: string; templateBody: string; recipientCount: number; skippedCount: number; queuedCount: number;
  sentCount: number; failedCount: number; revokedCount: number; createdBy: string; createdAt: string;
};
type WaMessage = {
  id: number; cardId: number; fullName: string; admissionNo: string; section: string; rollNumber: string;
  guardianName: string; guardianMobile: string; cardRevision: number; body: string; hasLink: boolean;
  linkExpiresAt: string; status: string; skipReason: string; error: string; sentAt: string;
};
type ExamEvent = { event: string; actor: string; note: string; createdAt: string };

type Detail = { exam: Exam; recipients: Recipient[]; batches: Batch[]; events: ExamEvent[] };
type LinkResult = { ok: boolean; label: string; card?: { studentName: string; verifyCode: string; timetableRevision: number; revised: boolean; cardRevisionAtSend: number } };

const MESSAGE_KINDS = ["Message", "Document"] as const;
const STEPS = ["Select exam", "Consent", "Compose", "Send", "Log"];
const PLACEHOLDERS = ["guardian_name", "student_name", "exam", "class", "date", "verify_code", "link", "school"];

export default function ExamAdmitCardsWaView({ page }: { page: PageSpec }) {
  const [exams, setExams] = useState<Exam[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [summary, setSummary] = useState({ exams: 0, batches: 0, sent: 0, skipped: 0 });
  const [skipDefaults, setSkipDefaults] = useState<Record<string, string>>({});
  const [provider, setProvider] = useState("");
  const [providerReady, setProviderReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 14000);
  }, []);
  const dismissToast = () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast(null);
  };
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const [examId, setExamId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [messageKind, setMessageKind] = useState<(typeof MESSAGE_KINDS)[number]>(MESSAGE_KINDS[0]);
  const [body, setBody] = useState("");
  const [expiryDays, setExpiryDays] = useState(14);
  const [openBatch, setOpenBatch] = useState<{ batch: Batch; messages: WaMessage[] } | null>(null);
  const [busy, setBusy] = useState(false);

  /* link inspector uses the same resolver the guardian's browser hits */
  const [linkInput, setLinkInput] = useState("");
  const [linkResult, setLinkResult] = useState<LinkResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/exam-management/send-admit-cards-via-wa", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Data could not be loaded.");
      const d = payload as {
        exams: Exam[]; batches: Batch[]; summary: typeof summary; skipDefaults: Record<string, string>;
        provider: string; providerReady: boolean; userRole: string;
      };
      setExams(d.exams);
      setBatches(d.batches);
      setSummary(d.summary);
      setSkipDefaults(d.skipDefaults);
      setProvider(d.provider);
      setProviderReady(d.providerReady);
      setIsAdmin(d.userRole === "admin");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openDetail = useCallback(async (id: string, kind = messageKind) => {
    setOpenBatch(null);
    if (!id) return setDetail(null);
    try {
      const response = await fetch(`/api/exam-management/send-admit-cards-via-wa?examId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The exam could not be loaded.");
      const d = payload as Detail & { skipDefaults: Record<string, string> };
      setDetail({ exam: d.exam, recipients: d.recipients, batches: d.batches, events: d.events });
      setSkipDefaults(d.skipDefaults);
      setBody(d.skipDefaults[kind] || "");
    } catch (err) {
      notify(err instanceof Error ? err.message : "The exam could not be loaded.", "bad");
    }
  }, [messageKind, notify]);

  const openBatchDetail = useCallback(async (batch: Batch) => {
    try {
      const response = await fetch(`/api/exam-management/send-admit-cards-via-wa?batchId=${batch.id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The batch could not be loaded.");
      setOpenBatch({ batch, messages: (payload as { messages: WaMessage[] }).messages });
      window.setTimeout(() => document.getElementById("wa-batch-messages")?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 120);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The batch could not be loaded.", "bad");
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    await load();
    if (examId) await openDetail(examId);
    if (openBatch) await openBatchDetail(openBatch.batch);
  }, [examId, load, openDetail, openBatch, openBatchDetail]);

  const act = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const response = await fetch("/api/exam-management/send-admit-cards-via-wa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error((result as { error?: string }).error || "Action failed.");
      notify((result as { message?: string }).message || "Done.");
      await load();
      if (examId) await openDetail(examId);
      if (openBatch) await openBatchDetail(openBatch.batch);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const chooseKind = (kind: (typeof MESSAGE_KINDS)[number]) => {
    setMessageKind(kind);
    setBody(skipDefaults[kind] || "");
  };

  /* top-bound the expiry with a functional stepper — a typed 999 would
     otherwise be sent and only silently clamped on the server */
  const bumpExpiry = (delta: number) => setExpiryDays((v) => Math.min(90, Math.max(1, v + delta)));

  const send = async () => {
    if (!examId) return notify("Select an exam first.", "bad");
    const eligible = detail?.recipients.filter((r) => r.eligible) ?? [];
    if (!eligible.length) return notify("No eligible recipients — verify consented guardians and up-to-date cards.", "bad");
    await act({
      kind: "send",
      examId: Number(examId),
      messageKind,
      body,
      expiryDays,
      cardIds: eligible.map((r) => r.cardId),
    });
  };

  const inspectLink = async () => {
    const token = linkInput.trim();
    if (!token) return notify("Enter a link token to inspect.", "bad");
    try {
      const response = await fetch(`/api/exam-management/send-admit-cards-via-wa?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) {
        setLinkResult({ ok: false, label: (payload as { error?: string }).error || "This link is not active." });
      } else {
        const c = (payload as { card: NonNullable<NonNullable<LinkResult>["card"]> }).card;
        setLinkResult({
          ok: true,
          label: c.revised ? `REVISED — card updated (r${c.cardRevisionAtSend} → r${c.timetableRevision})` : `Active card · revision r${c.timetableRevision}`,
          card: c,
        });
      }
    } catch {
      notify("Link lookup failed.", "bad");
    }
  };

  const eligibleCount = detail?.recipients.filter((r) => r.eligible).length ?? 0;
  const skippedCount = detail?.recipients.filter((r) => !r.eligible).length ?? 0;
  const shownBatches = detail ? detail.batches : batches;
  const flowStep = openBatch ? 4 : detail && shownBatches.length ? 3 : detail ? 2 : 0;

  return (
    <section className={`dpv-page ${styles.page}`}>
      {/* ---------------------------------------------------------- hero */}
      <div className={styles.hero}>
        <span className={styles.bubbleA} />
        <span className={styles.bubbleB} />
        <span className={styles.bubbleC} />
        <div className={styles.heroInner}>
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}><span className={styles.pulse} />{page.module}</p>
            <h1>{page.title}</h1>
            <p className={styles.subtitle}>{page.subtitle}</p>
            <div className={styles.heroActions}>
              <button className={styles.heroBtnLight} disabled={loading} onClick={() => void refreshAll()} type="button">
                <RefreshCw size={15} className={loading ? styles.spin : ""} />
                Refresh data
              </button>
              <button
                className={styles.heroBtnGhost}
                onClick={() => document.getElementById("wa-exams")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                type="button"
              >
                Pick an exam
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
          <div className={styles.heroStats}>
            {[
              { label: "Card exams", value: summary.exams, icon: MessageCircle, tone: "teal" },
              { label: "Batches", value: summary.batches, icon: Send, tone: "green" },
              { label: "Sent", value: summary.sent, icon: CheckCircle2, tone: "violet" },
              { label: "Skipped", value: summary.skipped, icon: ShieldAlert, tone: "orange" },
            ].map((s) => (
              <div className={`${styles.stat} ${styles[`stat_${s.tone}`]}`} key={s.label}>
                <s.icon size={16} />
                <b>{s.value}</b>
                <small>{s.label}</small>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------ flow strip */}
      <ol className={styles.flow}>
        {STEPS.map((label, i) => (
          <li className={i === flowStep ? styles.flowActive : i < flowStep ? styles.flowDone : ""} key={label}>
            <span className={styles.flowNum}>{i < flowStep ? "✓" : i + 1}</span>
            <span>{label}</span>
          </li>
        ))}
      </ol>

      {error ? <div className={`form-message error ${styles.flash}`} role="alert"><AlertTriangle size={15} />{error}</div> : null}
      {toast ? (
        <div className={`form-message ${toast.tone === "bad" ? "error" : "saved"} ${styles.flash}`} role="status">
          {toast.tone === "bad" ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
          <span>{toast.text}</span>
          <button className={styles.flashX} onClick={dismissToast} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      <div className={`fiv-basis-banner ${styles.rules}`}>
        <CheckCircle2 size={17} />
        <div>
          <b>Admit card WhatsApp rules.</b>
          <small>
            Recipients come only from the exam&apos;s issued cards — consented guardians with a mobile and no opt-out. Outdated cards
            are refused until regenerated. Document kind issues a secure expiring link; revoked or expired links stop resolving, and
            a card regenerated at a newer timetable revision resolves clearly labelled REVISED. Sends stay honest: without a live
            transport every dispatch is logged as Failed, never a fake Sent.
          </small>
        </div>
      </div>

      {/* --------------------------------------------------- provider state */}
      <div className={`${styles.provider} ${providerReady ? styles.providerLive : styles.providerOff}`}>
        <span className={styles.providerIcon}>{providerReady ? <Link2 size={17} /> : <ShieldAlert size={17} />}</span>
        <div>
          <b>{providerReady ? `Gateway "${provider || "configured"}" is registered` : "WhatsApp provider not configured"}</b>
          <small>
            {providerReady
              ? "Transport is not wired yet — sends stay Failed until the gateway is live (never a fake Sent)."
              : "Configure the gateway under Settings → WhatsApp Settings, then retry batches."}
          </small>
        </div>
        <span className={styles.providerChip}>{providerReady ? "REGISTERED" : "NOT CONFIGURED"}</span>
      </div>

      {/* --------------------------------------------- link inspector panel */}
      <section className={styles.panel} id="wa-link-check">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>00</span>
            <div><h2>Link inspector</h2><p>Resolve a guardian link exactly as their browser would — live, revoked or REVISED.</p></div>
          </div>
        </div>
        <div className={styles.linkRow}>
          <div className={styles.linkField}>
            <Link2 size={15} />
            <input
              aria-label="Link token"
              onChange={(e) => { setLinkInput(e.target.value); setLinkResult(null); }}
              placeholder="Paste the token from a Document message…"
              value={linkInput}
            />
          </div>
          <button className={styles.btnGhost} disabled={busy} onClick={() => void inspectLink()} type="button">
            <ShieldAlert size={14} />
            Inspect link
          </button>
          {linkResult ? (
            <div className={`${styles.linkResult} ${linkResult.ok ? styles.linkOk : styles.linkBad}`}>
              {linkResult.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
              <div>
                <b>{linkResult.label}</b>
                {linkResult.card ? <small>{linkResult.card.studentName} · {linkResult.card.verifyCode}</small> : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* --------------------------------------- step 1 · exam with cards */}
      <section className={styles.panel} id="wa-exams">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div><h2>Select exam with issued cards</h2><p>Only exams that already have admit cards can be dispatched.</p></div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.chip} ${styles.chipTeal}`}>Card exams<b>{summary.exams}</b></span>
            <span className={`${styles.chip} ${styles.chipViolet}`}>Batches<b>{summary.batches}</b></span>
            <span className={`${styles.chip} ${styles.chipGreen}`}>Sent<b>{summary.sent}</b></span>
            <span className={`${styles.chip} ${styles.chipOrange}`}>Skipped<b>{summary.skipped}</b></span>
          </div>
        </div>
        <div className="dpv-table-wrap">
          <table className="dpv-table">
            <thead><tr><th>Exam</th><th>Class</th><th>Date</th><th>Cards</th><th /></tr></thead>
            <tbody>
              {exams.length ? exams.map((e) => (
                <tr className={examId === String(e.id) ? styles.rowSelected : ""} key={e.id}>
                  <td><b>{e.name}</b><small>{e.examNo} · {e.examType} · {e.term || "—"}</small></td>
                  <td><small>{e.className} ({e.sectionNames})</small></td>
                  <td><small>{e.assessmentDate || "—"}</small></td>
                  <td><small>{e.cardsTotal}</small></td>
                  <td>
                    <button
                      className={`${styles.btnGhost} ${styles.btnTiny}`}
                      onClick={() => { const id = String(e.id); setExamId(id); void openDetail(id); }}
                      type="button"
                    >
                      <MessageCircle size={12} />
                      {examId === String(e.id) ? "Loaded" : "Open"}
                    </button>
                  </td>
                </tr>
              )) : (
                <tr><td className={styles.empty} colSpan={5}>{loading ? "Loading…" : "No exams with issued admit cards — generate cards first."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------- step 2 · consent roster + compose + send */}
      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{detail.exam.name} — consented guardians &amp; send</h2>
                <p>{detail.exam.className} ({detail.exam.sectionNames}) · {detail.exam.assessmentDate || "no date"}</p>
              </div>
            </div>
            <div className={styles.chipRow}>
              <span className={`${styles.chip} ${styles.chipGreen}`}>Eligible<b>{eligibleCount}</b></span>
              <span className={`${styles.chip} ${styles.chipOrange}`}>Skipped<b>{skippedCount}</b></span>
            </div>
          </div>

          {skippedCount ? (
            <div className={styles.callout}>
              <ShieldAlert size={16} />
              <div><b>{skippedCount} recipient(s) will be skipped.</b><small>Reasons are recorded per message: fee hold, outdated card, or missing/opted-out guardian mobile.</small></div>
            </div>
          ) : null}

          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead><tr><th>Student</th><th>Guardian</th><th>Card</th><th>Consent</th><th>Note</th></tr></thead>
              <tbody>
                {detail.recipients.length ? detail.recipients.map((r) => (
                  <tr key={r.cardId}>
                    <td><b>{r.fullName}</b><small>{r.admissionNo} · {r.section} · roll {r.rollNumber || "—"}</small></td>
                    <td><small>{r.guardianName || "—"}<br />{r.guardianMobile || "—"}</small></td>
                    <td>
                      <span className={`${styles.miniChip} ${r.status === "Hold" ? styles.miniOrange : styles.miniGreen}`}>
                        {r.status === "Hold" ? "FEE HOLD" : r.status.toUpperCase()}
                      </span>
                      <small>{r.verifyCode} · r{r.cardRevision}</small>
                      {r.outdated ? <small className={styles.dangerText}>outdated</small> : null}
                    </td>
                    <td><span className={`${styles.miniChip} ${r.eligible ? styles.miniGreen : styles.miniOrange}`}>{r.eligible ? "Consented" : "No"}</span></td>
                    <td><small>{r.reason || "—"}</small></td>
                  </tr>
                )) : (
                  <tr><td className={styles.empty} colSpan={5}>No issued cards for this exam.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className={styles.composeGrid}>
            <div className={styles.composeCard}>
              <span className={styles.policyLabel}>Message kind</span>
              <div className={styles.segmented} role="radiogroup" aria-label="Message kind">
                {MESSAGE_KINDS.map((k) => (
                  <button
                    aria-checked={messageKind === k}
                    className={messageKind === k ? styles.on : ""}
                    key={k}
                    onClick={() => chooseKind(k)}
                    role="radio"
                    type="button"
                  >
                    {k}
                  </button>
                ))}
              </div>
              <span className={`${styles.policyLabel} ${styles.expiryLabel}`}>Link expiry (days, Document kind)</span>
              <div className={styles.stepper}>
                <button aria-label="Fewer days" disabled={expiryDays <= 1} onClick={() => bumpExpiry(-1)} type="button"><Minus size={13} /></button>
                <b>{expiryDays}</b>
                <button aria-label="More days" disabled={expiryDays >= 90} onClick={() => bumpExpiry(1)} type="button"><Plus size={13} /></button>
              </div>
              <small className={styles.hint}>1–90 days, bounded before send.</small>
            </div>
            <label className={styles.composeCard}>
              <span className={styles.policyLabel}>Message body</span>
              <textarea onChange={(e) => setBody(e.target.value)} rows={4} value={body} />
              <span className={styles.placeholders}>
                {PLACEHOLDERS.map((p) => <code key={p}>{`{${p}}`}</code>)}
              </span>
            </label>
          </div>

          <div className={styles.actionRow}>
            <button className={styles.btnPrimary} disabled={busy || !eligibleCount} onClick={() => void send()} type="button">
              <Send size={14} />
              Send to {eligibleCount} consented guardian(s)
            </button>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------- steps 3–4 · send log */}
      {shownBatches.length ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>03</span>
              <div><h2>Send batches &amp; log</h2><p>Every dispatch is recorded — failed sends stay failed, never dressed up.</p></div>
            </div>
          </div>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead><tr><th>Batch</th><th>Kind</th><th>Sent / Failed</th><th>Skipped / Revoked</th><th>By</th><th /></tr></thead>
              <tbody>
                {shownBatches.map((b) => (
                  <tr className={openBatch?.batch.id === b.id ? styles.rowSelected : ""} key={b.id}>
                    <td><b>{b.batchNo}</b><small>{b.examName} · {b.createdAt}</small></td>
                    <td><small>{b.messageKind}</small></td>
                    <td>
                      <span className={`${styles.miniChip} ${styles.miniGreen}`}>{b.sentCount} sent</span>{" "}
                      <span className={`${styles.miniChip} ${styles.miniRed}`}>{b.failedCount} failed</span>
                    </td>
                    <td><small>{b.skippedCount} / {b.revokedCount}</small></td>
                    <td><small>{b.createdBy}</small></td>
                    <td>
                      <div className={styles.actionRowTight}>
                        <button className={`${styles.btnGhost} ${styles.btnTiny}`} onClick={() => void openBatchDetail(b)} type="button">
                          Messages
                        </button>
                        {b.failedCount ? (
                          <button className={`${styles.btnGhost} ${styles.btnTiny}`} disabled={busy} onClick={() => void act({ kind: "retry", batchId: b.id })} type="button">
                            <RotateCcw size={12} />
                            Retry failed
                          </button>
                        ) : null}
                        {b.revokedCount < b.sentCount + b.queuedCount + b.failedCount ? (
                          <button className={`${styles.btnGhost} ${styles.btnTiny}`} disabled={busy} onClick={() => void act({ kind: "revoke", batchId: b.id })} type="button">
                            <Ban size={12} />
                            Revoke links
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {openBatch ? (
            <div className={styles.messagePanel} id="wa-batch-messages">
              <div className={styles.messageHead}>
                <b>{openBatch.batch.batchNo} — messages</b>
                <small>{openBatch.messages.length} record(s) · {openBatch.batch.messageKind}</small>
              </div>
              <div className="dpv-table-wrap">
                <table className="dpv-table">
                  <thead><tr><th>Student</th><th>Guardian</th><th>Card / revision</th><th>Link</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {openBatch.messages.map((m) => (
                      <tr key={m.id}>
                        <td><b>{m.fullName}</b><small>{m.admissionNo}</small></td>
                        <td><small>{m.guardianName || "—"}<br />{m.guardianMobile || "—"}</small></td>
                        <td><small>r{m.cardRevision}</small></td>
                        <td><small>{m.hasLink ? <span className={styles.linkInline}><Link2 size={11} />expires {m.linkExpiresAt || "—"}</span> : "plain message"}</small></td>
                        <td>
                          <span className={`${styles.miniChip} ${m.status === "Sent" ? styles.miniGreen : m.status === "Failed" ? styles.miniRed : styles.miniOrange}`}>
                            {m.status.toUpperCase()}
                          </span>
                          {m.skipReason ? <small>{m.skipReason}</small> : null}
                          {m.error ? <small className={styles.dangerText}>{m.error}</small> : null}
                        </td>
                        <td>
                          {["Queued", "Sent", "Failed"].includes(m.status) && isAdmin ? (
                            <button className={`${styles.btnGhost} ${styles.btnTiny}`} disabled={busy} onClick={() => void act({ kind: "revoke", batchId: openBatch.batch.id, messageId: m.id })} type="button">
                              <ShieldAlert size={12} />
                              Revoke
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* ----------------------------------------------------- step 5 · audit */}
      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>04</span>
              <div><h2>Audit trail</h2><p>Generation, send, retry and revocation events with actor and reason.</p></div>
            </div>
          </div>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead><tr><th>Event</th><th>Actor</th><th>Note</th><th>When</th></tr></thead>
              <tbody>
                {detail.events.length ? detail.events.map((ev, i) => (
                  <tr key={i}>
                    <td><b><Clock3 size={12} /> {ev.event}</b></td>
                    <td><small>{ev.actor}</small></td>
                    <td><small>{ev.note || "—"}</small></td>
                    <td><small>{ev.createdAt}</small></td>
                  </tr>
                )) : (
                  <tr><td className={styles.empty} colSpan={4}>No admit-card WhatsApp events yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </section>
  );
}
