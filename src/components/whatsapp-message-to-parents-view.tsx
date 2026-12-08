"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, BellRing, CalendarClock, Layers, MessageSquare, Radio, RefreshCw, Search, Send, Users } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./whatsapp-message-to-parents-view.module.css";

type Recipient = {
  studentId: number; guardianName: string; guardianMobile: string; children: string[]; classLabel: string;
  status: "Eligible" | "Skipped"; reason: string;
};
type Preset = { key: string; label: string; body: string };
type Batch = {
  id: number; batchNo: string; campus: string; scope: string; template: string; delivery: string; body: string;
  scheduledFor: string | null; provider: string; createdBy: string; createdAt: string;
  total: number; sent: number; failed: number; skipped: number; queued: number;
};
type Overview = {
  filters: { campus: string; className: string; sectionName: string };
  campuses: string[]; classes: string[]; sections: string[];
  recipients: Recipient[]; presets: Preset[]; bodyLimit: number;
  stats: { families: number; eligible: number; skipped: number; children: number };
  channel: { provider: string | null; ready: boolean; note: string };
  canSend: boolean; batches: Batch[];
};
type Notice = { tone: "ok" | "error"; text: string };

const TOKENS = [
  { token: "{{parent}}", label: "Parent name" },
  { token: "{{child}}", label: "First child" },
  { token: "{{children}}", label: "All children" },
  { token: "{{class}}", label: "Class" },
];

async function call<T>(init?: RequestInit, query = ""): Promise<T> {
  const response = await fetch(`/api/whatsapp-message-to-parents${query}`, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function dateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Mirrors the server rendering so the preview matches what each parent receives. */
function fill(body: string, recipient?: Recipient) {
  if (!recipient) return body.replaceAll("{{parent}}", "Ali Khan").replaceAll("{{child}}", "Hassan Ali").replaceAll("{{children}}", "Hassan Ali, Sara Ali").replaceAll("{{class}}", "Class 5 A");
  return body.replaceAll("{{parent}}", recipient.guardianName).replaceAll("{{child}}", recipient.children[0] ?? "")
    .replaceAll("{{children}}", recipient.children.join(", ")).replaceAll("{{class}}", recipient.classLabel);
}

export default function WhatsappMessageToParentsView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [filters, setFilters] = useState({ campus: "", className: "", sectionName: "" });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [template, setTemplate] = useState("custom_message");
  const [waTemplateName, setWaTemplateName] = useState("");
  const [body, setBody] = useState("");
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
      setFailed(error instanceof Error ? error.message : "WhatsApp parent data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load({ campus: "", className: "", sectionName: "" }), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const families = (data?.recipients ?? []).filter((item) => {
    const term = search.trim().toLowerCase();
    return !term || [item.guardianName, item.guardianMobile, item.children.join(" "), item.classLabel].join(" ").toLowerCase().includes(term);
  });
  const sample = data?.recipients.find((item) => item.status === "Eligible");
  const limit = data?.bodyLimit ?? 600;
  const channelReady = Boolean(data?.channel.ready);
  const eligible = data?.stats.eligible ?? 0;
  const problem = body.trim().length < 10 ? "Message needs at least 10 characters."
    : body.length > limit ? `Message must be ${limit} characters or fewer.`
    : delivery === "Scheduled" && !scheduledFor ? "Choose a date and time."
    : null;

  function pickPreset(preset: Preset) {
    setTemplate(preset.key);
    setBody(preset.body);
  }

  function editBody(value: string) {
    setBody(value);
    const preset = data?.presets.find((item) => item.key === template);
    if (!preset || preset.body !== value) setTemplate("custom_message");
  }

  function insertToken(token: string) {
    const el = textRef.current;
    if (!el) return editBody(`${body}${token}`);
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    editBody(`${body.slice(0, start)}${token}${body.slice(end)}`);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + token.length, start + token.length); });
  }

  async function send() {
    if (!data) return;
    const when = delivery === "Scheduled" ? `schedule it for ${dateTime(scheduledFor)}` : "send it now";
    if (!window.confirm(`This will ${when} to ${eligible} famil${eligible === 1 ? "y" : "ies"} on WhatsApp. Skipped families are recorded with a reason. Continue?`)) return;
    setSending(true);
    try {
      const result = await call<{ batchNo: string; eligible: number; skipped: number; sent: number; failed: number; scheduled: boolean; queued: number }>({
        method: "POST",
        body: JSON.stringify({
          action: "send", template, body: body.trim(), waTemplateName: waTemplateName.trim(),
          campus: filters.campus, class: filters.className, section: filters.sectionName,
          delivery, scheduledFor: delivery === "Scheduled" ? scheduledFor : "",
        }),
      });
      const parts = result.scheduled
        ? [`Scheduled ${result.batchNo} for ${result.eligible} families.`]
        : [`Batch ${result.batchNo}: ${result.sent} accepted by the WhatsApp Cloud API.`];
      if (result.failed) parts.push(`${result.failed} failed.`);
      if (result.queued && !result.scheduled) parts.push(`${result.queued} queued until the WhatsApp Cloud API is connected.`);
      if (result.skipped) parts.push(`${result.skipped} skipped.`);
      setNotice({ tone: "ok", text: parts.join(" ") });
      setBody(""); setTemplate("custom_message"); setScheduledFor(""); setDelivery("Now");
      await load(filters);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The message could not be sent." });
    } finally {
      setSending(false);
    }
  }

  async function retry(batch: Batch) {
    setBusyBatch(batch.id);
    try {
      const result = await call<{ sent: number; failed: number; attempted: number }>({ method: "POST", body: JSON.stringify({ action: "retry", batchId: batch.id }) });
      setNotice({ tone: result.failed ? "error" : "ok", text: `Retried ${result.attempted} messages; ${result.sent} accepted, ${result.failed} failed.` });
      await load(filters);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Retry failed." });
    } finally {
      setBusyBatch(null);
    }
  }

  const metrics = [
    { label: "Families", value: data?.stats.families, icon: Users },
    { label: "Children", value: data?.stats.children, icon: BellRing },
    { label: "Ready to message", value: data?.stats.eligible, icon: MessageSquare },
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
          <p className={base.eyebrow}><MessageSquare size={17} /> {page.module}</p>
          <h1>Message to parents</h1>
          <p>Choose a class, pick a template, and send one WhatsApp message per family. Opted-out and unreachable families are skipped and recorded.</p>
          <div className={base.heroActions}>
            {refresh}
            <a className={`${base.secondary} ${tabulation.heroLink}`} href="#wa-history">Batch history <ArrowRight size={15} /></a>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><MessageSquare size={44} /></div><span><Send size={25} /></span></div>
      </header>

      <div className={tabulation.metrics} aria-label="Audience totals">
        {metrics.map(({ label, value, icon: Icon }) => <div key={label}><span><Icon size={17} aria-hidden="true" /></span>
          <div><small>{label}</small><strong>{value ?? "—"}</strong></div></div>)}
      </div>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>WhatsApp Cloud API {data?.channel.provider ? `· ${data.channel.provider}` : "not configured"}</b>
          <div>{data?.channel.note ?? "Checking the WhatsApp channel…"}</div>
        </div>
        <span className={`${styles.channelTag} ${channelReady ? styles.channelTagOn : ""}`}>{channelReady ? "Cloud API connected" : data ? "Setup required" : "Checking"}</span>
      </div>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}
      {failed && <div className={`${styles.toast} ${styles.toastBad}`} role="alert"><span>{failed}</span></div>}

      <nav aria-label="Message workflow">
        <ol className={styles.rail}>
          {["Audience", "Compose & send", "Batch history"].map((label, index) => (
            <li key={label} className={styles.railItem}><a href={["#wa-audience", "#wa-compose", "#wa-history"][index]}><span className={styles.railDot}>{index + 1}</span>{label}</a></li>
          ))}
        </ol>
      </nav>

      {/* ------------------------------------------------- 01 audience */}
      <section className={`${styles.panel} ${base.panel}`} id="wa-audience">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><Layers size={18} /></span><div>
            <h2>Audience</h2><p>Narrow by campus, class and section. Each guardian mobile appears once.</p>
          </div></div>
          <span className={base.campus}>{eligible} of {data?.stats.families ?? 0} families ready</span>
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
          <label className={base.search}><Search size={15} /><input aria-label="Search families" placeholder="Parent, mobile, child" type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        </div>
        {!data ? <div className={styles.empty}>{loading ? "Loading families…" : "Families could not be loaded."}</div> : !families.length ? <div className={styles.empty}>No families match these filters.</div> : (
          <div className={local.roster}>
            {families.map((item) => (
              <div className={`${local.student} ${item.status === "Eligible" ? "" : local.studentSkipped}`} key={`${item.guardianMobile}-${item.studentId}`}>
                <span className={local.avatar}>{item.guardianName.slice(0, 1).toUpperCase()}</span>
                <div className={local.studentInfo}>
                  <b>{item.guardianName}{item.guardianMobile ? ` · ${item.guardianMobile}` : ""}</b>
                  <small>{item.children.join(", ")} · {item.classLabel}</small>
                </div>
                <span className={`${styles.tag} ${item.status === "Eligible" ? styles.tagGreen : styles.tagSlate}`}>{item.status === "Eligible" ? "Ready" : item.reason}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ------------------------------------------------- 02 compose */}
      <section className={`${styles.panel} ${base.panel}`} id="wa-compose">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><BellRing size={18} /></span><div>
            <h2>Compose &amp; send</h2><p>Start from a template or write your own. Placeholders are filled per family.</p>
          </div></div>
        </div>
        <div className={local.compose}>
          <div className={local.form}>
            <div className={local.presets} role="group" aria-label="Templates">
              {(data?.presets ?? []).map((preset) => (
                <button key={preset.key} type="button" aria-pressed={template === preset.key} onClick={() => pickPreset(preset)}>{preset.label}</button>
              ))}
            </div>
            <label className={local.field}><span>Message</span>
              <textarea ref={textRef} className={local.textarea} maxLength={limit} rows={5} placeholder="Dear {{parent}}, {{child}} ka update…" value={body} onChange={(e) => editBody(e.target.value)} />
            </label>
            <label className={local.field}><span>Meta template name (optional)</span>
              <input className={local.textarea} maxLength={120} placeholder="fee_reminder" value={waTemplateName} onChange={(e) => setWaTemplateName(e.target.value)} />
              <small className={styles.providerHint}>The approved template from Meta. Needed when the guardian has not written to you in the last 24 hours — outside that window the Cloud API only accepts approved templates.</small>
            </label>
            <div className={local.count} data-over={body.length > limit}>{body.length} / {limit}</div>
            <div className={local.tokens} aria-label="Insert placeholder">
              {TOKENS.map((item) => <button key={item.token} type="button" onClick={() => insertToken(item.token)}>{item.label}</button>)}
            </div>
            <div className={local.segmented} role="group" aria-label="Delivery">
              {(["Now", "Scheduled"] as const).map((item) => (
                <button key={item} type="button" aria-pressed={delivery === item} onClick={() => setDelivery(item)}>{item === "Now" ? "Send now" : "Schedule"}</button>
              ))}
            </div>
            {delivery === "Scheduled" && <input aria-label="Schedule date and time" className={base.search} type="datetime-local" value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} />}
            {delivery === "Scheduled" && <p className={styles.providerHint}>Scheduled messages are saved and listed in history; the scheduled dispatcher is not yet running.</p>}
            {problem && <p className={styles.problem}>{problem}</p>}
            {data && !data.canSend && <p className={styles.providerHint}>Only administrators can send WhatsApp messages to parents.</p>}
            <button className={base.primary} disabled={sending || !data?.canSend || Boolean(problem) || eligible === 0} onClick={() => void send()} type="button">
              {delivery === "Scheduled" ? <CalendarClock size={16} /> : <Send size={16} />} {sending ? "Saving…" : delivery === "Scheduled" ? "Schedule message" : "Send to parents"}
            </button>
          </div>
          <div className={local.phone} aria-label="Message preview">
            <div className={local.phoneHead}><span className={local.avatar}>{(sample?.guardianName ?? "P").slice(0, 1).toUpperCase()}</span><div><b>{sample ? sample.guardianName : "Parent"}</b><small>{sample ? sample.classLabel : "Sample family"}</small></div></div>
            <div className={local.phoneBody}>
              <div className={local.bubble}>
                <p>{body.trim() ? fill(body, sample) : "Your message preview appears here."}</p>
                <span>WhatsApp · preview</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------- 03 history */}
      <section className={`${styles.panel} ${base.panel}`} id="wa-history">
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><Send size={18} /></span><div>
            <h2>Batch history</h2><p>Each batch shows how many families were accepted, failed, queued or skipped.</p>
          </div></div>
          <span className={base.campus}>{data?.batches.length ?? 0} batches</span>
        </div>
        {!data?.batches.length ? <div className={styles.empty}>No messages yet. Send the first batch above.</div> : (
          <div className={local.batchList}>
            {data.batches.map((batch) => {
              const denom = batch.total || 1;
              return (
                <article className={styles.batch} key={batch.id}>
                  <div className={styles.batchTop}>
                    <div>
                      <b>{batch.batchNo} · {batch.scope}</b>
                      <div className={styles.batchMeta}>{batch.campus} · {batch.template.replaceAll("_", " ")} · {batch.createdBy} · {dateTime(batch.createdAt)}{batch.delivery === "Scheduled" ? ` · scheduled ${dateTime(batch.scheduledFor)}` : ""}</div>
                    </div>
                    <span className={`${styles.tag} ${batch.delivery === "Scheduled" ? styles.tagAmber : styles.tagGreen}`}>{batch.delivery === "Scheduled" ? "Scheduled" : "Sent now"}</span>
                  </div>
                  <p className={local.bubbleText}>{batch.body}</p>
                  <div className={styles.meter} aria-hidden="true">
                    <span className={styles.meterSent} style={{ width: `${(batch.sent / denom) * 100}%` }} />
                    <span className={styles.meterFailed} style={{ width: `${(batch.failed / denom) * 100}%` }} />
                    <span className={styles.meterSkipped} style={{ width: `${(batch.skipped / denom) * 100}%` }} />
                  </div>
                  <div className={styles.controls}>
                    <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.sent} accepted</span>
                    {batch.failed ? <span className={`${styles.tag} ${styles.tagRed}`}>{batch.failed} failed</span> : null}
                    {batch.queued ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.queued} queued</span> : null}
                    <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.skipped} skipped</span>
                    {data.canSend && channelReady && batch.delivery === "Now" && (batch.failed || batch.queued) ? (
                      <button className={styles.miniBtn} disabled={busyBatch === batch.id} onClick={() => void retry(batch)} type="button">Retry unsent</button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </section>
  );
}
