"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell, BellRing, CalendarClock, CheckCheck, CheckCircle2, Inbox, MailOpen, Megaphone,
  MessageSquareDot, RefreshCw, Send, ShieldAlert, Smartphone, Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./notifications-view.module.css";

type Item = {
  key: string; source: string; sourceId: number; eventType: string; title: string; body: string;
  link: string; createdAt: string; read: boolean; channels: { channel: string; status: string }[];
};
type Pref = { channel: string; enabled: boolean };
type Payload = { items: Item[]; unreadCount: number; preferences: Pref[]; userRole: string; userName: string };

const CHANNELS = ["InApp", "SMS", "WhatsApp", "Push", "Email"] as const;

const CHANNEL_NOTES: Record<string, string> = {
  InApp: "Always on — this inbox itself.",
  SMS: "Real dispatch from Notification to Students / Parents / Staff respects this switch.",
  WhatsApp: "Queued as a delivery record until a WhatsApp provider is configured.",
  Push: "No device-token registry yet — attempts are recorded, never sent.",
  Email: "Recorded as a delivery attempt; the email relay is configured in Email Settings.",
};

const EVENT_TONES: Record<string, string> = {
  Fee: styles.tagAmber,
  Task: styles.tagBlue,
  Leave: styles.tagPurple,
  Admission: styles.tagSlate,
  Notice: styles.tagGreen,
  Behavior: styles.tagRed,
  "Exam Timetable": styles.tagPurple,
  "Test Schedule": styles.tagPurple,
  "Parent notice": styles.tagGreen,
  "Staff notice": styles.tagBlue,
  "Student notice": styles.tagGreen,
};

function toneFor(eventType: string) {
  return EVENT_TONES[eventType] ?? styles.tagGreen;
}

function whenLabel(iso: string) {
  const at = new Date(iso.replace(" ", "T") + (iso.includes("Z") ? "" : "Z"));
  if (Number.isNaN(at.getTime())) return iso.slice(0, 16);
  const diff = Date.now() - at.getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return iso.slice(0, 10);
}

export default function NotificationsView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [search, setSearch] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // admin broadcast form
  const [recipientRole, setRecipientRole] = useState("parent");
  const [recipientId, setRecipientId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [channels, setChannels] = useState<string[]>(["InApp"]);
  const [sending, setSending] = useState(false);

  const notify = (text: string, bad = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, bad });
    timer.current = setTimeout(() => setToast(null), 8000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Notifications could not be loaded.");
      setData(payload as Payload);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Notifications could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (payload: Record<string, unknown>, okText?: string) => {
    try {
      const res = await fetch("/api/notifications", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const out = await res.json();
      if (!res.ok) throw new Error((out as { error?: string }).error || "Action failed.");
      notify(okText || (out as { message?: string }).message || "Done.");
      window.dispatchEvent(new Event("notifications-updated"));
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
    }
  };

  const markRead = (item: Item) => void act({ kind: "mark-read", source: item.source, sourceId: item.sourceId }, "Marked as read.");
  const markAll = () => void act({ kind: "mark-all-read" }, "All notifications marked as read.");
  const togglePref = (ch: string, enabled: boolean) =>
    void act({ kind: "preferences", channel: ch, enabled }, `Preference updated: ${ch} ${enabled ? "on" : "off"}.`);

  const send = async () => {
    if (!title.trim()) return notify("A title is required.", true);
    if (!Number(recipientId)) return notify("Choose a valid recipient id.", true);
    setSending(true);
    await act({
      kind: "create", recipientRole, recipientId: Number(recipientId), eventType: "General",
      title: title.trim(), body: body.trim(), channels,
    });
    setSending(false);
    setTitle(""); setBody(""); setRecipientId(""); setChannels(["InApp"]);
  };

  const isAdmin = data?.userRole === "admin";

  const visible = useMemo(() => {
    const items = data?.items ?? [];
    const needle = search.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === "unread" && item.read) return false;
      if (!needle) return true;
      return `${item.title} ${item.body} ${item.eventType}`.toLowerCase().includes(needle);
    });
  }, [data, filter, search]);

  const channelsOn = (data?.preferences ?? []).filter((p) => p.enabled).length;
  const lastEvent = data?.items?.[0] ? whenLabel(data.items[0].createdAt) : "—";

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Notifications</h1>
          <p className={styles.lead}>
            One personal inbox for admission, fee, leave, task and broadcast events — with unread state,
            per-channel delivery records and preferences that gate real dispatch. Your unread count is
            yours alone, never a broadcast total.
          </p>
          <div className={styles.heroActions}>
            <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} />
              Refresh
            </button>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={loading || !data || data.unreadCount === 0}
              onClick={markAll}
              type="button"
            >
              <CheckCheck size={15} />
              {data && data.unreadCount > 0 ? `Mark all read (${data.unreadCount})` : "Mark all read"}
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artDisc}><span /><span /><span /></div>
          <div className={styles.artBell}><BellRing size={22} /></div>
          <div className={styles.artDot} />
        </div>
      </section>

      {/* ---------------------------------------------------------- metrics */}
      <div className={styles.metrics}>
        <div className={styles.metric}>
          <Bell size={17} />
          <div>
            <span>Unread events</span>
            <strong>{data?.unreadCount ?? 0}</strong>
            <small>Your personal count</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Inbox size={17} />
          <div>
            <span>Events in inbox</span>
            <strong>{data?.items.length ?? 0}</strong>
            <small>All sources combined</small>
          </div>
        </div>
        <div className={styles.metric}>
          <MailOpen size={17} />
          <div>
            <span>Channels on</span>
            <strong>{channelsOn}</strong>
            <small>of {CHANNELS.length} channels</small>
          </div>
        </div>
        <div className={styles.metric}>
          <CalendarClock size={17} />
          <div>
            <span>Latest event</span>
            <strong style={{ fontSize: 16 }}>{lastEvent}</strong>
            <small>{data?.items?.[0]?.eventType ?? "No events yet"}</small>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------------- rail */}
      <ul className={styles.rail}>
        <li className={styles.railItem}>
          <span className={styles.railDot}>1</span>
          <a href="#notif-prefs">Set channel preferences</a>
        </li>
        <li className={styles.railItem}>
          <span className={styles.railDot}>2</span>
          <a href="#notif-inbox">Read the inbox</a>
        </li>
        {isAdmin ? (
          <li className={styles.railItem}>
            <span className={styles.railDot}>3</span>
            <a href="#notif-broadcast">Broadcast to a user</a>
          </li>
        ) : null}
      </ul>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldAlert size={16} />
        <div>
          <b>One event, many channels.</b> Each event appears once in this inbox; SMS, WhatsApp, push and
          email attempts are recorded against it as delivery records. Nothing is ever marked Sent unless a
          configured provider accepted it — unconfigured channels stay Queued, honestly.
        </div>
      </div>

      {/* ------------------------------------------------- step 01 prefs */}
      <section className={styles.panel} id="notif-prefs">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Channel preferences</h2>
              <p>What this account lets through. The in-app inbox itself cannot be turned off.</p>
            </div>
          </div>
          <small>{channelsOn} of {CHANNELS.length} enabled</small>
        </div>
        <div className={styles.channelGrid}>
          {(data?.preferences ?? CHANNELS.map((ch) => ({ channel: ch, enabled: ch === "InApp" }))).map((pref) => (
            <div className={styles.channelCard} key={pref.channel}>
              <div className={styles.channelIcon}>
                {pref.channel === "SMS" ? <Smartphone size={16} /> : <MessageSquareDot size={16} />}
              </div>
              <div>
                <b>{pref.channel}</b>
                <small>{CHANNEL_NOTES[pref.channel]}</small>
              </div>
              <button
                aria-pressed={pref.enabled}
                className={`${styles.channelToggle} ${pref.enabled ? styles.channelToggleOn : ""}`}
                disabled={loading || pref.channel === "InApp"}
                onClick={() => togglePref(pref.channel, !pref.enabled)}
                type="button"
              >
                {pref.channel === "InApp" ? "Always on" : pref.enabled ? "On" : "Off"}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* ------------------------------------------------- step 02 inbox */}
      <section className={styles.panel} id="notif-inbox">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Inbox</h2>
              <p>{data ? `${data.unreadCount} unread of ${data.items.length} events` : "Loading…"}</p>
            </div>
          </div>
        </div>
        <div className={styles.controls}>
          <label className={styles.search}>
            <Bell size={14} />
            <input
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search events…"
              value={search}
            />
          </label>
          <div className={styles.segmented} role="group" aria-label="Filter">
            <button aria-pressed={filter === "all"} onClick={() => setFilter("all")} type="button">All</button>
            <button aria-pressed={filter === "unread"} onClick={() => setFilter("unread")} type="button">
              Unread{data?.unreadCount ? ` (${data.unreadCount})` : ""}
            </button>
          </div>
        </div>
        {error ? <div className={styles.notice}>{error}</div> : null}
        {visible.length ? (
          <div className={styles.rows}>
            {visible.map((item) => (
              <div className={`${styles.row} ${item.read ? "" : styles.rowUnread}`} key={item.key}>
                <span aria-hidden="true" className={item.read ? styles.readDot : styles.unreadDot} />
                <div className={styles.cell}>
                  <div className={styles.cellTop}>
                    <span className={`${styles.tag} ${toneFor(item.eventType)}`}>{item.eventType}</span>
                    <span className={styles.cellTitle}>{item.title}</span>
                  </div>
                  {item.body ? <small className={styles.cellBody}>{item.body}</small> : null}
                  {item.link ? (
                    <a className={styles.cellLink} href={item.link}>Open record →</a>
                  ) : null}
                  <div className={styles.channels}>
                    {item.channels.map((c, index) => (
                      <span
                        className={`${styles.chip} ${c.status === "Queued" ? styles.chipQueued : ""} ${c.status === "Failed" ? styles.chipFailed : ""}`}
                        key={`${c.channel}-${index}`}
                      >
                        {c.channel} · {c.status}
                      </span>
                    ))}
                  </div>
                </div>
                <div className={styles.cellEnd}>
                  <span className={styles.cellTime}>{whenLabel(item.createdAt)}</span>
                  {!item.read ? (
                    <button className={styles.markBtn} disabled={loading} onClick={() => markRead(item)} type="button">
                      <CheckCircle2 size={13} />
                      Mark read
                    </button>
                  ) : (
                    <span className={`${styles.tag} ${styles.tagSlate}`}>Read</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className={styles.empty}>
            <Wallet size={22} />
            <div>
              <b>{loading ? "Loading the inbox…" : search || filter === "unread" ? "Nothing matches this filter." : "No notifications yet."}</b>
              <p>
                {loading
                  ? "Pulling your events from every connected module."
                  : "Events from admissions, fees, leaves, tasks and broadcasts will collect here the moment they happen."}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* --------------------------------------------- step 03 broadcast */}
      {isAdmin ? (
        <section className={styles.panel} id="notif-broadcast">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>03</span>
              <div>
                <h2>Broadcast to a user</h2>
                <p>
                  Write an event straight into one user&apos;s inbox. Only administrators can do this —
                  channels beyond InApp are recorded as Queued deliveries until a provider is configured.
                </p>
              </div>
            </div>
          </div>
          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span className={styles.label}>Recipient role</span>
              <select className={styles.select} onChange={(e) => setRecipientRole(e.target.value)} value={recipientRole}>
                <option value="parent">Parent (guardian account id)</option>
                <option value="staff">Staff (login user id)</option>
                <option value="admin">Admin (login user id)</option>
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Recipient id</span>
              <input
                className={styles.input}
                inputMode="numeric"
                onChange={(e) => setRecipientId(e.target.value.replace(/\D/g, ""))}
                placeholder="e.g. 43"
                value={recipientId}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Title</span>
              <input
                className={styles.input}
                maxLength={160}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Fee reminder"
                value={title}
              />
            </label>
            <label className={`${styles.field} ${styles.fieldWide}`}>
              <span className={styles.label}>Body</span>
              <textarea className={styles.textarea} maxLength={2000} onChange={(e) => setBody(e.target.value)} rows={3} value={body} />
            </label>
            <label className={`${styles.field} ${styles.fieldWide}`}>
              <span className={styles.label}>Channels to attempt</span>
              <div className={styles.channelPick}>
                {CHANNELS.map((ch) => (
                  <button
                    aria-pressed={channels.includes(ch)}
                    className={`${styles.pick} ${channels.includes(ch) ? styles.pickOn : ""}`}
                    key={ch}
                    onClick={() => setChannels((prev) => (prev.includes(ch) ? prev.filter((x) => x !== ch) : [...prev, ch]))}
                    type="button"
                  >
                    {ch}
                  </button>
                ))}
              </div>
            </label>
          </div>
          <div className={styles.foot}>
            <span className={styles.counter}>
              InApp always lands; {channels.filter((c) => c !== "InApp").length || "no"} extra channel(s) recorded as Queued.
            </span>
            <button className={styles.sendBtn} disabled={sending || !title.trim() || !Number(recipientId)} onClick={() => void send()} type="button">
              <span className={styles.sendIcon}><Send size={12} /></span>
              {sending ? "Sending…" : "Send notification"}
            </button>
          </div>
        </section>
      ) : null}

      {/* ---------------------------------------------------------- toast */}
      {toast ? (
        <div className={`${styles.toast} ${toast.bad ? styles.toastBad : ""}`} role="status">
          <span><Megaphone size={14} /> {toast.text}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}
    </section>
  );
}
