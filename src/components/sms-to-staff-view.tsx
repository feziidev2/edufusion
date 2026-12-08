"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDownRight, CalendarClock, CheckCircle2, Lock, MessageSquare, Radio, RefreshCw, Send, Users } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./sms-to-parents-view.module.css";

/**
 * SMS to Staff: campus/department/designation audience > approved message with
 * safe placeholders > preview > send or schedule > batch history with retry.
 * Data comes from /api/sms-to-staff; salary, CNIC and bank fields are never
 * rendered, so they are not offered as placeholders.
 */

const endpoint = "/api/sms-to-staff";
const PLACEHOLDERS = [
  { token: "{{name}}", label: "Staff name" },
  { token: "{{designation}}", label: "Designation" },
  { token: "{{department}}", label: "Department" },
  { token: "{{school}}", label: "School" },
];
const MAX_LENGTH = 480;

type Filters = { campus: string; department: string; designation: string };
const EMPTY_FILTERS: Filters = { campus: "", department: "", designation: "" };

type Recipient = { staffId: number; name: string; mobile: string; designation: string; department: string; campus: string; status: "Eligible" | "Skipped"; reason: string };
type Batch = {
  id: number; batchNo: string; campus: string; scope: string; messageMode: string; delivery: string; body: string;
  createdBy: string; createdAt: string; total: number; sent: number; failed: number; skipped: number; queued: number;
};
type Overview = {
  filters: Filters;
  campuses: string[]; departments: string[]; designations: string[];
  recipients: Recipient[];
  stats: { staff: number; eligible: number; skipped: number; departments: number };
  provider: string; canSend: boolean; batches: Batch[];
};
type Notice = { tone: "ok" | "error"; text: string } | null;

async function call<T>(init?: RequestInit, query = ""): Promise<T> {
  const response = await fetch(`${endpoint}${query}`, { cache: "no-store", ...init });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
  return data as T;
}

function render(body: string, recipient?: Recipient) {
  const sample = recipient ?? { name: "Staff name", designation: "Designation", department: "Department" };
  return body
    .replaceAll("{{name}}", sample.name)
    .replaceAll("{{designation}}", sample.designation)
    .replaceAll("{{department}}", sample.department)
    .replaceAll("{{school}}", "School");
}

const dateTime = (value: string) => new Date(value).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function SmsToStaffView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [delivery, setDelivery] = useState<"Now" | "Scheduled">("Now");
  const [scheduledFor, setScheduledFor] = useState("");
  const [body, setBody] = useState("Dear {{name}}, please review the staff notice for {{department}} and confirm receipt.");
  const [sending, setSending] = useState(false);
  const [busyBatch, setBusyBatch] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async (f: Filters) => {
    setLoading(true);
    try {
      const query = `?${new URLSearchParams({ campus: f.campus, department: f.department, designation: f.designation }).toString()}`;
      setData(await call<Overview>(undefined, query));
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "SMS data could not be loaded." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { const timer = window.setTimeout(() => void load(EMPTY_FILTERS), 0); return () => window.clearTimeout(timer); }, [load]);

  const filters: Filters = data?.filters ?? EMPTY_FILTERS;
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.recipients ?? []).filter((r) => !term || `${r.name} ${r.mobile} ${r.designation} ${r.department}`.toLowerCase().includes(term));
  }, [data, search]);

  const sample = data?.recipients.find((r) => r.status === "Eligible");
  const providerReady = Boolean(data?.provider);
  const eligible = data?.stats.eligible ?? 0;
  const problem = body.trim().length < 10 ? "Write at least 10 characters."
    : body.length > MAX_LENGTH ? `Message is longer than ${MAX_LENGTH} characters.`
    : delivery === "Scheduled" && !scheduledFor ? "Choose a schedule date and time." : "";

  function insertToken(token: string) {
    const el = textRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    setBody(`${body.slice(0, start)}${token}${body.slice(end)}`);
    window.setTimeout(() => { el?.focus(); el?.setSelectionRange(start + token.length, start + token.length); }, 0);
  }

  async function send() {
    if (!data) return;
    if (delivery === "Now" && !window.confirm(`Send to ${eligible} eligible staff member${eligible === 1 ? "" : "s"} now? Skipped staff are recorded but not messaged.`)) return;
    setSending(true);
    setNotice(null);
    try {
      const result = await call<{ batchNo: string; eligible: number; skipped: number; sent: number; failed: number; queued: boolean }>({
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", ...filters, body, delivery, scheduledFor }),
      });
      const text = delivery === "Scheduled"
        ? `Batch ${result.batchNo} scheduled for ${result.eligible} staff.`
        : result.queued
          ? `Batch ${result.batchNo} saved: ${result.eligible} queued (no SMS provider configured yet).`
          : `Batch ${result.batchNo}: ${result.sent} sent, ${result.failed} failed, ${result.skipped} skipped.`;
      setNotice({ tone: result.failed ? "error" : "ok", text });
      await load(filters);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The SMS batch could not be sent." });
    } finally {
      setSending(false);
    }
  }

  async function retry(batch: Batch) {
    setBusyBatch(batch.id);
    setNotice(null);
    try {
      const result = await call<{ sent: number; attempted: number }>({
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry", batchId: batch.id }),
      });
      setNotice({ tone: "ok", text: `${batch.batchNo}: retried ${result.attempted}, sent ${result.sent}.` });
      await load(filters);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Retry failed." });
    } finally {
      setBusyBatch(null);
    }
  }

  const metrics = [
    { label: "Staff in audience", value: data?.stats.staff, icon: Users },
    { label: "Eligible numbers", value: data?.stats.eligible, icon: CheckCircle2 },
    { label: "Skipped", value: data?.stats.skipped, icon: AlertTriangle },
    { label: "Departments", value: data?.stats.departments, icon: MessageSquare },
  ];

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>SMS to staff</h1>
          <p className={styles.lead}>Choose the team, write an approved message, and send or schedule it. Consent, shared numbers and sensitive details are checked before anything goes out.</p>
          <div className={styles.actions}>
            <a className={styles.heroLink} href="#sms-audience">Choose audience <ArrowDownRight size={16} /></a>
            <button className={styles.btn} disabled={loading} onClick={() => void load(filters)} type="button"><RefreshCw size={15} /> Refresh</button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSheet}><Users size={31} strokeWidth={1.55} /><span /><span /><span /></div>
          <div className={styles.artSend}><Send size={26} strokeWidth={1.8} /></div>
          <i className={styles.artDot} />
        </div>
      </header>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>{providerReady ? `SMS gateway · ${data?.provider}` : data ? "SMS gateway not connected" : "SMS gateway"}</b>
          <div>{providerReady ? "Messages are sent through the configured provider." : "Messages stay queued until an SMS provider is configured. Nothing is marked Sent without provider acceptance."}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>{providerReady ? "Relay configured" : data ? "Setup required" : "Unknown"}</span>
      </div>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Lock size={18} /></span>
        <div>
          <b>Sensitive details are excluded</b>
          <div>Salary, CNIC, bank and leave details cannot be inserted into bulk staff messages.</div>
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
          {["Audience", "Message & preview", "Batch history"].map((label, index) => (
            <li key={label} className={styles.railItem}><a href={["#sms-audience", "#sms-compose", "#sms-history"][index]}><span className={styles.railDot}>{index + 1}</span>{label}</a></li>
          ))}
        </ol>
      </nav>

      <div className={styles.panel} id="sms-audience">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>01</span><div><h2>Audience</h2><p>Current staff with a mobile number. Opt-outs and shared numbers are listed as skipped.</p></div></div>
        </div>
        <div className={styles.controls}>
          <select aria-label="Campus" className={styles.search} value={filters.campus} onChange={(e) => void load({ campus: e.target.value, department: filters.department, designation: filters.designation })}>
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
          <input aria-label="Search staff" className={styles.search} placeholder="Search name, mobile or designation" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {loading && !data ? <div className={styles.empty}>Loading audience…</div> : visible.length === 0 ? <div className={styles.empty}>No staff match these filters.</div> : (
          <div className={styles.rows}>
            {visible.slice(0, 200).map((r) => (
              <div className={`${styles.row} ${r.status === "Skipped" ? styles.rowMuted : ""}`} key={r.staffId}>
                <div className={styles.cell}><span className={styles.cellName}>{r.name}</span><span className={styles.cellMeta}>{r.mobile || "No mobile"} · {r.designation} · {r.department}</span></div>
                <div className={styles.cellEnd}><span className={`${styles.tag} ${r.status === "Eligible" ? styles.tagGreen : styles.tagSlate}`}>{r.status === "Eligible" ? "Eligible" : r.reason}</span></div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className={styles.panel} id="sms-compose">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>02</span><div><h2>Message & preview</h2><p>Insert placeholders where you want them. The preview uses the first eligible staff member.</p></div></div>
          <span className={`${styles.tag} ${styles.tagGreen}`}>{eligible} eligible</span>
        </div>
        <div className={styles.split}>
          <div>
            <div className={styles.controls}>
              {PLACEHOLDERS.map((p) => <button key={p.token} type="button" className={styles.miniBtn} onClick={() => insertToken(p.token)}>{p.label}</button>)}
            </div>
            <textarea ref={textRef} aria-label="Message" className={styles.textarea} rows={6} value={body} maxLength={MAX_LENGTH + 40} onChange={(e) => setBody(e.target.value)} />
            <div className={styles.counter}>{body.length}/{MAX_LENGTH} characters</div>
            <div className={styles.segmented} role="group" aria-label="Delivery" style={{ marginTop: 10 }}>
              {(["Now", "Scheduled"] as const).map((item) => (
                <button key={item} type="button" aria-pressed={delivery === item} onClick={() => setDelivery(item)}>{item === "Now" ? "Send now" : "Schedule"}</button>
              ))}
            </div>
            {delivery === "Scheduled" && <input aria-label="Schedule date and time" className={styles.search} type="datetime-local" value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} style={{ marginTop: 10 }} />}
            {problem && <p className={styles.problem}>{problem}</p>}
            {data && !data.canSend && <p className={styles.providerHint}>Only administrators can send SMS to staff.</p>}
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={sending || !data?.canSend || Boolean(problem) || eligible === 0} onClick={() => void send()} type="button">
              {delivery === "Scheduled" ? <CalendarClock size={16} /> : <Send size={16} />} {sending ? "Saving…" : delivery === "Scheduled" ? "Schedule batch" : "Send to staff"}
            </button>
          </div>
          <div className={styles.phone} aria-label="Message preview">
            <div className={styles.phoneHead}><span className={styles.phoneAvatar}>SMS</span><div><b>{sample ? sample.name : "Preview"}</b><small>{sample?.mobile || "Sample recipient"}</small></div></div>
            <div className={styles.phoneBody}><div className={styles.bubble}>{render(body, sample)}<span className={styles.bubbleTime}>now</span></div></div>
            <div className={styles.phoneFoot}>{sample ? `${sample.designation} · ${sample.department}` : "Add an eligible staff member to preview real names."}</div>
          </div>
        </div>
      </div>

      <div className={styles.panel} id="sms-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>03</span><div><h2>Batch history</h2><p>Each batch records every staff member, including skipped ones, with delivery status.</p></div></div>
        </div>
        {!data?.batches.length ? <div className={styles.empty}>No staff SMS batches yet.</div> : data.batches.map((batch) => {
          const total = Math.max(batch.total, 1);
          return (
            <article className={styles.batch} key={batch.id}>
              <div className={styles.batchTop}>
                <div><b>{batch.batchNo}</b><span className={styles.batchMeta}> · {batch.campus} · {batch.scope} · {batch.delivery === "Scheduled" ? "Scheduled" : "Sent now"}</span></div>
                <span className={styles.batchMeta}>{dateTime(batch.createdAt)} · {batch.createdBy}</span>
              </div>
              <p className={styles.batchMeta}>{batch.body}</p>
              <div className={styles.meter} aria-hidden="true">
                <span className={styles.meterSent} style={{ width: `${(batch.sent / total) * 100}%` }} />
                <span className={styles.meterFailed} style={{ width: `${(batch.failed / total) * 100}%` }} />
                <span className={styles.meterSkipped} style={{ width: `${(batch.skipped / total) * 100}%` }} />
              </div>
              <div className={styles.chipRow}>
                <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.sent} sent</span>
                <span className={`${styles.tag} ${styles.tagRed}`}>{batch.failed} failed</span>
                <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.skipped} skipped</span>
                {batch.queued ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.queued} queued</span> : null}
                {data.canSend && providerReady && (batch.failed || batch.queued) ? (
                  <button className={styles.miniBtn} disabled={busyBatch === batch.id} onClick={() => void retry(batch)} type="button">Retry failed & queued</button>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
