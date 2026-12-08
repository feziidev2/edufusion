"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Archive, ArrowUpRight, CheckCircle2, CircleAlert, FilePlus2, FileText, FileX2, History, ReceiptText, RotateCcw, Search, ShieldCheck, Wallet } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./deleted-fees-view.module.css";

type Invoice = {
  id: number;
  invoiceNo: string;
  admissionNo: string;
  studentName: string;
  className: string;
  campus: string;
  status: string;
  total: number | string;
  paid: number | string;
  paymentRows?: number;
  reviewJobId?: number | null;
  voidedAt: string;
  voidedBy: string;
  voidReason: string;
  createdAt: string;
  createdBy: string;
  notes: string;
};

type Adjustment = {
  id?: number;
  adjustmentNo: string;
  type: string;
  status: string;
  amount: number | string;
  reason: string;
  invoiceId?: number;
  invoiceNo?: string;
  studentName?: string;
  requestedBy: string;
  requestedAt: string;
  approvedBy: string;
  appliedAt: string;
};

type Listing = {
  drafts: Invoice[];
  voided: Invoice[];
  adjustments: Adjustment[];
  options: { heads: string[]; actors: string[] };
  counters: { drafts: number; voided: number; adjustments: number; moneyOnDeadFees: number };
};

type Detail = {
  invoice: Invoice;
  charges: { fee_head: string; chargeType: string; discount: number | string; net: number | string; serviceMonth: string }[];
  payments: { reference: string; amount: number | string; method: string; status: string; receivedAt: string }[];
  adjustments: Adjustment[];
  history: { action: string; reason: string; resultInvoiceNo: string; resultStatus: string; resultJobId: number | null; actor: string; createdAt: string }[];
  guards: { isDraft: boolean; canRestore: boolean; restoreBlock: string; canRedraft: boolean; redraftBlock: string };
};

const defaults = { student: "", from: "", to: "", head: "", actor: "" };
const amountFormat = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function money(amount: number | string) {
  return `PKR ${amountFormat.format(Number(amount))}`;
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data as T;
}

function Status({ value }: { value: string }) {
  const tone = ["Voided", "Rejected", "Failed"].includes(value) ? "red"
    : ["Applied", "Approved", "Posted", "Issued", "Restored"].includes(value) ? "green"
    : ["Draft", "Requested", "Pending Verification"].includes(value) ? "amber" : "slate";
  return <span className={styles.status} data-tone={tone}>{value}</span>;
}

function AdjustmentSummary({ entry }: { entry: Adjustment }) {
  return (
    <>
      <div className={styles.lineTop}><strong>{entry.adjustmentNo} · {entry.type}</strong><span>{money(entry.amount)}</span></div>
      <small>{[entry.invoiceNo, entry.studentName].filter(Boolean).join(" · ")}</small>
      <p>{entry.reason}</p>
      <small>{entry.requestedBy ? `Requested by ${entry.requestedBy}` : ""}{entry.requestedAt ? ` · ${entry.requestedAt}` : ""}</small>
      {(entry.approvedBy || entry.appliedAt) && <small>{[entry.approvedBy && `Approved by ${entry.approvedBy}`, entry.appliedAt && `Applied ${entry.appliedAt}`].filter(Boolean).join(" · ")}</small>}
    </>
  );
}

export default function DeletedFeesView({ page }: { page: PageSpec }) {
  const [filters, setFilters] = useState(defaults);
  const [listing, setListing] = useState<Listing | null>(null);
  const [tab, setTab] = useState<"invoices" | "adjustments">("invoices");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");
  const inspector = useRef<HTMLElement>(null);

  const load = useCallback(async (values = defaults) => {
    setLoading(true);
    setListError("");
    try {
      const query = new URLSearchParams(values);
      const result = await api<Listing>(`/api/deleted-fees?${query}`);
      setListing(result);
      const hasInvoices = Boolean(result.drafts.length || result.voided.length);
      if (hasInvoices !== Boolean(result.adjustments.length)) {
        setTab(hasInvoices ? "invoices" : "adjustments");
      }
    } catch (error) {
      setListError(error instanceof Error ? error.message : "The archive could not load.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const start = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(start);
  }, [load]);

  async function inspect(id: number, scroll = true) {
    setDetailLoading(true);
    setDetailError("");
    setDetail(null);
    setReason("");
    if (scroll && window.matchMedia("(max-width: 760px)").matches) {
      inspector.current?.scrollIntoView({ block: "start" });
    }
    try {
      setDetail(await api<Detail>(`/api/deleted-fees?view=detail&id=${id}`));
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "The invoice could not load.");
    } finally {
      setDetailLoading(false);
    }
  }

  async function act(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || busy || !reason.trim()) return;
    const kind = detail.guards.isDraft ? "restore" : "redraft";
    if (kind === "restore" ? !detail.guards.canRestore : !detail.guards.canRedraft) return;
    setBusy(true);
    setDetailError("");
    setNotice("");
    try {
      const result = await api<{ message: string }>("/api/deleted-fees", {
        method: "POST",
        body: JSON.stringify({ kind, invoiceId: detail.invoice.id, reason: reason.trim() }),
      });
      setNotice(result.message);
      setReason("");
      if (kind === "redraft") {
        await Promise.all([load(filters), inspect(detail.invoice.id, false)]);
      } else {
        setDetail(null);
        await load(filters);
      }
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "The action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  function updateFilter(field: keyof typeof defaults, value: string) {
    setFilters((current) => ({ ...current, [field]: value }));
  }

  const invoices = [...(listing?.drafts ?? []), ...(listing?.voided ?? [])].sort((a, b) =>
    (b.voidedAt || b.createdAt).localeCompare(a.voidedAt || a.createdAt));
  const figures = [
    { label: "Draft invoices", value: listing?.counters.drafts, detail: "Awaiting issue", icon: FileX2, tone: "slate" },
    { label: "Voided invoices", value: listing?.counters.voided, detail: "Removed from receivables", icon: Archive, tone: "amber" },
    { label: "Credit adjustments", value: listing?.counters.adjustments, detail: "Credits and reversals", icon: ReceiptText, tone: "teal" },
    { label: "Payments on listed invoices", value: listing ? money(listing.counters.moneyOnDeadFees) : null, detail: "Posted payments or paid balance", icon: Wallet, tone: "rose" },
  ];
  const invoice = detail?.invoice;
  const canAct = detail && (detail.guards.isDraft ? detail.guards.canRestore : detail.guards.canRedraft);
  const blocker = detail && (detail.guards.isDraft ? detail.guards.restoreBlock : detail.guards.redraftBlock);

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>{page.module} <span /> Fee archive</p>
          <h1>{page.title}</h1>
          <p>Review voided invoices, recover eligible drafts, and trace credit adjustments.</p>
        </div>
        <div className={styles.heroArt} aria-hidden="true"><Archive size={54} strokeWidth={1.15} /></div>
        <button className={`btn ${styles.refresh}`} disabled={loading || busy} onClick={() => void load(filters)} type="button">
          <RotateCcw size={15} />Refresh
        </button>
      </header>

      <section aria-label="Fee archive summary" className={styles.metrics}>
        {figures.map(({ label, value, detail, icon: Icon, tone }) => (
          <article className={styles.metric} data-tone={tone} key={label}>
            <div><span className={styles.icon}><Icon size={17} /></span><h2>{label}</h2></div>
            <strong>{value ?? "—"}</strong><small>{detail}</small>
          </article>
        ))}
      </section>

      <form className={styles.panel} onSubmit={(event) => {
        event.preventDefault();
        if (!loading && !busy) void load(filters);
      }}>
        <div className={`${styles.panelTitle} ${styles.filterTitle}`}>
          <span className={styles.icon}><Search size={17} /></span>
          <div><h2>Search the archive</h2><p>Find drafts, voided invoices, and credits by student, reference, or date.</p></div>
          {Object.values(filters).some(Boolean) && (
            <button className="btn secondary" disabled={loading || busy} onClick={() => {
              setFilters(defaults);
              void load();
            }} type="button">Clear filters</button>
          )}
        </div>
        <div className={styles.filters}>
          <label>Invoice or student<input onChange={(event) => updateFilter("student", event.target.value)} placeholder="Invoice, admission no. or name" value={filters.student} /></label>
          <label>From date<input max={filters.to || undefined} onChange={(event) => updateFilter("from", event.target.value)} type="date" value={filters.from} /></label>
          <label>To date<input min={filters.from || undefined} onChange={(event) => updateFilter("to", event.target.value)} type="date" value={filters.to} /></label>
          <label>Fee head<select onChange={(event) => updateFilter("head", event.target.value)} value={filters.head}><option value="">All heads</option>{listing?.options.heads.map((head) => <option key={head}>{head}</option>)}</select></label>
          <label>Actor<select onChange={(event) => updateFilter("actor", event.target.value)} value={filters.actor}><option value="">Any actor</option>{listing?.options.actors.map((actor) => <option key={actor}>{actor}</option>)}</select></label>
          <button className="btn primary" disabled={loading || busy} type="submit"><Search size={15} />{loading ? "Loading…" : "Apply filters"}</button>
        </div>
      </form>

      {listError && <p className={styles.feedback} data-tone="error" role="alert"><CircleAlert size={16} />{listError}</p>}
      {notice && <p className={styles.feedback} role="status"><CheckCircle2 size={16} />{notice}</p>}

      <div className={styles.workspace}>
        <section className={styles.panel} aria-busy={loading}>
          <div className={styles.panelTitle}><span className={styles.icon}><Archive size={17} /></span><div><h2>Archive records</h2><p>Select a record to inspect its invoice and history.</p></div></div>
          <div className={styles.tabs} role="group" aria-label="Archive record type">
            <button aria-pressed={tab === "invoices"} onClick={() => setTab("invoices")} type="button">Invoices <span>{invoices.length}</span></button>
            <button aria-pressed={tab === "adjustments"} onClick={() => setTab("adjustments")} type="button">Adjustments <span>{listing?.adjustments.length ?? 0}</span></button>
          </div>
          <div className={styles.stack}>
            {tab === "invoices" ? (
              invoices.map((item) => (
                <article className={styles.record} data-selected={item.id === invoice?.id} key={item.id}>
                  <div className={styles.recordHead}>
                    <button aria-label={`Inspect ${item.invoiceNo}`} disabled={busy || detailLoading} onClick={() => void inspect(item.id)} type="button">{item.invoiceNo}<ArrowUpRight size={14} /></button>
                    <Status value={item.reviewJobId ? "In billing" : item.status} />
                  </div>
                  <div className={styles.lineTop}><strong>{item.studentName}</strong><strong>{money(item.total)}</strong></div>
                  <small>{[item.admissionNo, item.className, item.campus].filter(Boolean).join(" · ")}</small>
                  {(item.voidReason || item.notes) && <p>{item.voidReason || item.notes}</p>}
                  <small>{[item.voidedAt || item.createdAt, item.voidedBy || item.createdBy].filter(Boolean).join(" · ")}</small>
                  {Boolean(item.paymentRows || Number(item.paid)) && <small className={styles.paymentFlag}>Payment history on file</small>}
                </article>
              ))
            ) : listing?.adjustments.map((entry) => (
              <article className={styles.record} key={entry.id}>
                <div className={styles.recordHead}>
                  <button disabled={busy || detailLoading} onClick={() => entry.invoiceId && void inspect(entry.invoiceId)} type="button">Inspect {entry.invoiceNo}<ArrowUpRight size={14} /></button><Status value={entry.status} />
                </div>
                <AdjustmentSummary entry={entry} />
              </article>
            ))}
            {(tab === "invoices" ? !invoices.length : !listing?.adjustments.length) && (
              <div className={styles.empty}><FileText size={25} /><p>{loading ? "Loading the archive…" : tab === "invoices" ? "No draft or voided invoices match these filters." : "No credit adjustments or reversals match these filters."}</p></div>
            )}
          </div>
        </section>

        <section className={styles.panel} ref={inspector} aria-busy={detailLoading || busy}>
          <div className={styles.panelTitle}><span className={styles.icon}><History size={17} /></span><div><h2>Invoice inspector</h2><p>Charges, payments, and recovery decisions.</p></div></div>
          {detailError && <p className={styles.feedback} data-tone="error" role="alert"><CircleAlert size={16} />{detailError}</p>}
          {detail && invoice ? (
            <div className={styles.stack}>
              <div className={styles.invoiceHeader}>
                <div className={styles.recordHead}><strong>{invoice.invoiceNo}</strong><Status value={invoice.status} /></div>
                <h3>{invoice.studentName}</h3>
                <small>{[invoice.admissionNo, invoice.className, invoice.campus].filter(Boolean).join(" · ")}</small>
                <dl><div><dt>Invoice total</dt><dd>{money(invoice.total)}</dd></div><div><dt>Paid balance</dt><dd>{money(invoice.paid)}</dd></div></dl>
                <small>{[invoice.voidedAt || invoice.createdAt, invoice.voidedBy || invoice.createdBy].filter(Boolean).join(" · ")}</small>
                {invoice.voidReason && <p><strong>Void reason</strong> {invoice.voidReason}</p>}
                {invoice.notes && <p><strong>Notes</strong> {invoice.notes}</p>}
              </div>
              <details className={styles.details} open>
                <summary>Fee lines <span>{detail.charges.length}</span></summary>
                {detail.charges.length ? detail.charges.map((charge, index) => (
                  <div className={styles.item} key={`${charge.fee_head}-${index}`}>
                    <div className={styles.lineTop}><strong>{charge.fee_head}</strong><span>{money(charge.net)}</span></div>
                    <small>{[charge.chargeType, charge.serviceMonth, Number(charge.discount) ? `Discount ${money(charge.discount)}` : ""].filter(Boolean).join(" · ")}</small>
                  </div>
                )) : <p>No fee lines recorded.</p>}
              </details>
              <details className={styles.details} open={detail.payments.length > 0}>
                <summary>Payments <span>{detail.payments.length}</span></summary>
                {detail.payments.length ? detail.payments.map((entry, index) => (
                  <div className={styles.item} key={`${entry.reference}-${index}`}>
                    <div className={styles.lineTop}><strong>{entry.reference || entry.method}</strong><span>{money(entry.amount)}</span></div>
                    <small>{[entry.method, entry.receivedAt].filter(Boolean).join(" · ")}</small><Status value={entry.status} />
                  </div>
                )) : <p>No payments recorded.</p>}
              </details>
              {detail.adjustments.length > 0 && (
                <details className={styles.details}>
                  <summary>Credit adjustments <span>{detail.adjustments.length}</span></summary>
                  {detail.adjustments.map((entry) => <div className={styles.item} key={entry.adjustmentNo}><AdjustmentSummary entry={entry} /><Status value={entry.status} /></div>)}
                </details>
              )}
              {detail.history.length > 0 && (
                <details className={styles.details} open>
                  <summary>Action history <span>{detail.history.length}</span></summary>
                  {detail.history.map((entry, index) => (
                    <div className={styles.item} key={`${entry.action}-${index}`}>
                      <Status value={entry.action} /><p>{entry.reason}</p><small>{entry.actor} · {entry.createdAt}</small>
                      {entry.resultInvoiceNo && <small>{[entry.resultInvoiceNo, entry.resultStatus].filter(Boolean).join(" · ")}</small>}
                      {entry.resultJobId && entry.resultStatus === "Draft" && (
                        <Link className={styles.reviewLink} href={`/accounting/generate-monthly-fee?reviewJob=${entry.resultJobId}`}>
                          Open billing review <ArrowUpRight size={13} />
                        </Link>
                      )}
                    </div>
                  ))}
                </details>
              )}
              {canAct ? (
                <form className={styles.decision} onSubmit={act}>
                  <div><h3>{detail.guards.isDraft ? "Restore draft" : "Create a replacement"}</h3><p>{detail.guards.isDraft ? "The draft returns to Issued." : "A new draft goes to billing review before it can be issued."}</p></div>
                  <label>Reason for decision<textarea disabled={busy} maxLength={255} onChange={(event) => setReason(event.target.value)} required rows={2} value={reason} /></label>
                  <button className="btn primary" disabled={busy || !reason.trim()} type="submit">
                    {detail.guards.isDraft ? <RotateCcw size={15} /> : <FilePlus2 size={15} />}
                    {busy ? "Saving…" : detail.guards.isDraft ? "Restore to Issued" : "Raise replacement draft"}
                  </button>
                </form>
              ) : blocker ? (
                <div>
                  <p className={styles.blocker}><ShieldCheck size={17} />{blocker}</p>
                  {invoice.reviewJobId && (
                    <Link className={styles.reviewLink} href={`/accounting/generate-monthly-fee?reviewJob=${invoice.reviewJobId}`}>
                      Open billing review <ArrowUpRight size={13} />
                    </Link>
                  )}
                </div>
              ) : null}
            </div>
          ) : <div className={styles.empty}><ReceiptText size={28} /><p>{detailLoading ? "Loading invoice details…" : "Select an archive record to open its details."}</p></div>}
        </section>
      </div>
    </section>
  );
}
