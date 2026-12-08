"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, BellRing, CalendarClock, GraduationCap, Layers, MessageSquare, Radio, RefreshCw, Search, Send, Users } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./notification-to-students-view.module.css";

type Student = {
  id: string; name: string; guardian: string; classLabel: string; mobile: string;
  eligible: boolean; smsReady: boolean; reason: string;
};
type Batch = {
  id: number; batchNo: string; campus: string; scope: string; title: string; body: string; link: string;
  channels: string[]; delivery: string; scheduledFor: string | null; createdBy: string; createdAt: string;
  total: number; inboxSent: number; scheduled: number; skipped: number; smsSent: number; smsFailed: number; smsQueued: number;
};
type Overview = {
  filters: { campus: string; className: string; sectionName: string };
  campuses: string[]; classes: string[]; sections: string[];
  links: { key: string; label: string; path: string }[];
  students: Student[];
  stats: { students: number; guardians: number; eligible: number; skipped: number; smsReady: number };
  provider: string | null; canSend: boolean; batches: Batch[];
};
type Notice = { tone: "ok" | "error"; text: string };

const TOKENS = [
  { token: "{{student}}", label: "Student name" },
  { token: "{{class}}", label: "Class" },
  { token: "{{guardian}}", label: "Guardian name" },
  { token: "{{admission}}", label: "Admission no." },
];

async function call<T>(init?: RequestInit, query = ""): Promise<T> {
  const response = await fetch(`/api/notification-to-students${query}`, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function dateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function fill(body: string, student?: Student) {
  return body
    .replaceAll("{{student}}", student?.name ?? "Student name")
    .replaceAll("{{class}}", student?.classLabel ?? "Class")
    .replaceAll("{{guardian}}", student?.guardian ?? "Guardian name")
    .replaceAll("{{admission}}", student?.id ?? "Admission no.")
    .replaceAll("{{school}}", "School");
}

export default function NotificationToStudentsView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [filters, setFilters] = useState({ campus: "", className: "", sectionName: "" });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [linkKey, setLinkKey] = useState("noticeboard");
  const [useSms, setUseSms] = useState(false);
  const [delivery, setDelivery] = useState<"Now" | "Scheduled">("Now");
  const [scheduledFor, setScheduledFor] = useState("");
  const [sending, setSending] = useState(false);
  const [busyBatch, setBusyBatch] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async (next: typeof filters) => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (next.campus) query.set("campus", next.campus);
      if (next.className) query.set("class", next.className);
      if (next.sectionName) query.set("section", next.sectionName);
      const result = await call<Overview>(undefined, query.toString() ? `?${query}` : "");
      setData(result);
      setFilters(next);
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Student notification data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load({ campus: "", className: "", sectionName: "" }), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const roster = (data?.students ?? []).filter((student) => {
    const term = search.trim().toLowerCase();
    return !term || [student.name, student.id, student.classLabel, student.guardian].join(" ").toLowerCase().includes(term);
  });
  const sample = data?.students.find((student) => student.eligible);
  const providerReady = Boolean(data?.provider);
  const eligible = data?.stats.eligible ?? 0;
  const problem = !title.trim() ? "Write a title."
    : title.trim().length < 3 ? "Title needs at least 3 characters."
    : body.trim().length < 10 ? "Message needs at least 10 characters."
    : delivery === "Scheduled" && !scheduledFor ? "Choose a date and time."
    : null;

  function insertToken(token: string) {
    const el = textRef.current;
    if (!el) return setBody((current) => `${current}${token}`);
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    setBody(`${body.slice(0, start)}${token}${body.slice(end)}`);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + token.length, start + token.length); });
  }

  async function send() {
    if (!data) return;
    const when = delivery === "Scheduled" ? `schedule it for ${dateTime(scheduledFor)}` : "send it now";
    if (!window.confirm(`${title.trim()}\n\nThis will ${when} for ${eligible} student${eligible === 1 ? "" : "s"} via their guardians${useSms ? " (in-app and SMS)" : " (in-app inbox)"}. Continue?`)) return;
    setSending(true);
    try {
      const result = await call<{ batchNo: string; eligible: number; skipped: number; inbox: number; smsSent: number; smsFailed: number; scheduled: boolean }>({
        method: "POST",
        body: JSON.stringify({
          action: "send", title: title.trim(), body: body.trim(), linkKey,
          channels: useSms ? ["InApp", "SMS"] : ["InApp"],
          campus: filters.campus, class: filters.className, section: filters.sectionName,
          delivery, scheduledFor: delivery === "Scheduled" ? scheduledFor : "",
        }),
      });
      const parts = result.scheduled
        ? [`Scheduled ${result.batchNo} for ${result.eligible} students.`]
        : [`Sent ${result.batchNo} to ${result.inbox} guardian inboxes.`];
      if (result.skipped) parts.push(`${result.skipped} skipped.`);
      if (useSms && !result.scheduled) parts.push(result.smsSent ? `${result.smsSent} SMS accepted.` : "SMS queued until a provider is configured.");
      if (result.smsFailed) parts.push(`${result.smsFailed} SMS failed.`);
      setNotice({ tone: "ok", text: parts.join(" ") });
      setTitle(""); setBody(""); setScheduledFor(""); setDelivery("Now");
      await load(filters);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The notification could not be sent." });
    } finally {
      setSending(false);
    }
  }

  async function retry(batch: Batch) {
    setBusyBatch(batch.id);
    try {
      const result = await call<{ sent: number; attempted: number }>({ method: "POST", body: JSON.stringify({ action: "retry", batchId: batch.id }) });
      setNotice({ tone: "ok", text: `Retried ${result.attempted} SMS; ${result.sent} accepted by the provider.` });
      await load(filters);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Retry failed." });
    } finally {
      setBusyBatch(null);
    }
  }

  const metrics = [
    { label: "Students", value: data?.stats.students, icon: GraduationCap },
    { label: "Guardians linked", value: data?.stats.guardians, icon: Users },
    { label: "Ready to notify", value: data?.stats.eligible, icon: BellRing },
    { label: "Skipped", value: data?.stats.skipped, icon: AlertTriangle },
  ];

  const refresh = (
    <button className={base.secondary} disabled={loading} onClick={() => void load(filters)} type="button">
      <RefreshCw size={15} className={loading ? base.spin : undefined} /> {loading ? "Refreshing…" : "Refresh"}
    </button>
  );

  return (
    <section className={`${styles.page} ${styles.finalWorkspace} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><GraduationCap size={17} /> {page.module}</p>
          <h1>Notify students</h1>
          <p>Pick a class, write a notice, and deliver it to each student&apos;s guardian inbox. Students without an active guardian account are skipped and recorded.</p>
          <div className={base.heroActions}>
            {refresh}
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#notif-history">Batch history <ArrowRight size={15} /></a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><GraduationCap size={44} /></div><span><Send size={25} /></span></div>
      </header>

      <div className={tabulation.metrics} aria-label="Audience totals">
        {metrics.map(({ label, value, icon: Icon }) => <div key={label}><span><Icon size={17} aria-hidden="true" /></span>
          <div><small>{label}</small><strong>{value ?? "—"}</strong></div></div>)}
      </div>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>In-app guardian inbox · always on</b>
          <div>Students have no login, so each notice lands in their guardian&apos;s inbox. Push is not offered yet; SMS is optional.</div>
        </div>
        <span className={`${styles.channelTag} ${styles.channelTagOn}`}>Inbox live</span>
      </div>
      <div className={styles.channel}>
        <span className={styles.channelIcon}><MessageSquare size={18} /></span>
        <div>
          <b>SMS gateway {providerReady ? `· ${data?.provider}` : "not connected"}</b>
          <div>{providerReady ? "SMS is marked Sent only when the provider accepts it." : "SMS stays Queued until a provider is configured. Nothing is marked Sent without acceptance."}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>{providerReady ? "Relay configured" : data ? "Setup required" : "Checking"}</span>
      </div>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}
      {failed && <div className={`${styles.toast} ${styles.toastBad}`} role="alert"><span>{failed}</span></div>}

      <nav aria-label="Notification workflow">
        <ol className={styles.rail}>
          {["Audience", "Compose & send", "Batch history"].map((label, index) => (
            <li key={label} className={styles.railItem}><a href={["#notif-audience", "#notif-compose", "#notif-history"][index]}><span className={styles.railDot}>{index + 1}</span>{label}</a></li>
          ))}
        </ol>
      </nav>

      {/* ------------------------------------------------- 01 audience */}
      <section className={`${styles.panel} ${base.panel}`} id="notif-audience">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><Layers size={18} /></span><div>
            <h2>Audience</h2><p>Narrow by campus, class and section, then review each student&apos;s guardian.</p>
          </div></div>
          <span className={base.campus}>{eligible} of {data?.stats.students ?? 0} ready</span>
        </div>
        <div className={local.filters}>
          <select aria-label="Campus" value={filters.campus} onChange={(e) => void load({ ...filters, campus: e.target.value, className: "", sectionName: "" })}>
            <option value="">All campuses</option>
            {(data?.campuses ?? []).map((campus) => <option key={campus} value={campus}>{campus}</option>)}
          </select>
          <select aria-label="Class" value={filters.className} onChange={(e) => void load({ ...filters, className: e.target.value, sectionName: "" })}>
            <option value="">All classes</option>
            {(data?.classes ?? []).map((cls) => <option key={cls} value={cls}>{cls}</option>)}
          </select>
          <select aria-label="Section" value={filters.sectionName} disabled={!filters.className} onChange={(e) => void load({ ...filters, sectionName: e.target.value })}>
            <option value="">All sections</option>
            {(data?.sections ?? []).map((section) => <option key={section} value={section}>{section}</option>)}
          </select>
          <label className={base.search}><Search size={15} /><input aria-label="Search students" placeholder="Student, admission no., guardian" type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        </div>
        {!data ? <div className={styles.empty}>{loading ? "Loading students…" : "Students could not be loaded."}</div> : !roster.length ? <div className={styles.empty}>No students match these filters.</div> : (
          <div className={local.roster}>
            {roster.map((student) => (
              <div className={`${local.student} ${student.eligible ? "" : local.studentSkipped}`} key={student.id}>
                <span className={local.avatar}>{student.name.slice(0, 1).toUpperCase()}</span>
                <div className={local.studentInfo}>
                  <b>{student.name}</b>
                  <small>{student.classLabel} · {student.id}</small>
                  <small>Guardian: {student.guardian || "—"}{student.mobile ? ` · ${student.mobile}` : ""}</small>
                </div>
                <span className={`${styles.tag} ${student.eligible ? styles.tagGreen : styles.tagSlate}`}>{student.eligible ? "Ready" : student.reason}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ------------------------------------------------- 02 compose */}
      <section className={`${styles.panel} ${base.panel}`} id="notif-compose">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><BellRing size={18} /></span><div>
            <h2>Compose &amp; send</h2><p>Use placeholders to personalise each student&apos;s notice.</p>
          </div></div>
        </div>
        <div className={local.compose}>
          <div className={local.form}>
            <label className={local.field}><span>Title</span>
              <input className={base.search} maxLength={120} placeholder="e.g. Annual sports day on Friday" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className={local.field}><span>Message</span>
              <textarea ref={textRef} className={local.textarea} maxLength={600} rows={5} placeholder="Dear {{guardian}}, {{student}} of {{class}} is invited…" value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            <div className={local.tokens} aria-label="Insert placeholder">
              {TOKENS.map((item) => <button key={item.token} type="button" onClick={() => insertToken(item.token)}>{item.label}</button>)}
            </div>
            <div className={styles.controls}>
              <select aria-label="Linked screen" className={base.search} value={linkKey} onChange={(e) => setLinkKey(e.target.value)}>
                {(data?.links ?? []).map((link) => <option key={link.key} value={link.key}>Opens: {link.label}</option>)}
              </select>
              <label className={local.check}><input type="checkbox" checked={useSms} disabled={!data?.canSend} onChange={(e) => setUseSms(e.target.checked)} /> Also send SMS to guardian</label>
            </div>
            <div className={local.segmented} role="group" aria-label="Delivery">
              {(["Now", "Scheduled"] as const).map((item) => (
                <button key={item} type="button" aria-pressed={delivery === item} onClick={() => setDelivery(item)}>{item === "Now" ? "Send now" : "Schedule"}</button>
              ))}
            </div>
            {delivery === "Scheduled" && <input aria-label="Schedule date and time" className={base.search} type="datetime-local" value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} />}
            {delivery === "Scheduled" && <p className={styles.providerHint}>Scheduled notices are saved and listed in history; the scheduled dispatcher is not yet running.</p>}
            {problem && <p className={styles.problem}>{problem}</p>}
            {data && !data.canSend && <p className={styles.providerHint}>Only administrators can send notifications to students.</p>}
            <button className={base.primary} disabled={sending || !data?.canSend || Boolean(problem) || eligible === 0} onClick={() => void send()} type="button">
              {delivery === "Scheduled" ? <CalendarClock size={16} /> : <Send size={16} />} {sending ? "Saving…" : delivery === "Scheduled" ? "Schedule notice" : "Send to guardians"}
            </button>
          </div>
          <div className={local.phone} aria-label="Notice preview">
            <div className={local.phoneHead}><span className={local.avatar}>{(sample?.name ?? "S").slice(0, 1).toUpperCase()}</span><div><b>{sample ? sample.guardian : "Guardian"}</b><small>{sample ? `For ${sample.name}` : "Sample student"}</small></div></div>
            <div className={local.phoneBody}>
              <div className={local.bubble}><b>{title || "Notice title"}</b><p>{fill(body || "Your message appears here.", sample)}</p><span>now · Opens {data?.links.find((l) => l.key === linkKey)?.label ?? "—"}</span></div>
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------- 03 history */}
      <section className={`${styles.panel} ${base.panel}`} id="notif-history">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><Send size={18} /></span><div>
            <h2>Batch history</h2><p>Every batch records each student, including skipped ones, with inbox and SMS outcomes.</p>
          </div></div>
        </div>
        {!data?.batches.length ? <div className={styles.empty}>No student notification batches yet.</div> : data.batches.map((batch) => {
          const total = Math.max(batch.total, 1);
          return (
            <article className={styles.batch} key={batch.id}>
              <div className={styles.batchTop}>
                <div><b>{batch.batchNo}</b><span className={styles.batchMeta}> · {batch.campus} · {batch.scope} · {batch.delivery === "Scheduled" ? "Scheduled" : "Sent now"}</span></div>
                <span className={styles.batchMeta}>{dateTime(batch.createdAt)} · {batch.createdBy}</span>
              </div>
              <p className={styles.batchMeta}><b>{batch.title}</b> — {batch.body}</p>
              <p className={styles.batchMeta}>Opens {batch.link}{batch.channels.includes("SMS") ? " · in-app + SMS" : " · in-app"}</p>
              <div className={styles.meter} aria-hidden="true">
                <span className={styles.meterSent} style={{ width: `${(batch.inboxSent / total) * 100}%` }} />
                <span className={styles.meterFailed} style={{ width: `${(batch.smsFailed / total) * 100}%` }} />
                <span className={styles.meterSkipped} style={{ width: `${(batch.skipped / total) * 100}%` }} />
              </div>
              <div className={styles.chipRow}>
                <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.inboxSent} in guardian inbox</span>
                {batch.scheduled ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.scheduled} scheduled</span> : null}
                {batch.channels.includes("SMS") && <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.smsSent} SMS sent</span>}
                {batch.smsFailed ? <span className={`${styles.tag} ${styles.tagRed}`}>{batch.smsFailed} SMS failed</span> : null}
                {batch.smsQueued ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.smsQueued} SMS queued</span> : null}
                <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.skipped} skipped</span>
                {data.canSend && providerReady && batch.delivery === "Now" && (batch.smsFailed || batch.smsQueued) ? (
                  <button className={styles.miniBtn} disabled={busyBatch === batch.id} onClick={() => void retry(batch)} type="button">Retry failed SMS</button>
                ) : null}
              </div>
            </article>
          );
        })}
      </section>
    </section>
  );
}
