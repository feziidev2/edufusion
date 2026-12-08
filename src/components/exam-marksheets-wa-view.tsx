"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  FileCheck2,
  FileSpreadsheet,
  Info,
  Link2,
  MessageSquare,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

/**
 * Exam Management > Send Marksheets Via WhatsApp (particular exam / final result).
 *
 * Real, data-driven console: published source cards > recipients with visible
 * skip reasons > WhatsApp preview (authentic chat bubble) > honest dispatch >
 * delivery history with batch meters, secure-link inspector and admin retry.
 * Every state comes from the API — nothing here is a demo row.
 */

const ENDPOINT_EXAM = "/api/exam-management/send-marksheets-via-wa/for-particular-exam";
const ENDPOINT_FINAL = "/api/exam-management/send-marksheets-via-wa/for-final-result";

type Kind = "Message" | "Document";
type Recipient = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  guardianName: string; guardianMobile: string; entryStatus: string;
  obtained: number | null; maxMarks: number; percentage: number | null; grade: string;
  eligible: boolean; reason: string;
};
type Batch = {
  id: number; batchNo: string; scopeType: string; scopeId: number; scopeNo: string; scopeName: string;
  className: string; detailLabel: string; assessmentDate: string; messageKind: string; templateBody: string;
  recipientCount: number; skippedCount: number; queuedCount: number; sentCount: number; failedCount: number;
  revokedCount: number; provider: string; createdBy: string; createdAt: string;
};
type Message = {
  id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string;
  entryStatus: string; obtained: number | null; maxMarks: number | null; percentage: number | null;
  grade: string; body: string; resultToken: string; linkExpiresAt: string; status: string;
  skipReason: string; error: string; sentAt: string; revokedAt: string;
};
type Channel = { provider: string; providerReady: boolean; providerNote: string };
type Source = { id: number; name: string; className: string; label: string; status: string; reference?: string; version?: number; date?: string };
type Overview = Channel & {
  sources: Source[]; batches: Batch[];
  summary: { published: number; batches: number; sent: number; skipped: number };
  templateDefaults: Record<string, string>; userRole: string;
};
type Detail = {
  sourceId: number; title: string; meta: string; recipients: Recipient[];
  templateDefaults: Record<string, string>; date: string; school: string;
  className: string; subject: string; term: string; version: number;
};
type SourceDetail = Source & { assessmentDate?: string; schoolName?: string; subjectName?: string; term?: string };
type DetailResponse = { recipients: Recipient[]; templateDefaults: Record<string, string> } & ({ exam: SourceDetail } | { scheme: SourceDetail });
type History = { batch: Batch; messages: Message[] };
type LinkResult = { ok: boolean; label: string; detail?: string };

const TOKENS: Record<string, string[]> = {
  Exam: ["guardian_name", "student_name", "exam", "subject", "date", "obtained", "max", "percent", "grade", "link", "school"],
  Final: ["guardian_name", "student_name", "scheme", "class", "term", "percent", "grade", "link", "school"],
};
const BODY_LIMIT = 600;

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

export default function ExamMarksheetsWaView({ page, finalResult }: { page: PageSpec; finalResult: boolean }) {
  const campus = useCampusValue();
  return <MarksheetWhatsApp key={campus} campus={campus} page={page} finalResult={finalResult} />;
}

function MarksheetWhatsApp({ campus, page, finalResult }: { campus: string; page: PageSpec; finalResult: boolean }) {
  const endpoint = finalResult ? ENDPOINT_FINAL : ENDPOINT_EXAM;
  const scope: "Exam" | "Final" = finalResult ? "Final" : "Exam";
  const idKey = finalResult ? "schemeId" : "examId";

  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [openBatchId, setOpenBatchId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [messageKind, setMessageKind] = useState<Kind>("Document");
  const [templates, setTemplates] = useState<Record<string, string>>({});
  const [expiryDays, setExpiryDays] = useState("30");
  const [sourceSearch, setSourceSearch] = useState("");
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientFilter, setRecipientFilter] = useState<"all" | "ready" | "skipped">("all");
  const [pending, setPending] = useState<string | null>("load");
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [linkInput, setLinkInput] = useState("");
  const [linkResult, setLinkResult] = useState<LinkResult | null>(null);
  const busy = pending !== null;
  const toastTimer = useRef<number | null>(null);
  const recipientHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const inspector = useRef<HTMLInputElement>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setFeedback({ text, tone });
    toastTimer.current = window.setTimeout(() => setFeedback(null), 14000);
  }, []);

  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const request = useCallback(async <T,>(query = "", options?: RequestInit): Promise<T> => {
    const response = await fetch(endpoint + query, { cache: "no-store", ...options });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
    return data as T;
  }, [endpoint]);

  const readOverview = useCallback(async () => {
    type ApiSource = SourceDetail & { examNo?: string; schemeNo?: string; campus?: string };
    const data = await request<Omit<Overview, "sources"> & { exams?: ApiSource[]; schemes?: ApiSource[] }>();
    const sources: Source[] = (data.exams ?? data.schemes ?? []).map((s) => ({
      id: s.id, name: s.name, className: s.className, status: s.status, reference: s.examNo || s.schemeNo,
      version: s.version, date: s.assessmentDate,
      label: [s.subjectName, s.term, s.campus, s.schemeNo ? undefined : s.assessmentDate].filter(Boolean).join(" · "),
    }));
    setOverview({ ...data, sources });
    setTemplates((current) => ({ ...data.templateDefaults, ...current }));
  }, [request]);

  const load = useCallback(async () => {
    setPending("load");
    try {
      await readOverview();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The marksheet console could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, readOverview]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const readSource = useCallback(async (id: number) => {
    const raw = await request<DetailResponse>(`?${idKey}=${id}`);
    const source = "exam" in raw ? raw.exam : raw.scheme;
    setDetail({
      sourceId: source.id,
      title: source.name,
      meta: [source.className, source.subjectName, source.term].filter(Boolean).join(" · "),
      recipients: raw.recipients,
      templateDefaults: raw.templateDefaults,
      date: source.assessmentDate || "",
      school: source.schoolName || "EduFusion School",
      className: source.className,
      subject: source.subjectName || "",
      term: source.term || "",
      version: source.version || 1,
    });
    setTemplates((current) => ({ ...raw.templateDefaults, ...current }));
    return raw.recipients;
  }, [idKey, request]);

  const openSource = useCallback(async (id: number) => {
    setPending(`source-${id}`);
    try {
      await readSource(id);
      setSelected(new Set());
      setRecipientSearch("");
      setRecipientFilter("all");
      requestAnimationFrame(() => recipientHeading.current?.focus());
    } catch (error) {
      notify(error instanceof Error ? error.message : "The document could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, readSource]);

  const openBatch = useCallback(async (id: number) => {
    setPending(`batch-${id}`);
    try {
      const data = await request<History>(`?batchId=${id}`);
      setHistory(data);
      setOpenBatchId(id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The batch could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

  const body = templates[messageKind] ?? "";
  const problem = useMemo(() => {
    if (!body.trim()) return "Enter the WhatsApp message.";
    if (body.length > BODY_LIMIT) return `Keep the message within ${BODY_LIMIT} characters.`;
    const tokens = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    const unknown = tokens.find((token) => !(TOKENS[scope] ?? TOKENS.Exam).includes(token));
    if (unknown) return `Unknown placeholder {${unknown}}.`;
    if (messageKind === "Document" && !tokens.includes("link")) return "Include {link} — each guardian needs their own secure marksheet link.";
    if (messageKind === "Message" && tokens.includes("link")) return "Remove {link} — links belong to the document nature.";
    return "";
  }, [body, messageKind, scope]);

  const sources = overview?.sources ?? [];
  const needle = sourceSearch.trim().toLowerCase();
  const filteredSources = sources.filter((s) => [s.name, s.reference, s.className, s.label, s.status, s.date, s.version ? `v${s.version}` : ""].some((v) => (v || "").toLowerCase().includes(needle)));

  const recipients = detail?.recipients ?? [];
  const term = recipientSearch.trim().toLowerCase();
  const filteredRecipients = recipients.filter((r) =>
    (recipientFilter === "all" || (recipientFilter === "ready" ? r.eligible : !r.eligible))
    && [r.fullName, r.guardianName, r.admissionNo, r.guardianMobile].some((v) => (v || "").toLowerCase().includes(term)));
  const readyIds = filteredRecipients.filter((r) => r.eligible).map((r) => r.studentId);
  const allReadySelected = readyIds.length > 0 && readyIds.every((id) => selected.has(id));
  const readyCount = recipients.filter((r) => r.eligible).length;
  const example = recipients.find((r) => selected.has(r.studentId));

  const revisionNotice = finalResult && detail && detail.version > 1 ? `Revised · issued ${detail.date || "today"}\n` : "";
  const previewFields: Record<string, string> = detail && example ? {
    guardian_name: example.guardianName || "Guardian", student_name: example.fullName,
    exam: detail.title, scheme: detail.title, subject: detail.subject, class: detail.className,
    term: detail.term, date: detail.date, school: detail.school, obtained: String(example.obtained ?? "-"),
    max: String(example.maxMarks), percent: String(example.percentage ?? "-"), grade: example.grade,
    link: "[secure marksheet link]",
  } : {};
  const preview = detail && example ? revisionNotice + body.replace(/\{(\w+)\}/g, (token, key: string) => previewFields[key] ?? token) : "";

  const validExpiry = messageKind === "Message" || (/^\d+$/.test(expiryDays) && Number(expiryDays) >= 1 && Number(expiryDays) <= 90);

  const send = async () => {
    if (!detail) return;
    if (!selected.size) return notify("Select at least one guardian to send to.", "bad");
    if (problem) return notify(problem, "bad");
    if (!validExpiry) return;
    if (!window.confirm(`Create a WhatsApp batch for ${selected.size} guardian(s)?`)) return;
    setPending("send");
    try {
      const result = await request<{ message: string; batchId: number; counts?: { failed: number } }>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "send", [idKey]: detail.sourceId, messageKind, body, studentIds: [...selected], expiryDays: Number(expiryDays) }),
      });
      notify(result.message, result.counts?.failed ? "bad" : "ok");
      setSelected(new Set());
      await readOverview();
      await openBatch(result.batchId);
      historyHeading.current?.focus();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The send could not be completed.", "bad");
    } finally {
      setPending(null);
    }
  };

  const retry = async (batchId: number) => {
    setPending(`retry-${batchId}`);
    try {
      const result = await request<{ message: string }>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "retry", batchId }),
      });
      notify(result.message);
      await readOverview();
      await openBatch(batchId);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The retry could not be completed.", "bad");
    } finally {
      setPending(null);
    }
  };

  const revoke = async (batchId: number) => {
    if (!window.confirm("Disable all active marksheet links in this batch?")) return;
    setPending(`revoke-${batchId}`);
    try {
      const result = await request<{ message: string }>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "revoke", batchId }),
      });
      notify(result.message);
      await readOverview();
      await openBatch(batchId);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The revoke could not be completed.", "bad");
    } finally {
      setPending(null);
    }
  };

  const inspectLink = async () => {
    const input = linkInput.trim();
    let token = input;
    try { token = new URL(input).searchParams.get("token") || input; } catch { /* A bare token is also supported. */ }
    if (!token) return notify("Enter a marksheet token to inspect.", "bad");
    setPending("inspect");
    try {
      const response = await fetch(`${endpoint}?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setLinkResult({ ok: false, label: data?.error || "This marksheet link is not active." });
      } else {
        const m = data.marksheet as { studentName: string; percentage?: number | null; grade?: string };
        setLinkResult({ ok: true, label: `${m.studentName} · ${finalResult ? "final marksheet" : "marksheet"}`, detail: `${m.percentage ?? "—"}% · Grade ${m.grade || "—"}` });
      }
    } catch {
      notify("The marksheet link could not be checked.", "bad");
    } finally {
      setPending(null);
    }
  };

  const step = openBatchId !== null ? 3 : selected.size ? 2 : detail ? 1 : 0;
  const steps = [
    { label: finalResult ? "Scheme" : "Exam", href: "#wa-marksheet-source" },
    { label: "Recipients", href: "#wa-marksheet-recipients" },
    { label: "Message", href: "#wa-marksheet-message" },
    { label: "Delivery", href: "#wa-marksheet-history" },
  ];
  const metrics = [
    { label: finalResult ? "Published schemes" : "Sendable exams", value: overview?.summary.published, icon: FileCheck2 },
    { label: "Batches", value: overview?.summary.batches, icon: MessageSquare },
    { label: "Sent", value: overview?.summary.sent, icon: CheckCircle2 },
    { label: "Skipped", value: overview?.summary.skipped, icon: AlertTriangle },
  ];
  const isAdmin = overview?.userRole === "admin";
  const providerReady = overview?.providerReady;

  const refresh = async () => {
    await load();
    if (detail) {
      setPending("load");
      try {
        const refreshed = await readSource(detail.sourceId);
        setSelected((current) => new Set(refreshed.filter((r) => r.eligible && current.has(r.studentId)).map((r) => r.studentId)));
      } catch (error) {
        setDetail(null);
        setSelected(new Set());
        notify(error instanceof Error ? error.message : "The exam could not be refreshed.", "bad");
      } finally {
        setPending(null);
      }
    }
    if (openBatchId) await openBatch(openBatchId);
  };

  const panel = finalResult ? `${styles.panel} ${base.panel}` : styles.panel;
  const refreshButton = <button className={finalResult ? base.heroPrimary : styles.btn} disabled={busy} onClick={() => void refresh()} type="button">
    <RefreshCw size={15} className={pending === "load" ? styles.spin : undefined} />
    {pending === "load" ? "Refreshing…" : "Refresh"}
  </button>;

  return (
    <section className={finalResult ? `${styles.page} ${styles.finalWorkspace} ${base.workspace} ${tabulation.workspace}` : styles.page}>
      {finalResult ? <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><FileSpreadsheet size={17} /> {page.module}</p>
          <h1>Send final marksheets</h1>
          <p>Choose a published final result, review eligible guardians, and track each WhatsApp delivery.</p>
          <div className={base.heroActions}>
            {refreshButton}
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#wa-marksheet-history">Delivery history <ArrowRight size={15} /></a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><FileSpreadsheet size={44} /></div><span><Send size={25} /></span></div>
      </header> : <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Send exam marksheets</h1>
          <p className={styles.lead}>
            Review guardian contacts, personalise the WhatsApp message, and track each child’s marksheet delivery.
          </p>
          <div className={styles.actions}>
            <a className={styles.heroLink} href="#wa-marksheet-source">Choose an exam <ArrowDownRight size={16} /></a>
            {refreshButton}
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSheet}><FileCheck2 size={31} strokeWidth={1.55} /><span /><span /><span /></div>
          <div className={styles.artSend}><Send size={26} strokeWidth={1.8} /></div>
          <i className={styles.artDot} />
        </div>
      </header>}

      {finalResult && <div className={tabulation.metrics} aria-label="Delivery totals">
        {metrics.map(({ label, value, icon: Icon }) => <div key={label}><span><Icon size={17} aria-hidden="true" /></span>
          <div><small>{label}</small><strong>{value ?? "—"}</strong></div></div>)}
      </div>}

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>{providerReady ? `WhatsApp gateway · ${overview?.provider}` : overview ? "WhatsApp gateway disconnected" : "WhatsApp gateway"}</b>
          <div>{overview?.providerNote || (busy ? "Checking connection…" : "Connection status is unavailable.")}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>
          {providerReady ? "Relay configured" : overview ? "Setup required" : "Unknown"}
        </span>
        {isAdmin ? <Link className={styles.settings} href="/settings/whatsapp-api-settings">WhatsApp settings</Link> : null}
      </div>

      {!finalResult && <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={styles.metric} key={label}>
            <Icon size={19} aria-hidden="true" />
            <div><strong>{value ?? "—"}</strong><span>{label}</span></div>
          </div>
        ))}
      </div>}

      <nav aria-label="Marksheet workflow">
        <ol className={styles.rail}>
          {steps.map(({ label, href }, index) => {
            const current = index === step;
            const content = <><span className={styles.railDot}>{index < step ? "✓" : index + 1}</span>{label}</>;
            return <li key={href} className={`${styles.railItem} ${current ? styles.railActive : index < step ? styles.railDone : ""}`}>
              {index === 0 || index === 3 || detail ? <a aria-current={current ? "step" : undefined} href={href}>{content}</a> : <span>{content}</span>}
            </li>;
          })}
        </ol>
      </nav>

      {feedback ? (
        <div className={`${styles.toast} ${feedback.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{feedback.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {feedback.text}</span>
          <button className={styles.toastX} onClick={() => setFeedback(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* ------------------------------------------------- 01 source cards */}
      <section className={panel} id="wa-marksheet-source">
        {finalResult ? <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><BookOpenCheck size={18} /></span><div>
            <h2>Published scheme directory</h2><p>Open a result version to review its eligible guardians.</p>
          </div></div><span className={base.campus}>{campus || "All campuses"} · {filteredSources.length} of {sources.length}</span>
        </div> :
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Pick a published exam</h2>
              <p>{campus || "All campuses"} · {filteredSources.length} of {sources.length} sendable</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input aria-label="Search documents" placeholder="Name, class, or exam code" type="search" value={sourceSearch} onChange={(event) => setSourceSearch(event.target.value)} />
            </label>
          </div>
        </div>}
        {finalResult && <div className={tabulation.filters}><label className={base.search}><Search size={15} />
          <input aria-label="Search documents" placeholder="Scheme, class, term, or version" type="search" value={sourceSearch} onChange={(event) => setSourceSearch(event.target.value)} />
        </label></div>}
        {filteredSources.length ? (
          finalResult ? <ul className={tabulation.examList}>
            {filteredSources.map((s) => <li key={s.id}><button type="button" aria-label={`Open ${s.name}`} aria-pressed={detail?.sourceId === s.id}
              disabled={busy} onClick={() => void openSource(s.id)}>
              <span><strong>{s.name}</strong><small>{[s.reference, s.date].filter(Boolean).join(" · ")}</small></span>
              <span><strong>{s.className}</strong><small>{s.label}</small></span>
              <span className={tabulation.rowBadges}><span className={tabulation.supp}>v{s.version || 1}</span>
                <span className={base.badge} data-status={s.status}>{s.status}</span><ArrowRight size={14} /></span>
            </button></li>)}
          </ul> : <div className={styles.grid}>
            {filteredSources.map((s) => (
              <button
                aria-pressed={detail?.sourceId === s.id}
                className={`${styles.card} ${detail?.sourceId === s.id ? styles.cardOn : ""}`}
                disabled={busy}
                key={s.id}
                onClick={() => void openSource(s.id)}
                type="button"
              >
                <div className={styles.cardHeader}><FileCheck2 size={18} /><span className={styles.cardNo}>{s.reference || s.className}</span></div>
                <p className={styles.cardTitle}>{s.name}</p>
                {s.reference ? <span className={styles.cardNo}>{s.className}</span> : null}
                <p className={styles.cardMeta}>{s.label}</p>
                <div className={styles.cardFoot}>
                  <span className={`${styles.tag} ${styles.tagGreen}`}>{s.status}</span>
                  <span className={styles.cardMeta}>{pending === `source-${s.id}` ? "Opening…" : detail?.sourceId === s.id ? "Loaded" : "Open →"}</span>
                </div>
              </button>
            ))}
          </div>
        ) : (
          finalResult ? <div className={base.empty}>
            <p>{pending === "load" ? "Loading schemes…" : sources.length ? "No schemes match your search." : overview ? "No final-result schemes are published for this campus." : "Refresh to retry loading final schemes."}</p>
            {sources.length ? <button className={styles.miniBtn} onClick={() => setSourceSearch("")} type="button">Clear search</button> : overview && isAdmin && !busy ?
              <Link href="/exam-management/exam-grades/for-final-result">Open Exam Grades <ArrowRight size={14} /></Link> : null}
          </div> : <div className={styles.sourceEmpty}>
            <FileCheck2 size={25} aria-hidden="true" />
            <div>
              <b>{pending === "load" ? "Loading exams…" : sources.length ? "No matching documents" : overview ? (finalResult ? "No published final schemes" : "No exams ready for delivery") : "Exams are unavailable"}</b>
              {sources.length ? <button className={styles.miniBtn} onClick={() => setSourceSearch("")} type="button">Clear search</button> : overview && !busy ? (
                <p>Published and locked {finalResult ? "schemes" : "exams"} appear here. {isAdmin ? <Link href={finalResult ? "/exam-management/exam-grades/for-final-result" : "/exam-management/exam-list"}>{finalResult ? "Open Exam Grades" : "Open Exam List"}</Link> : null}</p>
              ) : null}
            </div>
          </div>
        )}
      </section>

      {/* ------------------------------------------ 02 recipients + message */}
      {detail ? (
        <section className={panel} id="wa-marksheet-recipients">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              {finalResult ? <span className={base.icon}><MessageSquare size={17} /></span> : <span className={styles.step}>02</span>}
              <div>
                <h2 ref={recipientHeading} tabIndex={-1}>{detail.title} · recipients &amp; message</h2>
                <p>{detail.meta} {finalResult ? `· v${detail.version} ` : ""}· {readyCount} ready · {recipients.length - readyCount} skipped</p>
              </div>
            </div>
            <div className={styles.chipRow}>
              <span className={`${styles.tag} ${styles.tagGreen}`}>{selected.size} selected</span>
            </div>
          </div>

          <div className={styles.split}>
            {/* recipients */}
            <div>
              <div className={styles.controls} style={{ marginBottom: 10 }}>
                {(["all", "ready", "skipped"] as const).map((option) => (
                  <button
                    className={`${styles.miniBtn} ${recipientFilter === option ? styles.miniBtnOn : ""}`}
                    aria-pressed={recipientFilter === option}
                    key={option}
                    onClick={() => setRecipientFilter(option)}
                    type="button"
                  >
                    {option === "all" ? "All" : option === "ready" ? "Ready" : "Skipped"}
                  </button>
                ))}
                <label className={styles.search}>
                  <Search size={14} />
                  <input aria-label="Search recipients" placeholder="Search recipients" type="search" value={recipientSearch} onChange={(event) => setRecipientSearch(event.target.value)} />
                </label>
                <button className={styles.miniBtn} disabled={busy || !readyIds.length} onClick={() => setSelected((current) => {
                  if (!allReadySelected) return new Set([...current, ...readyIds]);
                  return new Set([...current].filter((id) => !readyIds.includes(id)));
                })} type="button">
                  {allReadySelected ? "Deselect visible" : "Select visible ready"}
                </button>
                <button className={styles.miniBtn} disabled={busy || !selected.size} onClick={() => setSelected(new Set())} type="button">Clear</button>
              </div>

              <div className={styles.rows}>
                {filteredRecipients.map((r) => (
                  <label
                    className={`${styles.row} ${r.eligible && selected.has(r.studentId) ? styles.rowOn : ""} ${r.eligible ? "" : styles.rowMuted}`}
                    key={r.studentId}
                  >
                    <input
                      aria-label={`Send marksheet to ${r.fullName}`}
                      checked={r.eligible && selected.has(r.studentId)}
                      disabled={busy || !r.eligible}
                      onChange={(event) => setSelected((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(r.studentId); else next.delete(r.studentId);
                        return next;
                      })}
                      type="checkbox"
                    />
                    <span className={`${styles.ava} ${r.eligible ? "" : styles.avaMuted}`}>{initials(r.fullName)}</span>
                    <span className={styles.cell}>
                      <span className={styles.cellName}>{r.fullName}</span>
                      <span className={styles.cellMeta}>{r.guardianName || "Guardian"} · {r.guardianMobile || "no mobile"}</span>
                    </span>
                    <span className={styles.cellEnd}>
                      {r.percentage !== null ? <span className={`${styles.tag} ${styles.tagSlate}`}>{r.percentage}% · {r.grade}</span> : null}
                      <span className={`${styles.tag} ${r.eligible ? styles.tagGreen : styles.tagRed}`}>
                        {r.eligible ? "Ready" : r.reason}
                      </span>
                    </span>
                  </label>
                ))}
                {!filteredRecipients.length ? <p className={styles.empty}>{recipients.length ? "No recipient matches these filters." : "No students on this roster."}</p> : null}
              </div>
            </div>

            {/* compose + whatsapp preview */}
            <div className={styles.editor} id="wa-marksheet-message">
              <div className={styles.label}>Message format</div>
              <div className={styles.segmented} role="group" aria-label="Message format">
                {(["Message", "Document"] as Kind[]).map((kind) => (
                  <button aria-pressed={messageKind === kind} key={kind} onClick={() => setMessageKind(kind)} type="button">
                    {kind === "Message" ? "Text summary" : "Secure document link"}
                  </button>
                ))}
              </div>

              <label className={styles.label} htmlFor="wa-marksheet-body">Template</label>
              <textarea
                className={styles.textarea}
                id="wa-marksheet-body"
                maxLength={BODY_LIMIT}
                onChange={(event) => setTemplates((current) => ({ ...current, [messageKind]: event.target.value }))}
                rows={4}
                value={body}
              />
              <div className={styles.foot}>
                <span className={styles.counter}>{body.length}/{BODY_LIMIT}</span>
                <div className={styles.controls}>
                  {messageKind === "Document" ? (
                    <label className={styles.counter}>
                      Link expiry
                      <input
                        aria-label="Link expiry days"
                        max={90}
                        min={1}
                        aria-invalid={!validExpiry}
                        onChange={(event) => setExpiryDays(event.target.value)}
                        style={{ width: 52, marginLeft: 6, border: "1px solid var(--line)", borderRadius: 8, padding: "4px 6px", fontSize: 12 }}
                        type="number"
                        value={expiryDays}
                      /> days
                    </label>
                  ) : null}
                  <button className={styles.miniBtn} disabled={busy} onClick={() => setTemplates((current) => ({ ...current, [messageKind]: detail.templateDefaults[messageKind] ?? "" }))} type="button">
                    Restore default
                  </button>
                </div>
              </div>
              <div className={styles.tokens}>
                {(TOKENS[scope] ?? TOKENS.Exam).filter((t) => t !== "link" || messageKind === "Document").map((t) => <code key={t}>{`{${t}}`}</code>)}
              </div>
              {problem ? <div className={styles.problem} role="alert"><AlertTriangle size={14} /><span>{problem}</span></div> : null}
              {!validExpiry ? <div role="alert" className={styles.problem}>Enter a whole number from 1 to 90 days.</div> : null}
              {revisionNotice ? <p className={tabulation.rule}>{revisionNotice.trim()} will appear at the start of every message.</p> : null}

              {/* whatsapp chat preview */}
              <div className={styles.phone}>
                <div className={styles.phoneHead}>
                  <span className={styles.phoneAvatar}>{initials(example?.guardianName || "Guardian")}</span>
                  <span>
                    <b>{example?.guardianName || "Guardian"}</b>
                    <small>{example?.guardianMobile || "Select a guardian to preview"}</small>
                  </span>
                </div>
                <div className={styles.phoneBody}>
                  <div className={styles.bubble}>
                    {preview || "Select an eligible guardian to preview the exact WhatsApp message."}
                    <span className={styles.bubbleTime}>
                      Preview
                    </span>
                  </div>
                </div>
                <div className={styles.phoneFoot}>
                  <Send size={11} /> {messageKind === "Document"
                    ? `Secure link expires in ${expiryDays} day(s) and opens one child's marksheet only.`
                    : "Personalised text summary — no document attachment."}
                </div>
              </div>

              {!providerReady ? <p className={styles.providerHint}>Messages will be recorded as failed until a gateway is connected.</p> : null}
              <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || !selected.size || Boolean(problem) || !validExpiry} onClick={() => void send()} type="button">
                <Send size={14} />
                {pending === "send" ? "Queueing…" : `Queue ${selected.size} WhatsApp message${selected.size === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------------- 03 link inspector */}
      <section className={panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            {finalResult ? <span className={base.icon}><ShieldCheck size={17} /></span> : <span className={styles.step}>03</span>}
            <div>
              <h2>Secure link inspector</h2>
              <p>Paste a token or a marksheet link to check its status.</p>
            </div>
          </div>
        </div>
        <div className={styles.linkRow}>
          <label className={styles.linkBox}>
            <Link2 size={14} />
            <input ref={inspector} aria-label="Marksheet token" onChange={(event) => { setLinkInput(event.target.value); setLinkResult(null); }} onKeyDown={(event) => { if (event.key === "Enter" && !busy && linkInput.trim()) void inspectLink(); }} placeholder="Paste a marksheet link or token" value={linkInput} />
          </label>
          <button className={styles.btn} disabled={busy || !linkInput.trim()} onClick={() => void inspectLink()} type="button">
            <ShieldCheck size={14} /> Inspect token
          </button>
          {linkResult ? (
            <span className={styles.linkResult} role="status">
              {linkResult.ok ? <CheckCircle2 size={15} /> : <Info size={15} />}
              <span>
                <b>{linkResult.label}</b>
                {linkResult.detail ? <small>{linkResult.detail}</small> : null}
              </span>
            </span>
          ) : null}
        </div>
      </section>

      {/* ----------------------------------------------- 04 delivery history */}
      <section className={panel} id="wa-marksheet-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            {finalResult ? <span className={base.icon}><Send size={17} /></span> : <span className={styles.step}>04</span>}
            <div>
              <h2 ref={historyHeading} tabIndex={-1}>Delivery history</h2>
              <p>Open a batch to see gateway acceptance, skipped recipients, and links.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagGreen}`}>Sent {overview?.summary.sent ?? 0}</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}>Skipped {overview?.summary.skipped ?? 0}</span>
          </div>
        </div>

        <div className={styles.historyList}>
          {(overview?.batches ?? []).map((batch) => {
            const total = Math.max(batch.sentCount + batch.failedCount + batch.skippedCount + batch.queuedCount + batch.revokedCount, 1);
            const open = openBatchId === batch.id;
            return (
              <div className={styles.batch} key={batch.id}>
                <div className={styles.batchTop}>
                  <div>
                    <b>{batch.batchNo}</b> <span className={styles.batchMeta}>· {batch.messageKind === "Document" ? "Secure links" : "Text summaries"}</span>
                    <div className={styles.batchMeta}>{batch.scopeName} ({batch.className}) · {batch.detailLabel} · {batch.createdAt} · {batch.createdBy}</div>
                  </div>
                  <div className={styles.controls}>
                    <button className={styles.miniBtn} disabled={busy} onClick={() => (open ? setOpenBatchId(null) : void openBatch(batch.id))} type="button">
                      {open ? <X size={12} /> : null}{open ? "Close" : "History"}
                    </button>
                    {isAdmin && (batch.failedCount > 0 || batch.queuedCount > 0) ? (
                      <button className={styles.miniBtn} disabled={busy} onClick={() => void retry(batch.id)} type="button">
                        <RefreshCw size={12} /> {batch.queuedCount ? "Resume" : `Retry ${batch.failedCount}`}
                      </button>
                    ) : null}
                    {isAdmin && batch.messageKind === "Document" && batch.sentCount + batch.queuedCount + batch.failedCount > 0 ? (
                      <button className={styles.miniBtn} disabled={busy} onClick={() => void revoke(batch.id)} type="button">
                        Revoke links
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className={styles.meter} aria-hidden="true">
                  <span className={styles.meterSent} style={{ width: `${(batch.sentCount / total) * 100}%` }} />
                  <span className={styles.meterFailed} style={{ width: `${(batch.failedCount / total) * 100}%` }} />
                  <span className={styles.meterSkipped} style={{ width: `${(batch.skippedCount / total) * 100}%` }} />
                  <span className={styles.meterRevoked} style={{ width: `${(batch.revokedCount / total) * 100}%` }} />
                </div>
                <div className={styles.chipRow} style={{ marginTop: 8 }}>
                  <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.sentCount} sent</span>
                  <span className={`${styles.tag} ${styles.tagRed}`}>{batch.failedCount} failed</span>
                  <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.skippedCount} skipped</span>
                  {batch.queuedCount ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.queuedCount} queued</span> : null}
                  {batch.revokedCount ? <span className={styles.tag}>{batch.revokedCount} revoked</span> : null}
                </div>

                {open && history?.batch.id === batch.id ? (
                  <div className={styles.detail}>
                    <table aria-label="Recipient delivery history">
                      <thead>
                        <tr><th>Guardian / Child</th><th>Result</th><th>Status</th><th>Reason / Error</th><th>Message</th></tr>
                      </thead>
                      <tbody>
                        {history.messages.map((m) => (
                          <tr key={m.id}>
                            <td><b>{m.guardianName || "Guardian"}</b><small>{m.guardianMobile || "no mobile"} · {m.fullName}</small></td>
                            <td>
                              {m.percentage === null ? (m.entryStatus || "—") : `${m.percentage}% · ${m.grade}`}
                              {m.obtained !== null && m.maxMarks ? <small>{m.obtained}/{m.maxMarks}</small> : null}
                            </td>
                            <td>
                              <span className={`${styles.statusDot} ${styles[`status${m.status}`] || ""}`}>{m.status}</span>
                              {m.linkExpiresAt ? <small>link until {m.linkExpiresAt.slice(0, 16)}</small> : null}
                              {m.revokedAt ? <small>revoked {m.revokedAt.slice(0, 16)}</small> : null}
                            </td>
                            <td><small>{m.skipReason || m.error || "—"}</small></td>
                            <td>
                              <small>{m.body ? m.body.slice(0, 110) : "—"}</small>
                              {m.resultToken ? (
                                <button className={styles.miniBtn} onClick={() => { setLinkInput(m.resultToken); setLinkResult(null); inspector.current?.focus(); }} style={{ marginTop: 5 }} type="button">
                                  <Link2 size={11} /> Use token
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            );
          })}
          {!(overview?.batches ?? []).length ? <p className={styles.empty}>{pending === "load" ? "Loading batches…" : "No WhatsApp batches yet."}</p> : null}
        </div>

      </section>
    </section>
  );
}
