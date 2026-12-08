"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Copy,
  History as HistoryIcon,
  Link2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Test Management > Send Marks Via WhatsApp (Combined Test Result).
 * Published combined scheme > parent-child mapping > combined PDF/link preview >
 * WhatsApp queue > failed-only retry. A failed send never rolls back the
 * published result.
 *
 * Layout mirrors the marks-result console (.cmr-*) with the WhatsApp accent
 * applied through the .cmr-wa modifier.
 */

type Scheme = { id: number; schemeNo: string; name: string; className: string; term: string; campus: string; status: string };
type Recipient = { studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string; guardianName: string; guardianMobile: string; result: string; combinedPercentage: number | null; grade: string; eligible: boolean; reason: string };
type Batch = { id: number; batchNo: string; schemeNo: string; schemeName: string; className: string; term: string; messageKind: string; templateBody: string; recipientCount: number; skippedCount: number; queuedCount: number; sentCount: number; failedCount: number; provider: string; createdBy: string; createdById: number; createdAt: string };
type Message = { id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string; result: string; combinedPercentage: number | null; grade: string; body: string; status: string; skipReason: string; error: string; sentAt: string };

type Kind = "Message" | "Document";
type TemplateMap = Record<Kind, string>;

const KINDS: Kind[] = ["Message", "Document"];
const PLACEHOLDERS = ["{guardian_name}", "{student_name}", "{percent}", "{grade}", "{scheme}", "{class}", "{term}", "{link}", "{school}"];
const EMPTY_TEMPLATES: TemplateMap = { Message: "", Document: "" };
const STEPS = ["Scheme", "Guardians", "Template", "Send & history"];
const API = "/api/test-management/send-marksmarks-via-wa/combined-test-result";

const statusTone = (status: string) =>
  status === "Sent" ? "green" : status === "Failed" ? "red" : status === "Skipped" ? "gray" : "orange";

export default function SendMarksWaCombinedView({ page }: { page: PageSpec }) {
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [summary, setSummary] = useState({ published: 0, batches: 0, sent: 0, skipped: 0 });
  const [provider, setProvider] = useState({ provider: "", providerReady: false });
  const [isAdmin, setIsAdmin] = useState(false);
  const [myId, setMyId] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);

  const [schemeId, setSchemeId] = useState("");
  const [detail, setDetail] = useState<{ scheme: Scheme; recipients: Recipient[]; skipDefaults: Record<string, string>; batches: Batch[] } | null>(null);
  const [messageKind, setMessageKind] = useState<Kind>("Message");
  const [templates, setTemplates] = useState<TemplateMap>(EMPTY_TEMPLATES);
  const [dirty, setDirty] = useState<Record<Kind, boolean>>({ Message: false, Document: false });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "ready" | "skipped">("all");
  const [previewFor, setPreviewFor] = useState<number | null>(null);
  const [history, setHistory] = useState<{ batch: Batch; messages: Message[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    setToast({ text, tone });
    window.setTimeout(() => setToast(null), 14000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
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
        skipDefaults: Record<string, string>;
      };
      setSchemes(data.schemes);
      setBatches(data.batches);
      setSummary(data.summary);
      setProvider({ provider: data.provider, providerReady: data.providerReady });
      setIsAdmin(data.userRole === "admin");
      setMyId(Number(data.userId) || 0);
      setTemplates((prev) => ({
        Message: prev.Message || data.skipDefaults?.Message || "",
        Document: prev.Document || data.skipDefaults?.Document || "",
      }));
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

  const openDetail = useCallback(async (id: string) => {
    setHistory(null);
    if (!id) {
      setDetail(null);
      return;
    }
    try {
      const response = await fetch(`${API}?schemeId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The scheme could not be loaded.");
      const data = payload as NonNullable<typeof detail>;
      setDetail(data);
      const ready = data.recipients.filter((r) => r.eligible);
      setSelected(new Set(ready.map((r) => r.studentId)));
      setPreviewFor(ready[0]?.studentId ?? null);
      setQuery("");
      setFilter("all");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scheme could not be loaded.");
    }
  }, []);

  const openBatch = useCallback(async (id: number) => {
    try {
      const response = await fetch(`${API}?batchId=${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The batch could not be loaded.");
      setHistory(payload as NonNullable<typeof history>);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The batch could not be loaded.", "bad");
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    await load();
    if (schemeId) await openDetail(schemeId);
    if (history) await openBatch(history.batch.id);
  }, [history, load, openBatch, openDetail, schemeId]);

  const effectiveBody = templates[messageKind].trim();

  const fillPreview = (raw: string, r: Recipient | undefined) => {
    if (!r) return raw;
    return raw
      .replace(/\{guardian_name\}/g, r.guardianName || "Guardian")
      .replace(/\{student_name\}/g, r.fullName)
      .replace(/\{percent\}/g, r.combinedPercentage === null ? "-" : String(r.combinedPercentage))
      .replace(/\{grade\}/g, r.grade)
      .replace(/\{scheme\}/g, detail?.scheme.name ?? "")
      .replace(/\{class\}/g, detail?.scheme.className ?? "")
      .replace(/\{term\}/g, detail?.scheme.term ?? "")
      .replace(/\{school\}/g, "EduFusion School")
      .replace(/\{link\}/g, "<marksheet-link>");
  };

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

  const previewRecipient = useMemo(() => {
    if (!detail) return undefined;
    const pool = selected.size ? detail.recipients.filter((r) => selected.has(r.studentId)) : [];
    return pool.find((r) => r.studentId === previewFor) ?? pool[0] ?? detail.recipients[0];
  }, [detail, previewFor, selected]);

  const previewText = fillPreview(effectiveBody, previewRecipient);
  const segments = effectiveBody ? Math.ceil(effectiveBody.length / 160) : 0;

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

  const resetTemplate = () => {
    setTemplates((prev) => ({ ...prev, [messageKind]: "" }));
    setDirty((prev) => ({ ...prev, [messageKind]: false }));
  };

  const insertPlaceholder = (token: string) => {
    const el = boxRef.current;
    const current = templates[messageKind];
    if (!el) {
      setTemplates((prev) => ({ ...prev, [messageKind]: `${current}${token}` }));
      setDirty((prev) => ({ ...prev, [messageKind]: true }));
      return;
    }
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? start;
    const next = `${current.slice(0, start)}${token}${current.slice(end)}`;
    setTemplates((prev) => ({ ...prev, [messageKind]: next }));
    setDirty((prev) => ({ ...prev, [messageKind]: true }));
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
      notify("The browser blocked clipboard access — select the preview text to copy it manually.", "bad");
    }
  };

  const send = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "send",
          schemeId: Number(schemeId),
          messageKind,
          body: effectiveBody,
          studentIds: [...selected],
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "The send failed.");
      notify((payload as { message?: string }).message || "Sent.");
      await load();
      await openDetail(schemeId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The send failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const retry = async (batchId: number) => {
    setBusy(true);
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "retry", batchId }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Retry failed.");
      notify((payload as { message?: string }).message || "Retry done.");
      await load();
      if (history) await openBatch(batchId);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Retry failed.", "bad");
    } finally {
      setBusy(false);
    }
  };

  const canRetry = (b: Batch) => b.failedCount > 0 && (isAdmin || (myId > 0 && b.createdById === myId));
  const activeStep = detail ? (history ? 3 : 2) : 0;

  return (
    <section className="dpv-page cmr-page cmr-wa">
      {/* ---------------------------------------------------------- hero */}
      <div className="cmr-hero">
        <div className="cmr-hero-orb cmr-hero-orb-a" />
        <div className="cmr-hero-orb cmr-hero-orb-b" />
        <div className="cmr-hero-inner">
          <div className="cmr-hero-copy">
            <p className="cmr-hero-eyebrow">
              <span className="cmr-pulse" />
              {page.module}
            </p>
            <h1>{page.title}</h1>
            <p className="cmr-hero-sub">{page.subtitle}</p>
            <div className="cmr-hero-actions">
              <button className="cmr-btn cmr-btn-light" disabled={loading} onClick={() => void refreshAll()} type="button">
                <RefreshCw size={15} className={loading ? "cmr-spin" : ""} />
                Refresh data
              </button>
              <button
                className="cmr-btn cmr-btn-ghost"
                onClick={() => document.getElementById("cmr-wa-schemes")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                type="button"
              >
                Choose a scheme
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
          <div className="cmr-hero-stats">
            {[
              { label: "Published schemes", value: summary.published, tone: "teal", icon: ShieldCheck },
              { label: "WhatsApp batches", value: summary.batches, tone: "violet", icon: MessageSquare },
              { label: "Messages sent", value: summary.sent, tone: "green", icon: CheckCircle2 },
              { label: "Skipped", value: summary.skipped, tone: "amber", icon: AlertTriangle },
            ].map((s) => (
              <div className={`cmr-stat cmr-stat-${s.tone}`} key={s.label}>
                <s.icon size={16} />
                <b>{s.value}</b>
                <small>{s.label}</small>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------ flow strip */}
      <ol className="cmr-flow">
        {STEPS.map((label, i) => (
          <li className={i === activeStep ? "cmr-flow-active" : i < activeStep ? "cmr-flow-done" : ""} key={label}>
            <span className="cmr-flow-num">{i < activeStep ? "✓" : i + 1}</span>
            <span className="cmr-flow-label">{label}</span>
          </li>
        ))}
      </ol>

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

      {/* ------------------------------------------------------ rules note */}
      <div className="cmr-note">
        <AlertTriangle size={17} />
        <div>
          <b>WhatsApp combined result rules.</b>
          <small>
            Only Published combined schemes are sendable. Consent is per student-guardian link. Withheld, excluded,
            not-entered and mobile-missing results are skipped with the reason shown. Dispatch is honest: without a
            configured WhatsApp gateway, messages stay Failed (retry available); a secure marksheet link only resolves while
            its delivery is Sent. Send failure does not roll back the published result.
          </small>
        </div>
      </div>

      {/* ---------------------------------------------------- step 1: schemes */}
      <section className="cmr-panel" id="cmr-wa-schemes">
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step">01</span>
            <div>
              <h2>Select published combined scheme</h2>
              <p>Only Published schemes can carry a combined result to guardians.</p>
            </div>
          </div>
          <div className="cmr-panel-chips">
            <span className="cmr-chip cmr-chip-teal">Published schemes<b>{summary.published}</b></span>
            <span className="cmr-chip cmr-chip-violet">Batches<b>{summary.batches}</b></span>
          </div>
        </div>

        {schemes.length ? (
          <div className="cmr-scheme-grid">
            {schemes.map((s) => {
              const active = schemeId === String(s.id);
              return (
                <button
                  className={`cmr-scheme${active ? " cmr-scheme-active" : ""}`}
                  key={s.id}
                  onClick={() => {
                    const id = String(s.id);
                    setSchemeId(id);
                    void openDetail(id);
                  }}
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
                      <ShieldCheck size={12} /> {s.campus || "All campuses"}
                    </span>
                  </span>
                  <span className="cmr-scheme-cta">
                    {active ? "Recipients loaded" : "Open scheme"}
                    <ChevronRight size={14} />
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="cmr-empty">{loading ? "Loading published schemes…" : "No Published combined schemes — publish a scheme first."}</div>
        )}
      </section>

      {/* ------------------------------------------ step 2: recipients + composer */}
      {detail ? (
        <section className="cmr-panel">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">02</span>
              <div>
                <h2>{detail.scheme.name} — guardians &amp; template</h2>
                <p>
                  {detail.scheme.className} · {detail.scheme.term} · {detail.scheme.campus} · {detail.scheme.schemeNo}
                </p>
              </div>
            </div>
            <div className="cmr-panel-chips">
              <span className="cmr-chip cmr-chip-teal">Eligible (consented)<b>{eligibleRecipients.length}</b></span>
              <span className="cmr-chip cmr-chip-red">Skipped (reasons)<b>{skippedRecipients.length}</b></span>
              <span className={`cmr-chip ${provider.providerReady ? "cmr-chip-green" : "cmr-chip-amber"}`}>
                WA channel<b>{provider.providerReady ? provider.provider : "not configured"}</b>
              </span>
            </div>
          </div>

          <div className="cmr-split">
            {/* recipients */}
            <div className="cmr-card">
              <div className="cmr-card-head">
                <h3>Guardians</h3>
                <div className="cmr-recipient-tools">
                  <label className="cmr-search">
                    <Search size={14} />
                    <input
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search name, roll, mobile…"
                      type="search"
                      value={query}
                    />
                  </label>
                  <div className="cmr-segmented sm">
                    {(["all", "ready", "skipped"] as const).map((f) => (
                      <button className={filter === f ? "on" : ""} key={f} onClick={() => setFilter(f)} type="button">
                        {f === "all" ? "All" : f === "ready" ? "Ready" : "Skipped"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="cmr-recipient-bar">
                <label className="cmr-check">
                  <input
                    checked={visibleRecipients.length > 0 && visibleRecipients.filter((r) => r.eligible).every((r) => selected.has(r.studentId))}
                    disabled={visibleRecipients.filter((r) => r.eligible).length === 0}
                    onChange={(e) => toggleAllVisible(e.target.checked)}
                    type="checkbox"
                  />
                  <span>Select all shown ({visibleRecipients.filter((r) => r.eligible).length})</span>
                </label>
                <span className="cmr-recipient-count">{selected.size} selected</span>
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
                  <li
                    className={`cmr-recipient${r.eligible ? "" : " cmr-recipient-skip"}${previewFor === r.studentId ? " cmr-recipient-focus" : ""}`}
                    key={r.studentId}
                  >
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
                      <small>{r.guardianMobile || "no mobile / no consent"}</small>
                    </span>
                    <span className="cmr-recipient-status">
                      {r.eligible ? (
                        <span className="cmr-chip cmr-chip-green">{r.result}</span>
                      ) : (
                        <span className="cmr-chip cmr-chip-red">{r.reason}</span>
                      )}
                    </span>
                    <button className="cmr-iconbtn" onClick={() => setPreviewFor(r.studentId)} title="Preview this message" type="button">
                      <Smartphone size={14} />
                    </button>
                  </li>
                ))}
                {!visibleRecipients.length ? <li className="cmr-empty">No guardians match this filter.</li> : null}
              </ul>
            </div>

            {/* composer */}
            <div className="cmr-card cmr-composer">
              <div className="cmr-card-head">
                <h3>Message template</h3>
                <div className="cmr-segmented">
                  {KINDS.map((k) => (
                    <button className={messageKind === k ? "on" : ""} key={k} onClick={() => { setMessageKind(k); setCopied(false); }} type="button">
                      {k === "Message" ? <MessageSquare size={13} /> : <Link2 size={13} />}
                      {k === "Message" ? "Combined message" : "Combined marksheet"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cmr-field">
                <label htmlFor="cmr-wa-combined-template">Template / custom body</label>
                <textarea
                  id="cmr-wa-combined-template"
                  onChange={(e) => {
                    setTemplates((prev) => ({ ...prev, [messageKind]: e.target.value }));
                    setDirty((prev) => ({ ...prev, [messageKind]: true }));
                  }}
                  placeholder={templates[messageKind] || "Write the WhatsApp message…"}
                  ref={boxRef}
                  rows={5}
                  value={templates[messageKind]}
                />
                <div className="cmr-field-foot">
                  <span className={effectiveBody.length > 480 ? "cmr-warn" : ""}>
                    {effectiveBody.length} characters · {segments || 0} SMS segment{segments === 1 ? "" : "s"}
                  </span>
                  <button className="cmr-linkbtn" disabled={!dirty[messageKind]} onClick={resetTemplate} type="button">
                    <RotateCcw size={12} /> Reset to default
                  </button>
                </div>
              </div>

              <div className="cmr-field">
                <label>Insert a placeholder</label>
                <div className="cmr-tokens">
                  {PLACEHOLDERS.map((p) => (
                    <button className="cmr-token" key={p} onClick={() => insertPlaceholder(p)} type="button">
                      {p.replace(/[{}]/g, "")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cmr-preview">
                <div className="cmr-preview-head">
                  <b>Live preview</b>
                  <small>{previewRecipient ? previewRecipient.fullName : "no guardian"}</small>
                  <button className="cmr-linkbtn" onClick={() => void copyPreview()} type="button">
                    <Copy size={12} /> {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <div className="cmr-phone cmr-phone-wa">
                  <div className="cmr-phone-bar">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="cmr-bubble">{previewText || "Your WhatsApp message preview appears here."}</div>
                  <div className="cmr-phone-meta">
                    <Smartphone size={12} /> {previewRecipient?.guardianMobile || "no mobile"} ·{" "}
                    {messageKind === "Document" ? "secure marksheet resolves only while Sent" : "combined summary"}
                  </div>
                </div>
              </div>

              {!provider.providerReady ? (
                <div className="cmr-inline-warn">
                  <AlertTriangle size={14} />
                  No WhatsApp gateway is configured — this send will be recorded as Failed and can be retried later. The
                  published result is not rolled back.
                </div>
              ) : null}

              <div className="cmr-sendrow">
                <button className="cmr-btn cmr-btn-primary" disabled={busy || !selected.size || !effectiveBody} onClick={() => void send()} type="button">
                  <Send size={15} />
                  Send to {selected.size} guardian{selected.size === 1 ? "" : "s"} via WhatsApp
                </button>
                {selected.size ? (
                  <button className="cmr-btn cmr-btn-ghost" disabled={busy} onClick={() => setSelected(new Set())} type="button">
                    Reset selection
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* ---------------------------------------------- step 3: batch history */}
      <section className="cmr-panel">
        <div className="cmr-panel-head">
          <div className="cmr-panel-title">
            <span className="cmr-step">03</span>
            <div>
              <h2>Delivery history</h2>
              <p>Every batch keeps its honest Sent / Failed / Skipped ledger — failed-only retry.</p>
            </div>
          </div>
          <div className="cmr-panel-chips">
            <span className="cmr-chip cmr-chip-green">Sent<b>{summary.sent}</b></span>
            <span className="cmr-chip cmr-chip-amber">Skipped<b>{summary.skipped}</b></span>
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
                          {b.skippedCount} skipped
                        </small>
                      </td>
                      <td>
                        <small>{b.createdAt}</small>
                      </td>
                      <td>
                        <div className="cmr-btnrow">
                          <button className="cmr-btn cmr-btn-tiny" onClick={() => void openBatch(b.id)} type="button">
                            <HistoryIcon size={13} /> History
                          </button>
                          {canRetry(b) ? (
                            <button className="cmr-btn cmr-btn-tiny cmr-btn-warn" disabled={busy} onClick={() => void retry(b.id)} type="button">
                              <RotateCcw size={13} /> Retry ({b.failedCount})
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
                    No WhatsApp batches yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ------------------------------------------ step 4: batch detail drawer */}
      {history ? (
        <section className="cmr-panel cmr-panel-drawer">
          <div className="cmr-panel-head">
            <div className="cmr-panel-title">
              <span className="cmr-step">04</span>
              <div>
                <h2>
                  {history.batch.batchNo} — {history.batch.schemeName}
                </h2>
                <p>
                  {history.batch.messageKind} · provider {history.batch.provider || "—"} · created {history.batch.createdAt}
                </p>
              </div>
            </div>
            <button className="cmr-btn cmr-btn-ghost" onClick={() => setHistory(null)} type="button">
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
                      <small>{m.result || (m.combinedPercentage === null ? "—" : `${m.combinedPercentage}% · ${m.grade}`)}</small>
                    </td>
                    <td>
                      <span className={`cmr-chip cmr-chip-${statusTone(m.status)}`}>{m.status.toUpperCase()}</span>
                      {m.sentAt ? <small>{m.sentAt}</small> : null}
                    </td>
                    <td>
                      <small>{m.skipReason || m.error || "—"}</small>
                    </td>
                    <td>
                      <small className="cmr-body-cell">{m.body ? m.body.slice(0, 160) : "—"}</small>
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
