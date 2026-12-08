"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, BellRing, CalendarClock, Download, Eye, EyeOff, History, MailOpen, MessageSquare, RefreshCw, RotateCcw, Search, Send } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./notification-history-view.module.css";

type Audience = "parents" | "staff" | "students";
type Batch = {
  key: string; audience: Audience; audienceLabel: string; id: number; batchNo: string; campus: string;
  title: string; body: string; link: string; channels: string[]; delivery: string; scheduledFor: string | null;
  createdBy: string; createdAt: string; total: number; delivered: number; skipped: number; scheduled: number;
  opened: number; smsSent: number; smsFailed: number; smsQueued: number;
};
type Recipient = {
  id: number; name: string; detail: string; mobile: string; status: string; skipReason: string;
  smsStatus: string; smsDetail: string; opened: boolean;
};
type History = {
  stats: { batches: number; recipients: number; delivered: number; opened: number; openRate: number; skipped: number; smsFailed: number; smsQueued: number; scheduled: number };
  batches: Batch[]; total: number; canSend: boolean; audiences: { key: Audience; label: string; path: string }[];
};
type Filters = { audience: string; outcome: string; q: string; from: string; to: string };
type Notice = { tone: "ok" | "error"; text: string };

const EMPTY: Filters = { audience: "", outcome: "", q: "", from: "", to: "" };
const ROUTE: Record<Audience, string> = {
  parents: "/api/notification-to-parents",
  staff: "/api/notification-to-staff",
  students: "/api/notification-to-students",
};

function when(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function toCsv(batches: Batch[]) {
  const header = ["Batch", "Audience", "Title", "Campus", "Delivery", "Created", "By", "Recipients", "Delivered", "Opened", "Skipped", "SMS sent", "SMS failed", "SMS queued"];
  const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
  const rows = batches.map((b) => [b.batchNo, b.audienceLabel, b.title, b.campus, b.delivery, b.createdAt, b.createdBy, b.total, b.delivered, b.opened, b.skipped, b.smsSent, b.smsFailed, b.smsQueued].map(cell).join(","));
  return [header.map(cell).join(","), ...rows].join("\n");
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

export default function NotificationHistoryView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<History | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Record<string, Recipient[] | "loading" | "error">>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (next: Filters) => {
    setLoading(true);
    try {
      const query = new URLSearchParams(Object.entries(next).filter(([, v]) => v));
      setData(await call<History>(`/api/notification-history${query.toString() ? `?${query}` : ""}`));
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "History could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Search is debounced; other filters apply immediately.
  useEffect(() => {
    const timer = window.setTimeout(() => void load({ ...filters, q: search.trim() }), 250);
    return () => window.clearTimeout(timer);
  }, [filters, search, load]);

  async function toggle(batch: Batch) {
    if (open === batch.key) return setOpen(null);
    setOpen(batch.key);
    if (recipients[batch.key] && recipients[batch.key] !== "error") return;
    setRecipients((r) => ({ ...r, [batch.key]: "loading" }));
    try {
      const result = await call<{ recipients: Recipient[] }>(`/api/notification-history?batch=${encodeURIComponent(batch.key)}`);
      setRecipients((r) => ({ ...r, [batch.key]: result.recipients }));
    } catch {
      setRecipients((r) => ({ ...r, [batch.key]: "error" }));
    }
  }

  async function retry(batch: Batch) {
    setBusy(batch.key);
    try {
      const result = await call<{ attempted?: number; sent?: number }>(ROUTE[batch.audience], {
        method: "POST", body: JSON.stringify({ action: "retry", batchId: batch.id }),
      });
      setNotice({ tone: "ok", text: `Retried ${result.attempted ?? 0} SMS for ${batch.batchNo}; ${result.sent ?? 0} accepted by the provider.` });
      setRecipients((r) => { const next = { ...r }; delete next[batch.key]; return next; });
      await load({ ...filters, q: search.trim() });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Retry failed." });
    } finally {
      setBusy(null);
    }
  }

  function exportCsv() {
    const batches = data?.batches ?? [];
    if (!batches.length) return setNotice({ tone: "error", text: "There are no batches to export for these filters." });
    const blob = new Blob([`\uFEFF${toCsv(batches)}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `notification-history-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice({ tone: "ok", text: `Exported ${batches.length} batches.` });
  }

  const s = data?.stats;
  const metrics = [
    { label: "Batches", value: s?.batches, icon: History },
    { label: "Recipients", value: s?.recipients, icon: Send },
    { label: "Delivered to inbox", value: s?.delivered, icon: BellRing },
    { label: "Opened", value: s ? `${s.opened} · ${s.openRate}%` : undefined, icon: MailOpen },
    { label: "SMS needing attention", value: s ? s.smsFailed + s.smsQueued : undefined, icon: AlertTriangle },
    { label: "Scheduled", value: s?.scheduled, icon: CalendarClock },
  ];

  return (
    <section className={`${styles.page} ${styles.finalWorkspace} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><History size={17} /> {page.module}</p>
          <h1>Sent notifications history</h1>
          <p>Every batch across parents, staff and students. Track inbox delivery, reads and SMS outcomes, then open a batch to see each recipient.</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load({ ...filters, q: search.trim() })} type="button">
              <RefreshCw size={15} className={loading ? base.spin : undefined} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button className={base.secondary} onClick={exportCsv} type="button"><Download size={15} /> Export CSV</button>
            <Link className={`${base.secondary} ${tabulation.heroLink}`} href="/mobile-app-notifications/notification-to-students">New notice <ArrowRight size={15} /></Link>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div><History size={44} /></div><span><MessageSquare size={25} /></span></div>
      </header>

      <div className={tabulation.metrics} aria-label="History totals">
        {metrics.map(({ label, value, icon: Icon }) => <div key={label}><span><Icon size={17} aria-hidden="true" /></span>
          <div><small>{label}</small><strong>{value ?? "—"}</strong></div></div>)}
      </div>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}
      {failed && <div className={`${styles.toast} ${styles.toastBad}`} role="alert"><span>{failed}</span></div>}

      <section className={`${styles.panel} ${base.panel}`}>
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><Search size={18} /></span><div>
            <h2>Filter history</h2><p>Filters combine. Search matches the batch title or number.</p>
          </div></div>
          <span className={base.campus}>{data ? `${data.total} batch${data.total === 1 ? "" : "es"}` : "Loading"}</span>
        </div>
        <div className={local.filters}>
          <label className={local.field}><span>Search</span>
            <input className={base.search} placeholder="Title or SN-/PN-/ST- number" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className={local.field}><span>Audience</span>
            <select value={filters.audience} onChange={(e) => setFilters({ ...filters, audience: e.target.value })}>
              <option value="">All audiences</option>
              {(data?.audiences ?? []).map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
            </select>
          </label>
          <label className={local.field}><span>Outcome</span>
            <select value={filters.outcome} onChange={(e) => setFilters({ ...filters, outcome: e.target.value })}>
              <option value="">All outcomes</option>
              <option value="issues">Needs attention (SMS failed/queued or skipped)</option>
              <option value="unread">Delivered but not opened</option>
              <option value="scheduled">Scheduled</option>
            </select>
          </label>
          <label className={local.field}><span>From</span>
            <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
          </label>
          <label className={local.field}><span>To</span>
            <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
          </label>
          <div className={local.resetWrap}>
            <button className={base.secondary} type="button" onClick={() => { setSearch(""); setFilters(EMPTY); }}>Reset filters</button>
          </div>
        </div>
      </section>

      <section className={`${styles.panel} ${base.panel}`}>
        <div className={base.panelHead}>
          <div className={base.heading}><span className={base.icon}><Send size={18} /></span><div>
            <h2>Batches</h2><p>Open a batch to see every recipient, the skip reason and SMS detail.</p>
          </div></div>
        </div>
        {!data ? <div className={styles.empty}>{loading ? "Loading history…" : "History could not be loaded."}</div> :
          !data.batches.length ? <div className={styles.empty}>No notifications match these filters. Send one from a Mobile App Notifications screen to see it here.</div> :
          data.batches.map((batch) => {
            const total = Math.max(batch.total, 1);
            const isOpen = open === batch.key;
            const rows = recipients[batch.key];
            const needsRetry = batch.smsFailed + batch.smsQueued > 0 && batch.delivery === "Now";
            return (
              <article className={`${local.batch} ${isOpen ? local.batchOpen : ""}`} key={batch.key}>
                <div className={local.batchTop}>
                  <div className={local.batchTitle}>
                    <span className={`${local.audience} ${local[batch.audience]}`}>{batch.audienceLabel}</span>
                    <b>{batch.title}</b>
                    <small>{batch.batchNo}{batch.campus ? ` · ${batch.campus}` : ""} · {when(batch.createdAt)} · {batch.createdBy}</small>
                  </div>
                  <span className={`${styles.tag} ${batch.delivery === "Scheduled" ? styles.tagAmber : styles.tagGreen}`}>
                    {batch.delivery === "Scheduled" ? `Scheduled ${batch.scheduledFor ? when(batch.scheduledFor) : ""}` : "Sent now"}
                  </span>
                </div>
                <p className={local.body}>{batch.body}</p>
                <div className={styles.meter} aria-hidden="true">
                  <span className={styles.meterSent} style={{ width: `${(batch.opened / total) * 100}%` }} />
                  <span className={styles.meterSkipped} style={{ width: `${((batch.delivered - batch.opened) / total) * 100}%` }} />
                  <span className={styles.meterFailed} style={{ width: `${(batch.skipped / total) * 100}%` }} />
                </div>
                <div className={styles.chipRow}>
                  <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.delivered} delivered</span>
                  <span className={`${styles.tag} ${styles.tagSlate}`}><Eye size={12} /> {batch.opened} opened</span>
                  {batch.skipped ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.skipped} skipped</span> : null}
                  {batch.channels.includes("SMS") && <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.smsSent} SMS sent</span>}
                  {batch.smsFailed ? <span className={`${styles.tag} ${styles.tagRed}`}>{batch.smsFailed} SMS failed</span> : null}
                  {batch.smsQueued ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.smsQueued} SMS queued</span> : null}
                  {batch.scheduled ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.scheduled} awaiting dispatch</span> : null}
                </div>
                <div className={local.actions}>
                  <button className={styles.miniBtn} onClick={() => void toggle(batch)} type="button">
                    {isOpen ? <EyeOff size={13} /> : <Eye size={13} />} {isOpen ? "Hide recipients" : "View recipients"}
                  </button>
                  {data.canSend && needsRetry && (
                    <button className={styles.miniBtn} disabled={busy === batch.key} onClick={() => void retry(batch)} type="button">
                      <RotateCcw size={13} /> {busy === batch.key ? "Retrying…" : "Retry failed SMS"}
                    </button>
                  )}
                  <Link className={styles.miniBtn} href={`/mobile-app-notifications/notification-to-${batch.audience}`}>Open {batch.audienceLabel.toLowerCase()} composer</Link>
                  <span className={local.link}>Opens {batch.link}</span>
                </div>
                {isOpen && (
                  <div className={local.detail}>
                    {rows === "loading" && <p className={styles.empty}>Loading recipients…</p>}
                    {rows === "error" && <p className={styles.problem}>Recipients could not be loaded.</p>}
                    {Array.isArray(rows) && (rows.length === 0
                      ? <p className={styles.empty}>No recipients recorded.</p>
                      : <div className={local.table} role="table">
                          <div className={`${local.row} ${local.head}`} role="row"><span>Recipient</span><span>Status</span><span>Read</span><span>SMS</span></div>
                          {rows.map((r) => (
                            <div className={local.row} role="row" key={r.id}>
                              <span><b>{r.name || "—"}</b><small>{r.detail}{r.mobile ? ` · ${r.mobile}` : ""}</small></span>
                              <span><em className={`${styles.tag} ${r.status === "Sent" ? styles.tagGreen : r.status === "Skipped" ? styles.tagSlate : styles.tagAmber}`}>{r.status}</em>
                                {r.skipReason && <small>{r.skipReason}</small>}</span>
                              <span>{r.opened ? <em className={`${styles.tag} ${styles.tagGreen}`}>Read</em> : <small>Unread</small>}</span>
                              <span><em className={`${styles.tag} ${r.smsStatus === "Failed" ? styles.tagRed : r.smsStatus === "Sent" ? styles.tagGreen : styles.tagSlate}`}>{r.smsStatus}</em>
                                {r.smsDetail && <small>{r.smsDetail}</small>}</span>
                            </div>
                          ))}
                        </div>)}
                  </div>
                )}
              </article>
            );
          })}
      </section>
    </section>
  );
}
