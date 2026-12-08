"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Mail, RefreshCw, RotateCcw, Send } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import local from "./email-alerts-view.module.css";

type Status = "Queued" | "Scheduled" | "Sent" | "Failed";
type Message = {
  id: number;
  messageNo: string;
  purpose: string;
  toEmail: string;
  toName: string;
  subject: string;
  body: string;
  relatedRecord: string;
  secureLink: string | null;
  sendMode: "Now" | "Scheduled";
  scheduledFor: string | null;
  status: Status;
  statusNote: string;
  providerRef: string | null;
  sentAt: string | null;
  createdBy: string;
  createdAt: string | null;
};
type Overview = {
  canSend: boolean;
  channel: { ready: boolean; note: string; sender: { name: string; email: string } | null };
  purposes: string[];
  stats: { total: number; sent: number; queued: number; scheduled: number; failed: number };
  messages: Message[];
};
type Tab = "Compose" | "Preview" | "Provider Status";
type Form = {
  toEmail: string;
  toName: string;
  purpose: string;
  relatedRecord: string;
  subject: string;
  body: string;
  secureLink: string;
  mode: "now" | "schedule";
  scheduledFor: string;
};
type Notice = { tone: "ok" | "error"; text: string };

const EMPTY: Form = {
  toEmail: "",
  toName: "",
  purpose: "General message",
  relatedRecord: "",
  subject: "",
  body: "",
  secureLink: "",
  mode: "now",
  scheduledFor: "",
};
const TABS: Tab[] = ["Compose", "Preview", "Provider Status"];
const STATUS_TAG: Record<Status, string> = {
  Sent: styles.tagGreen,
  Queued: styles.tagAmber,
  Scheduled: styles.tagSlate,
  Failed: styles.tagRed,
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "Email alerts could not complete this request.");
  return data;
}

function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function when(value: string | null) {
  if (!value) return "—";
  return new Date(value.replace(" ", "T")).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

function outcome(m: Message | undefined): Notice {
  if (!m) return { tone: "ok", text: "Saved." };
  if (m.status === "Sent") return { tone: "ok", text: `Sent. The relay accepted ${m.messageNo}.` };
  if (m.status === "Failed") return { tone: "error", text: `${m.messageNo} failed: ${m.statusNote}` };
  return { tone: "ok", text: `${m.messageNo} is ${m.status}. ${m.statusNote}` };
}

export default function EmailAlertsView({ page, history }: { page: PageSpec; history: boolean }) {
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [tab, setTab] = useState<Tab>("Compose");
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<Status | "All">("All");

  const load = useCallback(async () => {
    try {
      setData(await call<Overview>("/api/email-alerts"));
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Email alerts could not be loaded.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const canSend = Boolean(data?.canSend);
  const channelReady = Boolean(data?.channel.ready);
  const scheduleValid = form.scheduledFor !== "" && new Date(form.scheduledFor).getTime() > Date.now();
  const checks = [
    { label: "Recipient", ok: EMAIL_RE.test(form.toEmail.trim()), hint: "One valid email address. No CC or BCC." },
    { label: "Subject", ok: form.subject.trim().length > 0 && form.subject.length <= 200, hint: "Required, up to 200 characters." },
    { label: "Message", ok: form.body.trim().length > 0 && form.body.length <= 5000, hint: "Required, up to 5,000 characters." },
    {
      label: "Secure link",
      ok: !form.secureLink.trim() || /^https:\/\/\S+$/.test(form.secureLink.trim()),
      hint: "Optional. Must start with https://",
    },
    { label: "Schedule", ok: form.mode === "now" || scheduleValid, hint: "Choose a future date and time, or send now." },
  ];
  const allOk = checks.every((c) => c.ok);
  const rows = (data?.messages ?? []).filter(
    (m) =>
      (statusFilter === "All" || m.status === statusFilter) &&
      (!search.trim() ||
        [m.messageNo, m.toEmail, m.toName, m.subject].join(" ").toLowerCase().includes(search.trim().toLowerCase())),
  );

  function payload() {
    return {
      toEmail: form.toEmail.trim(),
      toName: form.toName.trim(),
      purpose: form.purpose,
      relatedRecord: form.relatedRecord.trim(),
      subject: form.subject.trim(),
      body: form.body.trim(),
      secureLink: form.secureLink.trim(),
      scheduledFor: form.scheduledFor,
    };
  }

  async function check() {
    setBusy("check");
    try {
      await call("/api/email-alerts", { method: "POST", body: JSON.stringify({ action: "check", ...payload() }) });
      setNotice({ tone: "ok", text: "Details check out. Sending will record the message in the log below." });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Check failed." });
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!allOk) {
      setNotice({ tone: "error", text: "Fix the highlighted checks before sending." });
      return;
    }
    const schedule = form.mode === "schedule";
    const question = schedule
      ? `Save this email for ${form.scheduledFor.replace("T", " ")}? Automatic sending is not running yet, so it stays Scheduled until you use Send now on it in the log.`
      : `Send to ${form.toEmail.trim()} now?\n\n${
          channelReady
            ? "The relay must accept the message before it is marked Sent."
            : "The email channel is not connected, so this will be saved as Queued and not sent."
        }`;
    if (!window.confirm(question)) return;
    setBusy("send");
    try {
      const out = await call<{ ok: true; overview: Overview }>("/api/email-alerts", {
        method: "POST",
        body: JSON.stringify({ action: "send", mode: form.mode, ...payload() }),
      });
      setData(out.overview);
      setNotice(outcome(out.overview.messages[0]));
      setForm(EMPTY);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The email could not be saved." });
    } finally {
      setBusy(null);
    }
  }

  async function dispatch(m: Message) {
    const question = channelReady
      ? `Send ${m.messageNo} to ${m.toEmail} now?`
      : `Send ${m.messageNo} to ${m.toEmail} now? The email channel is not connected, so it will stay Queued.`;
    if (!window.confirm(question)) return;
    setBusy(`dispatch-${m.id}`);
    try {
      const out = await call<{ ok: true; overview: Overview }>("/api/email-alerts", {
        method: "POST",
        body: JSON.stringify({ action: "dispatch", id: m.id }),
      });
      setData(out.overview);
      setNotice(outcome(out.overview.messages.find((x) => x.id === m.id)));
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The email could not be sent." });
    } finally {
      setBusy(null);
    }
  }

  const log = (
    <section className={styles.panel}>
      <div className={styles.panelHead}>
        <div>
          <h2 className={styles.panelTitle}>{history ? "Sent email history" : "Recent messages"}</h2>
          <p className={local.hint}>
            The last 50 messages. Sent means the relay accepted the message; inbox delivery is not tracked.
          </p>
        </div>
      </div>
      <div className={local.toolbar}>
        <label className={local.field}>
          <span>Search</span>
          <input
            className={local.input}
            placeholder="Message no., recipient or subject"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label className={local.field}>
          <span>Status</span>
          <select
            className={local.input}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as Status | "All")}
          >
            <option value="All">All</option>
            <option value="Sent">Sent</option>
            <option value="Queued">Queued</option>
            <option value="Scheduled">Scheduled</option>
            <option value="Failed">Failed</option>
          </select>
        </label>
      </div>
      {!rows.length ? (
        <p className={local.empty}>{data ? "No messages match these filters." : "Loading messages…"}</p>
      ) : (
        <div className={local.tableWrap}>
          <table className={local.table}>
            <thead>
              <tr>
                <th>Message</th>
                <th>Recipient</th>
                <th>Subject</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td>
                    <b>{m.messageNo}</b>
                    <small>
                      {m.purpose}
                      {m.relatedRecord ? ` · ${m.relatedRecord}` : ""}
                    </small>
                    <small>
                      {when(m.createdAt)} · {m.createdBy}
                    </small>
                  </td>
                  <td>
                    {m.toName || "—"}
                    <small>{m.toEmail}</small>
                  </td>
                  <td>
                    {m.subject}
                    <small>{m.sendMode === "Scheduled" ? `Scheduled for ${when(m.scheduledFor)}` : "Sent now"}</small>
                  </td>
                  <td>
                    <span className={`${styles.tag} ${STATUS_TAG[m.status]}`}>{m.status}</span>
                    <small>
                      {m.statusNote ||
                        (m.sentAt ? `Accepted ${when(m.sentAt)}${m.providerRef ? ` · ref ${m.providerRef}` : ""}` : "")}
                    </small>
                  </td>
                  <td>
                    {canSend && m.status !== "Sent" && (
                      <button
                        className={styles.miniBtn}
                        disabled={busy !== null}
                        onClick={() => void dispatch(m)}
                        type="button"
                      >
                        <Send size={13} /> {m.status === "Failed" ? "Retry" : "Send now"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  return (
    <section className={`${styles.page} ${local.page}`}>
      <header className={base.hero}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <Mail size={17} /> {page.module}
          </p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>
            {history
              ? "Every email from this module with its status. A relay accepting a message is not the same as confirmed delivery."
              : "Send one email to one recipient. A message is marked Sent only after the relay accepts it; until then it stays Queued."}
          </p>
        </div>
        <div className={local.heroActions}>
          <button className={base.secondary} disabled={busy !== null} onClick={() => void load()} type="button">
            <RefreshCw size={15} /> Refresh
          </button>
        </div>
      </header>

      {notice && (
        <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
          <span>{notice.text}</span>
          <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {failed && <div className={styles.notice}>{failed}</div>}
      {data && !canSend && <div className={styles.notice}>You can read this log. Only admins can compose or send email.</div>}
      {data && !channelReady && (
        <div className={styles.notice}>
          <b>Email channel not connected.</b> {data.channel.note} New messages are saved as Queued.
        </div>
      )}

      <div className={styles.metrics}>
        {[
          { label: "Sent", value: data?.stats.sent },
          { label: "Queued", value: data?.stats.queued },
          { label: "Scheduled", value: data?.stats.scheduled },
          { label: "Failed", value: data?.stats.failed },
          { label: "Total", value: data?.stats.total },
        ].map((metric) => (
          <article className={styles.metric} key={metric.label}>
            <span>{metric.label}</span>
            <strong>{metric.value ?? "—"}</strong>
          </article>
        ))}
      </div>

      {history ? (
        log
      ) : (
        <>
          <div className={local.split}>
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2 className={styles.panelTitle}>Compose email</h2>
                  <p className={local.hint}>
                    One recipient per message. Attachments are not supported; put sensitive documents behind a secure
                    link.
                  </p>
                </div>
              </div>
              <div className={styles.segmented} role="radiogroup" aria-label="Email workspace">
                {TABS.map((t) => (
                  <button key={t} aria-checked={tab === t} onClick={() => setTab(t)} role="radio" type="button">
                    {t}
                  </button>
                ))}
              </div>

              {tab === "Compose" && (
                <>
                  <div className={local.grid2} style={{ marginTop: 14 }}>
                    <label className={local.field}>
                      <span>Recipient email *</span>
                      <input
                        className={local.input}
                        disabled={!canSend}
                        maxLength={190}
                        placeholder="parent@example.com"
                        type="email"
                        value={form.toEmail}
                        onChange={(e) => setForm({ ...form, toEmail: e.target.value })}
                      />
                    </label>
                    <label className={local.field}>
                      <span>Recipient name</span>
                      <input
                        className={local.input}
                        disabled={!canSend}
                        maxLength={120}
                        placeholder="Mr. Raza Ahmed"
                        value={form.toName}
                        onChange={(e) => setForm({ ...form, toName: e.target.value })}
                      />
                    </label>
                    <label className={local.field}>
                      <span>Purpose *</span>
                      <select
                        className={local.input}
                        disabled={!canSend}
                        value={form.purpose}
                        onChange={(e) => setForm({ ...form, purpose: e.target.value })}
                      >
                        {(data?.purposes ?? [EMPTY.purpose]).map((p) => (
                          <option key={p}>{p}</option>
                        ))}
                      </select>
                    </label>
                    <label className={local.field}>
                      <span>Related record</span>
                      <input
                        className={local.input}
                        disabled={!canSend}
                        maxLength={80}
                        placeholder="e.g. Admission no. 2026-0142"
                        value={form.relatedRecord}
                        onChange={(e) => setForm({ ...form, relatedRecord: e.target.value })}
                      />
                    </label>
                    <label className={`${local.field} ${local.full}`}>
                      <span>Subject *</span>
                      <input
                        className={local.input}
                        disabled={!canSend}
                        maxLength={200}
                        placeholder="Mid-term result is available"
                        value={form.subject}
                        onChange={(e) => setForm({ ...form, subject: e.target.value })}
                      />
                    </label>
                    <label className={`${local.field} ${local.full}`}>
                      <span>Message *</span>
                      <textarea
                        className={styles.textarea}
                        disabled={!canSend}
                        maxLength={5000}
                        rows={8}
                        placeholder="Write the message the recipient will read."
                        value={form.body}
                        onChange={(e) => setForm({ ...form, body: e.target.value })}
                      />
                      <small className={styles.counter}>{form.body.length}/5000</small>
                    </label>
                    <label className={`${local.field} ${local.full}`}>
                      <span>Secure link (optional)</span>
                      <input
                        className={local.input}
                        disabled={!canSend}
                        maxLength={500}
                        placeholder="https://"
                        type="url"
                        value={form.secureLink}
                        onChange={(e) => setForm({ ...form, secureLink: e.target.value })}
                      />
                      <small>Added to the end of the message. Use it for reports the recipient must sign in to see.</small>
                    </label>
                    <div className={`${local.field} ${local.full}`}>
                      <span>When</span>
                      <div className={styles.segmented} role="radiogroup" aria-label="Send mode">
                        <button
                          aria-checked={form.mode === "now"}
                          disabled={!canSend}
                          onClick={() => setForm({ ...form, mode: "now" })}
                          role="radio"
                          type="button"
                        >
                          Send now
                        </button>
                        <button
                          aria-checked={form.mode === "schedule"}
                          disabled={!canSend}
                          onClick={() => setForm({ ...form, mode: "schedule" })}
                          role="radio"
                          type="button"
                        >
                          Schedule
                        </button>
                      </div>
                    </div>
                    {form.mode === "schedule" && (
                      <label className={`${local.field} ${local.full}`}>
                        <span>Send at (school time)</span>
                        <input
                          className={local.input}
                          disabled={!canSend}
                          min={localInput(new Date())}
                          type="datetime-local"
                          value={form.scheduledFor}
                          onChange={(e) => setForm({ ...form, scheduledFor: e.target.value })}
                        />
                        <small>
                          The message is saved for this time. Automatic sending is not running yet, so use Send now in the
                          log to deliver it.
                        </small>
                      </label>
                    )}
                  </div>
                  <div className={local.footRow}>
                    <button
                      className={styles.btn}
                      disabled={!canSend || busy !== null}
                      onClick={() => {
                        setForm(EMPTY);
                        setNotice(null);
                      }}
                      type="button"
                    >
                      <RotateCcw size={14} /> Clear draft
                    </button>
                    <div className={local.actionsEnd}>
                      <button className={styles.btn} disabled={!canSend || busy !== null} onClick={() => void check()} type="button">
                        Check details
                      </button>
                      <button
                        className={`${local.sendBtn} ${form.mode === "schedule" ? local.sendBtnSchedule : ""}`}
                        disabled={!canSend || !allOk || busy !== null}
                        onClick={() => void send()}
                        type="button"
                      >
                        <span className={local.sendIcon}>
                          {form.mode === "schedule" ? <CalendarClock size={15} /> : <Send size={15} />}
                        </span>
                        <span className={local.sendLabel}>{form.mode === "schedule" ? "Save schedule" : "Send now"}</span>
                        <span aria-hidden="true" className={local.sendSweep} />
                      </button>
                    </div>
                  </div>
                </>
              )}

              {tab === "Preview" &&
                (form.subject.trim() || form.body.trim() ? (
                  <article className={local.mail} style={{ marginTop: 14 }}>
                    <dl className={local.mailMeta}>
                      <dt>From</dt>
                      <dd>
                        {data?.channel.sender
                          ? `${data.channel.sender.name || "School"} <${data.channel.sender.email}>`
                          : "No sender set. Activate Email Settings first."}
                      </dd>
                      <dt>To</dt>
                      <dd>
                        {form.toName ? `${form.toName} <${form.toEmail.trim() || "recipient"}>` : form.toEmail.trim() || "Recipient not entered"}
                      </dd>
                      <dt>Purpose</dt>
                      <dd>
                        {form.purpose}
                        {form.relatedRecord.trim() ? ` · ${form.relatedRecord.trim()}` : ""}
                      </dd>
                    </dl>
                    <h3 className={local.mailSubject}>{form.subject.trim() || "No subject"}</h3>
                    <p className={local.mailBody}>{form.body.trim() || "No message yet."}</p>
                    {/^https:\/\/\S+$/.test(form.secureLink.trim()) && (
                      <a className={local.mailLink} href={form.secureLink.trim()} rel="noreferrer" target="_blank">
                        View secure link
                      </a>
                    )}
                    <p className={local.mailFoot}>
                      Single recipient. No CC or BCC is added. Sensitive details go behind the secure link, not into the
                      message body.
                    </p>
                  </article>
                ) : (
                  <p className={styles.empty} style={{ marginTop: 14 }}>
                    Compose the message to see the preview.
                  </p>
                ))}

              {tab === "Provider Status" && (
                <div style={{ marginTop: 14 }}>
                  <dl className={local.kv}>
                    <div>
                      <dt>Channel</dt>
                      <dd>{data ? (channelReady ? "Connected" : "Not connected") : "Loading…"}</dd>
                    </div>
                    <div>
                      <dt>Sender identity</dt>
                      <dd>
                        {data?.channel.sender
                          ? `${data.channel.sender.name || "School"} <${data.channel.sender.email}>`
                          : "No active Email Settings version"}
                      </dd>
                    </div>
                    <div>
                      <dt>Detail</dt>
                      <dd>{data?.channel.note ?? "Loading…"}</dd>
                    </div>
                  </dl>
                  <h3 className={styles.panelTitle} style={{ marginTop: 18 }}>
                    What each status means
                  </h3>
                  <ul className={local.states}>
                    <li>
                      <b>Sent</b>: the delivery relay accepted the message. It does not confirm the recipient opened it.
                    </li>
                    <li>
                      <b>Queued</b>: saved, but no connected channel has taken it. Use Send now in the log once connected.
                    </li>
                    <li>
                      <b>Scheduled</b>: saved for a later time. Automatic sending is not running yet.
                    </li>
                    <li>
                      <b>Failed</b>: the relay refused the message or could not be reached. Use Retry in the log.
                    </li>
                  </ul>
                </div>
              )}
            </section>

            <aside className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2 className={styles.panelTitle}>Before you send</h2>
                </div>
              </div>
              <ul className={local.checks}>
                {checks.map((c) => (
                  <li className={local.check} key={c.label}>
                    <span className={`${local.dot} ${c.ok ? local.dotOk : ""}`} aria-hidden="true" />
                    <div>
                      <b>{c.label}</b>
                      <small>{c.hint}</small>
                    </div>
                  </li>
                ))}
                <li className={local.check}>
                  <span className={`${local.dot} ${channelReady ? local.dotOk : ""}`} aria-hidden="true" />
                  <div>
                    <b>Email channel</b>
                    <small>
                      {channelReady
                        ? "Connected. Sent appears only after the relay accepts."
                        : "Not connected. Messages are saved as Queued."}
                    </small>
                  </div>
                </li>
              </ul>
            </aside>
          </div>
          {log}
        </>
      )}
    </section>
  );
}
