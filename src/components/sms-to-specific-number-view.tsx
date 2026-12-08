"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDownRight, CalendarClock, CheckCircle2, Lock, Phone, Radio, RefreshCw, Send, ShieldCheck } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./sms-to-parents-view.module.css";

/**
 * SMS to a specific number: authorised operator enters country code and number,
 * purpose and contact permission > preview > send or schedule > audit history.
 * Every attempt is recorded, including blocked ones (opt-out, duplicate, hourly cap).
 */

const endpoint = "/api/sms-to-specific-number";
const COUNTRY_CODES = [
  { code: "92", label: "+92 Pakistan" }, { code: "91", label: "+91 India" }, { code: "1", label: "+1 USA / Canada" },
  { code: "44", label: "+44 United Kingdom" }, { code: "971", label: "+971 UAE" }, { code: "966", label: "+966 Saudi Arabia" },
  { code: "61", label: "+61 Australia" },
];
const MAX_LENGTH = 480;

type Limits = { hourlyCap: number; remainingThisHour: number; today: { total: number; sent: number; blocked: number; failed: number; queued: number }; duplicate: boolean };
type Entry = { id: number; recipient: string; countryCode: string; purpose: string; body: string; segments: number; delivery: string; scheduledFor: string | null; status: string; reason: string; createdBy: string; createdAt: string };
type Overview = { provider: string; canSend: boolean; limits: Limits; history: Entry[] };
type Notice = { tone: "ok" | "error"; text: string } | null;

async function call<T>(init?: RequestInit): Promise<T> {
  const response = await fetch(endpoint, { cache: "no-store", ...init });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
  return data as T;
}

function segmentsFor(text: string) {
  if (!text) return 0;
  const unicode = /[^\x00-\x7F]/.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

const dateTime = (value: string) => new Date(value).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

const STATUS_CLASS: Record<string, string> = {
  Sent: styles.tagGreen, Queued: styles.tagAmber, Failed: styles.tagRed, Blocked: styles.tagSlate,
};

export default function SmsToSpecificNumberView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [countryCode, setCountryCode] = useState("92");
  const [number, setNumber] = useState("");
  const [purpose, setPurpose] = useState("");
  const [permission, setPermission] = useState(false);
  const [body, setBody] = useState("");
  const [delivery, setDelivery] = useState<"Now" | "Scheduled">("Now");
  const [scheduledFor, setScheduledFor] = useState("");
  const [sending, setSending] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await call<Overview>());
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "SMS data could not be loaded." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);

  const digits = number.replace(/\D/g, "");
  const localDigits = digits.replace(/^0+/, "");
  const fullNumber = `${countryCode}${localDigits}`;
  const validNumber = localDigits.length >= 6 && fullNumber.length >= 8 && fullNumber.length <= 15;
  const segments = segmentsFor(body);
  const problem = !validNumber ? "Enter a valid mobile number for the chosen country."
    : purpose.trim().length < 5 ? "Describe the purpose (at least 5 characters)."
    : !permission ? "Confirm contact permission before sending."
    : body.trim().length < 5 ? "Write at least 5 characters."
    : body.length > MAX_LENGTH ? `Message is longer than ${MAX_LENGTH} characters.`
    : delivery === "Scheduled" && !scheduledFor ? "Choose a schedule date and time." : "";
  const duplicateWarning = validNumber && data?.limits.duplicate ? "This number already received a message in the last 24 hours. Sending again will be blocked." : "";
  const providerReady = Boolean(data?.provider);

  async function send() {
    if (delivery === "Now" && !window.confirm(`Send this message to +${fullNumber} now?`)) return;
    setSending(true);
    setNotice(null);
    try {
      const result = await call<{ status: string; segments: number; recipient: string }>({
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", countryCode, number, purpose, permissionConfirmed: permission, body, delivery, scheduledFor }),
      });
      const text = result.status === "Sent" ? `Accepted by the gateway for +${result.recipient}.`
        : result.status === "Failed" ? `The gateway rejected the message for +${result.recipient}. See the audit trail.`
        : `Saved as Queued for +${result.recipient}${delivery === "Scheduled" ? " (scheduled)" : ""}. No SMS provider is configured yet.`;
      setNotice({ tone: result.status === "Failed" ? "error" : "ok", text });
      setBody("");
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The message could not be sent." });
      await load();
    } finally {
      setSending(false);
    }
  }

  async function retry(entry: Entry) {
    setBusyId(entry.id);
    setNotice(null);
    try {
      await call({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry", messageId: entry.id }) });
      setNotice({ tone: "ok", text: `Retry accepted for +${entry.recipient}.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Retry failed." });
    } finally {
      setBusyId(null);
      await load();
    }
  }

  const metrics = [
    { label: "Sent today", value: data?.limits.today.sent, icon: CheckCircle2 },
    { label: "Queued today", value: data?.limits.today.queued, icon: Send },
    { label: "Blocked today", value: data?.limits.today.blocked, icon: AlertTriangle },
    { label: "Left this hour", value: data ? `${data.limits.remainingThisHour}/${data.limits.hourlyCap}` : undefined, icon: ShieldCheck },
  ];

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>SMS to a specific number</h1>
          <p className={styles.lead}>Send one authorised message. Contact permission, opt-outs, duplicates and the hourly cap are checked before anything is dispatched, and every attempt is audited.</p>
          <div className={styles.actions}>
            <a className={styles.heroLink} href="#direct-compose">Compose message <ArrowDownRight size={16} /></a>
            <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSheet}><Phone size={31} strokeWidth={1.55} /><span /><span /><span /></div>
          <div className={styles.artSend}><Send size={26} strokeWidth={1.8} /></div>
          <i className={styles.artDot} />
        </div>
      </header>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>{providerReady ? `SMS gateway · ${data?.provider}` : data ? "SMS gateway not connected" : "SMS gateway"}</b>
          <div>{providerReady ? "Messages are dispatched through the configured provider." : "Messages stay Queued until an SMS provider is configured. Nothing is marked Sent without provider acceptance."}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>{providerReady ? "Relay configured" : data ? "Setup required" : "Unknown"}</span>
      </div>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Lock size={18} /></span>
        <div>
          <b>Safeguards</b>
          <div>Opted-out numbers are blocked. The same number cannot receive an identical message within 24 hours. The hourly cap is {data?.limits.hourlyCap ?? 50} attempts.</div>
        </div>
      </div>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}

      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={styles.metric} key={label}><Icon size={19} aria-hidden="true" /><div><strong>{value ?? "—"}</strong><span>{label}</span></div></div>
        ))}
      </div>

      <nav aria-label="SMS workflow">
        <ol className={styles.rail}>
          {["Recipient & purpose", "Message & preview", "Audit trail"].map((label, index) => (
            <li key={label} className={styles.railItem}><a href={["#direct-compose", "#direct-preview", "#direct-audit"][index]}><span className={styles.railDot}>{index + 1}</span>{label}</a></li>
          ))}
        </ol>
      </nav>

      <div className={styles.panel} id="direct-compose">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>01</span><div><h2>Recipient & purpose</h2><p>Only message people who have agreed to hear from the school, and state why.</p></div></div>
        </div>
        <div className={styles.controls}>
          <select aria-label="Country code" className={styles.search} value={countryCode} onChange={(e) => setCountryCode(e.target.value)}>
            {COUNTRY_CODES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
          </select>
          <input aria-label="Mobile number" className={styles.search} inputMode="tel" placeholder="Mobile number, e.g. 3321444556" value={number} onChange={(e) => setNumber(e.target.value)} />
          <input aria-label="Purpose" className={styles.search} placeholder="Purpose, e.g. fee reminder for enrolment 2026" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
        </div>
        <label className={styles.consent}>
          <input type="checkbox" checked={permission} onChange={(e) => setPermission(e.target.checked)} />
          <span>I confirm this person has agreed to receive messages from the school for this purpose.</span>
        </label>
        {validNumber && <p className={styles.providerHint}>Sending to +{fullNumber}</p>}
        {duplicateWarning && <p className={styles.problem}>{duplicateWarning}</p>}
      </div>

      <div className={styles.panel} id="direct-preview">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>02</span><div><h2>Message & preview</h2><p>Keep it short. Long messages are split into segments and cost more.</p></div></div>
          <span className={`${styles.tag} ${styles.tagSlate}`}>{segments} segment{segments === 1 ? "" : "s"}</span>
        </div>
        <div className={styles.split}>
          <div>
            <textarea aria-label="Message" className={styles.textarea} rows={6} placeholder="Type the message to send" value={body} maxLength={MAX_LENGTH + 40} onChange={(e) => setBody(e.target.value)} />
            <div className={styles.counter}>{body.length}/{MAX_LENGTH} characters</div>
            <div className={styles.segmented} role="group" aria-label="Delivery" style={{ marginTop: 10 }}>
              {(["Now", "Scheduled"] as const).map((item) => (
                <button key={item} type="button" aria-pressed={delivery === item} onClick={() => setDelivery(item)}>{item === "Now" ? "Send now" : "Schedule"}</button>
              ))}
            </div>
            {delivery === "Scheduled" && <input aria-label="Schedule date and time" className={styles.search} type="datetime-local" value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} style={{ marginTop: 10 }} />}
            {problem && <p className={styles.problem}>{problem}</p>}
            {data && !data.canSend && <p className={styles.providerHint}>Only administrators can send direct SMS.</p>}
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={sending || !data?.canSend || Boolean(problem)} onClick={() => void send()} type="button">
              {delivery === "Scheduled" ? <CalendarClock size={16} /> : <Send size={16} />} {sending ? "Saving…" : delivery === "Scheduled" ? "Schedule message" : "Send message"}
            </button>
          </div>
          <div className={styles.phone} aria-label="Message preview">
            <div className={styles.phoneHead}><span className={styles.phoneAvatar}>+</span><div><b>{validNumber ? `+${fullNumber}` : "Recipient"}</b><small>{purpose.trim() || "Purpose not set"}</small></div></div>
            <div className={styles.phoneBody}><div className={styles.bubble}>{body.trim() || "Your message preview appears here."}<span className={styles.bubbleTime}>now</span></div></div>
            <div className={styles.phoneFoot}>{segments} segment{segments === 1 ? "" : "s"} · {body.length} characters</div>
          </div>
        </div>
      </div>

      <div className={styles.panel} id="direct-audit">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>03</span><div><h2>Audit trail</h2><p>Every attempt is logged, including blocked and scheduled messages.</p></div></div>
        </div>
        {loading && !data ? <div className={styles.empty}>Loading audit trail…</div> : !data?.history.length ? <div className={styles.empty}>No direct messages yet.</div> : (
          <div className={styles.rows}>
            {data.history.map((entry) => (
              <div className={styles.row} key={entry.id}>
                <div className={styles.cell}>
                  <span className={styles.cellName}>+{entry.recipient} · {entry.purpose}</span>
                  <span className={styles.cellMeta}>{entry.body.length > 90 ? `${entry.body.slice(0, 90)}…` : entry.body} · {entry.segments} segment{entry.segments === 1 ? "" : "s"} · {entry.createdBy} · {dateTime(entry.createdAt)}</span>
                  {entry.reason && <span className={styles.cellMeta}>{entry.reason}</span>}
                </div>
                <div className={styles.cellEnd}>
                  <span className={`${styles.tag} ${STATUS_CLASS[entry.status] ?? styles.tagSlate}`}>{entry.status}</span>
                  {data.canSend && providerReady && (entry.status === "Failed" || entry.status === "Queued") && (
                    <button className={styles.miniBtn} disabled={busyId === entry.id} onClick={() => void retry(entry)} type="button">Retry</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
