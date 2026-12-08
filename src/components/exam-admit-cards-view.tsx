"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Camera,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  History,
  MapPin,
  Printer,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  Ticket,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-admit-cards-view.module.css";

/**
 * Exam Management > Print Admit Cards / Slips.
 *
 * exam select > eligibility/registration check > card preview (photo, roll,
 * subjects, schedule, instructions) > generate with unique verification code
 * > recorded print. Fee hold stays OFF unless the school explicitly opts in
 * and an administrator releases it with a written reason.
 *
 * Visual layer: an "exam day pass" / ticket-stub console — the shared
 * global tables stay intact, the page gets its own scoped skin.
 */

type Exam = { id: number; examNo: string; name: string; examType: string; className: string; sectionNames: string; subjectName: string; term: string; campus: string; assessmentDate: string; status: string; coordinator: string };
type EligibilityRow = { studentId: number; admissionNo: string; fullName: string; section: string; rollNumber: string; hasPhoto: boolean; outstanding: number; cardStatus: string };
type Slot = { subject: string; date: string; startTime: string; endTime: string; room: string; revision: number };
type Card = {
  id: number; examId: number; examName: string; examNo: string; examType: string; className: string; term: string; campus: string; coordinator: string;
  studentId: number; admissionNo: string; fullName: string; section: string; rollNumber: string;
  schedule: { subject: string; date: string; startTime: string; endTime: string; room: string }[];
  timetableRevision: number; instructions: string[]; verifyCode: string; status: string; holdReason: string;
  exceptionReason: string; exceptionBy: string; exceptionAt: string; printedCount: number; lastPrintedAt: string; generatedBy: string; generatedAt: string;
  outdated?: boolean;
};
type Run = { examId: number; examName: string; className: string; generatedAt: string; generatedBy: string; total: number; holds: number; printed: number };
type Event = { event: string; actor: string; note: string; createdAt: string };
type Detail = {
  exam: Exam; eligibility: EligibilityRow[]; cards: Card[]; slots: Slot[]; latestRevision: number;
  events: Event[]; defaultInstructions: string[]; userRole?: string;
};

const FEE_HOLD_OPTIONS = ["Disabled", "Hold outstanding dues"] as const;
const STEPS = ["Select exam", "Eligibility", "Generate", "Preview", "Print"];

const chipTone = (status: string) => (status === "Hold" ? "orange" : status === "Active" ? "green" : "gray");

export default function ExamAdmitCardsView({ page }: { page: PageSpec }) {
  const [exams, setExams] = useState<Exam[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [summary, setSummary] = useState({ totalCards: 0, holds: 0, printed: 0, exams: 0 });
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  /* one toast at a time: an older timer must never wipe a newer message */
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
  const [feeHoldPolicy, setFeeHoldPolicy] = useState<(typeof FEE_HOLD_OPTIONS)[number]>(FEE_HOLD_OPTIONS[0]);
  const [instructions, setInstructions] = useState("");
  const [printCards, setPrintCards] = useState<Card[] | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  /* admin exception: inline written reason instead of a blocking prompt */
  const [exceptionFor, setExceptionFor] = useState<number | null>(null);
  const [exceptionReason, setExceptionReason] = useState("");

  /* verification lookup uses the same API the gate checks against */
  const [verifyInput, setVerifyInput] = useState("");
  const [verifyResult, setVerifyResult] = useState<{ found: boolean; label: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/exam-management/admit-cards", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Exams could not be loaded.");
      const data = payload as { exams: Exam[]; runs: Run[]; summary: typeof summary; userRole: string };
      setExams(data.exams);
      setRuns(data.runs);
      setSummary(data.summary);
      setIsAdmin(data.userRole === "admin");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Exams could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openDetail = useCallback(async (id: string, keepPreview = false) => {
    if (!keepPreview) setPrintCards(null);
    setExceptionFor(null);
    setExceptionReason("");
    if (!id) return setDetail(null);
    try {
      const response = await fetch(`/api/exam-management/admit-cards?examId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The exam could not be loaded.");
      const d = payload as Detail;
      setDetail(d);
      if (d.userRole) setIsAdmin(d.userRole === "admin");
      setInstructions(d.defaultInstructions.join("\n"));
      if (!d.cards.length) setFeeHoldPolicy(FEE_HOLD_OPTIONS[0]);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The exam could not be loaded.", "bad");
    }
  }, [notify]);

  const openedLink = useRef(false);
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("examId");
    if (openedLink.current || !requested || !/^\d+$/.test(requested)) return;
    openedLink.current = true;
    setExamId(requested);
    void openDetail(requested);
  }, [openDetail]);

  const refreshAll = useCallback(async () => {
    await load();
    if (examId) await openDetail(examId, true);
  }, [examId, load, openDetail]);

  const act = async (body: Record<string, unknown>, success?: (payload: { message?: string }) => void) => {
    if (!examId) { notify("Select an exam first.", "bad"); return false; }
    setBusy(true);
    try {
      const response = await fetch("/api/exam-management/admit-cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ examId: Number(examId), ...body }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      if (success) success(payload);
      await load();
      await openDetail(examId, body.kind === "record-print");
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", "bad");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const authorizeException = async (card: Card) => {
    const reason = exceptionReason.trim();
    if (!reason) return notify("A written reason is required to authorize a hold exception.", "bad");
    if (await act({ kind: "clear-hold", cardId: card.id, reason })) {
      setExceptionFor(null);
      setExceptionReason("");
    }
  };

  const verifyCode = async () => {
    const code = verifyInput.trim().toUpperCase();
    if (!code) return notify("Enter a verification code first.", "bad");
    try {
      const response = await fetch(`/api/exam-management/admit-cards?verifyCode=${encodeURIComponent(code)}`, { cache: "no-store" });
      const payload = await response.json() as { found?: boolean; card?: Card };
      setVerifyResult(payload.found
        ? { found: true, label: `${payload.card?.fullName} · ${payload.card?.examName} · ${payload.card?.status}` }
        : { found: false, label: "No active admit card carries this code." });
    } catch {
      notify("Verification lookup failed.", "bad");
    }
  };

  const activeCards = detail?.cards.filter((c) => c.status === "Active" && !c.outdated) ?? [];
  const holdCards = detail?.cards.filter((c) => c.status === "Hold") ?? [];
  const outdatedCards = detail?.cards.filter((c) => c.outdated) ?? [];

  const printSelected = async (cards: Card[]) => {
    if (!cards.length) return notify("No printable cards (fee holds must be cleared first).", "bad");
    setPrintCards(cards);
    try {
      const response = await fetch(`/api/exam-management/admit-cards?examId=${examId}&photos=1`, { cache: "no-store" });
      const payload = await response.json();
      if (response.ok) setPhotos((payload as { photos: Record<string, string> }).photos || {});
    } catch {
      /* photos are cosmetic — the print proceeds without them */
    }
    window.setTimeout(() => document.getElementById("exam-admit-cards-print-area")?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
  };

  /* Print only the cards: scope the shared body.printing / .print-area
     classes around window.print(), then always clean them up. */
  const printBoard = () => {
    const area = document.getElementById("exam-admit-cards-print-area");
    if (!area) return;
    area.classList.add("print-area");
    document.body.classList.add("printing");
    const cleanup = () => {
      document.body.classList.remove("printing");
      area.classList.remove("print-area");
    };
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
    window.setTimeout(cleanup, 4000); // safety net for engines that skip afterprint
  };

  const flowStep = printCards ? 4 : detail?.cards.length ? 3 : detail ? 2 : 0;

  return (
    <section className={`dpv-page ${styles.page}`}>
      {/* ---------------------------------------------------------- hero */}
      <div className={styles.hero}>
        <span className={styles.heroOrbA} />
        <span className={styles.heroOrbB} />
        <div className={styles.heroInner}>
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>
              <span className={styles.pulse} />
              {page.module}
            </p>
            <h1>{page.title}</h1>
            <p className={styles.subtitle}>{page.subtitle}</p>
            <div className={styles.heroActions}>
              <button className={styles.heroBtnLight} disabled={loading} onClick={() => void refreshAll()} type="button">
                <RefreshCw size={15} className={loading ? styles.spin : ""} />
                Refresh data
              </button>
              <button
                className={styles.heroBtnGhost}
                onClick={() => document.getElementById("eac-exams")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                type="button"
              >
                Select an exam
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
          <div className={styles.heroStats}>
            {[
              { label: "Total cards", value: summary.totalCards, icon: Ticket, tone: "teal" },
              { label: "On fee hold", value: summary.holds, icon: ShieldAlert, tone: "orange" },
              { label: "Printed at least once", value: summary.printed, icon: Printer, tone: "green" },
              { label: "Issuable exams", value: summary.exams, icon: ClipboardCheck, tone: "violet" },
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
          <b>Admit card rules.</b>
          <small>
            Cards go only to students registered in the exam&apos;s class and sections. Each card carries a unique verification code —
            regenerating rotates codes, so stale printouts fail verification. Schedule and centre come from the published timetable;
            a later revision flags cards outdated. Fee hold is OFF by default: it applies only under the explicit school policy, and a
            hold is released solely by an administrator exception with a written reason kept on the internal record.
          </small>
        </div>
      </div>

      {/* ------------------------------------------ verification utility */}
      <section className={styles.panel} id="eac-verify">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>00</span>
            <div>
              <h2>Verification check</h2>
              <p>Same lookup the examination gate uses — enter the code printed on a card.</p>
            </div>
          </div>
        </div>
        <div className={styles.verifyRow}>
          <div className={styles.verifyField}>
            <ScanLine size={16} />
            <input
              aria-label="Verification code"
              onChange={(e) => { setVerifyInput(e.target.value); setVerifyResult(null); }}
              placeholder="EAC-XXXXXX"
              value={verifyInput}
            />
          </div>
          <button className={styles.btnGhost} disabled={busy} onClick={() => void verifyCode()} type="button">
            <BadgeCheck size={14} />
            Verify code
          </button>
          {verifyResult ? (
            <span className={`${styles.verifyResult} ${verifyResult.found ? styles.verifyOk : styles.verifyBad}`}>
              {verifyResult.found ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
              {verifyResult.label}
            </span>
          ) : null}
        </div>
      </section>

      {/* -------------------------------------- step 1 · exam selection */}
      <section className={styles.panel} id="eac-exams">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Select exam</h2>
              <p>Only approved, published or locked exams can issue admit cards.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.chip} ${styles.chipOrange}`}>On fee hold<b>{summary.holds}</b></span>
            <span className={`${styles.chip} ${styles.chipGreen}`}>Printed<b>{summary.printed}</b></span>
            <span className={`${styles.chip} ${styles.chipTeal}`}>Issuable exams<b>{summary.exams}</b></span>
          </div>
        </div>
        <div className="dpv-table-wrap">
          <table className="dpv-table">
            <thead>
              <tr><th>Exam</th><th>Class / Subject</th><th>Date</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {exams.length ? exams.map((e) => {
                const run = runs.find((r) => r.examId === e.id);
                return (
                  <tr className={examId === String(e.id) ? styles.rowSelected : ""} key={e.id}>
                    <td><b>{e.name}</b><small>{e.examNo} · {e.examType} · {e.term || "—"}</small></td>
                    <td><small>{e.className} ({e.sectionNames}) · {e.subjectName}</small></td>
                    <td><small>{e.assessmentDate || "—"}</small></td>
                    <td>{run ? <small>{run.total} cards · {run.holds} hold · {run.printed} printed</small> : <small>{e.status}</small>}</td>
                    <td>
                      <button
                        className={`${styles.btnGhost} ${styles.btnTiny}`}
                        onClick={() => { const id = String(e.id); setExamId(id); void openDetail(id); }}
                        type="button"
                      >
                        <BadgeCheck size={12} />
                        {examId === String(e.id) ? "Loaded" : "Open"}
                      </button>
                    </td>
                  </tr>
                );
              }) : (
                <tr><td className={styles.empty} colSpan={5}>{loading ? "Loading…" : "No approved exams ready for admit cards."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------------ step 2 · eligibility + registration */}
      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{detail.exam.name} — eligibility &amp; registration</h2>
                <p>
                  {detail.exam.className} ({detail.exam.sectionNames}) · {detail.exam.subjectName} ·{" "}
                  {detail.slots.length ? `${detail.slots.length} published sitting(s) @ revision r${detail.latestRevision}` : "no published timetable — schedule will be blank"}
                </p>
              </div>
            </div>
            <div className={styles.chipRow}>
              <span className={`${styles.chip} ${styles.chipTeal}`}>Registered<b>{detail.eligibility.length}</b></span>
              <span className={`${styles.chip} ${styles.chipOrange}`}>Held<b>{holdCards.length}</b></span>
              <span className={`${styles.chip} ${styles.chipViolet}`}>Outdated<b>{outdatedCards.length}</b></span>
            </div>
          </div>

          {holdCards.length ? (
            <div className={styles.calloutDanger}>
              <ShieldAlert size={16} />
              <div><b>{holdCards.length} card(s) on fee hold.</b><small>Printable only after an administrator exception with a written reason.</small></div>
            </div>
          ) : null}
          {outdatedCards.length ? (
            <div className={styles.calloutDanger}>
              <Clock3 size={16} />
              <div><b>Timetable revision changed.</b><small>{outdatedCards.length} card(s) were issued against an older revision — regenerate to refresh schedules and codes.</small></div>
            </div>
          ) : null}

          <div className={styles.policies}>
            <div className={styles.policy}>
              <span className={styles.policyLabel}>Fee hold policy</span>
              <div className={styles.segmented} role="radiogroup" aria-label="Fee hold policy">
                {FEE_HOLD_OPTIONS.map((o) => (
                  <button
                    aria-checked={feeHoldPolicy === o}
                    className={feeHoldPolicy === o ? styles.on : ""}
                    key={o}
                    onClick={() => setFeeHoldPolicy(o)}
                    role="radio"
                    type="button"
                  >
                    {o}
                  </button>
                ))}
              </div>
              <small className={styles.hint}>School policy only — fee hold never applies by itself.</small>
            </div>
            <label className={styles.instructions}>
              <span className={styles.policyLabel}>Card instructions <small>one per line</small></span>
              <textarea onChange={(e) => setInstructions(e.target.value)} rows={4} value={instructions} />
            </label>
          </div>

          <div className={styles.actionRow}>
            <button
              className={styles.btnPrimary}
              disabled={busy}
              onClick={() => void act({ kind: "generate", feeHoldPolicy, instructions: instructions.split("\n").map((x) => x.trim()).filter(Boolean) })}
              type="button"
            >
              <BadgeCheck size={14} />
              {detail.cards.length ? "Regenerate cards (rotates codes)" : "Generate admit cards"}
            </button>
            {activeCards.length ? (
              <button className={styles.btnGhost} disabled={busy} onClick={() => void printSelected(activeCards)} type="button">
                <Printer size={14} />
                Print all active ({activeCards.length})
              </button>
            ) : null}
          </div>

          <div className="dpv-table-wrap" style={{ marginTop: 12 }}>
            <table className="dpv-table">
              <thead>
                <tr><th>#</th><th>Student</th><th>Registration</th><th>Photo</th><th>Outstanding dues</th><th>Card</th></tr>
              </thead>
              <tbody>
                {detail.eligibility.length ? detail.eligibility.map((r, i) => (
                  <tr key={r.studentId}>
                    <td>{i + 1}</td>
                    <td><b>{r.fullName}</b><small>{r.admissionNo} · {r.section} · roll {r.rollNumber || "—"}</small></td>
                    <td><span className={`${styles.miniChip} ${styles.miniGreen}`}>Registered</span></td>
                    <td><small>{r.hasPhoto ? "On file" : "—"}</small></td>
                    <td className={r.outstanding ? styles.dangerText : ""}><small>{r.outstanding ? `${r.outstanding}` : "Clear"}</small></td>
                    <td>{r.cardStatus ? <span className={`${styles.miniChip} ${styles[`mini_${chipTone(r.cardStatus)}`]}`}>{r.cardStatus === "Hold" ? "FEE HOLD" : r.cardStatus.toUpperCase()}</span> : <small>—</small>}</td>
                  </tr>
                )) : (
                  <tr><td className={styles.empty} colSpan={6}>No registered students for this exam&apos;s class/sections.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------------------------------------- step 3 · generated cards */}
      {detail && detail.cards.length ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>03</span>
              <div>
                <h2>Generated admit cards</h2>
                <p>{detail.cards.length} card(s) · generated {detail.cards[0].generatedAt} by {detail.cards[0].generatedBy}</p>
              </div>
            </div>
          </div>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr><th>Student</th><th>Roll / Section</th><th>Verification code</th><th>Status</th><th>Prints</th><th /></tr>
              </thead>
              <tbody>
                {detail.cards.map((c) => (
                  <tr key={c.id}>
                    <td><b>{c.fullName}</b><small>{c.admissionNo}</small></td>
                    <td><small>{c.rollNumber || "—"} · {c.section}</small></td>
                    <td><b className={styles.code}>{c.verifyCode}</b></td>
                    <td>
                      <span className={`${styles.miniChip} ${styles[`mini_${chipTone(c.status)}`]}`}>{c.status === "Hold" ? "FEE HOLD" : c.status.toUpperCase()}</span>
                      {c.holdReason ? <small>{c.holdReason}</small> : null}
                      {c.exceptionReason ? <small>exception: {c.exceptionReason} ({c.exceptionBy})</small> : null}
                    </td>
                    <td>
                      <small>{c.printedCount}{c.lastPrintedAt ? ` · ${c.lastPrintedAt}` : ""}</small>
                      {c.outdated ? <span className={`${styles.miniChip} ${styles.miniOrange}`}>OUTDATED</span> : null}
                    </td>
                    <td>
                      <div className={styles.actionRowTight}>
                        {c.status === "Active" ? (
                          <button className={`${styles.btnGhost} ${styles.btnTiny}`} disabled={busy || c.outdated} onClick={() => void printSelected([c])} type="button">
                            <Printer size={12} />
                            View &amp; print
                          </button>
                        ) : isAdmin ? (
                          <button
                            className={`${styles.btnPrimary} ${styles.btnTiny}`}
                            disabled={busy}
                            onClick={() => { setExceptionFor(exceptionFor === c.id ? null : c.id); setExceptionReason(""); }}
                            type="button"
                          >
                            <ShieldAlert size={12} />
                            Authorize exception
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* inline, reason-backed exception — no native prompt */}
          {exceptionFor ? (
            <div className={styles.exceptionPanel}>
              <div><b>Administrator exception</b><small>A written reason is stored on the card&apos;s internal record.</small></div>
              <input
                aria-label="Exception reason"
                onChange={(e) => setExceptionReason(e.target.value)}
                placeholder="Written reason for releasing this fee hold…"
                value={exceptionReason}
              />
              <div className={styles.actionRowTight}>
                <button className={styles.btnPrimary} disabled={busy} onClick={() => {
                  const card = detail.cards.find((c) => c.id === exceptionFor);
                  if (card) void authorizeException(card);
                }} type="button">Confirm &amp; release</button>
                <button className={styles.btnGhost} disabled={busy} onClick={() => { setExceptionFor(null); setExceptionReason(""); }} type="button">Cancel</button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* ----------------------------------------- step 4 · print preview */}
      {printCards ? (
        <section className={styles.panel} id="exam-admit-cards-print-area">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>04</span>
              <div><h2>Print preview — {printCards.length} card(s)</h2><p>Only this board is sent to the printer.</p></div>
            </div>
            <div className={styles.actionRowTight + " " + styles.noPrint}>
              <button className={styles.btnGhost} disabled={busy} onClick={() => setPrintCards(null)} type="button">
                <X size={13} />
                Close
              </button>
              <button className={styles.btnPrimary} disabled={busy} onClick={async () => {
                if (await act({ kind: "record-print", cardIds: printCards.map((card) => card.id) })) printBoard();
              }} type="button">
                <Printer size={13} />
                Print &amp; record
              </button>
            </div>
          </div>

          {printCards.map((c) => (
            <article className={styles.ticket} key={c.id}>
              <header className={styles.ticketHead}>
                <span className={styles.ticketBrand}><Ticket size={17} />EduFusion · Examination</span>
                <span className={styles.ticketType}>{c.examType.toUpperCase()} ADMIT CARD</span>
              </header>
              <div className={styles.ticketBody}>
                <div className={styles.photoBox}>
                  {photos[String(c.studentId)] ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img alt={c.fullName} src={photos[String(c.studentId)]} />
                  ) : (
                    <span><Camera size={15} />No photo</span>
                  )}
                </div>
                <div className={styles.ticketIdentity}>
                  <h3>{c.fullName}</h3>
                  <dl>
                    <div><dt>Admission no.</dt><dd>{c.admissionNo}</dd></div>
                    <div><dt>Roll / Section</dt><dd>{c.rollNumber || "—"} · {c.section}</dd></div>
                    <div><dt>Class</dt><dd>{c.className} — {c.term || "—"}</dd></div>
                    <div><dt>Coordinator</dt><dd>{c.coordinator || "—"}</dd></div>
                  </dl>
                </div>
                <div className={styles.stub}>
                  <small>Verification code</small>
                  <b>{c.verifyCode}</b>
                  <span>r{c.timetableRevision} · {c.campus || "Examination hall"}</span>
                </div>
              </div>
              <div className={styles.ticketSection}>
                <div className={styles.sectionTitle}><Clock3 size={14} />Subjects &amp; schedule <span><MapPin size={12} />Centre / room</span></div>
                <div className="dpv-table-wrap">
                  <table className="dpv-table">
                    <thead><tr><th>Subject</th><th>Date</th><th>Time</th><th>Room / Centre</th></tr></thead>
                    <tbody>
                      {c.schedule.length ? c.schedule.map((s, i) => (
                        <tr key={i}>
                          <td>{s.subject}</td>
                          <td><small>{s.date}</small></td>
                          <td><small>{s.startTime}–{s.endTime}</small></td>
                          <td><small>{s.room || "Examination hall"}</small></td>
                        </tr>
                      )) : (
                        <tr><td className={styles.empty} colSpan={4}>No published timetable for this exam yet — schedule will appear after regeneration.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className={styles.ticketSection}>
                <div className={styles.sectionTitle}><ClipboardCheck size={14} />Instructions</div>
                <ol className={styles.instructionList}>{c.instructions.map((ins, i) => <li key={i}>{ins}</li>)}</ol>
              </div>
              <footer className={styles.ticketFoot}>
                <span>{c.examNo} · {c.examName}</span>
                <span>Generated {c.generatedAt} by {c.generatedBy}</span>
              </footer>
            </article>
          ))}
        </section>
      ) : null}

      {/* ------------------------------------------------- step 5 · audit */}
      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>05</span>
              <div><h2>Audit trail</h2><p>Every generation, exception and print is recorded with actor and reason.</p></div>
            </div>
          </div>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead><tr><th>Event</th><th>Actor</th><th>Note</th><th>When</th></tr></thead>
              <tbody>
                {detail.events.length ? detail.events.map((ev, i) => (
                  <tr key={i}>
                    <td><b><History size={12} /> {ev.event}</b></td>
                    <td><small>{ev.actor}</small></td>
                    <td><small>{ev.note || "—"}</small></td>
                    <td><small>{ev.createdAt}</small></td>
                  </tr>
                )) : (
                  <tr><td className={styles.empty} colSpan={4}>No admit-card events yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </section>
  );
}
