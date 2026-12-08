"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bot, CheckCircle2, Headphones, MessageSquare, RefreshCw, Search, Send, ShieldCheck, XCircle } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./robobuddy-bot-view.module.css";

type Conversation = {
  id: number; convNo: string; mobile: string; guardian: string; child: string; inbound: string; intent: string;
  outcome: string; reply: string; delivery: string; deliveryNote: string; supportNo: string | null; supportStatus: string | null;
  staffReply: string | null; staffDelivery: string | null; staffNote: string; resolvedBy: string; createdAt: string;
};
type Overview = {
  channel: { provider: string; ready: boolean; note: string }; canSend: boolean;
  stats: { total: number; today: number; answered: number; blocked: number; supportOpen: number; failed: number };
  conversations: Conversation[];
  inbound: { id: number; phone: string; body: string; context: string; receivedAt: string }[];
};
type Guardian = { name: string; verified: boolean; children: { admissionNo: string; name: string; className: string }[] };
type Result = { convNo: string; intent: string; outcome: string; reply: string; delivery: string; note: string; supportNo: string | null };
type Notice = { tone: "ok" | "error"; text: string };

const PRESETS = [
  { label: "Fee balance", text: "What is my fee due?" },
  { label: "Attendance", text: "Attendance this month?" },
  { label: "Homework", text: "Homework for today?" },
  { label: "Result", text: "Is my result ready?" },
  { label: "Timetable", text: "Can I get the timetable?" },
];

const OUTCOME_TONE: Record<string, string> = { Answered: styles.tagGreen, "Handed over": styles.tagAmber };
const DELIVERY_TONE: Record<string, string> = { Sent: styles.tagGreen, Failed: styles.tagRed, Queued: styles.tagSlate };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

const digits = (v: string) => v.replace(/\D/g, "");

export default function RoboBuddyBotView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [filter, setFilter] = useState<"all" | "support">("all");
  const [mobile, setMobile] = useState("");
  const [guardian, setGuardian] = useState<Guardian | null>(null);
  const [admissionNo, setAdmissionNo] = useState("");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await call<Overview>("/api/robobuddy-bot"));
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "RoboBuddy activity could not be loaded.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function lookup() {
    const number = digits(mobile);
    if (number.length < 7) return setNotice({ tone: "error", text: "Enter the parent's WhatsApp number." });
    setBusy("lookup");
    try {
      const { guardian: found } = await call<{ guardian: Guardian }>(`/api/robobuddy-bot?mobile=${number}`);
      setGuardian(found);
      setAdmissionNo(found.children.length === 1 ? found.children[0].admissionNo : "");
      setNotice({ tone: "ok", text: `Found ${found.name}.` });
    } catch (error) {
      setGuardian(null);
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Guardian lookup failed." });
    } finally {
      setBusy(null);
    }
  }

  async function run() {
    if (!message.trim()) return setNotice({ tone: "error", text: "Enter the parent's message or pick a sample." });
    if (!window.confirm(`Run the bot for ${mobile.trim() || "this number"}? Its reply is sent to that WhatsApp number.`)) return;
    setBusy("run");
    try {
      const out = await call<Result>("/api/robobuddy-bot", {
        method: "POST", body: JSON.stringify({ action: "simulate", mobile, admissionNo, message }),
      });
      setResult(out);
      setNotice({ tone: out.delivery === "Failed" ? "error" : "ok", text: out.delivery === "Failed" ? `Reply saved but not delivered: ${out.note}` : `Bot reply ${out.delivery.toLowerCase()}.` });
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The bot could not run." });
    } finally {
      setBusy(null);
    }
  }

  async function respond(item: Conversation, resolveOnly: boolean) {
    const reply = (drafts[item.id] ?? "").trim();
    if (!resolveOnly && !reply) return setNotice({ tone: "error", text: "Write a reply before sending." });
    const question = resolveOnly ? `Mark ticket ${item.supportNo} resolved without a reply?` : `Send this reply to ${item.mobile} and resolve ticket ${item.supportNo}?`;
    if (!window.confirm(question)) return;
    setBusy(`ticket-${item.id}`);
    try {
      const out = await call<{ delivery: string | null; note: string; resolved: boolean }>("/api/robobuddy-bot", {
        method: "POST", body: JSON.stringify({ action: resolveOnly ? "resolve" : "reply", id: item.id, reply }),
      });
      if (out.resolved) setDrafts((d) => ({ ...d, [item.id]: "" }));
      setNotice({
        tone: out.resolved ? "ok" : "error",
        text: !out.resolved ? `Reply not delivered, ticket stays open: ${out.note}` : resolveOnly ? `Ticket ${item.supportNo} resolved.` : `Reply ${out.delivery?.toLowerCase() ?? ""}; ticket ${item.supportNo} resolved.`,
      });
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The reply could not be sent." });
    } finally {
      setBusy(null);
    }
  }

  const stats = data?.stats;
  const metrics = [
    { label: "Conversations", value: stats?.total },
    { label: "Today", value: stats?.today },
    { label: "Answered", value: stats?.answered },
    { label: "Blocked by access", value: stats?.blocked },
    { label: "Open support", value: stats?.supportOpen },
    { label: "Failed deliveries", value: stats?.failed },
  ];
  const rows = (data?.conversations ?? []).filter((c) => filter === "all" || c.supportStatus === "Open");
  const canSend = Boolean(data?.canSend);

  return (
    <section className={`${styles.page} ${styles.finalWorkspace} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Bot size={17} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>Parents ask for fees, attendance, homework or results on WhatsApp. The bot answers only for verified guardians and only for what each child&apos;s permissions allow. Anything else goes to school staff as a ticket.</p>
        </div>
        <button className={base.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
      </header>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}
      {failed && <div className={styles.notice}>{failed}</div>}

      <div className={styles.notice}>
        <ShieldCheck size={16} /> Test console: the messages you enter run the same bot rules as the live bot. The inbound WhatsApp Cloud API webhook stores the parents&apos; own messages in the hand-over queue below.
        {data && !data.channel.ready && <> <b>Provider:</b> {data.channel.note}</>}
      </div>

      <div className={styles.metrics}>
        {metrics.map((m) => <article className={styles.metric} key={m.label}><span>{m.label}</span><strong>{m.value ?? "—"}</strong></article>)}
      </div>

      <div className={local.split}>
        <section className={styles.panel}>
          <div className={styles.panelHead}><div><h2 className={styles.panelTitle}>Test a parent message</h2><p className={local.hint}>Find the guardian by WhatsApp number, pick the child, then run the bot.</p></div></div>

          <div className={local.lookup}>
            <input className={local.input} inputMode="tel" placeholder="WhatsApp number, e.g. 03001234567" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            <button className={styles.btn} disabled={busy === "lookup"} onClick={() => void lookup()} type="button"><Search size={15} /> Find guardian</button>
          </div>

          {guardian && <div className={local.guardian}>
            <div className={local.guardianHead}>
              <b>{guardian.name}</b>
              <span className={`${styles.tag} ${guardian.verified ? styles.tagGreen : styles.tagAmber}`}>{guardian.verified ? "Verified" : "Verification pending"}</span>
            </div>
            {guardian.children.length ? <ul className={local.children}>{guardian.children.map((c) => <li key={c.admissionNo}>{c.name} · {c.className || "No class"}</li>)}</ul> : <p className={local.hint}>No student is linked to this account.</p>}
            {guardian.children.length > 1 && <label className={local.field}><span>Child the parent is asking about</span>
              <select className={local.input} value={admissionNo} onChange={(e) => setAdmissionNo(e.target.value)}>
                <option value="">Choose a child</option>
                {guardian.children.map((c) => <option key={c.admissionNo} value={c.admissionNo}>{c.name}</option>)}
              </select></label>}
          </div>}

          <div className={styles.chipRow}>
            {PRESETS.map((p) => <button className={styles.miniBtn} key={p.label} onClick={() => setMessage(p.text)} type="button">{p.label}</button>)}
          </div>
          <textarea className={`${styles.textarea} ${local.message}`} maxLength={500} placeholder="Type the parent's WhatsApp message" value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className={local.footRow}>
            <span className={styles.counter}>{message.length}/500</span>
            <button className={styles.btnPrimary} disabled={!canSend || busy === "run"} onClick={() => void run()} type="button" title={canSend ? undefined : "Only admins can run the bot"}><Send size={15} /> Run bot and send reply</button>
          </div>

          {result && <div className={local.result}>
            <div className={local.resultTags}>
              <span className={`${styles.tag} ${OUTCOME_TONE[result.outcome] ?? styles.tagRed}`}>{result.outcome}</span>
              <span className={`${styles.tag} ${styles.tagSlate}`}>Intent: {result.intent}</span>
              <span className={`${styles.tag} ${DELIVERY_TONE[result.delivery] ?? styles.tagSlate}`}>{result.delivery}</span>
              {result.supportNo && <span className={`${styles.tag} ${styles.tagAmber}`}>{result.supportNo}</span>}
            </div>
            <p className={local.bubble}>{result.reply}</p>
            {result.note && <p className={local.hint}>{result.note}</p>}
          </div>}
        </section>

        <aside className={styles.panel}>
          <div className={styles.panelHead}><div><h2 className={styles.panelTitle}>How the bot decides</h2></div></div>
          <ol className={local.rules}>
            <li><CheckCircle2 size={15} /> The number must match a guardian account.</li>
            <li><AlertTriangle size={15} /> The account must be Active and verified before any student data is shared.</li>
            <li><XCircle size={15} /> Each topic needs the child&apos;s fee, attendance or result permission.</li>
            <li><Headphones size={15} /> Questions the bot cannot answer become a support ticket for school staff.</li>
          </ol>
          <p className={local.hint}>Replies are marked Sent only when the WhatsApp Cloud API accepts them. Without configured credentials they stay Queued.</p>
        </aside>
      </div>

      {data?.inbound?.length ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div><h2 className={styles.panelTitle}>Inbound messages (WhatsApp webhook)</h2><p className={local.hint}>Parent messages that arrived through the Cloud API webhook and still need a hand-over answer.</p></div>
          </div>
          <div className={local.list}>
            {data.inbound.map((item) => <article className={local.item} key={item.id}>
              <div className={local.itemTop}>
                <div>
                  <b>{item.phone}</b>
                  <small> · {item.receivedAt}{item.context ? ` · reply to ${item.context}` : ""}</small>
                </div>
              </div>
              <p className={local.inbound}><b>Parent:</b> {item.body || "(no text)"}</p>
            </article>)}
          </div>
        </section>
      ) : null}

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div><h2 className={styles.panelTitle}>Conversations and support tickets</h2><p className={local.hint}>Open tickets come first. Reply here to send a message and resolve the ticket.</p></div>
          <div className={styles.segmented} role="radiogroup" aria-label="Filter conversations">
            <button aria-checked={filter === "all"} onClick={() => setFilter("all")} role="radio" type="button">All</button>
            <button aria-checked={filter === "support"} onClick={() => setFilter("support")} role="radio" type="button">Support open</button>
          </div>
        </div>

        {!rows.length && <p className={styles.empty}><MessageSquare size={16} /> {filter === "support" ? "No open support tickets." : "No conversations yet. Run a test message above."}</p>}

        <div className={local.list}>
          {rows.map((item) => <article className={local.item} key={item.id}>
            <div className={local.itemTop}>
              <div>
                <b>{item.guardian || "Unknown number"}</b>
                <small> {item.mobile} · {item.child || "No child selected"} · {item.createdAt}</small>
              </div>
              <div className={local.resultTags}>
                <span className={`${styles.tag} ${OUTCOME_TONE[item.outcome] ?? styles.tagRed}`}>{item.outcome}</span>
                <span className={`${styles.tag} ${DELIVERY_TONE[item.delivery] ?? styles.tagSlate}`}>{item.delivery}</span>
                {item.supportNo && <span className={`${styles.tag} ${item.supportStatus === "Open" ? styles.tagAmber : styles.tagGreen}`}>{item.supportNo} · {item.supportStatus}</span>}
              </div>
            </div>
            <p className={local.inbound}><b>Parent:</b> {item.inbound}</p>
            <p className={local.bubble}><b>Bot:</b> {item.reply}</p>
            {item.deliveryNote && <p className={local.hint}>{item.deliveryNote}</p>}
            {item.staffReply && <p className={local.bubble}><b>Staff{item.resolvedBy ? ` (${item.resolvedBy})` : ""}:</b> {item.staffReply} <span className={styles.tag}>{item.staffDelivery ?? "—"}</span></p>}

            {item.supportStatus === "Open" && canSend && <div className={local.replyBox}>
              <textarea className={`${styles.textarea} ${local.message}`} maxLength={800} placeholder="Write a reply to the parent" value={drafts[item.id] ?? ""} onChange={(e) => setDrafts((d) => ({ ...d, [item.id]: e.target.value }))} />
              <div className={local.footRow}>
                <button className={styles.btn} disabled={busy === `ticket-${item.id}`} onClick={() => void respond(item, true)} type="button">Resolve without reply</button>
                <button className={styles.btnPrimary} disabled={busy === `ticket-${item.id}`} onClick={() => void respond(item, false)} type="button"><Send size={15} /> Send reply and resolve</button>
              </div>
            </div>}
          </article>)}
        </div>
      </section>
    </section>
  );
}
