"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Info,
  Link2,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-send-marks-final-view.module.css";

/**
 * Exam Management > Send Marks To Parents (Final Result).
 *
 * Published final scheme > recipients with visible skip reasons > final
 * summary / secure-link preview (phone mock-up) > honest SMS dispatch >
 * delivery history with batch meters and a result-link inspector.
 *
 * Visual layer: an "aurora dispatch" console — ink-indigo hero with drifting
 * light, glass metric cards, a step rail, recipient cards and a phone preview
 * of the exact SMS a guardian receives.
 */

const endpoint = "/api/exam-management/send-marks-to-parents/for-final-result";

type Kind = "Summary" | "Secure link";
type TemplateDefaults = Record<string, string>;

type Scheme = {
  id: number; schemeNo: string; name: string; className: string; term: string;
  campus: string; status: string; createdAt: string;
};
type Recipient = {
  studentId: number; admissionNo: string; fullName: string; rollNumber: string; section: string;
  guardianName: string; guardianMobile: string; result: string; finalPercentage: number | null;
  grade: string; eligible: boolean; reason: string;
};
type Batch = {
  id: number; batchNo: string; schemeId: number; schemeNo: string; schemeName: string; className: string;
  term: string; messageKind: string; templateBody: string; recipientCount: number; skippedCount: number;
  queuedCount: number; sentCount: number; failedCount: number; provider: string; createdBy: string; createdAt: string;
};
type Message = {
  id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string;
  result: string; finalPercentage: number | null; grade: string; body: string; resultToken: string;
  status: string; skipReason: string; error: string; sentAt: string;
};
type Overview = {
  schemes: Scheme[]; batches: Batch[]; summary: { published: number; batches: number; sent: number; skipped: number };
  templateDefaults: TemplateDefaults; provider: string; providerReady: boolean; providerNote: string;
  linkReady: boolean; school: string; userRole: string;
};
type Detail = {
  scheme: Scheme; recipients: Recipient[]; templateDefaults: TemplateDefaults; batches: Batch[];
  provider: string; providerReady: boolean; providerNote: string; linkReady: boolean; school: string;
};
type History = { batch: Batch; messages: Message[] };
type LinkResult = { ok: boolean; label: string; detail?: string };

const KINDS: Kind[] = ["Summary", "Secure link"];
const PLACEHOLDERS = ["guardian_name", "student_name", "scheme", "class", "term", "percent", "grade", "link", "school"];
const BODY_LIMIT = 600;

async function request<T>(query = "", options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + query, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
  return data as T;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

export default function ExamSendMarksFinalView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  return <FinalDispatch key={campus} campus={campus} page={page} />;
}

function FinalDispatch({ campus, page }: { campus: string; page: PageSpec }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [messageKind, setMessageKind] = useState<Kind>("Summary");
  const [templates, setTemplates] = useState<TemplateDefaults>({});
  const [schemeSearch, setSchemeSearch] = useState("");
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientFilter, setRecipientFilter] = useState<"all" | "ready" | "skipped">("all");
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [pending, setPending] = useState<string | null>("load");
  const [linkInput, setLinkInput] = useState("");
  const [linkResult, setLinkResult] = useState<LinkResult | null>(null);
  const [openBatchId, setOpenBatchId] = useState<number | null>(null);
  const busy = pending !== null;
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setFeedback({ text, tone });
    toastTimer.current = window.setTimeout(() => setFeedback(null), 14000);
  }, []);

  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const load = useCallback(async () => {
    setPending("load");
    try {
      const data = await request<Overview>("");
      setOverview(data);
      setTemplates((current) => ({ ...data.templateDefaults, ...current }));
      setFeedback(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The final result console could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openScheme = useCallback(async (id: number) => {
    setPending(`scheme-${id}`);
    setHistory(null);
    setOpenBatchId(null);
    try {
      const data = await request<Detail>(`?schemeId=${id}`);
      setDetail(data);
      setTemplates((current) => ({ ...data.templateDefaults, ...current }));
      setSelected(new Set());
      setRecipientSearch("");
      setRecipientFilter("all");
    } catch (error) {
      notify(error instanceof Error ? error.message : "The scheme could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify]);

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
  }, [notify]);

  const template = templates[messageKind] ?? "";
  const body = template;

  const problems = useMemo(() => {
    const issues: string[] = [];
    if (!body.trim()) issues.push("Enter the SMS message.");
    if (body.length > BODY_LIMIT) issues.push(`Keep the message within ${BODY_LIMIT} characters.`);
    const unknown = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).find((token) => !PLACEHOLDERS.includes(token));
    if (unknown) issues.push(`Unknown placeholder {${unknown}}.`);
    if (messageKind === "Secure link" && !body.includes("{link}")) issues.push("Include {link} in the secure result link message.");
    if (messageKind === "Summary" && body.includes("{link}")) issues.push("Remove {link} — links belong to the secure result link format.");
    if (messageKind === "Secure link" && detail && !detail.linkReady) issues.push("Set the public school URL before sending result links.");
    return issues;
  }, [body, messageKind, detail]);

  const schemes = overview?.schemes ?? [];
  const term = schemeSearch.trim().toLowerCase();
  const filteredSchemes = schemes.filter((scheme) => [scheme.name, scheme.schemeNo, scheme.className, scheme.term]
    .some((value) => (value || "").toLowerCase().includes(term)));

  const recipients = detail?.recipients ?? [];
  const needle = recipientSearch.trim().toLowerCase();
  const filteredRecipients = recipients.filter((recipient) =>
    (recipientFilter === "all" || (recipientFilter === "ready" ? recipient.eligible : !recipient.eligible))
    && [recipient.fullName, recipient.guardianName, recipient.admissionNo, recipient.guardianMobile].some((value) => (value || "").toLowerCase().includes(needle)));
  const readyIds = filteredRecipients.filter((recipient) => recipient.eligible).map((recipient) => recipient.studentId);
  const allReadySelected = readyIds.length > 0 && readyIds.every((id) => selected.has(id));
  const readyCount = recipients.filter((recipient) => recipient.eligible).length;
  const example = recipients.find((recipient) => selected.has(recipient.studentId));

  const preview = detail && example ? body
    .replace(/\{guardian_name\}/g, example.guardianName || "Guardian")
    .replace(/\{student_name\}/g, example.fullName)
    .replace(/\{percent\}/g, example.finalPercentage === null ? "—" : String(example.finalPercentage))
    .replace(/\{grade\}/g, example.grade)
    .replace(/\{scheme\}/g, detail.scheme.name)
    .replace(/\{class\}/g, detail.scheme.className)
    .replace(/\{term\}/g, detail.scheme.term)
    .replace(/\{school\}/g, detail.school || "EduFusion School")
    .replace(/\{link\}/g, "https://school.example/results/final/abc123") : "";

  const send = async () => {
    if (!detail) return;
    if (!selected.size) return notify("Select at least one guardian to send to.", "bad");
    if (problems.length) return notify(problems[0], "bad");
    setPending("send");
    try {
      const result = await request<{ message: string; batchId: number }>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "send", schemeId: detail.scheme.id, messageKind, body, studentIds: [...selected] }),
      });
      notify(result.message);
      setSelected(new Set());
      const refreshed = await request<Overview>("");
      setOverview(refreshed);
      const nextDetail = await request<Detail>(`?schemeId=${detail.scheme.id}`);
      setDetail(nextDetail);
      await openBatch(result.batchId);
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
      const refreshed = await request<Overview>("");
      setOverview(refreshed);
      await openBatch(batchId);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The retry could not be completed.", "bad");
    } finally {
      setPending(null);
    }
  };

  const inspectLink = async () => {
    const token = linkInput.trim();
    if (!token) return notify("Enter a result token to inspect.", "bad");
    try {
      const response = await fetch(`${endpoint}?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setLinkResult({ ok: false, label: data?.error || "This result link is not active." });
      } else {
        const result = data.result as { studentName: string; scheme: string; percentage: number | null; grade: string };
        setLinkResult({
          ok: true,
          label: `${result.studentName} · ${result.scheme}`,
          detail: `${result.percentage ?? "—"}% · Grade ${result.grade || "—"}`,
        });
      }
    } catch {
      notify("The result link could not be checked.", "bad");
    }
  };

  const step = history || openBatchId !== null ? 3 : detail ? 2 : filteredSchemes.length ? 1 : 0;
  const steps = ["Scheme", "Recipients", "Message", "Delivery"];
  const metrics = [
    { label: "Published schemes", value: overview?.summary.published, icon: ClipboardList, tone: "" },
    { label: "SMS batches", value: overview?.summary.batches, icon: MessageSquare, tone: "" },
    { label: "Sent to gateway", value: overview?.summary.sent, icon: CheckCircle2, tone: "Green" },
    { label: "Skipped results", value: overview?.summary.skipped, icon: Info, tone: "Amber" },
  ];
  const isAdmin = overview?.userRole === "admin";

  return (
    <section className={styles.page}>
      {/* ---------------------------------------------------------- hero */}
      <header className={styles.hero}>
        <span className={`${styles.blob} ${styles.blobA}`} />
        <span className={`${styles.blob} ${styles.blobB}`} />
        <div className={styles.heroTop}>
          <div>
            <p className={styles.eyebrow}>{page.module}</p>
            <h1 className={styles.heroTitle}>{page.title}</h1>
            <p className={styles.heroLead}>
              Publish a final-result scheme, verify every guardian, preview the exact SMS, and follow each delivery —
              skipped results keep their reason, and a secure result link only opens while its delivery is Sent.
            </p>
          </div>
          <div className={styles.heroActions}>
            <button className={styles.heroBtn} disabled={busy} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={pending === "load" ? styles.spin : undefined} />
              {pending === "load" ? "Refreshing…" : "Refresh data"}
            </button>
            <button
              className={`${styles.heroBtn} ${styles.heroBtnAccent}`}
              disabled={busy || !overview?.schemes.length}
              onClick={() => { const first = overview?.schemes[0]; if (first) void openScheme(first.id); }}
              type="button"
            >
              <Sparkles size={15} />
              Start a dispatch
            </button>
          </div>
        </div>
      </header>

      {/* ------------------------------------------------------- metrics */}
      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon, tone }) => (
          <div className={styles.metric} key={label}>
            <span className={`${styles.metricIcon} ${tone ? styles[`metricIcon${tone}`] : ""}`}>
              <Icon size={18} aria-hidden="true" />
            </span>
            <span className={styles.metricText}>
              <span>{label}</span>
              <strong>{value ?? "—"}</strong>
            </span>
          </div>
        ))}
      </div>

      {/* ---------------------------------------------------------- rail */}
      <ol className={styles.rail}>
        {steps.map((label, index) => (
          <li className={`${styles.railItem} ${index === step ? styles.railActive : index < step ? styles.railDone : ""}`} key={label}>
            <span className={styles.railDot}>{index < step ? "✓" : index + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      {feedback ? (
        <div className={`${styles.toast} ${feedback.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{feedback.tone === "bad" ? <Info size={15} /> : <CheckCircle2 size={15} />} {feedback.text}</span>
          <button className={styles.toastX} onClick={() => setFeedback(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      <div className={styles.notice}>
        <Info size={17} aria-hidden="true" />
        <div>
          <b>Final result SMS rules.</b> Only Published final schemes are sendable. Withheld, excluded, not-entered and
          mobile-missing results are skipped with the reason shown. {overview?.providerReady
            ? `Gateway ready · ${overview.provider} — a message is Sent only when the gateway accepts it.`
            : `${overview?.providerNote || "No active SMS settings."} Attempts are recorded as Failed until a gateway is connected.`}
          {!overview?.providerReady ? <> <Link href="/settings/sms-settings">Open SMS Settings <ArrowRight size={13} /></Link></> : null}
        </div>
      </div>

      {/* ----------------------------------------------- 01 scheme picker */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.stepBadge}>01</span>
            <div>
              <h2>Pick a published final scheme</h2>
              <p>{campus || "All campuses"} · {filteredSchemes.length} of {schemes.length} published schemes</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={15} aria-hidden="true" />
              <input aria-label="Search final schemes" placeholder="Search schemes" type="search" value={schemeSearch} onChange={(event) => setSchemeSearch(event.target.value)} />
            </label>
          </div>
        </div>

        {filteredSchemes.length ? (
          <div className={styles.schemeGrid}>
            {filteredSchemes.map((scheme) => {
              const on = detail?.scheme.id === scheme.id;
              return (
                <button
                  aria-pressed={on}
                  className={`${styles.schemeCard} ${on ? styles.schemeCardOn : ""}`}
                  key={scheme.id}
                  onClick={() => void openScheme(scheme.id)}
                  type="button"
                >
                  <p className={styles.schemeName}>{scheme.name}</p>
                  <span className={styles.schemeNo}>{scheme.schemeNo}</span>
                  <p className={styles.schemeMeta}>{scheme.className} · {scheme.term} · {scheme.campus || "Campus"}</p>
                  <div className={styles.schemeFoot}>
                    <span className={`${styles.tag} ${styles.tagGreen}`}>{scheme.status}</span>
                    <span className={styles.schemeMeta}>{pending === `scheme-${scheme.id}` ? "Opening…" : on ? "Loaded" : "Open →"}</span>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <p className={styles.empty}>
            {pending === "load" ? "Loading published schemes…" : schemes.length
              ? "No scheme matches your search."
              : "No published final schemes — publish a final-result scheme in Exam Grades first."}
          </p>
        )}
      </section>

      {/* ------------------------------------------ 02 recipients + message */}
      {detail ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.stepBadge}>02</span>
              <div>
                <h2>{detail.scheme.name} · recipients &amp; message</h2>
                <p>{detail.scheme.className} · {detail.scheme.term} · {readyCount} ready · {recipients.length - readyCount} skipped</p>
              </div>
            </div>
            <div className={styles.chipRow}>
              <span className={`${styles.chip} ${styles.chipTeal}`}>Selected<b>{selected.size}</b></span>
              <span className={`${styles.chip} ${styles.chipGreen}`}>Ready<b>{readyCount}</b></span>
              <span className={`${styles.chip} ${styles.chipRose}`}>Skipped<b>{recipients.length - readyCount}</b></span>
            </div>
          </div>

          <div className={styles.split}>
            {/* recipients */}
            <div>
              <div className={styles.panelHead}>
                <div className={styles.filterRow}>
                  {(["all", "ready", "skipped"] as const).map((option) => (
                    <button
                      className={`${styles.filterBtn} ${recipientFilter === option ? styles.filterBtnOn : ""}`}
                      key={option}
                      onClick={() => setRecipientFilter(option)}
                      type="button"
                    >
                      {option === "all" ? "All" : option === "ready" ? "Ready" : "Skipped"}
                    </button>
                  ))}
                </div>
                <div className={styles.controls}>
                  <label className={styles.search}>
                    <Search size={15} aria-hidden="true" />
                    <input aria-label="Search recipients" placeholder="Search recipients" type="search" value={recipientSearch} onChange={(event) => setRecipientSearch(event.target.value)} />
                  </label>
                  <button className={styles.filterBtn} disabled={busy || !readyIds.length} onClick={() => setSelected(allReadySelected ? new Set() : new Set(readyIds))} type="button">
                    {allReadySelected ? "Deselect visible" : "Select visible ready"}
                  </button>
                  <button className={styles.filterBtn} disabled={busy || !selected.size} onClick={() => setSelected(new Set())} type="button">Clear</button>
                </div>
              </div>

              <div className={styles.recipientList}>
                {filteredRecipients.map((recipient) => {
                  const on = recipient.eligible && selected.has(recipient.studentId);
                  return (
                    <label
                      className={`${styles.recipient} ${on ? styles.recipientOn : ""} ${recipient.eligible ? "" : styles.recipientMuted}`}
                      key={recipient.studentId}
                    >
                      <input
                        aria-label={`Send to ${recipient.fullName}, ${recipient.admissionNo}`}
                        checked={on}
                        disabled={busy || !recipient.eligible}
                        onChange={(event) => setSelected((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(recipient.studentId); else next.delete(recipient.studentId);
                          return next;
                        })}
                        style={{ marginTop: 8 }}
                        type="checkbox"
                      />
                      <span className={`${styles.avatar} ${recipient.eligible ? "" : styles.avatarMuted}`}>{initials(recipient.fullName)}</span>
                      <span className={styles.recipientBody}>
                        <span className={styles.recipientName}>{recipient.fullName}</span>
                        <span className={styles.recipientMeta}>
                          {recipient.guardianName || "Guardian"} · {recipient.guardianMobile || "No mobile"}
                        </span>
                        <span className={styles.resultLine}>
                          <span className={`${styles.tag} ${recipient.eligible ? styles.tagGreen : styles.tagRose}`}>
                            {recipient.eligible ? recipient.result || "Ready" : recipient.reason}
                          </span>
                          {recipient.finalPercentage !== null ? (
                            <span className={`${styles.tag} ${styles.tagSlate}`}>{recipient.finalPercentage}% · {recipient.grade}</span>
                          ) : null}
                        </span>
                      </span>
                    </label>
                  );
                })}
                {!filteredRecipients.length ? (
                  <p className={styles.empty}>{recipients.length ? "No recipient matches these filters." : "This scheme has no students on its roster."}</p>
                ) : null}
              </div>
            </div>

            {/* compose + preview */}
            <div className={styles.split} style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
              <div className={styles.editor}>
                <div className={styles.fieldLabel}>Message nature</div>
                <div className={styles.segmented} role="radiogroup" aria-label="Message nature">
                  {KINDS.map((kind) => (
                    <button
                      aria-checked={messageKind === kind}
                      key={kind}
                      onClick={() => setMessageKind(kind)}
                      role="radio"
                      type="button"
                    >
                      {kind === "Summary" ? "Final summary" : "Secure result link"}
                    </button>
                  ))}
                </div>

                <label className={styles.fieldLabel} htmlFor="final-sms-body">Template / custom body</label>
                <textarea
                  className={styles.textarea}
                  id="final-sms-body"
                  maxLength={BODY_LIMIT}
                  onChange={(event) => setTemplates((current) => ({ ...current, [messageKind]: event.target.value }))}
                  rows={4}
                  value={body}
                />
                <div className={styles.editorFoot}>
                  <span className={styles.counter}>{body.length}/{BODY_LIMIT} characters</span>
                  <button className={styles.filterBtn} disabled={busy} onClick={() => setTemplates((current) => ({ ...current, [messageKind]: detail.templateDefaults[messageKind] ?? "" }))} type="button">
                    Restore default
                  </button>
                </div>
                <div className={styles.placeholderRow}>
                  {PLACEHOLDERS.filter((token) => token !== "link" || messageKind === "Secure link").map((token) => (
                    <code key={token}>{`{${token}}`}</code>
                  ))}
                </div>
                {problems.length ? <div className={styles.alert} role="alert"><Info size={15} /><span>{problems[0]}</span></div> : null}

                <div className={styles.phone}>
                  <div className={styles.phoneTop}>
                    <span className={styles.avatar}>{initials(example?.guardianName || "Guardian")}</span>
                    <span>
                      <b>{example?.guardianName || "Guardian"}</b>
                      <small>{example?.guardianMobile || "Select a guardian to preview"}</small>
                    </span>
                  </div>
                  <div className={styles.phoneBody}>
                    <div className={styles.bubble}>{preview || "Select an eligible guardian to preview the exact SMS."}</div>
                    <p className={styles.phoneFoot}>
                      <Send size={12} /> {messageKind === "Secure link"
                        ? "Opens the published final result without a staff login."
                        : "Personalised with the student's final percentage and grade."}
                    </p>
                  </div>
                </div>

                <button className={`${styles.heroBtn} ${styles.heroBtnAccent}`} disabled={busy || !selected.size || problems.length > 0} onClick={() => void send()} type="button">
                  <Send size={15} />
                  {pending === "send" ? "Dispatching…" : `Send to ${selected.size} guardian${selected.size === 1 ? "" : "s"}`}
                </button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------------- 03 link inspector */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.stepBadge}>03</span>
            <div>
              <h2>Result link inspector</h2>
              <p>Check a token exactly as a parent would — paste a token from a secure-link batch below.</p>
            </div>
          </div>
        </div>
        <div className={styles.linkRow}>
          <label className={styles.linkInput} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Link2 size={15} />
            <input
              aria-label="Result token"
              onChange={(event) => { setLinkInput(event.target.value); setLinkResult(null); }}
              placeholder="Paste a result token…"
              style={{ border: 0, outline: "none", background: "transparent", width: "100%", fontSize: 12.5 }}
              value={linkInput}
            />
          </label>
          <button className={styles.filterBtn} disabled={busy || !linkInput.trim()} onClick={() => void inspectLink()} type="button">
            <ShieldCheck size={14} /> Inspect token
          </button>
          {linkResult ? (
            <span className={styles.linkResult}>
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
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.stepBadge}>04</span>
            <div>
              <h2>Delivery history</h2>
              <p>Every batch keeps its sent, failed and skipped rows with the real reason.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.chip} ${styles.chipGreen}`}>Sent<b>{overview?.summary.sent ?? 0}</b></span>
            <span className={`${styles.chip} ${styles.chipRose}`}>Skipped<b>{overview?.summary.skipped ?? 0}</b></span>
          </div>
        </div>

        <div className={styles.historyList}>
          {(overview?.batches ?? []).map((batch) => {
            const total = Math.max(batch.sentCount + batch.failedCount + batch.skippedCount + batch.queuedCount, 1);
            const open = openBatchId === batch.id;
            return (
              <div className={styles.historyRow} key={batch.id}>
                <div>
                  <b>{batch.batchNo}</b>
                  <span className={styles.schemeMeta}> · {batch.schemeName} ({batch.className} · {batch.term}) · {batch.messageKind}</span>
                  <div className={styles.schemeMeta}>{batch.createdAt} · {batch.createdBy} · provider {batch.provider || "—"}</div>
                  <div className={styles.meter} aria-hidden="true">
                    <span className={styles.meterSent} style={{ width: `${(batch.sentCount / total) * 100}%` }} />
                    <span className={styles.meterFailed} style={{ width: `${(batch.failedCount / total) * 100}%` }} />
                    <span className={styles.meterSkipped} style={{ width: `${(batch.skippedCount / total) * 100}%` }} />
                  </div>
                  <div className={styles.chipRow} style={{ marginTop: 8 }}>
                    <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.sentCount} sent</span>
                    <span className={`${styles.tag} ${styles.tagRose}`}>{batch.failedCount} failed</span>
                    <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.skippedCount} skipped</span>
                    {batch.queuedCount ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.queuedCount} queued</span> : null}
                  </div>
                  {open && history?.batch.id === batch.id ? (
                    <div className={styles.batchList}>
                      <table>
                        <thead>
                          <tr><th>Guardian / Student</th><th>Final result</th><th>Status</th><th>Reason / Error</th><th>Message</th></tr>
                        </thead>
                        <tbody>
                          {history.messages.map((message) => (
                            <tr key={message.id}>
                              <td>
                                <b>{message.guardianName || "Guardian"}</b>
                                <small>{message.guardianMobile || "No mobile"} · {message.fullName}</small>
                              </td>
                              <td>
                                {message.finalPercentage === null ? message.result || "—" : `${message.finalPercentage}% · ${message.grade}`}
                                <small>{message.result}</small>
                              </td>
                              <td>
                                <span className={`${styles.statusDot} ${styles[`status${message.status}`] || ""}`}>{message.status}</span>
                                {message.sentAt ? <small>{message.sentAt}</small> : null}
                              </td>
                              <td><small>{message.skipReason || message.error || "—"}</small></td>
                              <td>
                                <small>{message.body ? message.body.slice(0, 120) : "—"}</small>
                                {message.resultToken ? (
                                  <button
                                    className={styles.filterBtn}
                                    onClick={() => { setLinkInput(message.resultToken); setLinkResult(null); }}
                                    style={{ marginTop: 6 }}
                                    type="button"
                                  >
                                    <Link2 size={12} /> Use token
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
                <div className={styles.controls}>
                  <button className={styles.filterBtn} disabled={busy} onClick={() => (open ? setOpenBatchId(null) : void openBatch(batch.id))} type="button">
                    {open ? <X size={13} /> : null}{open ? "Close" : "History"}
                  </button>
                  {isAdmin && (batch.failedCount > 0 || batch.queuedCount > 0) ? (
                    <button className={styles.filterBtn} disabled={busy} onClick={() => void retry(batch.id)} type="button">
                      <RefreshCw size={13} /> {batch.queuedCount ? "Resume" : `Retry ${batch.failedCount}`}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
          {!(overview?.batches ?? []).length ? (
            <p className={styles.empty}>{pending === "load" ? "Loading batches…" : "No SMS batches yet — send a dispatch to start the delivery log."}</p>
          ) : null}
        </div>
      </section>
    </section>
  );
}
