"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, Download, History, Layers, MessageSquare, RefreshCw, RotateCcw, Send, Users, XCircle } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./whatsapp-sent-history-view.module.css";

type Audience = "parents" | "staff" | "marksheets";
type Batch = {
  key: string; audience: Audience; audienceLabel: string; id: number; batchNo: string; title: string; campus: string;
  body: string; delivery: string; scheduledFor: string | null; createdBy: string; createdAt: string; provider: string;
  total: number; sent: number; failed: number; queued: number; skipped: number; revoked: number;
};
type Recipient = {
  id: number; name: string; detail: string; mobile: string; status: string; skipReason: string; error: string;
  providerRef: string; sentAt: string | null; body: string;
  deliveryStatus: string; deliveryAt: string | null;
};
type History = {
  batches: Batch[];
  totals: { batches: number; messages: number; sent: number; failed: number; queued: number; skipped: number };
  filters: { q: string; mobile: string; outcome: string; audience: string; from: string; to: string };
  campus: string; marksheetsIncluded: boolean; canRetry: boolean;
  audiences: { key: Audience; label: string; path: string }[];
};
type Filters = { audience: string; outcome: string; mobile: string; from: string; to: string };
type Notice = { tone: "ok" | "error"; text: string };

const EMPTY: Filters = { audience: "", outcome: "", mobile: "", from: "", to: "" };
// Retry is owned by each WhatsApp workflow, which holds the provider call.
// Marksheet retry depends on exam-scheme rules, so it is managed on its own page.
const RETRY_ROUTE: Partial<Record<Audience, string>> = {
  parents: "/api/whatsapp-message-to-parents",
  staff: "/api/whatsapp-message-to-staff",
};

function when(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
function maskMobile(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length > 4 ? `••••••${digits.slice(-4)}` : value;
}
function statusTag(status: string) {
  if (status === "Sent") return styles.tagGreen;
  if (status === "Failed" || status === "Revoked") return styles.tagRed;
  if (status === "Skipped") return styles.tagAmber;
  return styles.tagSlate;
}

function toCsv(batches: Batch[]) {
  const header = ["Batch", "Module", "Title", "Campus", "Delivery", "Created", "By", "Recipients", "Sent", "Queued", "Failed", "Skipped", "Revoked"];
  const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
  const rows = batches.map((b) => [b.batchNo, b.audienceLabel, b.title, b.campus, b.delivery, b.createdAt, b.createdBy, b.total, b.sent, b.queued, b.failed, b.skipped, b.revoked].map(cell).join(","));
  return [header.map(cell).join(","), ...rows].join("\n");
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

export default function WhatsappSentHistoryView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<History | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Record<string, Recipient[] | "loading" | "error">>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (next: Filters & { q: string }) => {
    setLoading(true);
    try {
      const query = new URLSearchParams(Object.entries(next).filter(([, v]) => v));
      setData(await call<History>(`/api/whatsapp-sent-history${query.toString() ? `?${query}` : ""}`));
      setFailed(null);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "History could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Search and mobile lookup are debounced; the selects apply immediately.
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
      const result = await call<{ recipients: Recipient[] }>(`/api/whatsapp-sent-history?batch=${encodeURIComponent(batch.key)}`);
      setRecipients((r) => ({ ...r, [batch.key]: result.recipients }));
    } catch {
      setRecipients((r) => ({ ...r, [batch.key]: "error" }));
    }
  }

  async function retry(batch: Batch) {
    const route = RETRY_ROUTE[batch.audience];
    if (!route) return;
    setBusy(batch.key);
    try {
      const result = await call<{ attempted?: number; sent?: number; failed?: number }>(route, {
        method: "POST", body: JSON.stringify({ action: "retry", batchId: batch.id }),
      });
      setNotice({ tone: "ok", text: `Retried ${result.attempted ?? 0} message(s) for ${batch.batchNo}: ${result.sent ?? 0} accepted, ${result.failed ?? 0} failed.` });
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
    link.download = `whatsapp-sent-history-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const totals = data?.totals;
  const metrics = [
    { label: "Batches", value: totals?.batches, icon: Layers },
    { label: "Recipients", value: totals?.messages, icon: Users },
    { label: "Sent", value: totals?.sent, icon: CheckCircle2 },
    { label: "Queued", value: totals?.queued, icon: CalendarClock },
    { label: "Failed", value: totals?.failed, icon: XCircle },
    { label: "Skipped", value: totals?.skipped, icon: AlertTriangle },
  ];

  return (
    <section className={`${styles.page} ${styles.finalWorkspace} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><History size={17} /> {page.module}</p>
          <h1>Sent messages history</h1>
          <p>Every WhatsApp batch across parents, staff and marksheets. Filter by date, number, module or outcome, open a batch to see each recipient, and retry failed parent or staff messages.</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load({ ...filters, q: search.trim() })} type="button">
              <RefreshCw size={15} className={loading ? base.spin : undefined} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button className={base.secondary} onClick={exportCsv} type="button"><Download size={15} /> Export CSV</button>
            <Link className={`${base.secondary} ${tabulation.heroLink}`} href="/whatsapp-notifications/message-to-parents">New message <ArrowRight size={15} /></Link>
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
        <div className={local.filters}>
          <label className={local.field}><span>Search</span>
            <input placeholder="Batch no, title, text or sender" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className={local.field}><span>Mobile number</span>
            <input inputMode="numeric" placeholder="e.g. 0300…" type="search" value={filters.mobile} onChange={(e) => setFilters({ ...filters, mobile: e.target.value })} />
          </label>
          <label className={local.field}><span>Module</span>
            <select value={filters.audience} onChange={(e) => setFilters({ ...filters, audience: e.target.value })}>
              <option value="">All modules</option>
              {(data?.audiences ?? []).map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
            </select>
          </label>
          <label className={local.field}><span>Outcome</span>
            <select value={filters.outcome} onChange={(e) => setFilters({ ...filters, outcome: e.target.value })}>
              <option value="">All outcomes</option>
              <option value="delivered">Delivered</option>
              <option value="attention">Needs retry (failed)</option>
              <option value="queued">Queued, awaiting provider</option>
              <option value="scheduled">Scheduled</option>
              <option value="revoked">Revoked links</option>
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
            <h2>Batches</h2><p>Open a batch to see every recipient, the skip reason, and the provider reference or error.</p>
          </div></div>
        </div>
        {!data ? <div className={styles.empty}>{loading ? "Loading history…" : "History could not be loaded."}</div> :
          !data.batches.length ? <div className={styles.empty}>No WhatsApp messages match these filters. Send one from a WhatsApp Notifications screen to see it here.</div> :
          data.batches.map((batch) => {
            const total = Math.max(batch.total, 1);
            const isOpen = open === batch.key;
            const rows = recipients[batch.key];
            const canRetry = Boolean(data.canRetry && RETRY_ROUTE[batch.audience] && batch.delivery === "Now" && batch.failed + batch.queued > 0);
            const source = data.audiences.find((a) => a.key === batch.audience)?.path;
            return (
              <article className={`${local.batch} ${isOpen ? local.batchOpen : ""}`} key={batch.key}>
                <div className={local.batchTop}>
                  <div className={local.batchTitle}>
                    <span className={`${local.module} ${local[batch.audience]}`}>{batch.audienceLabel}</span>
                    <b>{batch.title}</b>
                    <small>{batch.batchNo}{batch.campus ? ` · ${batch.campus}` : ""} · {when(batch.createdAt)} · {batch.createdBy || "Office"}</small>
                  </div>
                  <span className={`${styles.tag} ${batch.delivery === "Scheduled" ? styles.tagAmber : styles.tagGreen}`}>
                    {batch.delivery === "Scheduled" ? `Scheduled ${when(batch.scheduledFor)}` : "Sent now"}
                  </span>
                </div>
                <p className={local.body}>{batch.body}</p>
                <div className={styles.meter} aria-hidden="true">
                  <span className={styles.meterSent} style={{ width: `${(batch.sent / total) * 100}%` }} />
                  <span className={styles.meterSkipped} style={{ width: `${(batch.queued / total) * 100}%` }} />
                  <span className={styles.meterFailed} style={{ width: `${(batch.failed / total) * 100}%` }} />
                </div>
                <div className={styles.chipRow}>
                  <span className={`${styles.tag} ${styles.tagGreen}`}>{batch.sent} sent</span>
                  {batch.queued ? <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.queued} queued</span> : null}
                  {batch.failed ? <span className={`${styles.tag} ${styles.tagRed}`}>{batch.failed} failed</span> : null}
                  {batch.skipped ? <span className={`${styles.tag} ${styles.tagAmber}`}>{batch.skipped} skipped</span> : null}
                  {batch.revoked ? <span className={`${styles.tag} ${styles.tagRed}`}>{batch.revoked} revoked</span> : null}
                  {batch.provider ? <span className={`${styles.tag} ${styles.tagSlate}`}>{batch.provider}</span> : null}
                </div>
                <div className={local.actions}>
                  <button className={base.secondary} onClick={() => void toggle(batch)} type="button">{isOpen ? "Hide recipients" : `View ${batch.total} recipient(s)`}</button>
                  {canRetry && <button className={base.secondary} disabled={busy === batch.key} onClick={() => void retry(batch)} type="button">
                    <RotateCcw size={14} className={busy === batch.key ? base.spin : undefined} /> {busy === batch.key ? "Retrying…" : `Retry ${batch.failed + batch.queued}`}
                  </button>}
                  {source && <Link className={base.secondary} href={source}>Open {batch.audienceLabel.toLowerCase()} page <ArrowRight size={14} /></Link>}
                  <span className={local.note}>
                    {batch.audience === "marksheets" ? "Marksheet links are managed from their source page." : batch.delivery === "Scheduled" ? "Scheduled notices are saved; dispatch runs when a scheduler is connected." : ""}
                  </span>
                </div>
                {isOpen && (
                  <div className={local.detail}>
                    {rows === "loading" || !rows ? <div className={styles.empty}>Loading recipients…</div> :
                      rows === "error" ? <div className={styles.empty}>Recipients could not be loaded. Try again.</div> :
                      <div className={local.table}>
                        <div className={`${local.row} ${local.head}`}><span>Recipient</span><span>Mobile</span><span>Status</span><span>Reason / reference</span></div>
                        {rows.map((r) => (
                          <div className={local.row} key={r.id}>
                            <span><b>{r.name || "—"}</b><small>{r.detail}</small></span>
                            <span>{maskMobile(r.mobile)}</span>
                            <span><em className={`${styles.tag} ${statusTag(r.status)}`}>{r.status}</em></span>
                            <span className={local.reason}>
                              {r.skipReason || r.error || r.providerRef || (r.sentAt ? `Sent ${when(r.sentAt)}` : "Awaiting provider")}
                              {r.deliveryStatus ? <small>Delivery: {r.deliveryStatus}{r.deliveryAt ? ` · ${when(r.deliveryAt)}` : ""}</small> : null}
                            </span>
                          </div>
                        ))}
                      </div>}
                  </div>
                )}
              </article>
            );
          })}
        {data && !data.marksheetsIncluded && <p className={local.note}>Marksheet batches are hidden while a campus is selected, because they are not tied to a campus.</p>}
      </section>
    </section>
  );
}
