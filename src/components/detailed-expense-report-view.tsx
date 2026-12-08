"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, CalendarDays, CircleCheck, Clock3, Download, FileText, Landmark, Paperclip, ReceiptText, SlidersHorizontal, Wallet, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { schoolReportDates } from "@/lib/report-format";
import type { PageSpec } from "@/lib/data";
import layout from "./detailed-income-report-view.module.css";
import styles from "./detailed-expense-report-view.module.css";

type Filters = { fromDate: string; toDate: string; category: string; payee: string; account: string; status: string; campus: string };
type Expense = {
  id: number; expenseNo: string; expenseDate: string; campus: string; categoryName: string; categoryCode: string;
  vendor: string; description: string; amount: number; accountName: string; accountType: string; method: string;
  reference: string; attachmentName: string; attachmentUrl: string; status: string; approvedBy: string; approvedAt: string;
  rejectionReason: string; postedBy: string; postedAt: string; reversedBy: string; reversedAt: string; reversalNote: string;
  overBudgetFlag: boolean; adjustmentOf: number | null; createdBy: string; createdAt: string; paid: boolean; unpaid: boolean;
};
type Detail = { expense: Expense; ledger: { entryType: string; amount: number; note: string; createdBy: string; createdAt: string }[] };
type Report = {
  filters: Filters;
  options: { categories: string[]; accounts: string[]; vendors: string[]; campuses: string[]; statuses: string[] };
  rows: Expense[];
  totals: { count: number; amount: number; paid: number; unpaid: number; rejected: number; reversed: number };
  userRole: string;
};
type OpenDetail = { row: Expense; detail?: Detail; error?: string };

const money = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fmtDate = (value: string) => date.format(new Date(value));
const cash = (value: number) => `PKR ${money.format(value)}`;

async function request<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/reports/detailed-expense?${params}`, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function statusChip(status: string) {
  const tone = { Posted: "green", Approved: "blue", Submitted: "orange", Rejected: "red", Reversed: "purple" }[status] ?? "gray";
  return `dpv-chip dpv-chip-${tone}`;
}

function ExpenseDetails({ detail }: { detail: Detail }) {
  const { expense, ledger } = detail;
  const events = [
    { title: "Created", who: expense.createdBy, when: expense.createdAt, note: "" },
    { title: "Approved", who: expense.approvedBy, when: expense.approvedAt, note: "" },
    { title: "Rejected", who: "", when: "", note: expense.rejectionReason },
    { title: "Posted", who: expense.postedBy, when: expense.postedAt, note: "" },
    { title: "Reversed", who: expense.reversedBy, when: expense.reversedAt, note: expense.reversalNote },
  ].filter(({ who, when, note }) => who || when || note);
  return (
    <div className={layout.receiptBody}>
      <dl className={layout.receiptGrid}>
        <div><dt>Expense date</dt><dd>{fmtDate(expense.expenseDate)} · {expense.campus}</dd></div>
        <div><dt>Amount</dt><dd>{cash(expense.amount)}</dd></div>
        <div><dt>Category</dt><dd>{expense.categoryName} ({expense.categoryCode})</dd></div>
        <div><dt>Account and method</dt><dd>{expense.accountName} · {expense.accountType} · {expense.method}</dd></div>
        <div><dt>Bill reference</dt><dd>{expense.reference || "—"}</dd></div>
        <div><dt>Status</dt><dd><span className={statusChip(expense.status)}>{expense.status}</span>{expense.overBudgetFlag && <small className={styles.overBudget}>Over budget</small>}</dd></div>
      </dl>
      {expense.description && <p>{expense.description}</p>}
      {expense.adjustmentOf !== null && <p>Adjustment of expense #{expense.adjustmentOf}</p>}
      <h3>Attachment</h3>
      {expense.attachmentUrl ? (
        <a className={styles.attachment} href={expense.attachmentUrl} target="_blank" rel="noopener noreferrer">
          <Paperclip size={15} aria-hidden="true" />{expense.attachmentName || "Open attachment"}
        </a>
      ) : expense.attachmentName ? (
        <p>{expense.attachmentName}<small className={styles.secondary}>File name recorded. No file link is available.</small></p>
      ) : <p>No attachment recorded.</p>}
      <h3>Approval and payment history</h3>
      {events.length ? <ol className={styles.history}>
        {events.map(({ title, who, when, note }) => (
          <li key={title}><strong>{title}</strong>{(who || when) && <small>{[who, when].filter(Boolean).join(" · ")}</small>}{note && <span>{note}</span>}</li>
        ))}
      </ol> : <p>No history recorded.</p>}
      <h3>Ledger entries</h3>
      {ledger.length ? (
        <dl className={layout.allocations}>
          {ledger.map((entry, index) => (
            <div key={index}>
              <dt><b>{entry.entryType}</b><small>{entry.createdBy} · {entry.createdAt}</small>{entry.note && <small>{entry.note}</small>}</dt>
              <dd>{cash(entry.amount)}</dd>
            </div>
          ))}
        </dl>
      ) : <p>No ledger entries recorded.</p>}
    </div>
  );
}

export default function DetailedExpenseReportView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [filters, setFilters] = useState<Filters>(() => ({
    ...schoolReportDates()!, campus, category: "", payee: "", account: "", status: "",
  }));
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<OpenDetail | null>(null);
  const applied = useRef(filters);
  const reportRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (next: Filters) => {
    reportRequest.current?.abort();
    const controller = new AbortController();
    reportRequest.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await request<Report>(new URLSearchParams(next), controller.signal);
      if (controller.signal.aborted) return;
      applied.current = result.filters;
      setReport(result);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const next = { ...applied.current, campus };
    setFilters(next);
    void load(next);
    return () => {
      reportRequest.current?.abort();
      detailRequest.current?.abort();
    };
  }, [campus, load]);

  const setField = (key: keyof Filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const close = () => {
    detailRequest.current?.abort();
    setOpen(null);
  };
  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const inspect = async (row: Expense) => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setOpen({ row });
    try {
      const detail = await request<Detail>(new URLSearchParams({ detail: String(row.id), campus: report?.filters.campus ?? "" }), controller.signal);
      if (!controller.signal.aborted) setOpen({ row, detail });
    } catch (err) {
      if (!controller.signal.aborted) setOpen({ row, error: err instanceof Error ? err.message : "The expense could not be opened." });
    }
  };
  const pending = report && (Object.keys(filters) as (keyof Filters)[]).some((key) => filters[key] !== report.filters[key]);
  const isAdmin = report?.userRole === "admin";
  const exportUrl = isAdmin && !busy && !pending && !error ? `/api/reports/detailed-expense?${new URLSearchParams({ ...report.filters, export: "1" })}` : "";
  const totals = report?.totals;
  const paidShare = totals && totals.amount > 0 ? Math.min(100, Math.max(0, totals.paid / totals.amount * 100)) : 0;
  const metrics = [
    { label: "Total expenses", value: totals && cash(totals.amount), caption: "Paid plus approved bills awaiting payment", icon: Wallet, tone: layout.blue },
    { label: "Paid", value: totals && cash(totals.paid), caption: "Posted with a ledger entry", icon: CircleCheck, tone: layout.teal },
    { label: "Unpaid", value: totals && cash(totals.unpaid), caption: "Approved, awaiting payment", icon: Clock3, tone: layout.amber },
    { label: "Expense entries", value: totals?.count, caption: totals ? `${totals.reversed} reversed · ${totals.rejected} rejected` : "All matching statuses", icon: FileText, tone: layout.violet },
  ];
  const selects = [
    { key: "campus", label: "Campus", all: "All campuses", choices: report?.options.campuses },
    { key: "category", label: "Category", all: "All categories", choices: report?.options.categories },
    { key: "payee", label: "Payee", all: "All payees", choices: report?.options.vendors },
    { key: "account", label: "Account", all: "All accounts", choices: report?.options.accounts },
    { key: "status", label: "Status", all: "All statuses", choices: report?.options.statuses },
  ] as const;

  return (
    <section className={`${layout.page} ${styles.page}`}>
      <header className={`${layout.hero} ${styles.hero}`}>
        <div>
          <p className={layout.eyebrow}><Landmark size={15} aria-hidden="true" /> {page.module}</p>
          <h1>{page.title}</h1>
          <p className={layout.intro}>Review vendor bills, see what is still payable, and trace each expense to its ledger entries.</p>
          <div className={layout.actions}>
            <a className={layout.jump} href="#expense-register"><ArrowDown size={15} aria-hidden="true" /> View expenses</a>
            {isAdmin && (exportUrl
              ? <a className={layout.export} href={exportUrl} download><Download size={15} aria-hidden="true" /> Export CSV</a>
              : <button className={layout.export} type="button" disabled><Download size={15} aria-hidden="true" /> Export CSV</button>)}
            {report && !isAdmin && <span className={layout.notice}>CSV export is admin-only</span>}
          </div>
        </div>
        <section className={styles.summary} aria-label="Expense payment summary">
          <div className={styles.summaryHead}><CalendarDays size={17} aria-hidden="true" /><span>{report ? `${fmtDate(report.filters.fromDate)} – ${fmtDate(report.filters.toDate)}` : busy ? "Loading report…" : "Report unavailable"}</span></div>
          {report && <small>{report.filters.campus || "All campuses"}</small>}
          <div className={styles.paymentTrack} aria-hidden="true">
            {totals && totals.amount > 0 && <span style={{ width: `${paidShare}%` }} />}
          </div>
          <dl className={styles.summaryAmounts}>
            <div><dt>Paid</dt><dd>{totals ? cash(totals.paid) : "—"}</dd></div>
            <div><dt>Unpaid</dt><dd>{totals ? cash(totals.unpaid) : "—"}</dd></div>
          </dl>
        </section>
      </header>

      <form className={layout.filters} aria-labelledby="expense-filter-heading" onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const values = new FormData(event.currentTarget);
        const next = { ...filters, fromDate: String(values.get("fromDate") || ""), toDate: String(values.get("toDate") || "") };
        setFilters(next);
        void load(next);
      }}>
        <div className={layout.filterHeader}><h2 id="expense-filter-heading"><SlidersHorizontal size={17} aria-hidden="true" /> Report filters</h2></div>
        <div className={`${layout.filterGrid} ${styles.filterGrid}`}>
          <label>From date<input name="fromDate" type="date" required max={filters.toDate} value={filters.fromDate} onInput={(e) => setField("fromDate", e.currentTarget.value)} /></label>
          <label>To date<input name="toDate" type="date" required min={filters.fromDate} value={filters.toDate} onInput={(e) => setField("toDate", e.currentTarget.value)} /></label>
          {selects.map(({ key, label, all, choices }) => {
            const options = Array.from(new Set([...(choices ?? []), ...(filters[key] ? [filters[key]] : [])]));
            return <label key={key}>{label}<select value={filters[key]} onChange={(e) => setField(key, e.currentTarget.value)}>
              <option value="">{all}</option>{options.map((name) => <option key={name} value={name}>{name}</option>)}
            </select></label>;
          })}
        </div>
        <div className={layout.filterFoot}>
          <p>{pending ? "Generate the report to apply your changes." : "Dates use the expense date entered on the bill."}</p>
          <button className={layout.generate} type="submit" disabled={busy}>{busy ? "Generating…" : "Generate report"}</button>
        </div>
      </form>

      {error && <div className="form-message error" role="alert">{error}</div>}
      <section className={layout.metrics} aria-label="Expense summary" aria-busy={busy}>
        {metrics.map(({ label, value, caption, icon: Icon, tone }) => (
          <article key={label} className={`${layout.metric} ${tone}`}>
            <div><span><Icon size={18} aria-hidden="true" /></span><h2>{label}</h2></div>
            <p><strong>{value ?? "—"}</strong></p>
            <span>{caption}</span>
          </article>
        ))}
      </section>

      <section className={layout.transactions} id="expense-register" aria-labelledby="expense-register-title" aria-busy={busy}>
        <header className={layout.tableHeading}>
          <div><h2 id="expense-register-title">Expense register</h2><p>{totals ? `${totals.count} ${totals.count === 1 ? "entry" : "entries"} · ${cash(totals.amount)} included` : "Amounts in PKR"}</p></div>
          <details className={layout.basisNotes}>
            <summary>How totals are calculated</summary>
            <p>Total expenses combine posted payments with approved bills awaiting payment. The register also shows draft, submitted, rejected and reversed entries for reference.</p>
          </details>
        </header>
        {report?.rows.length ? (
          <div className={layout.tableWrap} tabIndex={0} role="region" aria-label="Expense transaction table">
            <table className={`${layout.table} ${styles.table}`}>
              <thead><tr><th>Expense / date</th><th>Category</th><th>Payee</th><th>Account / method</th><th>Amount (PKR)</th><th>Status / payment</th><th className={layout.receiptColumn}>Details</th></tr></thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.id}>
                    <td><b>{row.expenseNo}</b><small>{fmtDate(row.expenseDate)} · {row.campus}</small></td>
                    <td>{row.categoryName}<small>{row.categoryCode}</small></td>
                    <td><b>{row.vendor}</b>{row.reference && <small>{row.reference}</small>}</td>
                    <td>{row.accountName}<small>{row.method}</small></td>
                    <td><b>{money.format(row.amount)}</b></td>
                    <td><span className={statusChip(row.status)}>{row.status}</span>
                      {row.paid ? <small>Paid</small> : row.unpaid ? <small>Unpaid</small> : row.status === "Posted" ? <small className={styles.overBudget}>Check ledger</small> : null}
                    </td>
                    <td className={layout.receiptColumn}>
                      <button className={layout.receiptButton} type="button" onClick={() => void inspect(row)}><ReceiptText size={14} aria-hidden="true" /> Details</button>
                      {(row.attachmentName || row.attachmentUrl) && <small className={styles.paperclip}><Paperclip size={11} aria-hidden="true" /> Attachment</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={layout.empty}>{busy ? "Loading expenses…" : report ? "No expenses match these filters." : "Expense entries are unavailable."}</p>}
      </section>

      {open && (
        <dialog className={layout.dialog} aria-labelledby="expense-detail-title" ref={showDialog} onClose={close}>
          <div className={layout.dialogHead}>
            <div><h2 id="expense-detail-title">Expense details</h2><p>{open.row.expenseNo} · {open.row.vendor}</p></div>
            <button className={layout.close} type="button" aria-label="Close expense details" onClick={(event) => event.currentTarget.closest("dialog")?.close()}><X size={19} aria-hidden="true" /></button>
          </div>
          {open.error ? <p className={layout.empty} role="alert">{open.error}</p> : open.detail ? <ExpenseDetails detail={open.detail} /> : <p className={layout.empty} role="status">Loading expense…</p>}
        </dialog>
      )}
    </section>
  );
}
