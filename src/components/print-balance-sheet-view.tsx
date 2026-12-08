"use client";

import { Suspense, useId, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { flushSync } from "react-dom";
import {
  ArrowDownLeft,
  ArrowRight,
  BadgeCheck,
  BookOpen,
  CircleAlert,
  FileText,
  Layers,
  Lock,
  Printer,
  ReceiptText,
  Search,
  UserRound,
  UsersRound,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./print-balance-sheet-view.module.css";

type Movement = { date: string; doc: string; description: string; kind: string; charge: number; credit: number };

export type Statement = {
  entity: {
    type: string;
    ref: string;
    name: string;
    campus: string;
    guardian: string;
  };
  from: string;
  to: string;
  opening: number;
  closing: number;
  totals: { charges: number; payments: number; advancesApplied: number; adjustments: number };
  rows: Movement[];
  advancesHeld: { advanceNo: string; held: number }[];
  warnings: string[];
  statementNo: string;
  message?: string;
};

type StudentOption = {
  admissionNo: string;
  fullName: string;
  className: string;
  campus: string;
  familyCode: string;
  guardian: string;
};

type EntityType = "Family" | "Student";

const amountFormat = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "UTC" });

function money(amount: number) {
  return amountFormat.format(amount);
}

function dateLabel(date: string) {
  return dateFormat.format(new Date(`${date}T00:00:00Z`));
}

function todayIso() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Karachi" }).format(new Date());
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data as T;
}

function SheetArtwork() {
  return (
    <div className={styles.artwork} aria-hidden="true">
      <div className={styles.artBack} />
      <div className={styles.artPaper}>
        <ReceiptText size={22} strokeWidth={1.6} />
        <i /><i /><i />
        <div><i /><i /></div>
      </div>
    </div>
  );
}

export function StatementDocument({ statement, printDisabled, onPrint, archive }: {
  statement: Statement;
  printDisabled?: boolean;
  onPrint?: () => void;
  archive?: { printedAt: string; printedBy: string; summaryOnly: boolean; copyNumber?: number };
}) {
  const titleId = useId();
  const activityId = useId();
  const period = statement.from
    ? `${dateLabel(statement.from)} – ${dateLabel(statement.to)}`
    : `Through ${dateLabel(statement.to)}`;
  const figures = [
    ["Opening balance", money(statement.opening)],
    ["Charges", money(statement.totals.charges)],
    ["Adjustments", `${statement.totals.adjustments > 0 ? "+" : ""}${money(statement.totals.adjustments)}`],
    ["Payments received", money(statement.totals.payments)],
    ["Advances applied", money(statement.totals.advancesApplied)],
  ];

  return (
    <article className={styles.sheet} aria-labelledby={titleId}>
      <header className={styles.sheetHeader}>
        <div className={styles.sheetTitle}>
          <span className={styles.documentIcon}><ReceiptText size={21} /></span>
          <div>
            <p>{statement.entity.type} fee ledger</p>
            <h2 id={titleId}>Balance statement</h2>
          </div>
        </div>
        <div className={styles.documentActions}>
          <div className={styles.statementRef}>
            <span>{statement.message || archive ? "Statement no." : "Provisional statement no."}</span>
            <strong>{statement.statementNo}</strong>
          </div>
          {onPrint && <button
            aria-label="Print this statement"
            className={`btn secondary ${styles.documentPrint}`}
            disabled={printDisabled}
            onClick={onPrint}
            type="button"
          ><Printer size={16} /></button>}
        </div>
      </header>

      <div className={styles.sheetBody}>
        <div className={styles.identity}>
          <div>
            <p>{statement.entity.type} · {statement.entity.ref}</p>
            <h3>{statement.entity.name}</h3>
            {statement.entity.guardian && <p>Guardian: {statement.entity.guardian}</p>}
          </div>
          <dl>
            <div><dt>Period</dt><dd>{period}</dd></div>
            <div><dt>Campus</dt><dd>{statement.entity.campus || "—"}</dd></div>
          </dl>
        </div>

        <div className={styles.totals}>
          <dl>
            {figures.map(([label, value]) => (
              <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
            ))}
          </dl>
          <div className={styles.closing}>
            <span>Closing balance</span>
            <strong>PKR {money(statement.closing)}</strong>
            <small>{statement.closing < 0 ? "Credit balance" : statement.closing > 0 ? "Amount outstanding" : "Account settled"}</small>
          </div>
        </div>

        {archive?.summaryOnly ? (
          <p className={styles.sheetFooter}>This archived statement contains the saved totals. The transaction breakdown was not stored.</p>
        ) : <section className={styles.activity} aria-labelledby={activityId}>
          <div className={styles.activityHeading}>
            <h3 id={activityId}>Ledger activity</h3>
            <span>Amounts in PKR</span>
          </div>
          {statement.rows.length ? (
            <table className={styles.ledger}>
              <thead>
                <tr><th scope="col">Date</th><th scope="col">Reference</th><th scope="col">Description</th><th scope="col">Charge</th><th scope="col">Credit</th></tr>
              </thead>
              <tbody>
                {statement.rows.map((row, index) => (
                  <tr key={`${row.doc}-${index}`}>
                    <td>{dateLabel(row.date)}</td>
                    <td><strong>{row.doc}</strong><small>{row.kind}</small></td>
                    <td>{row.description}</td>
                    <td data-label="Charge">{row.charge ? money(row.charge) : "—"}</td>
                    <td data-label="Credit">{row.credit ? money(row.credit) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className={styles.noActivity}>No ledger activity in this period.</p>}
        </section>}

        {statement.advancesHeld.length > 0 && (
          <section className={styles.held}>
            <h3>Unapplied advance credit</h3>
            <dl>{statement.advancesHeld.map((entry) => <div key={entry.advanceNo}><dt>{entry.advanceNo}</dt><dd>PKR {money(entry.held)}</dd></div>)}</dl>
          </section>
        )}
        {statement.warnings.map((warning) => <p className={styles.warning} key={warning}><CircleAlert size={16} />{warning}</p>)}
        <footer className={styles.sheetFooter}><BookOpen size={15} />
          {archive
            ? [archive.printedAt && `Originally generated ${archive.printedAt}`, archive.printedBy && `by ${archive.printedBy}`, archive.copyNumber && `· Reprint #${archive.copyNumber}`].filter(Boolean).join(" ") || "Saved balance statement"
            : `Prepared from the fee ledger on ${dateLabel(todayIso())}.`}
        </footer>
      </div>
    </article>
  );
}

export default function PrintBalanceSheetView({ page }: { page: PageSpec }) {
  return <Suspense fallback={<p role="status">Loading statement setup…</p>}><StatementSelection page={page} /></Suspense>;
}

function StatementSelection({ page }: { page: PageSpec }) {
  const params = useSearchParams();
  return <StatementBuilder key={params.toString()} page={page} initialType={params.get("kind") === "Student" ? "Student" : "Family"} initialRef={params.get("entity")?.slice(0, 32) || ""} campus={params.get("campus")} />;
}

function StatementBuilder({ page, initialType, initialRef, campus }: { page: PageSpec; initialType: EntityType; initialRef: string; campus: string | null }) {
  const [entityType, setEntityType] = useState(initialType);
  const [entityRef, setEntityRef] = useState(initialRef);
  const [findText, setFindText] = useState(initialRef);
  const [candidates, setCandidates] = useState<StudentOption[]>([]);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState(todayIso);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [loading, setLoading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const working = loading || printing;
  const stale = Boolean(statement && (statement.from !== from || statement.to !== to));
  const entities = entityType === "Student"
    ? candidates
    : Array.from(new Map(candidates.filter((student) => student.familyCode).map((student) => [student.familyCode, student])).values());

  const summary = [
    { label: "Opening balance", detail: "Before the period", value: statement?.opening, icon: BookOpen, tone: "blue" },
    { label: "Charges", detail: "Issued in the period", value: statement?.totals.charges, icon: ReceiptText, tone: "amber" },
    { label: "Received", detail: "Payments and advances applied", value: statement && statement.totals.payments + statement.totals.advancesApplied, icon: ArrowDownLeft, tone: "green" },
    { label: "Closing balance", detail: "At the end of the period", value: statement?.closing, icon: Wallet, tone: "teal" },
  ];

  function chooseEntity(ref: string) {
    setEntityRef(ref);
    setStatement(null);
    setError("");
    setNotice("");
  }

  async function findEntities(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const search = findText.trim();
    if (searching || working || !search) return;
    setSearching(true);
    setError("");
    try {
      const query = new URLSearchParams({ view: "find", find: search });
      if (campus !== null) query.set("campus", campus);
      const data = await api<{ students: StudentOption[] }>(`/api/balance-statement?${query}`);
      setCandidates(data.students);
      setSearched(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The search could not run.");
    } finally {
      setSearching(false);
    }
  }

  async function loadStatement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!entityRef || working) return;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const query = new URLSearchParams({ kind: entityType, entity: entityRef, from, to });
      if (campus !== null) query.set("campus", campus);
      setStatement(await api<Statement>(`/api/balance-statement?${query}`));
    } catch (failure) {
      setStatement(null);
      setError(failure instanceof Error ? failure.message : "The statement could not be built.");
    } finally {
      setLoading(false);
    }
  }

  async function printStatement() {
    if (!statement || stale || working) return;
    setPrinting(true);
    setNotice("");
    setError("");
    try {
      const endpoint = campus === null ? "/api/balance-statement" : `/api/balance-statement?${new URLSearchParams({ campus })}`;
      const data = await api<Statement>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          kind: "print",
          entityType: statement.entity.type,
          entityRef: statement.entity.ref,
          from: statement.from,
          to: statement.to,
        }),
      });
      flushSync(() => {
        setStatement(data);
        setNotice(data.message ?? `Statement ${data.statementNo} issued.`);
      });
      try {
        window.print();
      } catch {
        setNotice(`Statement ${data.statementNo} issued. Use the browser’s Print command to print it.`);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The statement could not be printed.");
    } finally {
      setPrinting(false);
    }
  }

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>{page.module} <span /> Statements</p>
          <h1>{page.title}</h1>
          <p className={styles.intro}>Review and print a numbered fee statement for a student or family.</p>
        </div>
        <SheetArtwork />
        <button className={`btn ${styles.printButton}`} disabled={!statement || stale || working} onClick={() => void printStatement()} type="button">
          <Printer size={17} />{printing ? "Issuing…" : "Print statement"}
        </button>
      </header>

      <section className={styles.metrics} aria-label="Statement figures">
        {summary.map(({ label, value, detail, icon: Icon, tone }) => (
          <article className={styles.metric} key={label} data-tone={tone}>
            <div><span className={styles.metricIcon}><Icon size={17} /></span><h2>{label}</h2></div>
            <strong>{value == null ? "—" : `PKR ${money(value)}`}</strong>
            <small>{detail}</small>
          </article>
        ))}
      </section>

      {error && <p className={styles.feedback} data-tone="error" role="alert"><CircleAlert size={16} />{error}</p>}
      {notice && <p className={styles.feedback} role="status"><BadgeCheck size={16} />{notice}</p>}

      <div className={styles.workspace}>
        <aside className={styles.builder} aria-labelledby="balance-sheet-account">
          <div className={styles.builderHeading}>
            <span className={styles.builderIcon}><UserRound size={18} /></span>
            <div><h2 id="balance-sheet-account">Statement setup</h2><p>Choose an account and date range.</p></div>
          </div>
          <div className={styles.toggle} role="group" aria-label="Account type">
            {(["Family", "Student"] as const).map((type) => (
              <button aria-pressed={entityType === type} disabled={working} key={type} onClick={() => {
                if (entityType !== type) {
                  setEntityType(type);
                  chooseEntity("");
                }
              }} type="button">
                {type === "Family" ? <UsersRound size={15} /> : <UserRound size={15} />}{type}
              </button>
            ))}
          </div>
          {entityRef && <p className={styles.muted}>Selected {entityType.toLowerCase()}: <strong>{entityRef}</strong></p>}

          <form onSubmit={findEntities}>
            <label>
              Find {entityType === "Family" ? "a family" : "a student"}
              <span className={styles.searchEntry}>
                <input disabled={working} required value={findText} placeholder={entityType === "Family" ? "Family code or student name" : "Admission number or name"} onChange={(event) => setFindText(event.target.value)} />
                <button aria-label="Search accounts" className={`btn secondary ${styles.searchButton}`} disabled={searching || working} type="submit"><Search size={17} /></button>
              </span>
            </label>
          </form>

          {searching ? <p className={styles.muted} role="status">Searching…</p> : entities.length > 0 ? (
            <div className={styles.results} aria-label="Matching accounts">
              {entities.map((item) => {
                const isFamily = entityType === "Family";
                const ref = isFamily ? item.familyCode : item.admissionNo;
                const name = isFamily ? item.guardian || ref : item.fullName;
                const details = [name === ref ? "" : ref, isFamily ? "" : item.className, item.campus].filter(Boolean).join(" · ");
                return (
                  <button aria-pressed={entityRef === ref} className={styles.result} disabled={working} key={ref} onClick={() => chooseEntity(ref)} type="button">
                    <span><strong>{name}</strong><small>{details}</small></span>
                    {entityRef === ref ? <BadgeCheck size={17} /> : <ArrowRight size={15} />}
                  </button>
                );
              })}
            </div>
          ) : searched ? <p className={styles.muted}>No {entityType === "Family" ? "families" : "students"} match this search.</p> : null}

          <form className={styles.periodForm} onSubmit={loadStatement}>
            <div className={styles.periodFields}>
              <label>From date<input disabled={working} max={to || undefined} onChange={(event) => setFrom(event.target.value)} type="date" value={from} /></label>
              <label>To date<input disabled={working} min={from || undefined} onChange={(event) => setTo(event.target.value)} required type="date" value={to} /></label>
            </div>
            <p>Leave the start date blank to include the full ledger up to the end date.</p>
            <button className={`btn primary ${styles.buildButton}`} disabled={working || !entityRef} type="submit">
              <FileText size={16} />{loading ? "Building statement…" : "Build statement"}
            </button>
          </form>
        </aside>

        <div className={styles.preview} aria-busy={loading || printing}>
          {stale && <p className={styles.feedback} data-tone="warning" role="status"><CircleAlert size={16} />Build the statement again to preview and print the new date range.</p>}
          {statement ? <StatementDocument statement={statement} printDisabled={stale || working} onPrint={() => void printStatement()} /> : (
            <section className={styles.empty} aria-labelledby="balance-sheet-preview">
              <div className={styles.emptyDocument} aria-hidden="true"><ReceiptText size={25} strokeWidth={1.55} /><i /><i /><i /></div>
              <h2 id="balance-sheet-preview">Statement preview</h2>
              <p>{loading ? "Building your statement…" : "Choose a student or family, set the dates, then build the statement to review ledger activity."}</p>
            </section>
          )}
        </div>
      </div>

      <aside className={styles.locked}>
        <span className={styles.builderIcon}><Lock size={16} /></span>
        <div><h2>Statutory school balance sheet</h2><p>Requires a complete general ledger.</p></div>
        <Layers size={18} aria-hidden="true" className={styles.ledgerIcon} />
      </aside>
    </section>
  );
}
