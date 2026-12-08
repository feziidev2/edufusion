"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileCheck2,
  History as HistoryIcon,
  Link2,
  MapPin,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,

  Smartphone,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCampusValue } from "@/lib/campus-context";
import { combinedResultSmsDefaults, combinedResultSmsTokens, renderResultSms, resultSmsBodyLimit, validateResultSmsTemplate, type ResultSmsKind } from "@/lib/result-sms-template";
import styles from "./send-marks-parents-combined-view.module.css";

type Scheme = { id: number; schemeNo: string; name: string; className: string; term: string; campus: string; status: string };
type Recipient = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; guardianName: string; guardianMobile: string; result: string; combinedPercentage: number | null; grade: string; eligible: boolean; reason: string };
type Batch = { id: number; batchNo: string; schemeNo: string; schemeName: string; className: string; term: string; messageKind: string; templateBody: string; recipientCount: number; skippedCount: number; queuedCount: number; sentCount: number; failedCount: number; provider: string; createdBy: string; createdById: number; createdAt: string };
type Message = { id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string; result: string; combinedPercentage: number | null; grade: string; body: string; status: string; skipReason: string; error: string; sentAt: string };

type Kind = ResultSmsKind;
type Detail = { scheme: Scheme; recipients: Recipient[]; school: string; linkReady: boolean };
type Delivery = { batch: Batch; messages: Message[] };
const API = "/api/test-management/send-marks-to-parents/for-combined-result";
const KINDS: Kind[] = ["Summary", "Secure link"];
const STEPS = [
  { label: "Result scheme", id: "cmr-schemes", icon: FileCheck2 },
  { label: "Recipients", id: "cmr-recipients", icon: Users },
  { label: "Message", id: "cmr-composer", icon: MessageSquare },
  { label: "Delivery history", id: "cmr-history", icon: HistoryIcon },
];

const statusTone = (status: string) =>
  status === "Sent" ? "green" : status === "Failed" ? "red" : status === "Skipped" ? "gray" : "amber";

function jumpTo(id: string) {
  const section = document.getElementById(id);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
}

export default function SendMarksParentsCombinedView() {
  const campus = useCampusValue();
  return <CombinedResultWorkspace campus={campus} key={campus} />;
}

function CombinedResultWorkspace({ campus }: { campus: string }) {
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [summary, setSummary] = useState({ published: 0, batches: 0, sent: 0, skipped: 0 });
  const [provider, setProvider] = useState({ provider: "", providerReady: false, providerNote: "" });
  const [isAdmin, setIsAdmin] = useState(false);
  const [myId, setMyId] = useState(0);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [batchLoading, setBatchLoading] = useState(false);
  const [activeStep, setActiveStep] = useState("cmr-schemes");
  const detailRequest = useRef(0);
  const batchRequest = useRef(0);
  const toastTimeout = useRef<number | undefined>(undefined);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);

  const [schemeId, setSchemeId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [messageKind, setMessageKind] = useState<Kind>("Summary");
  const [templates, setTemplates] = useState(combinedResultSmsDefaults);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "ready" | "skipped">("all");
  const [previewFor, setPreviewFor] = useState<number | null>(null);
  const [history, setHistory] = useState<Delivery | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    setToast({ text, tone });
    window.clearTimeout(toastTimeout.current);
    toastTimeout.current = window.setTimeout(() => setToast(null), 14000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(API, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Results could not be loaded.");
      const data = payload as {
        schemes: Scheme[];
        batches: Batch[];
        summary: { published: number; batches: number; sent: number; skipped: number };
        provider: string;
        providerReady: boolean;
        userRole: string;
        userId: number;
        providerNote: string;
      };
      setSchemes(data.schemes);
      setBatches(data.batches);
      setSummary(data.summary);
      setProvider({ provider: data.provider, providerReady: data.providerReady, providerNote: data.providerNote });
      setIsAdmin(data.userRole === "admin");
      setMyId(Number(data.userId) || 0);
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
    return () => window.clearTimeout(toastTimeout.current);
  }, [load]);

  const openDetail = useCallback(async (id: string, refresh = false) => {
    const requestId = ++detailRequest.current;
    setDetailLoading(true);
    setError("");
    if (!refresh) {
      setSchemeId(id);
      setDetail(null);
      setSelected(new Set());
      setQuery("");
      setFilter("all");
    }
    try {
      const response = await fetch(`${API}?schemeId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (requestId !== detailRequest.current) return;
      if (!response.ok) throw new Error(payload.error || "The scheme could not be loaded.");
      const data = payload as Detail;
      const ready = data.recipients.filter((r) => r.eligible);
      setDetail(data);
      setSelected((previous) => new Set(ready.filter((r) => !refresh || previous.has(r.studentId)).map((r) => r.studentId)));
      setPreviewFor((previous) => refresh && ready.some((r) => r.studentId === previous) ? previous : ready[0]?.studentId ?? null);
      if (!refresh) setActiveStep("cmr-recipients");
    } catch (err) {
      if (requestId !== detailRequest.current) return;
      setDetail(null);
      setSelected(new Set());
      setError(err instanceof Error ? err.message : "The scheme could not be loaded.");
    } finally {
      if (requestId === detailRequest.current) setDetailLoading(false);
    }
  }, []);

  const openBatch = useCallback(async (id: number, navigate = true) => {
    const requestId = ++batchRequest.current;
    setBatchLoading(true);
    try {
      const response = await fetch(`${API}?batchId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (requestId !== batchRequest.current) return;
      if (!response.ok) throw new Error(payload.error || "The batch could not be loaded.");
      setHistory(payload as Delivery);
      if (navigate) {
        setActiveStep("cmr-history");
        requestAnimationFrame(() => jumpTo("cmr-batch"));
      }
    } catch (err) {
      if (requestId === batchRequest.current) notify(err instanceof Error ? err.message : "The batch could not be loaded.", "bad");
    } finally {
      if (requestId === batchRequest.current) setBatchLoading(false);
    }
  }, [notify]);

  const refreshAll = async () => {
    await load();
    if (schemeId) await openDetail(schemeId, true);
    if (history) await openBatch(history.batch.id, false);
  };

  const effectiveBody = templates[messageKind].trim();
  const templateError = validateResultSmsTemplate(effectiveBody, messageKind, combinedResultSmsTokens);
  const linkError = messageKind === "Secure link" && !detail?.linkReady ? "Set the public school URL to send secure links." : "";

  const eligibleRecipients = useMemo(() => (detail ? detail.recipients.filter((r) => r.eligible) : []), [detail]);
  const skippedRecipients = useMemo(() => (detail ? detail.recipients.filter((r) => !r.eligible) : []), [detail]);

  const visibleRecipients = useMemo(() => {
    if (!detail) return [];
    const q = query.trim().toLowerCase();
    return detail.recipients.filter((r) => {
      if (filter === "ready" && !r.eligible) return false;
      if (filter === "skipped" && r.eligible) return false;
      if (!q) return true;
      return [r.fullName, r.guardianName, r.guardianMobile, r.admissionNo, r.rollNumber, r.section]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [detail, filter, query]);

  const visibleReady = visibleRecipients.filter((r) => r.eligible);
  const checkedVisible = visibleReady.filter((r) => selected.has(r.studentId)).length;
  const previewRecipient = eligibleRecipients.find((r) => r.studentId === previewFor)
    ?? eligibleRecipients.find((r) => selected.has(r.studentId)) ?? eligibleRecipients[0];
  const previewText = previewRecipient && detail ? renderResultSms(effectiveBody, {
    guardian_name: previewRecipient.guardianName || "Guardian", student_name: previewRecipient.fullName,
    percent: String(previewRecipient.combinedPercentage ?? "-"), grade: previewRecipient.grade, scheme: detail.scheme.name,
    class: detail.scheme.className, term: detail.scheme.term, school: detail.school, link: "[secure result link]",
  }) : "";

  const toggleRecipient = (id: number, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggleAllVisible = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      visibleRecipients.forEach((r) => {
        if (!r.eligible) return;
        if (on) next.add(r.studentId);
        else next.delete(r.studentId);
      });
      return next;
    });

  const setKind = (kind: Kind) => {
    setMessageKind(kind);
    setCopied(false);
  };

  const resetTemplate = () => setTemplates((prev) => ({ ...prev, [messageKind]: combinedResultSmsDefaults[messageKind] }));

  const insertPlaceholder = (token: string) => {
    const el = boxRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const current = templates[messageKind];
    const next = current.slice(0, start) + token + current.slice(end);
    if (next.length > resultSmsBodyLimit) {
      notify(`The template can contain up to ${resultSmsBodyLimit} characters.`, "bad");
      return;
    }
    setTemplates((prev) => ({ ...prev, [messageKind]: next }));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const copyPreview = async () => {
    try {
      await navigator.clipboard.writeText(previewText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      notify("The browser blocked clipboard access. Select the preview text to copy it manually.", "bad");
    }
  };

  const send = async () => {
    if (!detail || busy || !selected.size || templateError || linkError) return;
    const action = provider.providerReady ? "Send SMS" : "Record an SMS batch";
    if (!window.confirm(`${action} for ${selected.size} selected student result${selected.size === 1 ? "" : "s"}?`)) return;
    setBusy(true);
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "send",
          schemeId: detail.scheme.id,
          messageKind,
          body: effectiveBody,
          studentIds: [...selected],
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The send failed.");
      notify(payload.message || "Batch created.", payload.counts?.failed ? "bad" : "ok");
      await load();
      await openBatch(payload.batchId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The send failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const retry = async (batchId: number) => {
    if (busy || !window.confirm("Retry the failed or queued messages in this batch?")) return;
    setBusy(true);
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "retry", batchId }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Retry failed.");
      notify(payload.message || "Retry completed.", payload.counts?.failed ? "bad" : "ok");
      await load();
      await openBatch(batchId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Retry failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const canRetry = (b: Batch) => (b.failedCount + b.queuedCount) > 0 && (isAdmin || (myId > 0 && b.createdById === myId));

  return (
    <section className={`dpv-page cmr-page ${styles.workspace}`}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><span />Test management <ChevronRight size={13} /> Parent SMS</p>
          <h1>Send combined results</h1>
          <p>Share published test results with parents by SMS. Review recipients, personalize the message, and track each delivery.</p>
          <div className={styles.actions}>
            <button className="cmr-btn cmr-btn-light" onClick={() => { setActiveStep("cmr-schemes"); jumpTo("cmr-schemes"); }} type="button">
              Choose a scheme <ChevronRight size={16} />
            </button>
            <button className="cmr-btn cmr-btn-ghost" disabled={loading || detailLoading || busy} onClick={() => void refreshAll()} type="button">
              <RefreshCw size={15} className={loading ? "cmr-spin" : ""} /> Refresh data
            </button>
          </div>
        </div>
        <div className={styles.illustration} aria-hidden="true">
          <div className={styles.orbit} />
          <div className={styles.paper}><FileCheck2 size={25} /><i /><i /><i /></div>
          <div className={styles.envelope}><MessageSquare size={30} /></div>
          <div className={styles.spark} /><div className={styles.sparkSmall} />
        </div>
      </header>

      <div className={styles.metrics} aria-label="SMS activity">
        {[
          { label: "Published schemes", value: summary.published, tone: "teal", icon: FileCheck2 },
          { label: "SMS batches", value: summary.batches, tone: "violet", icon: MessageSquare },
          { label: "Messages sent", value: summary.sent, tone: "green", icon: CheckCircle2 },
          { label: "Skipped results", value: summary.skipped, tone: "amber", icon: AlertTriangle },
        ].map((stat) => (
          <div className={styles.metric} data-tone={stat.tone} key={stat.label}>
            <span className={styles.metricIcon}><stat.icon size={20} /></span>
            <div><small>{stat.label}</small><b>{stat.value}</b></div>
          </div>
        ))}
      </div>

      <nav aria-label="Combined results workflow" className={styles.steps}>
        {STEPS.map(({ label, id, icon: Icon }) => (
          <button key={id} type="button" aria-current={activeStep === id ? "step" : undefined}
            disabled={!detail && (id === "cmr-recipients" || id === "cmr-composer")}
            onClick={() => { setActiveStep(id); jumpTo(id); }}>
            <Icon size={17} /> {label}
          </button>
        ))}
      </nav>

      {error ? (
        <div className="form-message error cmr-flash" role="alert">
          <AlertTriangle size={15} />
          {error}
        </div>
      ) : null}
      {toast ? (
        <div className={`form-message ${toast.tone === "bad" ? "error" : "saved"} cmr-flash`} role="status">
          {toast.tone === "bad" ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
          <span>{toast.text}</span>
          <button className="cmr-flash-x" onClick={() => setToast(null)} type="button" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      ) : null}

      <section className="cmr-panel" id="cmr-schemes" tabIndex={-1} aria-busy={loading || detailLoading}>
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step"><FileCheck2 size={18} /></span>
            <div>
              <h2>Choose a published scheme</h2>
              <p>Select a scheme to review the students and guardian contacts.</p>
            </div>
          </div>
          <span className={styles.campus}><MapPin size={15} />{campus || "All campuses"}</span>
        </div>

        {schemes.length ? (
          <div className="cmr-scheme-grid">
            {schemes.map((s) => {
              const active = schemeId === String(s.id);
              return (
                <button
                  className={`cmr-scheme${active ? " cmr-scheme-active" : ""}`}
                  key={s.id}
                  aria-pressed={active}
                  disabled={busy || loading}
                  onClick={() => void openDetail(String(s.id))}
                  type="button"
                >
                  <span className="cmr-scheme-top">
                    <span className="cmr-scheme-badge">{s.schemeNo}</span>
                    <span className="cmr-chip cmr-chip-green">{s.status}</span>
                  </span>
                  <b className="cmr-scheme-name">{s.name}</b>
                  <span className="cmr-scheme-meta">
                    <span>
                      <Users size={12} /> {s.className} · {s.term}
                    </span>
                    <span>
                      <MapPin size={12} /> {s.campus || "All campuses"}
                    </span>
                  </span>
                  <span className="cmr-scheme-cta">
                    {active && detailLoading ? "Loading recipients…" : active && detail ? "Selected scheme" : "Review recipients"}
                    <ChevronRight size={14} />
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="cmr-empty">
            {loading ? "Loading published schemes…" : "No published schemes in this campus. Publish a combined result to get started."}
          </div>
        )}
      </section>

      {detail ? (
        <section className="cmr-panel">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step"><Users size={18} /></span>
              <div>
                <h2>{detail.scheme.name}</h2>
                <p>
                  {detail.scheme.className} · {detail.scheme.term} · {detail.scheme.campus || "All campuses"} · {detail.scheme.schemeNo}
                </p>
              </div>
            </div>
            <div className="cmr-panel-chips">
              <span className="cmr-chip cmr-chip-teal">Ready<b>{eligibleRecipients.length}</b></span>
              <span className="cmr-chip cmr-chip-red">Skipped<b>{skippedRecipients.length}</b></span>
              <span className={`cmr-chip ${provider.providerReady ? "cmr-chip-green" : "cmr-chip-amber"}`}>
                {provider.providerReady ? `${provider.provider} connected` : "SMS gateway unavailable"}
              </span>
            </div>
          </div>

          <div className="cmr-split">
            {/* recipients */}
            <div className="cmr-card" id="cmr-recipients" tabIndex={-1} onFocus={() => setActiveStep("cmr-recipients")}>
              <div className="cmr-card-head">
                <h3>Recipients</h3>
                <div className="cmr-recipient-tools">
                  <label className="cmr-search">
                    <Search size={14} />
                    <input
                      onChange={(e) => setQuery(e.target.value)}
                      aria-label="Search recipients"
                      placeholder="Search name, roll, mobile…"
                      type="search"
                      value={query}
                    />
                  </label>
                  <div className="cmr-segmented sm">
                    {(["all", "ready", "skipped"] as const).map((f) => (
                      <button className={filter === f ? "on" : ""} aria-pressed={filter === f} key={f} onClick={() => setFilter(f)} type="button">
                        {f === "all" ? "All" : f === "ready" ? "Ready" : "Skipped"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="cmr-recipient-bar">
                <label className="cmr-check">
                  <input
                    checked={visibleReady.length > 0 && checkedVisible === visibleReady.length}
                    disabled={visibleReady.length === 0}
                    ref={(input) => { if (input) input.indeterminate = checkedVisible > 0 && checkedVisible < visibleReady.length; }}
                    onChange={(e) => toggleAllVisible(e.target.checked)}
                    type="checkbox"
                  />
                  <span>Select all shown ({visibleReady.length})</span>
                </label>
                <span className="cmr-recipient-count" aria-live="polite">{selected.size} selected</span>
                <button
                  className="cmr-linkbtn"
                  onClick={() => setSelected(new Set(eligibleRecipients.map((r) => r.studentId)))}
                  type="button"
                >
                  Select every ready
                </button>
                <button className="cmr-linkbtn" onClick={() => setSelected(new Set())} type="button">
                  Clear
                </button>
              </div>

              <ul className="cmr-recipients">
                {visibleRecipients.map((r) => (
                  <li className={`cmr-recipient${r.eligible ? "" : " cmr-recipient-skip"}${previewFor === r.studentId ? " cmr-recipient-focus" : ""}`} key={r.studentId}>
                    <label className="cmr-check">
                      <input
                        checked={r.eligible && selected.has(r.studentId)}
                        disabled={!r.eligible}
                        onChange={(e) => toggleRecipient(r.studentId, e.target.checked)}
                        type="checkbox"
                      />
                      <span className="cmr-recipient-name">
                        <b>{r.fullName}</b>
                        <small>
                          {r.admissionNo} · Roll {r.rollNumber || "—"} · {r.section || "—"}
                        </small>
                      </span>
                    </label>
                    <span className="cmr-recipient-score">
                      <b>{r.combinedPercentage === null ? "—" : `${r.combinedPercentage}%`}</b>
                      <small>{r.grade}</small>
                    </span>
                    <span className="cmr-recipient-guardian">
                      <b>{r.guardianName || "Guardian"}</b>
                      <small>{r.guardianMobile || "no mobile"}</small>
                    </span>
                    <span className="cmr-recipient-status">
                      {r.eligible ? (
                        <span className={`cmr-chip ${r.result === "Fail" ? "cmr-chip-amber" : "cmr-chip-green"}`}>{r.result}</span>
                      ) : (
                        <span className="cmr-chip cmr-chip-red">{r.reason}</span>
                      )}
                    </span>
                    <button
                      className="cmr-iconbtn"
                      disabled={!r.eligible}
                      aria-pressed={r.eligible && previewRecipient?.studentId === r.studentId}
                      onClick={() => { setPreviewFor(r.studentId); jumpTo("cmr-preview"); }}
                      aria-label={`Preview message for ${r.fullName}`}
                      type="button"
                    >
                      <Smartphone size={14} />
                    </button>
                  </li>
                ))}
                {!visibleRecipients.length ? <li className="cmr-empty">{detail.recipients.length ? "No recipients match this filter." : "No active students were found for this scheme."}</li> : null}
              </ul>
            </div>

            {/* composer */}
            <div className="cmr-card cmr-composer" id="cmr-composer" tabIndex={-1} onFocus={() => setActiveStep("cmr-composer")}>
              <div className="cmr-card-head">
                <h3>Message template</h3>
                <div className="cmr-segmented">
                  {KINDS.map((k) => (
                    <button className={messageKind === k ? "on" : ""} aria-pressed={messageKind === k} key={k} onClick={() => setKind(k)} type="button">
                      {k === "Summary" ? <MessageSquare size={13} /> : <Link2 size={13} />}
                      {k === "Summary" ? "Combined summary" : "Secure link"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cmr-field">
                <label htmlFor="cmr-template">SMS message</label>
                <textarea
                  id="cmr-template"
                  onChange={(e) => {
                    setTemplates((prev) => ({ ...prev, [messageKind]: e.target.value }));
                  }}
                  placeholder="Write the message…"
                  maxLength={resultSmsBodyLimit}
                  aria-describedby="cmr-template-length cmr-template-validation"
                  aria-invalid={Boolean(templateError)}
                  ref={boxRef}
                  rows={5}
                  value={templates[messageKind]}
                />
                <div className="cmr-field-foot">
                  <span id="cmr-template-length">{templates[messageKind].length} / {resultSmsBodyLimit} characters</span>
                  <button
                    className="cmr-linkbtn"
                    disabled={templates[messageKind] === combinedResultSmsDefaults[messageKind]}
                    onClick={resetTemplate}
                    type="button"
                  >
                    <RotateCcw size={12} /> Reset to default
                  </button>
                </div>
              </div>

              <div className="cmr-field">
                <p className={styles.tokenLabel}>Insert a placeholder</p>
                <div className="cmr-tokens">
                  {combinedResultSmsTokens.filter((token) => token !== "link" || messageKind === "Secure link").map((p) => (
                    <button className="cmr-token" key={p} onClick={() => insertPlaceholder(`{${p}}`)} type="button">
                      {p.replaceAll("_", " ")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cmr-preview" id="cmr-preview" tabIndex={-1}>
                <div className="cmr-preview-head">
                  <b>Live preview</b>
                  <small>{previewRecipient ? previewRecipient.fullName : "No eligible recipient"}</small>
                  <button className="cmr-linkbtn" disabled={!previewText} onClick={() => void copyPreview()} type="button">
                    <Copy size={12} /> {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <div className="cmr-phone">
                  <div className="cmr-phone-bar">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="cmr-bubble">{previewText || "Your message preview appears here."}</div>
                  <div className="cmr-phone-meta">
                    <Smartphone size={12} /> {previewRecipient?.guardianMobile || "no mobile"} ·{" "}
                    {messageKind === "Secure link" ? "Link activates after sending" : "Combined summary"}
                  </div>
                </div>
              </div>

              <p id="cmr-template-validation" className={styles.validation} aria-live="polite">{templateError || linkError}</p>
              {!provider.providerReady && provider.providerNote ? (
                <div className="cmr-inline-warn">
                  <AlertTriangle size={16} />
                  <div>{provider.providerNote} Messages will be recorded as failed and can be retried. <Link href="/settings/sms-settings">SMS settings</Link></div>
                </div>
              ) : null}

              <div className="cmr-sendrow">
                <button className="cmr-btn cmr-btn-primary"
                  disabled={busy || loading || detailLoading || !selected.size || Boolean(templateError || linkError)}
                  onClick={() => void send()} type="button">
                  <Send size={15} />
                  {busy ? "Processing…" : `Send ${selected.size} SMS message${selected.size === 1 ? "" : "s"}`}
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      <section className="cmr-panel" id="cmr-history" tabIndex={-1} aria-busy={batchLoading}>
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step"><HistoryIcon size={18} /></span>
            <div>
              <h2>Delivery history</h2>
              <p>Review recent batches, check message outcomes, and retry failed deliveries.</p>
            </div>
          </div>
          <div className="cmr-panel-chips">
            <span className={styles.campus}>Latest 50 batches</span>
          </div>
        </div>

        <div className="cmr-table-wrap">
          <table className="cmr-table">
            <thead>
              <tr>
                <th>Batch</th>
                <th>Scheme</th>
                <th>Kind</th>
                <th>Delivery</th>
                <th>Created</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {batches.length ? (
                batches.map((b) => {
                  const total = Math.max(1, b.recipientCount + b.skippedCount);
                  const sentPct = Math.round((b.sentCount / total) * 100);
                  const failedPct = Math.round((b.failedCount / total) * 100);
                  return (
                    <tr key={b.id}>
                      <td>
                        <b>{b.batchNo}</b>
                        <small>by {b.createdBy}</small>
                      </td>
                      <td>
                        <b>{b.schemeName}</b>
                        <small>
                          {b.className} · {b.term}
                        </small>
                      </td>
                      <td>
                        <span className="cmr-chip cmr-chip-teal">{b.messageKind}</span>
                      </td>
                      <td>
                        <div className="cmr-bar">
                          <span className="cmr-bar-sent" style={{ width: `${sentPct}%` }} />
                          <span className="cmr-bar-failed" style={{ width: `${failedPct}%` }} />
                        </div>
                        <small>
                          <span className="cmr-ok">{b.sentCount} sent</span> · <span className="cmr-bad">{b.failedCount} failed</span> ·{" "}
                          {b.skippedCount} skipped{b.queuedCount ? ` · ${b.queuedCount} queued` : ""}
                        </small>
                      </td>
                      <td>
                        <small>{b.createdAt}</small>
                      </td>
                      <td>
                        <div className="cmr-btnrow">
                          <button className="cmr-btn cmr-btn-tiny" disabled={batchLoading || busy} onClick={() => void openBatch(b.id)} type="button">
                            <HistoryIcon size={13} /> View batch
                          </button>
                          {canRetry(b) ? (
                            <button className="cmr-btn cmr-btn-tiny cmr-btn-warn" disabled={busy} onClick={() => void retry(b.id)} type="button">
                              <RotateCcw size={13} /> Retry ({b.failedCount + b.queuedCount})
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td className="cmr-empty" colSpan={6}>
                    {loading ? "Loading delivery history…" : "No SMS batches yet. Your first batch will appear here."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {history ? (
        <section className="cmr-panel cmr-panel-drawer" id="cmr-batch" tabIndex={-1}>
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step"><MessageSquare size={18} /></span>
              <div>
                <h2>
                  {history.batch.batchNo} — {history.batch.schemeName}
                </h2>
                <p>
                  {history.batch.messageKind} · provider {history.batch.provider || "—"} · created {history.batch.createdAt}
                </p>
              </div>
            </div>
            <button className="cmr-btn cmr-btn-tiny" disabled={batchLoading || busy} onClick={() => { setHistory(null); jumpTo("cmr-history"); }} type="button">
              <X size={14} /> Close
            </button>
          </div>

          <div className="cmr-table-wrap">
            <table className="cmr-table">
              <thead>
                <tr>
                  <th>Guardian / Student</th>
                  <th>Result</th>
                  <th>Status</th>
                  <th>Reason / Error</th>
                  <th>Message body</th>
                </tr>
              </thead>
              <tbody>
                {history.messages.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <b>{m.guardianName || "Guardian"}</b>
                      <small>{m.guardianMobile || "no mobile"}</small>
                      <small>· {m.fullName}</small>
                    </td>
                    <td>
                      <small>{m.result || "—"}</small>
                      {m.combinedPercentage !== null ? <small>{m.combinedPercentage}% · {m.grade}</small> : null}
                    </td>
                    <td>
                      <span className={`cmr-chip cmr-chip-${statusTone(m.status)}`}>{m.status.toUpperCase()}</span>
                      {m.sentAt ? <small>{m.sentAt}</small> : null}
                    </td>
                    <td>
                      <small>{m.skipReason || m.error || "—"}</small>
                    </td>
                    <td>
                      <small className="cmr-body-cell">{m.body || "—"}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </section>
  );
}
