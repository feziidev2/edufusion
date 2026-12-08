"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Ban,
  CalendarClock,
  Check,
  ChevronDown,
  CircleDollarSign,
  Clock3,
  History as HistoryIcon,
  Link2,
  MessageSquare,
  Radio,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./sms-fee-defaulters-view.module.css";

type Invoice = { invoiceNo: string; studentName: string; dueDate: string; balance: number };

type Recipient = {
  familyCode: string;
  guardianName: string;
  guardianMobile: string;
  campus: string;
  className: string;
  studentNames: string[];
  invoices: Invoice[];
  overdueTotal: number;
  maxDaysOver: number;
  agingLabel: string;
  link: string;
  included: boolean;
  reason: string;
};

type Filters = { cutoff: string; campus: string; className: string; min: string; aging: string };

type Preview = {
  provider: string | null;
  providerReady: boolean;
  template: { name: string; body: string };
  options: { campuses: string[]; classes: string[] };
  recipients: Recipient[];
};

type Message = {
  id: number;
  batchNo: string;
  familyCode: string;
  guardianName: string;
  mobile: string;
  studentNames: string;
  invoiceNos: string;
  overdueTotal: number;
  status: string;
  skipReason: string;
  error: string;
  sentAt: string;
  createdAt: string;
};

type Batch = {
  id: number;
  batchNo: string;
  action: string;
  cutoff: string;
  campus: string;
  className: string;
  minOverdue: string;
  aging: string;
  recipientCount: number;
  scheduledAt: string;
  createdBy: string;
  createdAt: string;
  sentCount: number;
  queuedCount: number;
  failedCount: number;
  skippedCount: number;
};

type DeliveryHistory = {
  messages: Message[];
  batches: Batch[];
  counts: { sent: number; queued: number; failed: number; skipped: number };
};

const dateFormat = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "UTC" });
const currencyFormat = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function initialFilters(): Filters {
  return {
    cutoff: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date()),
    campus: "",
    className: "",
    min: "",
    aging: "any",
  };
}

function money(amount: number) {
  return `PKR ${currencyFormat.format(amount)}`;
}

function dateLabel(date: string) {
  const time = Date.parse(date);
  return Number.isNaN(time) ? date : dateFormat.format(time);
}

function filterQuery(filters: Filters) {
  return new URLSearchParams({ ...filters, min: filters.min || "0" }).toString();
}

function renderReminder(template: string, recipient: Recipient, cutoff: string) {
  const values: Record<string, string> = {
    guardian_name: recipient.guardianName || "Parent",
    students: recipient.studentNames.join(", "),
    amount: money(recipient.overdueTotal),
    invoices: recipient.invoices.map((invoice) => invoice.invoiceNo).join(", "),
    due: recipient.invoices[0]?.dueDate ?? "",
    aging: recipient.agingLabel,
    cutoff,
    school: "EduFusion School",
    link: recipient.link,
  };
  return template.replace(/\{(\w+)\}/g, (token, key: string) => values[key] ?? token);
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data as T;
}

function Status({ tone, children }: { tone: "good" | "warn" | "bad" | "neutral"; children: React.ReactNode }) {
  return <span className={styles.status} data-tone={tone}>{children}</span>;
}

function messageTone(status: string) {
  if (status === "Sent") return "good";
  if (status === "Queued") return "warn";
  if (status === "Failed") return "bad";
  return "neutral";
}

function RecipientCard({ recipient, selected, exempt, onSelect, onExempt }: {
  recipient: Recipient;
  selected: boolean;
  exempt: boolean;
  onSelect: (selected: boolean) => void;
  onExempt: () => void;
}) {
  return (
    <article className={styles.recipient} data-selected={selected}>
      <div className={styles.recipientTop}>
        <div className={styles.recipientIdentity}>
          {recipient.included && (
            <input
              aria-label={`Include ${recipient.familyCode}`}
              checked={selected}
              disabled={exempt}
              onChange={(event) => onSelect(event.target.checked)}
              type="checkbox"
            />
          )}
          <div>
            <h3>{recipient.guardianName || recipient.familyCode}</h3>
            <p>{recipient.guardianName ? `${recipient.familyCode} · ` : ""}{recipient.guardianMobile || "No mobile number"}</p>
          </div>
        </div>
        <div className={styles.recipientBalance}>
          <strong>{money(recipient.overdueTotal)}</strong>
          <span>{recipient.maxDaysOver} days overdue</span>
        </div>
      </div>
      <div className={styles.recipientMeta}>
        <span>{[recipient.campus, recipient.className].filter(Boolean).join(" · ")}</span>
        {exempt && <Status tone="warn">Exempt</Status>}
        {!recipient.included && <Status tone="neutral">Excluded</Status>}
      </div>
      {!recipient.included && recipient.reason && <p className={styles.reason}>{recipient.reason}</p>}
      <details className={styles.invoices}>
        <summary>
          <span>{recipient.invoices.length} {recipient.invoices.length === 1 ? "invoice" : "invoices"}</span>
          <ChevronDown size={15} />
        </summary>
        <ul>
          {recipient.invoices.map((invoice) => (
            <li key={invoice.invoiceNo}>
              <span><strong>{invoice.invoiceNo}</strong><small>{invoice.studentName} · Due {dateLabel(invoice.dueDate)}</small></span>
              <strong>{money(invoice.balance)}</strong>
            </li>
          ))}
        </ul>
      </details>
      <div className={styles.recipientActions}>
        {recipient.link && <a className={styles.textAction} href={recipient.link}><Link2 size={14} />Payment link</a>}
        {recipient.included && (
          <button className={styles.textAction} onClick={onExempt} type="button">
            {exempt ? <RotateCcw size={14} /> : <Ban size={14} />}{exempt ? "Remove exemption" : "Exempt family"}
          </button>
        )}
      </div>
    </article>
  );
}

export default function SmsToFeeDefaultersView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"build" | "history">("build");
  const [filters, setFilters] = useState(initialFilters);
  const [applied, setApplied] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [exempt, setExempt] = useState<Record<string, boolean>>({});
  const [scheduledAt, setScheduledAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [history, setHistory] = useState<DeliveryHistory | null>(null);
  const [historyFamily, setHistoryFamily] = useState("");
  const [historyInvoice, setHistoryInvoice] = useState("");
  const [historyLoading, setHistoryLoading] = useState(true);

  const loadPreview = useCallback(async (query: string) => {
    setLoading(true);
    setPreviewError("");
    try {
      const data = await api<Preview>(`/api/sms-fee-defaulters?${query}`);
      setPreview(data);
      setApplied(query);
      setExempt({});
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "Recipients could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async (family = "", invoice = "") => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const query = new URLSearchParams({ view: "history", family, invoice });
      setHistory(await api<DeliveryHistory>(`/api/sms-fee-defaulters?${query}`));
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Delivery history could not be loaded.");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    const start = window.setTimeout(() => {
      void loadPreview(filterQuery(initialFilters()));
      void loadHistory();
    }, 0);
    return () => window.clearTimeout(start);
  }, [loadHistory, loadPreview]);

  const query = filterQuery(filters);
  const needsPreview = query !== applied;
  const families = preview?.recipients ?? [];
  const eligible = families.filter((family) => family.included);
  const selected = eligible.filter((family) => !exempt[family.familyCode] && picked[family.familyCode] !== false);
  const excludedByMinimum = !needsPreview && !loading && !eligible.length &&
    families.some((family) => family.reason === "Overdue below the minimum");
  const selectedTotal = selected.reduce((total, family) => total + family.overdueTotal, 0);
  const sample = selected[0];
  const sampleText = sample && preview
    ? renderReminder(preview.template.body, sample, new URLSearchParams(applied).get("cutoff") ?? "")
    : "";

  const summary = [
    { label: "Overdue families", value: preview ? families.length : "—", detail: "Found by your filters", icon: Users, tone: "teal" },
    { label: "Selected balance", value: preview ? money(selectedTotal) : "—", detail: "Across selected families", icon: CircleDollarSign, tone: "amber" },
    { label: "Delivered messages", value: history?.counts.sent ?? "—", detail: "Across all batches", icon: Send, tone: "blue" },
    { label: "Queued messages", value: history?.counts.queued ?? "—", detail: "Awaiting delivery", icon: Clock3, tone: "violet" },
  ];

  function updateFilter(key: keyof Filters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loading && !busy) void loadPreview(query);
  }

  function clearMinimum() {
    const nextFilters = { ...filters, min: "" };
    setFilters(nextFilters);
    void loadPreview(filterQuery(nextFilters));
  }

  async function dispatch(kind: "send" | "schedule") {
    if (busy || loading || needsPreview || !selected.length || (kind === "schedule" && !scheduledAt)) return;
    setBusy(true);
    setNotice("");
    setPreviewError("");
    try {
      const data = await api<{ message: string }>(`/api/sms-fee-defaulters?${applied}`, {
        method: "POST",
        body: JSON.stringify({
          kind,
          scheduledAt,
          families: selected.map((family) => family.familyCode),
          exempt: eligible.filter((family) => exempt[family.familyCode]).map((family) => family.familyCode),
        }),
      });
      setNotice(data.message);
      await Promise.all([loadPreview(applied), loadHistory(historyFamily, historyInvoice)]);
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : "The batch could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function retryBatch(batchId: number) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setHistoryError("");
    try {
      const data = await api<{ message: string }>("/api/sms-fee-defaulters", {
        method: "POST",
        body: JSON.stringify({ kind: "retry", batchId }),
      });
      setNotice(data.message);
      await loadHistory(historyFamily, historyInvoice);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "The retry could not run.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <span className={styles.eyebrow}>{page.module}</span>
          <h1>{page.title}</h1>
          <p>Send one reminder per family with their verified overdue balance and a payment link.</p>
          <span className={styles.gateway} data-ready={preview?.providerReady ?? false}>
            <span />
            {preview ? preview.providerReady ? `SMS gateway · ${preview.provider}` : "SMS gateway not configured" : "Checking SMS gateway…"}
          </span>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.orbit} />
          <div className={styles.orbitInner} />
          <div className={styles.artMessage}>
            <MessageSquare size={25} strokeWidth={1.7} />
            <div><i /><i /><i /></div>
          </div>
          <div className={styles.artSend}><Send size={23} strokeWidth={1.8} /></div>
        </div>
      </header>

      <section aria-label="Fee reminders summary" className={styles.metrics}>
        {summary.map(({ label, value, detail, icon: Icon, tone }) => (
          <article className={styles.metric} key={label}>
            <div className={styles.metricLabel}>
              <span className={styles.metricIcon} data-tone={tone}><Icon size={17} /></span>
              <span>{label}</span>
            </div>
            <strong>{value}</strong>
            <small>{detail}</small>
          </article>
        ))}
      </section>

      <nav className={styles.tabs} aria-label="Fee reminder views">
        <button aria-pressed={tab === "build"} onClick={() => setTab("build")} type="button"><MessageSquare size={16} />Build &amp; Preview</button>
        <button aria-pressed={tab === "history"} onClick={() => setTab("history")} type="button"><HistoryIcon size={16} />Delivery History</button>
      </nav>

      {notice && <p className={styles.notice} role="status"><Check size={16} />{notice}</p>}

      {tab === "build" ? (
        <>
          <form className={styles.panel} onSubmit={applyFilters}>
            <div className={styles.panelHeading}>
              <span className={styles.panelIcon}><SlidersHorizontal size={17} /></span>
              <div><h2>Recipient filters</h2><p>Find families with balances due before the cutoff date.</p></div>
            </div>
            <div className={styles.filters}>
              <label>Cutoff date<input required type="date" value={filters.cutoff} onChange={(event) => updateFilter("cutoff", event.target.value)} /></label>
              <label>Campus
                <select value={filters.campus} onChange={(event) => updateFilter("campus", event.target.value)}>
                  <option value="">All campuses</option>
                  {preview?.options.campuses.map((campus) => <option key={campus}>{campus}</option>)}
                </select>
              </label>
              <label>Class
                <select value={filters.className} onChange={(event) => updateFilter("className", event.target.value)}>
                  <option value="">All classes</option>
                  {preview?.options.classes.map((className) => <option key={className}>{className}</option>)}
                </select>
              </label>
              <label>Minimum overdue (PKR)<input min="0" step="0.01" type="number" value={filters.min} onChange={(event) => updateFilter("min", event.target.value)} placeholder="0.00" /></label>
              <label>Aging
                <select value={filters.aging} onChange={(event) => updateFilter("aging", event.target.value)}>
                  <option value="any">Any aging</option>
                  <option value="1-30">1–30 days late</option>
                  <option value="31-60">31–60 days late</option>
                  <option value="61-90">61–90 days late</option>
                  <option value="90+">Over 90 days late</option>
                </select>
              </label>
              <button className={`btn primary ${styles.action}`} disabled={loading || busy} type="submit">
                <Search size={15} />{loading ? "Loading…" : "Load recipients"}
              </button>
            </div>
          </form>

          {(previewError || (preview && needsPreview && !loading)) && (
            <p className={styles.notice} data-tone={previewError ? "bad" : "warn"} role={previewError ? "alert" : "status"}>
              {previewError || "Filters changed. Load recipients to update this preview before sending."}
            </p>
          )}

          <div className={styles.workspace}>
            <section className={styles.panel} aria-busy={loading}>
              <div className={styles.panelHeading}>
                <span className={styles.panelIcon}><Users size={18} /></span>
                <div><h2>Verified recipients</h2><p>Review the families included in this batch.</p></div>
                {preview && <Status tone="good">{selected.length} selected</Status>}
              </div>
              <div className={styles.stack}>
                {families.map((family) => (
                  <RecipientCard
                    key={family.familyCode}
                    recipient={family}
                    selected={family.included && !exempt[family.familyCode] && picked[family.familyCode] !== false}
                    exempt={Boolean(exempt[family.familyCode])}
                    onSelect={(checked) => setPicked((current) => ({ ...current, [family.familyCode]: checked }))}
                    onExempt={() => setExempt((current) => ({ ...current, [family.familyCode]: !current[family.familyCode] }))}
                  />
                ))}
                {!families.length && <div className={styles.empty}><Users size={21} /><p>{loading ? "Checking overdue balances…" : preview ? "No overdue families match these filters." : "Load recipients to start a batch."}</p></div>}
              </div>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <span className={styles.panelIcon}><MessageSquare size={17} /></span>
                <div><h2>Message preview</h2><p>{preview?.template.name ?? "Fee reminder template"}</p></div>
              </div>
              {sample ? (
                <div className={styles.messageFrame}>
                  <div className={styles.messageTo}><span>To</span><strong>{sample.guardianMobile || sample.familyCode}</strong></div>
                  <p className={styles.bubble}>{sampleText}</p>
                  <small>{sampleText.length} characters</small>
                </div>
              ) : (
                <div className={styles.empty}>
                  <MessageSquare size={21} />
                  {excludedByMinimum ? (
                    <>
                      <p>No eligible families meet the {money(Number(filters.min))} minimum overdue amount.</p>
                      <button className={`btn secondary ${styles.action}`} disabled={busy} onClick={clearMinimum} type="button">
                        Clear minimum and reload
                      </button>
                    </>
                  ) : (
                    <p>
                      {loading ? "Checking eligible families…"
                        : needsPreview ? "Load recipients to apply your filters."
                        : eligible.length ? "Select at least one eligible family to preview and send."
                        : "No eligible families. Review the filters and exclusion reasons."}
                    </p>
                  )}
                </div>
              )}
              <div className={styles.dispatch}>
                <div className={styles.sendSummary}>
                  <div><strong>{selected.length} {selected.length === 1 ? "family" : "families"}</strong><small>{money(selectedTotal)} overdue</small></div>
                  <button className={`btn primary ${styles.action}`} disabled={busy || loading || needsPreview || !selected.length} onClick={() => void dispatch("send")} type="button"><Send size={15} />Send now</button>
                </div>
                <div className={styles.schedule}>
                  <label>Schedule for<input onChange={(event) => setScheduledAt(event.target.value)} type="datetime-local" value={scheduledAt} /></label>
                  <button className={`btn secondary ${styles.action}`} disabled={busy || loading || needsPreview || !selected.length || !scheduledAt} onClick={() => void dispatch("schedule")} type="button"><CalendarClock size={15} />Schedule</button>
                </div>
                {selected.length > 0 && preview && !preview.providerReady && (
                  <p className={styles.notice} data-tone="warn">No SMS gateway is configured. Live delivery requires a connected gateway.</p>
                )}
                <p className={styles.security}><ShieldCheck size={16} />Balances and opt-outs are rechecked before sending.</p>
              </div>
            </section>
          </div>
        </>
      ) : (
        <>
          <form className={styles.panel} onSubmit={(event) => { event.preventDefault(); void loadHistory(historyFamily, historyInvoice); }}>
            <div className={styles.panelHeading}>
              <span className={styles.panelIcon}><HistoryIcon size={17} /></span>
              <div><h2>Find a delivery</h2><p>Search by invoice number or family code.</p></div>
            </div>
            <div className={styles.historyFilters}>
              <label>Invoice number<input onChange={(event) => setHistoryInvoice(event.target.value)} placeholder="e.g. INV-2026-0001" value={historyInvoice} /></label>
              <label>Family code<input onChange={(event) => setHistoryFamily(event.target.value)} placeholder="e.g. FAM-2026-0001" value={historyFamily} /></label>
              <button className={`btn primary ${styles.action}`} disabled={historyLoading || busy} type="submit"><Search size={15} />Search</button>
            </div>
          </form>
          {historyError && <p className={styles.notice} data-tone="bad" role="alert">{historyError}</p>}
          <div className={styles.workspace}>
            <section className={styles.panel} aria-busy={historyLoading}>
              <div className={styles.panelHeading}>
                <span className={styles.panelIcon}><MessageSquare size={17} /></span>
                <div><h2>Family messages</h2><p>Delivery results by family and invoice.</p></div>
              </div>
              <div className={styles.stack}>
                {history?.messages.map((message) => (
                  <article className={styles.deliveryCard} key={message.id}>
                    <div className={styles.deliveryHead}>
                      <div><h3>{message.familyCode}</h3><p>{[message.guardianName, message.mobile].filter(Boolean).join(" · ")}</p></div>
                      <Status tone={messageTone(message.status)}>{message.status}</Status>
                    </div>
                    <p><strong>{money(Number(message.overdueTotal))}</strong> · {message.invoiceNos || "No invoices linked"}</p>
                    {message.studentNames && <p>{message.studentNames}</p>}
                    {(message.skipReason || message.error) && <p className={styles.reason}>{message.skipReason || message.error}</p>}
                    <small>{message.batchNo} · {message.sentAt || message.createdAt}</small>
                  </article>
                ))}
                {!history?.messages.length && <div className={styles.empty}><MessageSquare size={21} /><p>{historyLoading ? "Loading messages…" : "No messages to display."}</p></div>}
              </div>
            </section>

            <section className={styles.panel} aria-busy={historyLoading}>
              <div className={styles.panelHeading}>
                <span className={styles.panelIcon}><Radio size={17} /></span>
                <div><h2>Recent batches</h2><p>Review delivery totals and retry failures.</p></div>
              </div>
              <div className={styles.stack}>
                {history?.batches.map((batch) => (
                  <article className={styles.deliveryCard} key={batch.id}>
                    <div className={styles.deliveryHead}>
                      <div><h3>{batch.batchNo}</h3><p>{batch.scheduledAt ? `Scheduled for ${batch.scheduledAt}` : `${batch.action} · ${batch.createdAt}`}</p></div>
                      <Status tone="neutral">{batch.recipientCount} families</Status>
                    </div>
                    <p>{[batch.campus || "All campuses", batch.className || "All classes", `Cutoff ${dateLabel(batch.cutoff)}`].join(" · ")}</p>
                    <p>{`Minimum ${money(Number(batch.minOverdue))} · ${batch.aging === "any" ? "Any aging" : batch.aging}`}</p>
                    <div className={styles.batchStats}>
                      <Status tone="good">{batch.sentCount} sent</Status>
                      <Status tone="warn">{batch.queuedCount} queued</Status>
                      <Status tone="bad">{batch.failedCount} failed</Status>
                      <Status tone="neutral">{batch.skippedCount} skipped</Status>
                    </div>
                    {batch.createdBy && <small>By {batch.createdBy}</small>}
                    {batch.failedCount > 0 && (
                      <button className={`btn secondary ${styles.action}`} disabled={busy} onClick={() => void retryBatch(batch.id)} type="button"><RotateCcw size={14} />Retry failed</button>
                    )}
                  </article>
                ))}
                {!history?.batches.length && <div className={styles.empty}><HistoryIcon size={21} /><p>{historyLoading ? "Loading batches…" : "No batches yet."}</p></div>}
              </div>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
