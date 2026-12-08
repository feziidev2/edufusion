"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDownRight, Bell, CalendarClock, Lock, MessageSquare, Radio, RefreshCw, Send, Users } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./sms-to-parents-view.module.css";

type StaffMember = {
  id: number; name: string; mobile: string; designation: string; department: string; campus: string;
  eligible: boolean; reason: string; smsReady: boolean;
};
type Batch = {
  id: number; batchNo: string; campus: string; scope: string; title: string; body: string; link: string;
  channels: string[]; delivery: string; scheduledFor: string | null; createdBy: string; createdAt: string;
  total: number; inboxSent: number; scheduled: number; skipped: number; smsSent: number; smsFailed: number; smsQueued: number;
};
type Filters = { campus: string; department: string; designation: string };
type Overview = {
  filters: Filters;
  campuses: string[]; departments: string[]; designations: string[];
  links: { key: string; label: string; path: string }[];
  staff: StaffMember[];
  stats: { staff: number; eligible: number; skipped: number; smsReady: number };
  provider: string | null; canSend: boolean; batches: Batch[];
};
type Notice = { tone: "ok" | "error"; text: string };

const TITLE_MAX = 120;
const BODY_MAX = 600;
const PLACEHOLDERS = [
  { token: "{{name}}", label: "Staff name" },
  { token: "{{designation}}", label: "Designation" },
  { token: "{{department}}", label: "Department" },
  { token: "{{school}}", label: "School" },
];
const EMPTY_FILTERS: Filters = { campus: "", department: "", designation: "" };

async function call<T>(init?: RequestInit, query = ""): Promise<T> {
  const response = await fetch(`/api/notification-to-staff${query}`, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function dateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function render(body: string, staff?: StaffMember, school = "School") {
  return body
    .replaceAll("{{name}}", staff?.name ?? "Staff name")
    .replaceAll("{{designation}}", staff?.designation ?? "Designation")
    .replaceAll("{{department}}", staff?.department ?? "Department")
    .replaceAll("{{school}}", school);
}

export default function NotificationToStaffView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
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

  const load = useCallback(async (next: Filters) => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (next.campus) query.set("campus", next.campus);
      if (next.department) query.set("department", next.department);
      if (next.designation) query.set("designation", next.designation);
      const result = await call<Overview>(undefined, query.toString() ? `?${query}` : "");
      setData(result);
      setFilters(next);
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Notification to staff data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(EMPTY_FILTERS), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const visible = (data?.staff ?? []).filter((staff) => {
    const term = search.trim().toLowerCase();
    return !term || [staff.name, staff.designation, staff.department].join(" ").toLowerCase().includes(term);
  });
  const sample = data?.staff.find((staff) => staff.eligible);
  const providerReady = Boolean(data?.provider);
  const eligible = data?.stats.eligible ?? 0;
  const unlinked = data ? data.stats.skipped : 0;
  const problem = !title.trim() ? "Write a title." : title.trim().length < 3 ? "Title needs at least 3 characters." : body.trim().length < 10 ? "Message needs at least 10 characters." : delivery === "Scheduled" && !scheduledFor ? "Choose a date and time." : null;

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
    if (!window.confirm(`${title.trim()}\n\nThis will ${when} for ${eligible} staff member${eligible === 1 ? "" : "s"} with a login account${useSms ? " (in-app and SMS)" : " (in-app inbox)"}. Continue?`)) return;
    setSending(true);
    try {
      const result = await call<{ batchNo: string; eligible: number; skipped: number; inbox: number; smsSent: number; smsFailed: number; scheduled: boolean }>({
        method: "POST",
        body: JSON.stringify({
          action: "send", title: title.trim(), body: body.trim(), linkKey,
          channels: useSms ? ["InApp", "SMS"] : ["InApp"],
          campus: filters.campus, department: filters.department, designation: filters.designation,
          delivery, scheduledFor: delivery === "Scheduled" ? scheduledFor : "",
        }),
      });
      const parts = result.scheduled
        ? [`Scheduled ${result.batchNo} for ${result.eligible} staff.`]
        : [`Sent ${result.batchNo} to ${result.inbox} staff inboxes.`];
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
    { label: "Staff in audience", value: data?.stats.staff, icon: Users },
    { label: "Ready to notify", value: data?.stats.eligible, icon: Bell },
    { label: "No login account", value: data?.stats.skipped, icon: AlertTriangle },
    { label: "SMS-ready numbers", value: data?.stats.smsReady, icon: MessageSquare },
  ];

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Notification to staff</h1>
          <p className={styles.lead}>Choose a campus, department or designation, write a notice, and deliver it to each staff member&apos;s inbox. Staff without a login account are listed and skipped, never silently dropped.</p>
          <div className={styles.actions}>
            <a className={styles.heroLink} href="#notif-audience">Choose audience <ArrowDownRight size={16} /></a>
            <button className={styles.btn} disabled={loading} onClick={() => void load(filters)} type="button"><RefreshCw size={15} /> Refresh</button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSheet}><Bell size={31} strokeWidth={1.55} /><span /><span /><span /></div>
          <div className={styles.artSend}><Send size={26} strokeWidth={1.8} /></div>
          <i className={styles.artDot} />
        </div>
      </header>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>In-app inbox · always on</b>
          <div>Each notice appears in the staff member&apos;s inbox. Push is not offered yet because no device registration exists; SMS is optional.</div>
        </div>
        <span className={`${styles.channelTag} ${styles.channelTagOn}`}>Inbox live</span>
      </div>
      <div className={styles.channel}>
        <span className={styles.channelIcon}><Lock size={18} /></span>
        <div>
          <b>SMS gateway {providerReady ? `· ${data?.provider}` : "not connected"}</b>
          <div>{providerReady ? "SMS is marked Sent only when the provider accepts it." : "SMS stays Queued until a provider is configured. Nothing is marked Sent without acceptance."}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>{providerReady ? "Relay configured" : data ? "Setup required" : "Checking"}</span>
      </div>
      {unlinked > 0 && (
        <div className={styles.warnBanner} role="note">
          <AlertTriangle size={18} aria-hidden="true" />
          <span><b>{unlinked} staff in this audience have no login account.</b> Inbox notices reach only staff whose login email matches their staff email. Create or link their accounts to include them.</span>
        </div>
      )}

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}
      {failed && <div className={`${styles.toast} ${styles.toastBad}`} role="alert"><span>{failed}</span></div>}

      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={styles.metric} key={label}><Icon size={19} aria-hidden="true" /><div><strong>{value ?? "—"}</strong><span>{label}</span></div></div>
        ))}
      </div>

      <nav aria-label="Notification workflow">
        <ol className={styles.rail}>
          {["Audience", "Compose & send", "Batch history"].map((label, index) => (
            <li key={label} className={styles.railItem}><a href={["#notif-audience", "#notif-compose", "#notif-history"][index]}><span className={styles.railDot}>{index + 1}</span>{label}</a></li>
          ))}
        </ol>
      </nav>

      <div className={styles.panel} id="notif-audience">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>01</span><div><h2>Audience</h2><p>Current staff (Probation, Active or On Leave). Salary, CNIC and bank details are never shown or sent.</p></div></div>
        </div>
        <div className={styles.controls}>
          <select aria-label="Campus" className={styles.search} value={filters.campus} onChange={(e) => void load({ ...filters, campus: e.target.value })}>
            <option value="">All campuses</option>
            {data?.campuses.map((item) => <option key={item}>{item}</option>)}
          </select>
          <select aria-label="Department" className={styles.search} value={filters.department} onChange={(e) => void load({ ...filters, department: e.target.value })}>
            <option value="">All departments</option>
            {data?.departments.map((item) => <option key={item}>{item}</option>)}
          </select>
          <select aria-label="Designation" className={styles.search} value={filters.designation} onChange={(e) => void load({ ...filters, designation: e.target.value })}>
            <option value="">All designations</option>
            {data?.designations.map((item) => <option key={item}>{item}</option>)}
          </select>
          <input aria-label="Search staff" className={styles.search} placeholder="Search name, designation or department" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {loading && !data ? <div className={styles.empty}>Loading audience…</div> : visible.length === 0 ? <div className={styles.empty}>No staff match these filters.</div> : (
          <div className={styles.rows}>
            {visible.slice(0, 200).map((staff) => (
              <div className={`${styles.row} ${staff.eligible ? "" : styles.rowMuted}`} key={staff.id}>
                <div className={styles.cell}><span className={styles.cellName}>{staff.name}</span><span className={styles.cellMeta}>{staff.designation} · {staff.department}{staff.campus ? ` · ${staff.campus}` : ""}{staff.mobile ? ` · ${staff.mobile}` : " · No mobile"}</span></div>
                <div className={styles.cellEnd}><span className={`${styles.tag} ${staff.eligible ? styles.tagGreen : styles.tagSlate}`}>{staff.eligible ? "Eligible" : staff.reason}</span></div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className={styles.panel} id="notif-compose">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>02</span><div><h2>Compose & send</h2><p>Add placeholders where needed. The preview uses the first eligible staff member.</p></div></div>
          <span className={`${styles.tag} ${styles.tagGreen}`}>{eligible} ready</span>
        </div>
        <div className={styles.split}>
          <div>
            <input aria-label="Notice title" className={styles.search} maxLength={TITLE_MAX} placeholder="Notice title, e.g. Staff meeting on Monday" value={title} onChange={(e) => setTitle(e.target.value)} />
            <div className={styles.controls} style={{ marginTop: 10 }}>
              {PLACEHOLDERS.map((p) => <button key={p.token} type="button" className={styles.miniBtn} onClick={() => insertToken(p.token)}>{p.label}</button>)}
            </div>
            <textarea ref={textRef} aria-label="Message" className={styles.textarea} rows={6} maxLength={BODY_MAX + 40} value={body} placeholder="Write the notice staff will read in their inbox." onChange={(e) => setBody(e.target.value)} />
            <div className={styles.counter}>{body.length}/{BODY_MAX} characters</div>
            <div className={styles.controls} style={{ marginTop: 10 }}>
              <select aria-label="Linked screen" className={styles.search} value={linkKey} onChange={(e) => setLinkKey(e.target.value)}>
                {(data?.links ?? []).map((link) => <option key={link.key} value={link.key}>Opens: {link.label}</option>)}
              </select>
              <label className={styles.consent}><input type="checkbox" checked={useSms} disabled={!data?.canSend} onChange={(e) => setUseSms(e.target.checked)} /> Also send SMS</label>
            </div>
            <div className={styles.segmented} role="group" aria-label="Delivery" style={{ marginTop: 10 }}>
              {(["Now", "Scheduled"] as const).map((item) => (
                <button key={item} type="button" aria-pressed={delivery === item} onClick={() => setDelivery(item)}>{item === "Now" ? "Send now" : "Schedule"}</button>
              ))}
            </div>
            {delivery === "Scheduled" && <input aria-label="Schedule date and time" className={styles.search} type="datetime-local" value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} style={{ marginTop: 10 }} />}
            {delivery === "Scheduled" && <p className={styles.providerHint}>Scheduled notices are saved and listed in history; they are delivered by the scheduled dispatcher, which is not yet running.</p>}
            {problem && <p className={styles.problem}>{problem}</p>}
            {data && !data.canSend && <p className={styles.providerHint}>Only administrators can send notifications to staff.</p>}
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={sending || !data?.canSend || Boolean(problem) || eligible === 0} onClick={() => void send()} type="button">
              {delivery === "Scheduled" ? <CalendarClock size={16} /> : <Send size={16} />} {sending ? "Saving…" : delivery === "Scheduled" ? "Schedule notice" : "Send to staff"}
            </button>
          </div>
          <div className={styles.phone} aria-label="Notice preview">
            <div className={styles.phoneHead}><span className={styles.phoneAvatar}>{(sample?.name ?? "S").slice(0, 1)}</span><div><b>{sample ? sample.name : "Preview"}</b><small>{sample ? `${sample.designation} · ${sample.department}` : "Sample staff member"}</small></div></div>
            <div className={styles.phoneBody}>
              <div className={styles.bubble}><b>{title || "Notice title"}</b><br />{render(body || "Your message appears here.", sample)}<span className={styles.bubbleTime}>now</span></div>
            </div>
            <div className={styles.phoneFoot}>Opens: {data?.links.find((l) => l.key === linkKey)?.label ?? "—"}</div>
          </div>
        </div>
      </div>

      <div className={styles.panel} id="notif-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>03</span><div><h2>Batch history</h2><p>Every batch records each staff member, including skipped ones, with inbox and SMS outcomes.</p></div></div>
        </div>
        {!data?.batches.length ? <div className={styles.empty}>No staff notification batches yet.</div> : data.batches.map((batch) => {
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
                <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.inboxSent} in inbox</span>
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
      </div>
    </section>
  );
}
