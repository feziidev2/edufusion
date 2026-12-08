"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { Archive, CalendarDays, FilePlus2, FileText, Printer, RefreshCw, Search, Users, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import { StatementDocument, type Statement } from "./print-balance-sheet-view";
import documentStyles from "./print-balance-sheet-view.module.css";
import layout from "./detailed-income-report-view.module.css";
import styles from "./find-balance-sheet-view.module.css";

type Filters = { statementNo: string; admissionNo: string; familyCode: string; generatedDate: string; campus: string };
type Saved = {
  id: number; statementNo: string; entityType: string; entityRef: string; entityName: string; campus: string;
  fromDate: string; toDate: string; opening: number; charges: number; adjustments: number; payments: number;
  advancesApplied: number; closing: number; printedBy: string; printedAt: string; reprintCount: number;
  lastReprintedAt: string; lastReprintedBy: string;
  snapshot?: Pick<Statement, "rows" | "advancesHeld" | "warnings"> & { guardian: string };
};
type DirectoryType = "Student" | "Family";
type Directory = {
  rows: { ref: string; name: string; campus: string | null }[];
  type: DirectoryType; page: number; pageSize: number; count: number; students: number; families: number;
};
type Listing = { rows: Saved[]; userRole: string; campuses: string[]; filters: Filters; hasMore: boolean; directory: Directory };
type Preview = { row: Saved; detail?: Saved; error?: string; reprint: boolean };
const blank = (campus: string): Filters => ({ statementNo: "", admissionNo: "", familyCode: "", generatedDate: "", campus });
const endpoint = "/api/reports/find-balance-sheet";
const amount = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data as T;
}

function SavedDocument({ row, copyNumber }: { row: Saved; copyNumber?: number }) {
  const statement: Statement = {
    statementNo: row.statementNo, from: row.fromDate, to: row.toDate, opening: row.opening, closing: row.closing,
    entity: { type: row.entityType, ref: row.entityRef, name: row.entityName, campus: row.campus, guardian: row.snapshot?.guardian || "" },
    totals: { charges: row.charges, adjustments: row.adjustments, payments: row.payments, advancesApplied: row.advancesApplied },
    rows: row.snapshot?.rows ?? [], advancesHeld: row.snapshot?.advancesHeld ?? [], warnings: row.snapshot?.warnings ?? [],
  };
  return <StatementDocument statement={statement} archive={{ printedAt: row.printedAt, printedBy: row.printedBy, summaryOnly: !row.snapshot, copyNumber }} />;
}

export default function FindBalanceSheetView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [filters, setFilters] = useState(() => blank(campus));
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [printCopy, setPrintCopy] = useState<Saved | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printMessage, setPrintMessage] = useState("");
  const applied = useRef(filters);
  const searchRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const search = useCallback(async (next: Filters, directoryType: DirectoryType = next.admissionNo ? "Student" : "Family", directoryPage = 1) => {
    searchRequest.current?.abort();
    const controller = new AbortController();
    searchRequest.current = controller;
    setBusy(true);
    setError("");
    try {
      const params = new URLSearchParams({ ...next, directoryType, directoryPage: String(directoryPage) });
      const data = await api<Listing>(`${endpoint}?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      applied.current = data.filters;
      setListing(data);
    } catch (err) {
      if (!controller.signal.aborted) {
        setListing(null);
        setError(err instanceof Error ? err.message : "The search could not be run.");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const next = { ...applied.current, campus };
    setFilters(next);
    setPreview(null);
    setPrintCopy(null);
    void search(next);
    return () => {
      searchRequest.current?.abort();
      detailRequest.current?.abort();
    };
  }, [campus, search]);

  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function closePreview() {
    detailRequest.current?.abort();
    setPreview(null);
    setPrintCopy(null);
    setPrintMessage("");
  }

  function edit(key: keyof Filters, value: string) {
    setFilters((current) => ({
      ...current, [key]: value,
      ...(key === "admissionNo" && value ? { familyCode: "" } : {}),
      ...(key === "familyCode" && value ? { admissionNo: "" } : {}),
    }));
  }

  async function inspect(row: Saved, reprint: boolean) {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setPrintMessage("");
    setPrintCopy(null);
    setPreview({ row, reprint });
    try {
      const query = new URLSearchParams({ detail: String(row.id), campus: applied.current.campus });
      const data = await api<{ statement: Saved }>(`${endpoint}?${query}`, { signal: controller.signal });
      if (!controller.signal.aborted) setPreview({ row, detail: data.statement, reprint });
    } catch (err) {
      if (!controller.signal.aborted) setPreview({ row, reprint, error: err instanceof Error ? err.message : "The statement could not be opened." });
    }
  }

  async function print(row: Saved) {
    if (printing) return;
    setPrinting(true);
    setPrintMessage("");
    try {
      const { statement } = await api<{ statement: Saved }>(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "reprint", statementNo: row.statementNo }),
      });
      flushSync(() => {
        setPrintCopy(statement);
        setPreview((current) => current && { ...current, detail: statement });
        setListing((current) => current && { ...current, rows: current.rows.map((entry) => entry.id === statement.id ? statement : entry) });
      });
      setPrintMessage(`Copy #${statement.reprintCount} prepared. Use your browser’s print options to print or save it.`);
      window.print();
    } catch (err) {
      setPrintMessage(err instanceof Error ? err.message : "The reprint could not be prepared.");
    } finally {
      setPrinting(false);
    }
  }

  const isAdmin = listing?.userRole === "admin";
  const rows = listing?.rows;
  const directory = listing?.directory;
  const options = Array.from(new Set([...(listing?.campuses ?? []), ...(filters.campus ? [filters.campus] : [])]));
  const pending = listing && (Object.keys(filters) as (keyof Filters)[]).some((key) => filters[key].trim() !== listing.filters[key]);
  const metrics = [
    { label: "Students", value: directory?.students, caption: "Student Information records", icon: FileText, tone: layout.violet },
    { label: "Families", value: directory?.families, caption: "Unique family IDs", icon: Users, tone: layout.teal },
    { label: "Saved statements", value: rows?.length, caption: "Previously issued copies shown", icon: Archive, tone: layout.blue },
    { label: "Reprints", value: rows?.reduce((total, row) => total + row.reprintCount, 0), caption: "Copies prepared for these statements", icon: Printer, tone: layout.amber },
  ];

  return (
    <section className={`${layout.page} ${styles.page}`}>
      <header className={`${layout.hero} ${styles.hero} no-print`}>
        <div>
          <p className={layout.eyebrow}><Archive size={15} aria-hidden="true" /> {page.module}</p>
          <h1>{page.title}</h1>
          <p className={layout.intro}>Find students and families, start a new statement, or review a saved copy.</p>
          <div className={layout.actions}>
            <Link className={layout.jump} href="/accounting/print-balance-sheet"><FilePlus2 size={15} aria-hidden="true" /> Create new statement</Link>
            <button className={layout.export} type="button" disabled={busy} onClick={() => void search(applied.current, directory?.type, directory?.page)}><RefreshCw size={15} aria-hidden="true" /> Refresh</button>
          </div>
        </div>
        <div className={`${layout.heroSummary} ${styles.scope}`} aria-live="polite">
          <span className={layout.heroIcon}><CalendarDays size={19} aria-hidden="true" /></span>
          <div><p>Search scope</p><strong>{listing ? listing.filters.campus || (isAdmin ? "All campuses" : "Assigned campuses") : busy ? "Loading archive…" : "Archive unavailable"}</strong>{listing && <small>{listing.filters.generatedDate || "Any generated date"}</small>}</div>
        </div>
      </header>

      <form className={`${layout.filters} no-print`} aria-labelledby="saved-statement-filters" onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const values = new FormData(event.currentTarget);
        const next = { ...filters, generatedDate: String(values.get("generatedDate") || "") };
        setFilters(next);
        void search(next, next.admissionNo ? "Student" : next.familyCode ? "Family" : directory?.type);
      }}>
        <div className={layout.filterHeader}><h2 id="saved-statement-filters"><Search size={17} aria-hidden="true" /> Search accounts and statements</h2></div>
        <div className={`${layout.filterGrid} ${styles.filterGrid}`}>
          <label>Statement no.<input value={filters.statementNo} maxLength={32} onChange={(e) => edit("statementNo", e.currentTarget.value)} /></label>
          <label>Admission ID<input value={filters.admissionNo} maxLength={32} onChange={(e) => edit("admissionNo", e.currentTarget.value)} /></label>
          <label>Family ID<input value={filters.familyCode} maxLength={32} onChange={(e) => edit("familyCode", e.currentTarget.value)} /></label>
          <label>Generated date<input name="generatedDate" type="date" value={filters.generatedDate} onInput={(e) => edit("generatedDate", e.currentTarget.value)} /></label>
          <label>Campus<select value={filters.campus} onChange={(e) => edit("campus", e.currentTarget.value)}><option value="">{isAdmin ? "All campuses" : "All available campuses"}</option>{options.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>
        </div>
        <div className={layout.filterFoot}>
          <p>{pending ? "Search to apply your changes." : "Statement number and generated date filter saved copies."}</p>
          <div className={styles.actions}>
            <button className="btn secondary" type="button" disabled={busy || !Object.values(filters).some(Boolean)} onClick={() => {
              const next = blank(campus);
              setFilters(next);
              void search(next);
            }}>Clear filters</button>
            <button className={layout.generate} type="submit" disabled={busy}>{busy ? "Searching…" : "Search"}</button>
          </div>
        </div>
      </form>

      {error && <div className="form-message error" role="alert">{error}</div>}
      <section className={`${layout.metrics} no-print`} aria-label="Statement summary" aria-busy={busy}>
        {metrics.map(({ label, value, caption, icon: Icon, tone }) => (
          <article key={label} className={`${layout.metric} ${tone}`}>
            <div><span><Icon size={18} aria-hidden="true" /></span><h2>{label}</h2></div>
            <p><strong>{value ?? "—"}</strong></p><span>{caption}</span>
          </article>
        ))}
      </section>
      <section className={`${layout.transactions} no-print`} aria-labelledby="statement-directory-title" aria-busy={busy}>
        <header className={layout.tableHeading}>
          <div><h2 id="statement-directory-title">Students and families</h2><p>Find accounts from Student Information and start a statement.</p></div>
          {directory && <div className={styles.actions} role="group" aria-label="Account directory">
            {(["Family", "Student"] as const).map((type) => (
              <button key={type} type="button" className={layout.receiptButton} disabled={busy}
                aria-pressed={directory.type === type} onClick={() => void search(applied.current, type)}>
                {type === "Family" ? "Families" : "Students"}
              </button>
            ))}
          </div>}
        </header>
        {directory?.rows.length ? (
          <>
            <div className={`${layout.tableWrap} ${styles.directoryWrap}`} tabIndex={0} role="region" aria-label="Account directory results">
              <table className={`${layout.table} ${styles.directoryTable}`}>
                <thead><tr><th>{directory.type === "Family" ? "Family contact" : "Student"}</th><th>{directory.type === "Family" ? "Family ID" : "Admission ID"}</th><th>Campus</th><th className={layout.receiptColumn}>Actions</th></tr></thead>
                <tbody>
                  {directory.rows.map((account) => <tr key={account.ref}>
                    <td><b>{account.name || account.ref}</b></td><td>{account.ref}</td><td>{account.campus || "—"}</td>
                    <td className={layout.receiptColumn}><Link className={layout.receiptButton}
                      href={{ pathname: "/accounting/print-balance-sheet", query: { kind: directory.type, entity: account.ref, campus: listing?.filters.campus ?? "" } }}>
                      Build statement
                    </Link></td>
                  </tr>)}
                </tbody>
              </table>
            </div>
            <div className={styles.directoryFooter}>
              <span>{(directory.page - 1) * directory.pageSize + 1}–{(directory.page - 1) * directory.pageSize + directory.rows.length} of {directory.count}</span>
              {directory.count > directory.pageSize && <div className={styles.actions}>
                <button className={layout.receiptButton} type="button" disabled={busy || directory.page === 1} onClick={() => void search(applied.current, directory.type, directory.page - 1)}>Previous</button>
                <button className={layout.receiptButton} type="button" disabled={busy || directory.page * directory.pageSize >= directory.count} onClick={() => void search(applied.current, directory.type, directory.page + 1)}>Next</button>
              </div>}
            </div>
          </>
        ) : <p className={layout.empty}>{busy ? "Loading accounts…" : directory ? "No accounts match these filters." : "Accounts are unavailable."}</p>}
      </section>
      <section className={`${layout.transactions} no-print`} aria-labelledby="saved-statements-title" aria-busy={busy}>
        <header className={layout.tableHeading}>
          <div><h2 id="saved-statements-title">Saved statements</h2><p>{listing?.hasMore ? "Showing the latest 100 matches. Narrow the search for older results." : "Amounts in PKR"}</p></div>
        </header>
        {rows?.length ? (
          <div className={layout.tableWrap} tabIndex={0} role="region" aria-label="Saved statements table">
            <table className={layout.table}>
              <thead><tr><th>Statement</th><th>Student / family</th><th>Period</th><th>Closing balance</th><th>Generated</th><th>Reprints</th><th className={layout.receiptColumn}>Actions</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td><b>{row.statementNo}</b><small>{row.campus}</small></td>
                    <td><b>{row.entityName || row.entityRef}</b><small>{row.entityType} · {row.entityRef}</small></td>
                    <td>{row.fromDate ? `${row.fromDate} to ${row.toDate}` : `Through ${row.toDate}`}</td>
                    <td><b>{amount.format(row.closing)}</b></td>
                    <td>{row.printedAt || "—"}<small>{row.printedBy}</small></td>
                    <td>{row.reprintCount}{row.lastReprintedAt && <small>{row.lastReprintedAt} · {row.lastReprintedBy}</small>}</td>
                    <td className={layout.receiptColumn}>
                      <div className={styles.actions}>
                        <button className={layout.receiptButton} type="button" onClick={() => void inspect(row, false)}>View</button>
                        {isAdmin && <button className={layout.receiptButton} type="button" onClick={() => void inspect(row, true)}><Printer size={14} aria-hidden="true" /> Reprint</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={layout.empty}>{busy ? "Searching saved statements…" : listing ? "No saved statements match these filters." : "Statements are unavailable."}</p>}
      </section>

      {preview && (
        <dialog className={`${layout.dialog} ${styles.dialog} no-print`} aria-labelledby="saved-statement-title" ref={showDialog} onClose={closePreview} onCancel={(event) => printing && event.preventDefault()}>
          <div className={layout.dialogHead}>
            <div><h2 id="saved-statement-title">{preview.reprint ? "Reprint saved statement" : "Saved statement"}</h2><p>{preview.row.statementNo}</p></div>
            <button className={layout.close} type="button" disabled={printing} aria-label="Close statement" onClick={(event) => event.currentTarget.closest("dialog")?.close()}><X size={19} aria-hidden="true" /></button>
          </div>
          {preview.error ? <p className={layout.empty} role="alert">{preview.error}</p> : preview.detail ? (
            <>
              <div className={`${documentStyles.preview} ${styles.document}`}><SavedDocument row={preview.detail} /></div>
              <div className={styles.dialogFoot}>
                <p>{preview.detail.reprintCount} {preview.detail.reprintCount === 1 ? "reprint" : "reprints"}{preview.detail.lastReprintedAt && ` · Last by ${preview.detail.lastReprintedBy} · ${preview.detail.lastReprintedAt}`}</p>
                {isAdmin && <button className={layout.generate} type="button" disabled={printing} onClick={() => void print(preview.detail!)}><Printer size={15} aria-hidden="true" />{printing ? "Preparing…" : "Print copy"}</button>}
                {printMessage && <p className={styles.printMessage} role="status">{printMessage}</p>}
              </div>
            </>
          ) : <p className={layout.empty} role="status">Opening statement…</p>}
        </dialog>
      )}
      {printCopy && <div className={`${styles.printCopy} ${styles.document}`}><SavedDocument row={printCopy} copyNumber={printCopy.reprintCount} /></div>}
    </section>
  );
}
