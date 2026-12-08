"use client";

import Link from "next/link";
import {
  AlertTriangle, ArrowDownRight, BookOpenCheck, CheckCircle2, ChevronRight, FileText, Link2, MessageSquare,
  NotebookPen, Radio, RefreshCw, Search, Send, ShieldCheck, Smartphone,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import {
  diaryDateLabel, diarySmsDefaults, diarySmsSegments, diarySmsTokens, validateDiarySmsTemplate,
  type DiarySmsKind,
} from "@/lib/diary-sms";
import styles from "./diary-sms-view.module.css";

/**
 * Daily Homework Diary > Send Diary Via SMS.
 *
 * Real console: published diaries > guardians with visible skip reasons >
 * SMS preview with segment count > honest dispatch through the configured
 * gateway > delivery history with batch meters, secure-link inspector and
 * admin retry/revoke. Nothing on this page is a demo row.
 */

const ENDPOINT = "/api/daily-homework-diary/send-via-sms";

type DiaryCard = {
  id: number; diaryNo: string; diaryDate: string; className: string; sectionName: string;
  subjectName: string; topic: string; dueDate: string; publishedAt: string; revisedAt: string; createdBy: string;
};
type Recipient = {
  studentId: number; admissionNo: string; fullName: string; guardianName: string; guardianMobile: string;
  eligible: boolean; reason: string; children?: string;
};
type Batch = {
  id: number; batchNo: string; diaryId: number; diaryNo: string; scopeName: string; messageKind: string;
  templateBody: string; delivery: string; provider: string; createdBy: string; createdAt: string;
  recipientCount: number; sentCount: number; failedCount: number; skippedCount: number; revokedCount: number;
};
type MessageRow = {
  id: number; fullName: string; admissionNo: string; guardianName: string; guardianMobile: string;
  children: string; body: string; status: string; skipReason: string; error: string; token: string;
  linkExpiresAt: string; sentAt: string;
};
type Overview = {
  diaries: DiaryCard[]; batches: Batch[];
  summary: { published: number; batches: number; sent: number; skipped: number; failed: number; revoked: number };
  provider: string; providerReady: boolean; providerNote: string;
  templateDefaults: Record<string, string>; userRole: string; campus: string;
};
type Detail = {
  diary: DiaryCard & { classwork: string; homework: string; instructions: string };
  recipients: Recipient[]; batches: Batch[];
  provider: string; providerReady: boolean; providerNote: string;
  templateDefaults: Record<string, string>; userRole: string;
};
type History = { batch: Batch; messages: MessageRow[] };
type LinkResult = { ok: boolean; label: string; detail?: string };

const schoolName = "EduFusion School";

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

const guardianKey = (recipient: Recipient) => recipient.guardianMobile || `student:${recipient.studentId}`;

export default function DiarySmsView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  return <DiarySms key={campus} page={page} />;
}

function DiarySms({ page }: { page: PageSpec }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [openBatchId, setOpenBatchId] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [kind, setKind] = useState<DiarySmsKind>("Summary");
  const [templates, setTemplates] = useState<Record<string, string>>({});
  const [expiryDays, setExpiryDays] = useState("14");
  const [sourceSearch, setSourceSearch] = useState("");
  const [recipientSearch, setRecipientSearch] = useState("");
  const [recipientFilter, setRecipientFilter] = useState<"all" | "ready" | "skipped">("all");
  const [pending, setPending] = useState<string | null>("load");
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [linkInput, setLinkInput] = useState("");
  const [linkResult, setLinkResult] = useState<LinkResult | null>(null);
  const [confirmAsk, setConfirmAsk] = useState<{ title: string; body: string; label: string; run: () => void } | null>(null);
  const busy = pending !== null;
  const toastTimer = useRef<number | null>(null);
  const recipientHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setFeedback({ text, tone });
    toastTimer.current = window.setTimeout(() => setFeedback(null), 14000);
  }, []);

  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const request = useCallback(async <T,>(query = "", options?: RequestInit): Promise<T> => {
    const response = await fetch(ENDPOINT + query, { cache: "no-store", ...options });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
    return data as T;
  }, []);

  const load = useCallback(async () => {
    setPending("load");
    try {
      const data = await request<Overview>();
      setOverview(data);
      setTemplates((current) => ({ ...data.templateDefaults, ...current }));
    } catch (error) {
      notify(error instanceof Error ? error.message : "The diary console could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openDiary = useCallback(async (id: number) => {
    setPending(`diary-${id}`);
    try {
      const data = await request<Detail>(`?diaryId=${id}`);
      setDetail(data);
      setSelected(new Set());
      setRecipientSearch("");
      setRecipientFilter("all");
      setTemplates((current) => ({ ...data.templateDefaults, ...current }));
      requestAnimationFrame(() => recipientHeading.current?.focus());
    } catch (error) {
      notify(error instanceof Error ? error.message : "The diary could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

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

  const body = templates[kind] ?? "";
  const problem = useMemo(() => validateDiarySmsTemplate(body, kind), [body, kind]);

  const diaries = overview?.diaries ?? [];
  const needle = sourceSearch.trim().toLowerCase();
  const filteredDiaries = diaries.filter((d) =>
    [d.topic, d.diaryNo, d.className, d.sectionName, d.subjectName, d.dueDate, d.createdBy]
      .some((value) => (value || "").toLowerCase().includes(needle)));

  const recipients = detail?.recipients ?? [];
  const term = recipientSearch.trim().toLowerCase();
  const filteredRecipients = recipients.filter((r) =>
    (recipientFilter === "all" || (recipientFilter === "ready" ? r.eligible : !r.eligible))
    && [r.fullName, r.children, r.guardianName, r.admissionNo, r.guardianMobile]
      .some((value) => (value || "").toLowerCase().includes(term)));
  const readyKeys = filteredRecipients.filter((r) => r.eligible).map(guardianKey);
  const readyCount = recipients.filter((r) => r.eligible).length;
  const example = recipients.find((r) => selected.has(guardianKey(r)));

  const previewFields: Record<string, string> = detail && example ? {
    guardian_name: example.guardianName || "Guardian",
    student_name: example.children || example.fullName,
    class: detail.diary.className,
    section: detail.diary.sectionName,
    subject: detail.diary.subjectName,
    date: diaryDateLabel(detail.diary.diaryDate),
    topic: detail.diary.topic,
    homework: detail.diary.homework,
    due_date: diaryDateLabel(detail.diary.dueDate),
    link: "[secure diary link]",
    school: schoolName,
  } : {};
  const preview = detail && example
    ? body.replace(/\{(\w+)\}/g, (token, key: string) => previewFields[key] ?? token)
    : "";

  const validExpiry = kind === "Summary" || (/^\d+$/.test(expiryDays) && Number(expiryDays) >= 1 && Number(expiryDays) <= 90);

  const toggle = (key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const send = async () => {
    if (!detail) return;
    if (!selected.size) return notify("Select at least one guardian to send to.", "bad");
    if (problem) return notify(problem, "bad");
    if (!validExpiry) return notify("Link expiry must be between 1 and 90 days.", "bad");
    setConfirmAsk({
      title: "Send diary SMS",
      body: `Create an SMS batch for ${selected.size} guardian(s) of "${detail.diary.topic}"? The gateway confirms every message — nothing is marked sent without acceptance.`,
      label: "Create batch",
      run: () => void dispatch("send"),
    });
  };

  const dispatch = async (action: "send" | "retry" | "revoke", batchId?: number) => {
    if (action === "send" && !detail) return;
    setPending(action === "send" ? action : `${action}-${batchId}`);
    try {
      const payload = action === "send"
        ? {
          action: "send", diaryId: detail!.diary.id, messageKind: kind, templateBody: body,
          guardianKeys: [...selected], expiryDays: Number(expiryDays),
        }
        : { action, batchId };
      const result = await request<{ message: string; batchId?: number; counts?: { failed: number } }>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      notify(result.message, result.counts?.failed ? "bad" : "ok");
      if (action === "send") {
        setSelected(new Set());
        await load();
        if (result.batchId) await openBatch(result.batchId);
        historyHeading.current?.focus();
      } else {
        await load();
        if (batchId) await openBatch(batchId);
      }
    } catch (error) {
      const label = action === "send" ? "The send" : action === "retry" ? "The retry" : "The revoke";
      notify(error instanceof Error ? error.message : `${label} could not be completed.`, "bad");
    } finally {
      setPending(null);
    }
  };

  const retry = async (batchId: number) => {
    setConfirmAsk({
      title: "Retry failed messages",
      body: "Try the failed messages of this batch once more through the SMS gateway? Messages that were skipped are not touched.",
      label: "Retry now",
      run: () => void dispatch("retry", batchId),
    });
  };

  const revoke = async (batchId: number) => {
    setConfirmAsk({
      title: "Revoke diary links",
      body: "Disable every active diary link in this batch? The guardians' links resolve as revoked from that moment.",
      label: "Revoke links",
      run: () => void dispatch("revoke", batchId),
    });
  };

  const inspectLink = async () => {
    const input = linkInput.trim();
    let token = input;
    try { token = new URL(input).searchParams.get("token") || input; } catch { /* a bare token also works */ }
    if (!token) return notify("Enter a diary token to inspect.", "bad");
    setPending("inspect");
    try {
      const response = await fetch(`${ENDPOINT}?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setLinkResult({ ok: false, label: data?.error || "This diary link is not active." });
      } else {
        const diary = data.diary as { topic: string; className: string; subjectName: string };
        setLinkResult({ ok: true, label: `${diary.topic} · ${diary.className}`, detail: `${diary.className} · ${diary.subjectName}` });
      }
    } catch {
      notify("The diary link could not be checked.", "bad");
    } finally {
      setPending(null);
    }
  };

  const step = openBatchId !== null ? 3 : selected.size ? 2 : detail ? 1 : 0;
  const steps = [
    { label: "Published diary", href: "#diary-sms-source" },
    { label: "Guardians & message", href: "#diary-sms-recipients" },
    { label: "Send", href: "#diary-sms-message" },
    { label: "Delivery", href: "#diary-sms-history" },
  ];
  const metrics = [
    { label: "Published diaries", value: overview?.summary.published, icon: BookOpenCheck },
    { label: "SMS batches", value: overview?.summary.batches, icon: MessageSquare },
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
        const refreshed = await request<Detail>(`?diaryId=${detail.diary.id}`);
        setDetail(refreshed);
        setSelected((current) => new Set([...current].filter((key) =>
          refreshed.recipients.some((r) => guardianKey(r) === key && r.eligible))));
      } catch (error) {
        setDetail(null);
        setSelected(new Set());
        notify(error instanceof Error ? error.message : "The diary could not be refreshed.", "bad");
      } finally {
        setPending(null);
      }
    }
    if (openBatchId) await openBatch(openBatchId);
  };

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Send diary via SMS</h1>
          <p className={styles.lead}>
            Pick a published diary, review every guardian contact with its reason, send a concise SMS with a secure
            full-diary link, and track what the gateway really did.
          </p>
          <div className={styles.actions}>
            <a className={styles.btn} href="#diary-sms-source">Choose a diary <ArrowDownRight size={16} /></a>
            <button className={styles.btn} disabled={busy} onClick={() => void refresh()} type="button">
              <RefreshCw size={15} className={pending === "load" ? styles.spin : undefined} /> {pending === "load" ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artPhone} />
          <div className={styles.artBubble}><i /><i /><i /></div>
          <div className={styles.artSignal}><Send size={22} strokeWidth={1.9} /></div>
        </div>
      </header>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>{providerReady ? `SMS gateway · ${overview?.provider}` : overview ? "SMS gateway disconnected" : "SMS gateway"}</b>
          <div>{overview?.providerNote || (busy ? "Checking connection…" : "Connection status is unavailable.")}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>
          {providerReady ? "Relay configured" : overview ? "Setup required" : "Unknown"}
        </span>
        <Link className={styles.tagSlate} href="/settings/sms-settings">SMS settings</Link>
      </div>

      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={styles.metric} key={label}>
            <Icon size={19} aria-hidden="true" />
            <div><strong>{value ?? "—"}</strong><span>{label}</span></div>
          </div>
        ))}
      </div>

      <nav aria-label="Diary SMS workflow">
        <ol className={styles.rail}>
          {steps.map(({ label, href }, index) => {
            const current = index === step;
            const done = index < step;
            return (
              <Fragment key={href}>
                {index > 0 && <span className={styles.railArrow} aria-hidden="true"><ChevronRight size={13} /></span>}
                <li className={`${styles.railItem} ${current ? styles.railCurrent : done ? styles.railDone : ""}`}>
                  <a aria-current={current ? "step" : undefined} href={href}>
                    <span className={styles.railIndex}>{done ? "✓" : String(index + 1).padStart(2, "0")}</span>
                    <span className={styles.railLabel}>{label}</span>
                  </a>
                </li>
              </Fragment>
            );
          })}
        </ol>
      </nav>

      {confirmAsk ? (
        <div className={styles.modal} role="presentation" onClick={() => setConfirmAsk(null)}>
          <div className={styles.modalCard} role="dialog" aria-modal="true" aria-label={confirmAsk.title}
            onClick={(event) => event.stopPropagation()}>
            <h3>{confirmAsk.title}</h3>
            <p>{confirmAsk.body}</p>
            <div className={styles.modalActions}>
              <button className={`${styles.btn} ${styles.btnPrimary}`} type="button"
                onClick={() => { const run = confirmAsk.run; setConfirmAsk(null); run(); }}>
                {confirmAsk.label}
              </button>
              <button className={`${styles.btn}`} type="button" onClick={() => setConfirmAsk(null)}>Cancel</button>
            </div>
          </div>
        </div>
      ) : null}

      {feedback ? (
        <div className={`${styles.toast} ${feedback.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{feedback.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {feedback.text}</span>
          <button className={styles.toastX} onClick={() => setFeedback(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* ------------------------------------------------- 01 published diary */}
      <section className={styles.panel} id="diary-sms-source">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Pick a published diary</h2>
              <p>{overview?.campus || "All campuses"} · {filteredDiaries.length} of {diaries.length} published</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input aria-label="Search diaries" placeholder="Topic, class, subject or date" type="search" value={sourceSearch} onChange={(event) => setSourceSearch(event.target.value)} />
            </label>
          </div>
        </div>
        {filteredDiaries.length ? (
          <div className={styles.grid}>
            {filteredDiaries.map((diary) => (
              <button className={`${styles.card} ${detail?.diary.id === diary.id ? styles.cardOn : ""}`} key={diary.id} type="button"
                disabled={busy} aria-pressed={detail?.diary.id === diary.id} onClick={() => void openDiary(diary.id)}>
                <p className={styles.cardTitle}>{diary.topic}</p>
                <span className={styles.cardNo}>{diary.diaryNo}</span>
                <p className={styles.cardMeta}>
                  {diary.className} · {diary.sectionName} · {diary.subjectName}<br />
                  {diaryDateLabel(diary.diaryDate)} · due {diaryDateLabel(diary.dueDate)}
                </p>
                <div className={styles.cardFoot}>
                  <span className={styles.tagGreen}>Published</span>
                  {diary.revisedAt ? <span className={styles.tagAmber}>Revised</span> : <span className={styles.tagSlate}>{diary.createdBy}</span>}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.sourceEmpty}>
            <NotebookPen size={26} />
            <div>
              <b>{diaries.length ? "No diary matches this search." : "No published diary yet"}</b>
              <p>{diaries.length ? "Clear the search to see every published diary." : "Publish a diary in Add & Manage Diaries first."}</p>
            </div>
            <Link href="/daily-homework-diary/add-and-manage-diaries">Open Add &amp; Manage Diaries</Link>
          </div>
        )}
      </section>

      {/* -------------------------------------------- 02 guardians + message */}
      {detail ? (
        <section className={styles.panel} id="diary-sms-recipients">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>{detail.diary.topic}</h2>
                <p>
                  {detail.diary.className} · {detail.diary.sectionName} · {detail.diary.subjectName} ·{" "}
                  {diaryDateLabel(detail.diary.diaryDate)} · {recipients.length} guardians · {readyCount} ready
                </p>
              </div>
            </div>
            <span className={styles.tagBlue}>{selected.size} selected</span>
          </div>

          <div className={styles.split}>
            <div>
              <div className={styles.controls}>
                {(["all", "ready", "skipped"] as const).map((filter) => (
                  <button key={filter} className={`${styles.miniBtn} ${recipientFilter === filter ? styles.miniBtnOn : ""}`} type="button"
                    onClick={() => setRecipientFilter(filter)}>
                    {filter === "all" ? "All" : filter === "ready" ? "Ready" : "Skipped"}
                  </button>
                ))}
                <label className={styles.search}>
                  <Search size={14} />
                  <input aria-label="Search guardians" placeholder="Search guardians" type="search" value={recipientSearch} onChange={(event) => setRecipientSearch(event.target.value)} />
                </label>
                <button className={styles.miniBtn} type="button" onClick={() => setSelected(new Set(readyKeys))}>Select visible</button>
                <button className={styles.miniBtn} type="button" onClick={() => setSelected(new Set())}>Clear</button>
              </div>
              <div className={styles.rows} style={{ marginTop: 10 }}>
                {filteredRecipients.length ? filteredRecipients.map((recipient) => {
                  const key = guardianKey(recipient);
                  const on = selected.has(key);
                  return (
                    <label className={`${styles.row} ${on ? styles.rowOn : ""} ${recipient.eligible ? "" : styles.rowMuted}`} key={key}>
                      <input type="checkbox" checked={on} disabled={!recipient.eligible} onChange={() => toggle(key)} />
                      <span className={`${styles.ava} ${recipient.eligible ? "" : styles.avaMuted}`}>{initials(recipient.children || recipient.fullName)}</span>
                      <span className={styles.cell}>
                        <span className={styles.cellName}>{recipient.children || recipient.fullName}</span>
                        <span className={styles.cellMeta}>{recipient.guardianName} · {recipient.guardianMobile || "no mobile"} · {recipient.admissionNo}</span>
                      </span>
                      <span className={styles.cellEnd}>
                        {recipient.eligible
                          ? <span className={styles.tagGreen}>Ready</span>
                          : <span className={styles.tagAmber} title={recipient.reason}>{recipient.reason}</span>}
                      </span>
                    </label>
                  );
                }) : <p className={styles.empty}>No guardian matches this filter.</p>}
              </div>
            </div>

            <div className={styles.editor} id="diary-sms-message">
              <span className={styles.label}>Message nature</span>
              <div className={styles.segmented}>
                <button type="button" aria-pressed={kind === "Summary"} onClick={() => setKind("Summary")}>Text summary</button>
                <button type="button" aria-pressed={kind === "Secure link"} onClick={() => setKind("Secure link")}>Secure diary link</button>
              </div>
              <textarea className={styles.textarea} rows={5} aria-label="SMS message" value={body}
              onChange={(event) => setTemplates((current) => ({ ...current, [kind]: event.target.value }))} />
              <div className={styles.foot}>
                <span className={styles.counter}>{body.length}/600 chars · {diarySmsSegments(body)} segment(s)</span>
                <span className={styles.controls}>
                  {kind === "Secure link" && <>
                    <input aria-label="Link expiry days" className={styles.search} style={{ width: 92 }} type="number" min={1} max={90} value={expiryDays}
                      onChange={(event) => setExpiryDays(event.target.value)} />
                    <span className={styles.counter}>days</span>
                  </>}
                  <button className={styles.miniBtn} type="button" onClick={() => setTemplates((current) => ({ ...current, [kind]: diarySmsDefaults[kind] }))}>Restore default</button>
                </span>
              </div>
              <div className={styles.tokens}>
                {diarySmsTokens.map((token) => <code key={token}>{`{${token}}`}</code>)}
              </div>
              {problem ? <p className={styles.problem}><AlertTriangle size={14} /> {problem}</p> : null}
              <div className={styles.phone}>
                <div className={styles.phoneHead}>
                  <span className={styles.phoneAvatar}>{example ? initials(example.guardianName) : "G"}</span>
                  <span><b>{example?.guardianName || "Guardian"}</b><small>{example?.guardianMobile || "no mobile on record"}</small></span>
                </div>
                <div className={styles.phoneBody}>
                  {example ? <div className={styles.bubble}>
                    {preview}
                    <span className={styles.bubbleTime}>now</span>
                  </div> : <p className={styles.empty}>Select a guardian to preview the SMS.</p>}
                </div>
                <div className={styles.phoneFoot}><Smartphone size={13} /> {diarySmsSegments(preview) || 1} segment(s) · {preview.length} characters</div>
              </div>
              <div className={styles.controls}>
                <button className={`${styles.btn} ${styles.btnPrimary}`} type="button" disabled={busy || !selected.size || Boolean(problem) || !validExpiry}
                  onClick={() => void send()}>
                  <Send size={15} /> {selected.size ? `Send ${selected.size} SMS` : "Send SMS"}
                </button>
                <span className={styles.counter}>
                  <ShieldCheck size={12} /> Long content is never truncated — a secure link carries the full diary.
                </span>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* ------------------------------------------------------- 03 history */}
      <section className={styles.panel} id="diary-sms-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Delivery history</h2>
              <p>Sent, failed, skipped and revoked diary messages — every skip keeps its reason.</p>
            </div>
          </div>
          <span className={styles.tagSlate}>{overview?.summary.batches ?? 0} batches</span>
        </div>

        <div className={styles.linkRow}>
          <label className={styles.linkBox}>
            <Link2 size={14} />
            <input aria-label="Diary token" placeholder="Paste a secure diary link or token" value={linkInput}
              onChange={(event) => { setLinkInput(event.target.value); setLinkResult(null); }} />
          </label>
          <button className={styles.miniBtn} type="button" disabled={busy || !linkInput.trim()} onClick={() => void inspectLink()}>Inspect link</button>
          {linkResult ? <span className={styles.linkResult} data-ok={linkResult.ok}>
            <span>{linkResult.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {linkResult.label}
              {linkResult.detail ? <small>{linkResult.detail}</small> : null}</span>
          </span> : null}
        </div>

        {overview?.batches.length ? (
          <div className={styles.historyList} style={{ marginTop: 12 }}>
            {overview.batches.map((batch) => {
              const total = Math.max(1, batch.recipientCount);
              const opened = openBatchId === batch.id;
              return (
                <article className={styles.batch} key={batch.id}>
                  <div className={styles.batchTop}>
                    <div>
                      <b>{batch.batchNo}</b>
                      <p className={styles.batchMeta}>{batch.scopeName} · {batch.messageKind} · {batch.createdBy} · {batch.createdAt}</p>
                    </div>
                    <span className={styles.controls}>
                      <button className={styles.miniBtn} type="button" onClick={() => void openDiary(batch.diaryId)}>Open diary</button>
                      <button className={styles.miniBtn} type="button" onClick={() => void (opened ? openBatch(batch.id) : openBatch(batch.id).then(() => historyHeading.current?.focus()))}>
                        {opened ? "Refresh batch" : "Details"}
                      </button>
                      {isAdmin && batch.failedCount > 0 && <button className={styles.miniBtn} type="button" disabled={busy} onClick={() => void retry(batch.id)}>Retry {batch.failedCount}</button>}
                      {isAdmin && (batch.sentCount > 0 || batch.failedCount > 0) && <button className={styles.miniBtn} type="button" disabled={busy} onClick={() => void revoke(batch.id)}>Revoke links</button>}
                    </span>
                  </div>
                  <div className={styles.meter} aria-hidden="true">
                    <span className={styles.meterSent} style={{ width: `${(batch.sentCount / total) * 100}%` }} />
                    <span className={styles.meterFailed} style={{ width: `${(batch.failedCount / total) * 100}%` }} />
                    <span className={styles.meterSkipped} style={{ width: `${(batch.skippedCount / total) * 100}%` }} />
                    <span className={styles.meterRevoked} style={{ width: `${(batch.revokedCount / total) * 100}%` }} />
                  </div>
                  <p className={styles.batchMeta}>
                    {batch.recipientCount} recipients · {batch.sentCount} sent · {batch.failedCount} failed · {batch.skippedCount} skipped · {batch.revokedCount} revoked
                    {batch.provider ? ` · provider ${batch.provider}` : ""}
                  </p>
                  {opened && history?.batch.id === batch.id ? (
                    <div className={styles.detail}>
                      <table>
                        <thead>
                          <tr><th>Guardian</th><th>Children</th><th>Status</th><th>Message</th></tr>
                        </thead>
                        <tbody>
                          {history.messages.map((message) => (
                            <tr key={message.id}>
                              <td>{message.guardianName}<small>{message.guardianMobile}</small></td>
                              <td>{message.children || message.fullName}</td>
                              <td>
                                <span className={`${styles.statusDot} ${styles[`status${message.status}`] ?? ""}`}>{message.status}</span>
                                {message.skipReason ? <small>{message.skipReason}</small> : null}
                                {message.error ? <small>{message.error}</small> : null}
                              </td>
                              <td>{message.body || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <div className={styles.sourceEmpty} style={{ marginTop: 12 }}>
            <FileText size={24} />
            <div><b>No diary SMS batch yet</b><p>Sent, failed and duplicate-skipped recipients appear here with their reason.</p></div>
          </div>
        )}
      </section>
    </section>
  );
}
