"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Link2,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-send-marks-parents-view.module.css";

/**
 * Exam Management > Send Marks To Parents (For Particular Exam).
 *
 * published exam > recipient roster with visible skip reasons > template
 * (summary / secure link) preview > honest SMS dispatch > delivery history.
 * Withheld, absent, exempt and not-entered rows are skipped with a reason;
 * a secure result link resolves only while its delivery is Sent.
 *
 * Visual layer: a violet/coral "report dispatch" console with a mail hero,
 * roster selection, live template preview and a link inspector.
 */

type Exam = { id: number; examNo: string; name: string; className: string; sectionNames: string; subjectName: string; maxMarks: number; assessmentDate: string; status: string };
type Recipient = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  guardianName: string; guardianMobile: string; entryStatus: string; obtained: number | null;
  percentage: number | null; grade: string; eligible: boolean; reason: string;
};
type Batch = {
  id: number; batchNo: string; examNo: string; examName: string; className: string; subjectName: string;
  assessmentDate: string; messageKind: string; templateBody: string; recipientCount: number; skippedCount: number;
  queuedCount: number; sentCount: number; failedCount: number; provider: string; createdBy: string; createdAt: string;
};
type Message = {
  id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string;
  entryStatus: string; obtained: number | null; percentage: number | null; grade: string; body: string;
  resultToken: string; status: string; skipReason: string; error: string; sentAt: string;
};
type Detail = { exam: Exam; recipients: Recipient[]; skipDefaults: Record<string, string>; templateDefaults?: Record<string, string>; batches: Batch[]; providerNote?: string; linkReady?: boolean; userRole?: string };

/** Same rules the API enforces, so the user sees the problem before sending. */
function templateProblem(body: string, kind: string) {
  const tokens = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const allowed = ["guardian_name", "student_name", "exam", "subject", "date", "obtained", "max", "percent", "grade", "link", "school"];
  const unknown = tokens.find((token) => !allowed.includes(token));
  if (!body.trim()) return "Enter the SMS message.";
  if (body.length > 600) return "Keep the message within 600 characters.";
  if (unknown) return `Unknown placeholder {${unknown}}.`;
  if (kind === "Secure link" && !tokens.includes("link")) return "Include {link} in the secure result link message.";
  if (kind === "Summary" && tokens.includes("link")) return "Remove {link} — links belong to the secure result link format.";
  return "";
}
type History = { batch: Batch; messages: Message[]; userRole?: string };
type LinkResult = { ok: boolean; label: string; result?: { studentName: string; exam: string; obtained: number | null; percentage: number | null; grade: string } };

const KINDS = ["Summary", "Secure link"] as const;
const STEPS = ["Exam", "Recipients", "Template", "History"];
const PLACEHOLDERS = ["guardian_name", "student_name", "exam", "subject", "date", "obtained", "max", "percent", "grade", "link", "school"];

export default function ExamSendMarksParentsView({ page }: { page: PageSpec }) {
  const [exams, setExams] = useState<Exam[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [summary, setSummary] = useState({ published: 0, batches: 0, sent: 0, skipped: 0 });
  const [provider, setProvider] = useState({ provider: "", providerReady: false });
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
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [messageKind, setMessageKind] = useState<(typeof KINDS)[number]>(KINDS[0]);
  const [body, setBody] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<History | null>(null);
  const [busy, setBusy] = useState(false);

  const [linkInput, setLinkInput] = useState("");
  const [linkResult, setLinkResult] = useState<LinkResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/exam-management/send-marks-to-parents/for-particular-exam", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Results could not be loaded.");
      const d = payload as {
        exams: Exam[]; batches: Batch[]; summary: typeof summary; skipDefaults: Record<string, string>;
        provider: string; providerReady: boolean; userRole: string;
      };
      setExams(d.exams);
      setBatches(d.batches);
      setSummary(d.summary);
      setDefaults(d.skipDefaults);
      setProvider({ provider: d.provider, providerReady: d.providerReady });
      setIsAdmin(d.userRole === "admin");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Results could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openDetail = useCallback(async (id: string, kind = messageKind, keepHistory = false) => {
    if (!keepHistory) setHistory(null);
    if (!id) return setDetail(null);
    try {
      const response = await fetch(`/api/exam-management/send-marks-to-parents/for-particular-exam?examId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The exam could not be loaded.");
      const d = payload as Detail;
      setDetail(d);
      setDefaults(d.skipDefaults);
      if (d.userRole) setIsAdmin(d.userRole === "admin");
      setBody(d.skipDefaults[kind] || "");
      setSelected(new Set(d.recipients.filter((r) => r.eligible).map((r) => r.studentId)));
    } catch (err) {
      notify(err instanceof Error ? err.message : "The exam could not be loaded.", "bad");
    }
  }, [messageKind, notify]);

  const openBatch = useCallback(async (id: number) => {
    try {
      const response = await fetch(`/api/exam-management/send-marks-to-parents/for-particular-exam?batchId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The batch could not be loaded.");
      const d = payload as History;
      setHistory(d);
      if (d.userRole) setIsAdmin(d.userRole === "admin");
      window.setTimeout(() => document.getElementById("rms-batch-detail")?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 120);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The batch could not be loaded.", "bad");
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    await load();
    if (examId) await openDetail(examId);
    if (history) await openBatch(history.batch.id);
  }, [examId, load, openDetail, history, openBatch]);

  const send = async () => {
    if (!examId) return notify("Select a published exam first.", "bad");
    if (!selected.size) return notify("Select at least one recipient.", "bad");
    setBusy(true);
    try {
      const response = await fetch("/api/exam-management/send-marks-to-parents/for-particular-exam", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "send", examId: Number(examId), messageKind, body, studentIds: [...selected] }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The send failed.");
      notify((payload as { message?: string }).message || "Sent.");
      await load();
      await openDetail(examId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The send failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const retry = async (batchId: number) => {
    setBusy(true);
    try {
      const response = await fetch("/api/exam-management/send-marks-to-parents/for-particular-exam", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "retry", batchId }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Retry failed.");
      notify((payload as { message?: string }).message || "Retry done.");
      await load();
      if (examId) await openDetail(examId, messageKind, true);
      if (history) await openBatch(batchId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Retry failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const changeKind = (kind: (typeof KINDS)[number]) => {
    setMessageKind(kind);
    setBody(defaults[kind] || "");
  };

  const eligible = detail?.recipients.filter((r) => r.eligible) ?? [];
  const allSelected = eligible.length > 0 && eligible.every((r) => selected.has(r.studentId));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(eligible.map((r) => r.studentId)));

  const fillPreview = (raw: string, r: Recipient | undefined) => {
    if (!r) return raw;
    return raw
      .replace(/\{guardian_name\}/g, r.guardianName || "Guardian")
      .replace(/\{student_name\}/g, r.fullName)
      .replace(/\{obtained\}/g, String(r.obtained ?? "-"))
      .replace(/\{max\}/g, String(detail?.exam.maxMarks ?? ""))
      .replace(/\{percent\}/g, r.percentage === null ? "-" : `${r.percentage}`)
      .replace(/\{grade\}/g, r.grade)
      .replace(/\{exam\}/g, detail?.exam.name ?? "")
      .replace(/\{subject\}/g, detail?.exam.subjectName ?? "")
      .replace(/\{date\}/g, detail?.exam.assessmentDate ?? "")
      .replace(/\{school\}/g, "EduFusion School")
      .replace(/\{link\}/g, "<result-link>");
  };

  const effectiveBody = body.trim() || defaults[messageKind] || "";
  const firstSelected = detail?.recipients.find((r) => selected.has(r.studentId));
  const problem = templateProblem(effectiveBody, messageKind)
    || (messageKind === "Secure link" && detail && detail.linkReady === false ? "Set the public school URL before sending result links." : "");
  const canSend = Boolean(detail) && selected.size > 0 && !problem;

  const inspectWithToken = (token: string) => {
    if (!token) return notify("This message has no result token.", "bad");
    setLinkInput(token);
    setLinkResult(null);
    document.getElementById("rms-link-check")?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const inspectLink = async () => {
    const token = linkInput.trim();
    if (!token) return notify("Enter a result token to inspect.", "bad");
    try {
      const response = await fetch(`/api/exam-management/send-marks-to-parents/for-particular-exam?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) {
        setLinkResult({ ok: false, label: (payload as { error?: string }).error || "This result link is not active." });
      } else {
        const r = (payload as { result: NonNullable<NonNullable<LinkResult>["result"]> }).result;
        setLinkResult({
          ok: true,
          label: `${r.studentName} · ${r.exam}`,
          result: r,
        });
      }
    } catch {
      notify("Link lookup failed.", "bad");
    }
  };

  const statusClass = (status: string) =>
    status === "Sent" ? styles.miniGreen : status === "Failed" ? styles.miniRed : status === "Skipped" ? styles.miniGray : styles.miniOrange;
  const shownBatches = detail ? detail.batches : batches;
  const flowStep = history ? 3 : detail && shownBatches.length ? 3 : detail ? 2 : 0;

  return (
    <section className={`dpv-page ${styles.page}`}>
      {/* ---------------------------------------------------------- hero */}
      <div className={styles.hero}>
        <span className={styles.orbA} />
        <span className={styles.orbB} />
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
                onClick={() => document.getElementById("rms-exams")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                type="button"
              >
                Choose an exam
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
          <div className={styles.heroStats}>
            {[
              { label: "Published exams", value: summary.published, icon: ClipboardList, tone: "teal" },
              { label: "Batches", value: summary.batches, icon: Mail, tone: "violet" },
              { label: "Sent total", value: summary.sent, icon: CheckCircle2, tone: "green" },
              { label: "Skipped total", value: summary.skipped, icon: ShieldCheck, tone: "coral" },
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
          <b>Result SMS rules.</b>
          <small>
            Only Published / Locked exams are sendable. Withheld, absent, exempt and not-entered results are skipped with the reason
            shown — nothing is hidden. Dispatch is honest: without a configured SMS gateway every message stays Failed (retry
            available); a secure result link resolves only while its delivery is Sent.
          </small>
        </div>
      </div>

      <div className={`${styles.provider} ${provider.providerReady ? styles.providerLive : styles.providerOff}`}>
        <span className={styles.providerIcon}>{provider.providerReady ? <MessageSquare size={16} /> : <AlertTriangle size={16} />}</span>
        <div>
          <b>{provider.providerReady ? `SMS channel "${provider.provider || "configured"}"` : "SMS provider not configured"}</b>
          <small>{provider.providerReady ? "Gateway registered — dispatch stays honest (Failed until a message actually sends)." : "Messages will be logged as Failed. Configure under Settings → SMS Settings."}</small>
        </div>
        <span className={styles.providerChip}>{provider.providerReady ? "REGISTERED" : "NOT CONFIGURED"}</span>
      </div>

      {/* -------------------------------------------- secure link inspector */}
      <section className={styles.panel} id="rms-link-check">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>00</span>
            <div><h2>Result link inspector</h2><p>Check a secure result token exactly as a parent would — use a token from the delivery history below.</p></div>
          </div>
        </div>
        <div className={styles.linkRow}>
          <div className={styles.linkField}>
            <Link2 size={15} />
            <input
              aria-label="Result token"
              onChange={(e) => { setLinkInput(e.target.value); setLinkResult(null); }}
              placeholder="Paste a result token from the Secure link batch…"
              value={linkInput}
            />
          </div>
          <button className={styles.btnGhost} disabled={busy} onClick={() => void inspectLink()} type="button">
            <ShieldCheck size={14} />
            Inspect token
          </button>
          {linkResult ? (
            <div className={`${styles.linkResult} ${linkResult.ok ? styles.linkOk : styles.linkBad}`}>
              {linkResult.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
              <div>
                <b>{linkResult.label}</b>
                {linkResult.result ? (
                  <small>
                    {linkResult.result.obtained ?? "—"} marks · {linkResult.result.percentage ?? "—"}% · Grade {linkResult.result.grade || "—"}
                  </small>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* ----------------------------------------- step 1 · exam selection */}
      <section className={styles.panel} id="rms-exams">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div><h2>Select published exam</h2><p>Only Published / Locked exams can deliver results to parents.</p></div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.chip} ${styles.chipTeal}`}>Published<b>{summary.published}</b></span>
            <span className={`${styles.chip} ${styles.chipViolet}`}>Batches<b>{summary.batches}</b></span>
            <span className={`${styles.chip} ${styles.chipGreen}`}>Sent<b>{summary.sent}</b></span>
            <span className={`${styles.chip} ${styles.chipCoral}`}>Skipped<b>{summary.skipped}</b></span>
          </div>
        </div>
        <div className="dpv-table-wrap">
          <table className="dpv-table">
            <thead><tr><th>Exam</th><th>Class / Subject</th><th>Date</th><th>Status</th><th /></tr></thead>
            <tbody>
              {exams.length ? exams.map((t) => (
                <tr className={examId === String(t.id) ? styles.rowSelected : ""} key={t.id}>
                  <td><b>{t.name}</b><small>{t.examNo}</small></td>
                  <td><small>{t.className} · {t.subjectName}</small></td>
                  <td><small>{t.assessmentDate}</small></td>
                  <td><span className={`${styles.miniChip} ${t.status === "Locked" ? styles.miniViolet : styles.miniGreen}`}>{t.status.toUpperCase()}</span></td>
                  <td>
                    <button
                      className={`${styles.btnGhost} ${styles.btnTiny}`}
                      onClick={() => { const id = String(t.id); setExamId(id); void openDetail(id); }}
                      type="button"
                    >
                      <MessageSquare size={12} />
                      {examId === String(t.id) ? "Loaded" : "Open"}
                    </button>
                  </td>
                </tr>
              )) : (
                <tr><td className={styles.empty} colSpan={5}>{loading ? "Loading…" : "No Published / Locked exams — publish an exam in Exam List first."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------ step 2 · recipients + template + preview */}
      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{detail.exam.name} — recipients &amp; template</h2>
                <p>{detail.exam.className} ({detail.exam.sectionNames}) · {detail.exam.subjectName} · max {detail.exam.maxMarks}</p>
              </div>
            </div>
            <div className={styles.chipRow}>
              <span className={`${styles.chip} ${styles.chipTeal}`}>Eligible<b>{eligible.length}</b></span>
              <span className={`${styles.chip} ${styles.chipCoral}`}>Skipped<b>{eligible.length ? detail.recipients.length - eligible.length : detail.recipients.length}</b></span>
              <span className={`${styles.chip} ${provider.providerReady ? styles.chipGreen : styles.chipOrange}`}>Channel<b>{provider.providerReady ? provider.provider : "not configured"}</b></span>
            </div>
          </div>

          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>
                    <label className={styles.checkAll}>
                      <input checked={allSelected} onChange={toggleAll} type="checkbox" aria-label="Select all eligible recipients" />
                      ALL
                    </label>
                  </th>
                  <th>Guardian / Student</th><th>Marks</th><th>% / Grade</th><th>Status</th>
                </tr>
              </thead>
              <tbody>
                {detail.recipients.map((r) => (
                  <tr className={r.eligible ? "" : styles.rowMuted} key={r.studentId}>
                    <td>
                      <input
                        aria-label={`Send to ${r.fullName}`}
                        checked={r.eligible && selected.has(r.studentId)}
                        disabled={!r.eligible}
                        onChange={(e) => setSelected((s) => {
                          const next = new Set(s);
                          if (e.target.checked) next.add(r.studentId); else next.delete(r.studentId);
                          return next;
                        })}
                        type="checkbox"
                      />
                    </td>
                    <td><b>{r.guardianName || "Guardian"}</b><small>{r.guardianMobile || "no mobile"} · {r.fullName}</small></td>
                    <td><small>{r.entryStatus ? r.entryStatus : r.obtained === null ? "Not entered" : `${r.obtained}/${detail.exam.maxMarks}`}</small></td>
                    <td><small>{r.percentage === null ? "—" : `${r.percentage}%`} · {r.grade}</small></td>
                    <td>
                      <span className={`${styles.miniChip} ${r.eligible ? styles.miniGreen : styles.miniRed}`}>
                        {r.eligible ? "READY" : r.reason}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className={styles.composeGrid}>
            <div className={styles.composeCard}>
              <span className={styles.policyLabel}>Message nature</span>
              <div className={styles.segmented} role="radiogroup" aria-label="Message nature">
                {KINDS.map((k) => (
                  <button
                    aria-checked={messageKind === k}
                    className={messageKind === k ? styles.on : ""}
                    key={k}
                    onClick={() => changeKind(k)}
                    role="radio"
                    type="button"
                  >
                    {k === "Summary" ? "Marks summary" : "Secure result link"}
                  </button>
                ))}
              </div>
              <small className={styles.hint}>Secure link issues a token that resolves only while delivery is Sent.</small>
            </div>
            <label className={styles.composeCard}>
              <span className={styles.policyLabel}>Template / custom body</span>
              <textarea onChange={(e) => setBody(e.target.value)} rows={4} value={body} />
              <span className={styles.placeholders}>{PLACEHOLDERS.map((p) => <code key={p}>{`{${p}}`}</code>)}</span>
            </label>
          </div>

          {firstSelected ? (
            <div className={styles.preview}>
              <div className={styles.previewHead}><Mail size={14} /> Live preview — {firstSelected.fullName}</div>
              <p>{fillPreview(effectiveBody, firstSelected)}</p>
            </div>
          ) : null}

          <div className={styles.actionRow}>
            {problem ? <div className={`form-message error ${styles.flash}`} role="alert"><AlertTriangle size={15} />{problem}</div> : null}
            <button className={styles.btnPrimary} disabled={busy || !canSend} onClick={() => void send()} type="button">
              <Send size={14} />
              Send to {selected.size} guardian(s)
            </button>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------- step 3 · delivery history */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div><h2>Delivery history</h2><p>Every batch keeps its sent, failed and skipped rows with the real reason.</p></div>
          </div>
        </div>
        <div className="dpv-table-wrap">
          <table className="dpv-table">
            <thead><tr><th>Batch</th><th>Exam</th><th>Kind</th><th>Sent / Failed</th><th>Skipped</th><th>Created</th><th /></tr></thead>
            <tbody>
              {shownBatches.length ? shownBatches.map((b) => (
                <tr className={history?.batch.id === b.id ? styles.rowSelected : ""} key={b.id}>
                  <td><b>{b.batchNo}</b><small>{b.createdBy}</small></td>
                  <td><small>{b.examName} ({b.className})</small></td>
                  <td><small>{b.messageKind}</small></td>
                  <td>
                    <span className={`${styles.miniChip} ${styles.miniGreen}`}>{b.sentCount} sent</span>{" "}
                    <span className={`${styles.miniChip} ${styles.miniRed}`}>{b.failedCount} failed</span>
                  </td>
                  <td><small>{b.skippedCount}</small></td>
                  <td><small>{b.createdAt}</small></td>
                  <td>
                    <div className={styles.actionRowTight}>
                      <button className={`${styles.btnGhost} ${styles.btnTiny}`} onClick={() => void openBatch(b.id)} type="button">History</button>
                      {isAdmin && b.failedCount ? (
                        <button className={`${styles.btnGhost} ${styles.btnTiny}`} disabled={busy} onClick={() => void retry(b.id)} type="button">
                          <RefreshCw size={12} />
                          Retry ({b.failedCount})
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              )) : (
                <tr><td className={styles.empty} colSpan={7}>No SMS batches yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {history ? (
          <div className={styles.batchDetail} id="rms-batch-detail">
            <div className={styles.batchHead}>
              <b>{history.batch.batchNo} — {history.batch.examName}</b>
              <small>{history.batch.messageKind} · provider {history.batch.provider || "—"}</small>
              <button className={`${styles.btnGhost} ${styles.btnTiny}`} onClick={() => setHistory(null)} type="button">
                <X size={12} />
                Close
              </button>
            </div>
            <div className="dpv-table-wrap">
              <table className="dpv-table">
                <thead><tr><th>Guardian / Student</th><th>Result</th><th>Status</th><th>Reason / Error</th><th>Body / token</th></tr></thead>
                <tbody>
                  {history.messages.map((m) => (
                    <tr key={m.id}>
                      <td><b>{m.guardianName || "Guardian"}</b><small>{m.guardianMobile || "no mobile"} · {m.fullName}</small></td>
                      <td><small>{m.entryStatus || (m.obtained === null ? "—" : `${m.obtained} · ${m.percentage}% · ${m.grade}`)}</small></td>
                      <td><span className={`${styles.miniChip} ${statusClass(m.status)}`}>{m.status.toUpperCase()}</span></td>
                      <td><small>{m.skipReason || m.error || "—"}</small></td>
                      <td>
                        <small>{m.body ? m.body.slice(0, 110) : "—"}</small>
                        {m.resultToken ? (
                          <button className={`${styles.btnGhost} ${styles.btnTiny}`} onClick={() => inspectWithToken(m.resultToken)} type="button">
                            <Link2 size={11} />
                            Use token in inspector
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
    </section>
  );
}
