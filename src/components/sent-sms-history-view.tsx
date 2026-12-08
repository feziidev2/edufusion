"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Download, Filter, Layers, Radio, RefreshCw, RotateCcw, Search, ShieldCheck } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./sms-to-parents-view.module.css";

/**
 * Sent SMS history across parent batches, staff batches and direct messages.
 * Filters reload the server query; retry resends Failed rows only; export writes
 * the rows currently on screen to CSV. Nothing is labelled Delivered, because no
 * provider delivery receipts are stored.
 */

const CHANNELS = ["All", "Parents", "Staff", "Direct"] as const;
const STATUSES = ["All", "Sent", "Queued", "Failed", "Skipped", "Blocked"] as const;

type Row = {
  key: string; id: number; channel: string; reference: string; recipientName: string; recipient: string; body: string;
  status: string; reason: string; providerRef: string; operator: string; delivery: string; createdAt: string | null; campus: string;
};
type Overview = {
  provider: string; canRetry: boolean; total: number; tally: Record<string, number>; byChannel: Record<string, number>; truncated: boolean; rows: Row[];
};
type Notice = { tone: "ok" | "error"; text: string } | null;

const STATUS_CLASS: Record<string, string> = { Sent: styles.tagGreen, Queued: styles.tagAmber, Failed: styles.tagRed, Skipped: styles.tagSlate, Blocked: styles.tagSlate };
const CHANNEL_LABEL: Record<string, string> = { Parents: "Parents", Staff: "Staff", Direct: "Direct" };

const dateTime = (value: string | null) => (value ? new Date(value).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

export default function SentSmsHistoryView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<(typeof CHANNELS)[number]>("All");
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("All");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [operator, setOperator] = useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [refresh, setRefresh] = useState(0);

  // Debounce the free-text search so each keystroke does not hit the server.
  useEffect(() => { const timer = window.setTimeout(() => setSearch(query.trim()), 300); return () => window.clearTimeout(timer); }, [query]);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ channel, status, from, to, operator, q: search });
    try {
      const response = await fetch(`/api/sent-sms-history?${params}`, { cache: "no-store" });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json) throw new Error(json?.error || "SMS history could not be loaded.");
      setData(json as Overview);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "SMS history could not be loaded." });
    } finally {
      setLoading(false);
    }
  }, [channel, status, from, to, operator, search]);

  // Reload whenever a filter changes, and on manual refresh.
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load, refresh]);

  const rows = data?.rows ?? [];
  const failedCount = data?.tally.Failed ?? 0;
  const filtersActive = channel !== "All" || status !== "All" || from || to || operator || search;
  const providerReady = Boolean(data?.provider);

  const metrics = useMemo(() => [
    { label: "Matching messages", value: data?.total, icon: Layers, onClick: () => { setStatus("All"); } },
    { label: "Sent (accepted)", value: data?.tally.Sent, icon: CheckCircle2, onClick: () => setStatus("Sent") },
    { label: "Queued", value: data?.tally.Queued, icon: RotateCcw, onClick: () => setStatus("Queued") },
    { label: "Failed", value: data?.tally.Failed, icon: AlertTriangle, onClick: () => setStatus("Failed") },
  ], [data]);

  async function retry(row: Row) {
    setBusyKey(row.key);
    setNotice(null);
    try {
      const response = await fetch("/api/sent-sms-history", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retry", channel: row.channel, id: row.id }) });
      const json = await response.json().catch(() => null);
      if (!response.ok) throw new Error(json?.error || "Retry failed.");
      setNotice(json?.ok === false ? { tone: "error", text: `Still failing: ${json.error}` } : { tone: "ok", text: `Retry accepted for ${row.recipient}.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Retry failed." });
    } finally {
      setBusyKey(null);
      setRefresh((n) => n + 1);
    }
  }

  function exportCsv() {
    const header = ["Sent at", "Channel", "Reference", "Recipient name", "Recipient", "Status", "Reason", "Provider ref", "Operator", "Delivery", "Message"];
    const lines = rows.map((r) => [dateTime(r.createdAt), r.channel, r.reference, r.recipientName, r.recipient, r.status, r.reason, r.providerRef, r.operator, r.delivery, r.body].map(csvCell).join(","));
    const blob = new Blob([[header.map(csvCell).join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `sent-sms-history-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice({ tone: "ok", text: `Exported ${rows.length} row${rows.length === 1 ? "" : "s"} to CSV.` });
  }

  function clearFilters() {
    setChannel("All"); setStatus("All"); setFrom(""); setTo(""); setOperator(""); setQuery("");
  }

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Sent SMS history</h1>
          <p className={styles.lead}>Every SMS attempt in one place: parents, staff and direct numbers. Filter by channel, status, date or operator, inspect the message, and retry failed sends only.</p>
          <div className={styles.actions}>
            <a className={styles.heroLink} href="#history-filters">Filter history <ChevronDown size={16} /></a>
            <button className={styles.btn} disabled={loading} onClick={() => setRefresh((n) => n + 1)} type="button"><RefreshCw size={15} /> Refresh</button>
            <button className={styles.btn} disabled={!rows.length} onClick={exportCsv} type="button"><Download size={15} /> Export CSV</button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSheet}><Layers size={31} strokeWidth={1.55} /><span /><span /><span /></div>
          <div className={styles.artSend}><ShieldCheck size={26} strokeWidth={1.8} /></div>
          <i className={styles.artDot} />
        </div>
      </header>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Radio size={18} /></span>
        <div>
          <b>{providerReady ? `SMS gateway · ${data?.provider}` : data ? "SMS gateway not connected" : "SMS gateway"}</b>
          <div>{providerReady ? "Sent means the gateway accepted the message. Delivery receipts are not recorded yet." : "Messages stay Queued until an SMS provider is configured. Nothing is marked Sent without provider acceptance."}</div>
        </div>
        <span className={`${styles.channelTag} ${providerReady ? styles.channelTagOn : ""}`}>{providerReady ? "Relay configured" : data ? "Setup required" : "Unknown"}</span>
      </div>

      {notice && <div className={`${styles.toast} ${notice.tone === "error" ? styles.toastBad : ""}`} role="status">
        <span>{notice.text}</span>
        <button className={styles.toastX} onClick={() => setNotice(null)} type="button" aria-label="Dismiss">×</button>
      </div>}

      <div className={styles.metrics}>
        {metrics.map(({ label, value, icon: Icon, onClick }) => (
          <button className={styles.metric} key={label} onClick={onClick} type="button" aria-label={`${label}: filter by this status`}>
            <Icon size={19} aria-hidden="true" /><div><strong>{value ?? "—"}</strong><span>{label}</span></div>
          </button>
        ))}
      </div>

      <nav aria-label="History sections">
        <ol className={styles.rail}>
          {["Filters", "Messages"].map((label, index) => (
            <li key={label} className={styles.railItem}><a href={["#history-filters", "#history-results"][index]}><span className={styles.railDot}>{index + 1}</span>{label}</a></li>
          ))}
        </ol>
      </nav>

      <div className={styles.panel} id="history-filters">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}><Filter size={14} /></span><div><h2>Filters</h2><p>Results update as you change a filter.</p></div></div>
          {filtersActive && <button className={styles.miniBtn} onClick={clearFilters} type="button">Clear filters</button>}
        </div>
        <div className={styles.controls}>
          <div className={styles.segmented} role="group" aria-label="Channel">
            {CHANNELS.map((item) => <button key={item} type="button" aria-pressed={channel === item} onClick={() => setChannel(item)}>{item === "All" ? "All channels" : item}</button>)}
          </div>
          <div className={styles.segmented} role="group" aria-label="Status">
            {STATUSES.map((item) => <button key={item} type="button" aria-pressed={status === item} onClick={() => setStatus(item)}>{item}</button>)}
          </div>
        </div>
        <div className={styles.controls} style={{ marginTop: 10 }}>
          <input aria-label="From date" className={styles.search} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          <input aria-label="To date" className={styles.search} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          <input aria-label="Operator" className={styles.search} placeholder="Operator (who sent it)" value={operator} onChange={(e) => setOperator(e.target.value)} />
          <div className={styles.searchBox}>
            <Search size={16} aria-hidden="true" />
            <input aria-label="Search recipient, message or reference" placeholder="Search number, name, message or batch" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </div>
        {from && to && from > to && <p className={styles.problem}>The start date must be on or before the end date.</p>}
      </div>

      <div className={styles.panel} id="history-results">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}><span className={styles.step}>02</span><div><h2>Messages</h2><p>{data ? `${data.total} matching · Parents ${data.byChannel.Parents ?? 0} · Staff ${data.byChannel.Staff ?? 0} · Direct ${data.byChannel.Direct ?? 0}` : "Loading…"}</p></div></div>
          <span className={`${styles.tag} ${styles.tagSlate}`}>{failedCount} failed</span>
        </div>
        {data?.truncated && <p className={styles.providerHint}>Showing the latest {rows.length} of {data.total}. Narrow the filters to see older messages.</p>}
        {loading && !data ? <div className={styles.empty}>Loading history…</div> : !rows.length ? <div className={styles.empty}>{filtersActive ? "No messages match these filters." : "No SMS has been sent or queued yet."}</div> : (
          <div className={styles.rows}>
            {rows.map((row) => {
              const expanded = open === row.key;
              return (
                <div className={styles.row} key={row.key} style={{ display: "block" }}>
                  <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
                    <button className={styles.cell} onClick={() => setOpen(expanded ? null : row.key)} type="button" style={{ textAlign: "left", background: "none", border: 0, padding: 0, cursor: "pointer" }} aria-expanded={expanded}>
                      <span className={styles.cellName}>{row.recipientName || row.recipient}{row.recipientName ? ` · ${row.recipient}` : ""}</span>
                      <span className={styles.cellMeta}>{row.body.length > 90 ? `${row.body.slice(0, 90)}…` : row.body} · {dateTime(row.createdAt)} · {row.operator || "—"}</span>
                    </button>
                    <div className={styles.cellEnd}>
                      <span className={`${styles.tag} ${styles.tagSlate}`}>{CHANNEL_LABEL[row.channel] ?? row.channel}</span>
                      <span className={`${styles.tag} ${STATUS_CLASS[row.status] ?? styles.tagSlate}`}>{row.status}</span>
                      {data?.canRetry && row.status === "Failed" && (
                        <button className={styles.miniBtn} disabled={busyKey === row.key || !providerReady} onClick={() => void retry(row)} type="button" title={providerReady ? "Resend this message" : "Configure an SMS provider first"}>
                          {busyKey === row.key ? "Retrying…" : "Retry"}
                        </button>
                      )}
                    </div>
                  </div>
                  {expanded && (
                    <div className={styles.phoneFoot} style={{ marginTop: 10, textAlign: "left", display: "grid", gap: 6 }}>
                      <div><b>Message:</b> {row.body || "—"}</div>
                      <div><b>Reference:</b> {row.reference} · <b>Campus:</b> {row.campus || "—"} · <b>Delivery:</b> {row.delivery || "—"}</div>
                      <div><b>Provider ref:</b> {row.providerRef || "—"}</div>
                      {row.reason && <div><b>Reason:</b> {row.reason}</div>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!providerReady && failedCount > 0 && <p className={styles.providerHint}>Retry becomes available once an SMS provider is configured in SMS Settings.</p>}
      </div>
    </section>
  );
}
