"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Download,
  FileText,
  HandCoins,
  Info,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  studentStyles,
} from "@/components/student-management-ui";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import {
  api,
  familyToCsv,
  moneyText,
  type ChildSummary,
  type FamilySummary,
  type InvoiceRow,
} from "@/lib/dues-report";

type FamilyOption = { familyId: string; familyName: string; guardianCount: number; childCount: number };
/** /api/campuses answers with { campuses: string[], records: [...] }. */
type CampusOption = { campuses?: string[] };

type Report = {
  cutoff: string;
  mode: string;
  families: FamilySummary[];
  totals: {
    familyCount: number;
    invoiceTotal: number;
    paidTotal: number;
    balanceTotal: number;
    advanceHeld: number;
    overdueAmount: number;
  };
  notice?: string;
};

const today = () => new Date().toISOString().slice(0, 10);

/** "15 Oct 2026" — statements read better than ISO dates. */
function prettyDate(value: string): string {
  if (!value) return "—";
  const parsed = new Date(value.length === 10 ? `${value}T00:00:00` : value.replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function download(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function DuesReportView({ page }: { page: PageSpec }) {
  const [families, setFamilies] = useState<FamilyOption[]>([]);
  const [campuses, setCampuses] = useState<string[]>([]);
  const [classes, setClasses] = useState<string[]>([]);
  const [cutoff, setCutoff] = useState(today());
  const [mode, setMode] = useState<"family" | "cohort">("family");
  const [familyId, setFamilyId] = useState("");
  const [campus, setCampus] = useState("");
  const [className, setClassName] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [advanceOpen, setAdvanceOpen] = useState(false);
  const [advanceForm, setAdvanceForm] = useState({ admissionNo: "", amount: "", method: "Cash", reference: "", notes: "" });
  const [advanceBusy, setAdvanceBusy] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      // No flag: a bare GET returns the family picker.
      api("/api/dues-report") as Promise<{ families: FamilyOption[] }>,
      api("/api/campuses") as Promise<CampusOption>,
      api("/api/students") as Promise<unknown>,
    ])
      .then(([familyList, campusList, students]) => {
        if (!active) return;
        setFamilies(familyList.families ?? []);
        setCampuses(campusList?.campuses ?? []);
        const list = Array.isArray(students) ? (students as { className?: string; grade?: string }[]) : [];
        setClasses([...new Set(list.map((s) => s.className ?? s.grade ?? "").filter(Boolean))].sort());
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Options could not be loaded.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [familyList, campusList] = await Promise.all([
        api("/api/dues-report") as Promise<{ families: FamilyOption[] }>,
        api("/api/campuses") as Promise<CampusOption>,
      ]);
      setFamilies(familyList.families ?? []);
      setCampuses(campusList?.campuses ?? []);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Options could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  const run = useCallback(async () => {
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const params = new URLSearchParams();
      params.set("cutoff", cutoff);
      if (mode === "family") {
        if (!familyId) throw new Error("Select a family first.");
        params.set("familyId", familyId);
      } else {
        if (!campus && !className) throw new Error("Filter by campus or class.");
        if (campus) params.set("campus", campus);
        if (className) params.set("className", className);
      }
      const result = (await api(`/api/dues-report?${params}`)) as Report;
      setReport(result);
      if (!result.families.length) setMessage("No invoices fall on or before that cut-off date.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      setLoading(false);
    }
  }, [mode, familyId, campus, className, cutoff]);

  const recordAdvance = async () => {
    setAdvanceBusy("record");
    setError("");
    setMessage("");
    try {
      await api("/api/dues-report", {
        method: "POST",
        body: JSON.stringify({ action: "record-advance", ...advanceForm }),
      });
      setMessage(`Advance of ${moneyText(advanceForm.amount)} recorded. It now shows as unapplied credit.`);
      setAdvanceForm({ admissionNo: "", amount: "", method: "Cash", reference: "", notes: "" });
      setAdvanceOpen(false);
      await run();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The advance could not be recorded.");
    } finally {
      setAdvanceBusy("");
    }
  };

  const exportCsv = () => {
    if (!report) return;
    const blocks = report.families.map((family) => familyToCsv(family, report.cutoff));
    download(`dues-report-${report.cutoff}.csv`, blocks.join("\n\n\n"));
  };

  const totals = report?.totals;
  const allStudents = report?.families.flatMap((family) => family.children) ?? [];

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button
            className={`${staffStyles.btn} ${staffStyles.btnPrimary}`}
            disabled={!report?.families.length}
            onClick={() => window.print()}
            type="button"
          >
            <Printer size={15} />Print
          </button>
          <button className={staffStyles.btn} disabled={loading} onClick={() => void reload()} type="button"><RefreshCw size={15} />Refresh</button>
          <button
            className={staffStyles.heroLink}
            disabled={!report?.families.length}
            onClick={exportCsv}
            style={{ border: 0, cursor: !report?.families.length ? "not-allowed" : "pointer", opacity: !report?.families.length ? 0.55 : 1 }}
            type="button"
          >
            <Download size={15} />Export CSV
          </button>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<Receipt size={17} />}
        tag={`As at ${prettyDate(cutoff)}`}
        title="Family dues cut-off policy"
      >
        {report?.families.length
          ? `${report.families.length} ${report.families.length === 1 ? "family" : "families"} in this statement · Only invoices issued on or before ${prettyDate(cutoff)} appear.`
          : "Pick a family or cohort scope to generate a cut-off dues statement."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Invoiced", value: moneyText(totals?.invoiceTotal), icon: <Receipt size={18} /> },
        { label: "Paid", value: moneyText(totals?.paidTotal), icon: <Wallet size={18} /> },
        { label: "Outstanding", value: moneyText(totals?.balanceTotal), icon: <AlertTriangle size={18} /> },
        { label: "Advance Held", value: moneyText(totals?.advanceHeld), icon: <HandCoins size={18} /> },
      ]} />

      <StaffRail active={report ? 2 : 1} steps={["Scope", "Statement", "Family detail"]} />

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}

      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>As at {prettyDate(cutoff)}</span>}
        className="no-print"
        step="01"
        subtitle="Only invoices issued on or before the cut-off appear. Payments received after it are not netted off here."
        title="Report scope"
      >
        <div className="records-filter-grid">
          <label><span>View</span>
            <select onChange={(e) => setMode(e.target.value as "family" | "cohort")} value={mode}>
              <option value="family">Single family</option>
              <option value="cohort">By campus / class</option>
            </select>
          </label>
          <label><span>Cut-off date</span>
            <input onChange={(e) => setCutoff(e.target.value)} type="date" value={cutoff} />
          </label>
          {mode === "family" ? (
            <label><span>Family</span>
              <select onChange={(e) => setFamilyId(e.target.value)} value={familyId}>
                <option value="">Select a family…</option>
                {families.map((family) => (
                  <option key={family.familyId} value={family.familyId}>
                    {family.familyId} — {family.familyName} ({family.childCount} child{family.childCount === 1 ? "" : "ren"})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label><span>Campus</span>
                <select onChange={(e) => setCampus(e.target.value)} value={campus}>
                  <option value="">All Campuses</option>
                  {campuses.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <label><span>Class</span>
                <select onChange={(e) => setClassName(e.target.value)} value={className}>
                  <option value="">All Classes</option>
                  {classes.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
            </>
          )}
          <button className="btn primary" disabled={loading} onClick={() => void run()} type="button">
            <Search size={15} />{loading ? "Generating…" : "Generate"}
          </button>
        </div>
        <p className="form-hint">
          <CalendarClock size={13} /> Only invoices issued on or before the cut-off appear. Payments received after it are not netted off here.
        </p>
      </StaffPanel>

      {!report ? (
        <EmptyState loading={loading} />
      ) : (
        <>
          <section className="dues-hero">
            <div>
              <p className="dues-hero-eyebrow">Fee Statement</p>
              <h2>
                {report.families.length === 1 && report.families[0].familyName
                  ? report.families[0].familyName
                  : `${report.families.length} families`}
              </h2>
              <div className="dues-hero-meta">
                <span className="dues-cutoff-chip"><CalendarClock size={12} /> As at {prettyDate(report.cutoff)}</span>
                {report.families.length === 1 ? (
                  <span>{report.families[0].familyId}</span>
                ) : null}
                <span>{report.families.reduce((sum, f) => sum + f.children.length, 0)} children</span>
                <span>Generated {prettyDate(today())}</span>
              </div>
            </div>
            <dl className="dues-hero-side">
              <dt>Amount due</dt>
              <dd>{moneyText(totals?.balanceTotal)}</dd>
              <dt>Overdue portion</dt>
              <dd>{moneyText(totals?.overdueAmount)}</dd>
            </dl>
          </section>

          <section className="dues-figures">
            <article className="dues-figure">
              <span>Invoiced</span>
              <strong>{moneyText(totals?.invoiceTotal)}</strong>
              <small>Bills issued on or before the cut-off</small>
            </article>
            <article className="dues-figure">
              <span>Paid</span>
              <strong>{moneyText(totals?.paidTotal)}</strong>
              <small>Cash and bank, including advance already applied</small>
            </article>
            <article className="dues-figure is-due">
              <span>Outstanding</span>
              <strong>{moneyText(totals?.balanceTotal)}</strong>
              <small>Overdue: {moneyText(totals?.overdueAmount)}</small>
            </article>
            <article className="dues-figure is-credit">
              <span>Unapplied advance</span>
              <strong>{moneyText(totals?.advanceHeld)}</strong>
              <small>Credit held — not deducted above</small>
            </article>
          </section>

          {report.families.map((family) => (
            <FamilyBlock family={family} key={family.familyId} onRecordAdvance={() => setAdvanceOpen(true)} />
          ))}
        </>
      )}

      {advanceOpen ? (
        <div className="xml-modal-backdrop" onClick={() => setAdvanceOpen(false)}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Record advance">
            <div className="xml-modal-head">
              <div><h2>Record an Advance</h2><p>Money received with no bill attached. It shows as unapplied credit until it is applied.</p></div>
              <button aria-label="Close" className="icon-btn" onClick={() => setAdvanceOpen(false)} type="button">×</button>
            </div>
            <div className="form-modal-body">
              <div className="student-form">
                <label>
                  <span>Student *</span>
                  <select onChange={(e) => setAdvanceForm({ ...advanceForm, admissionNo: e.target.value })} value={advanceForm.admissionNo}>
                    <option value="">Select a student…</option>
                    {allStudents.map((child) => (
                      <option key={child.admissionNo} value={child.admissionNo}>
                        {child.studentName} — {child.admissionNo} ({child.className})
                      </option>
                    ))}
                  </select>
                </label>
                <label><span>Amount *</span>
                  <input onChange={(e) => setAdvanceForm({ ...advanceForm, amount: e.target.value })} placeholder="0.00" value={advanceForm.amount} />
                </label>
                <label><span>Method</span>
                  <select onChange={(e) => setAdvanceForm({ ...advanceForm, method: e.target.value })} value={advanceForm.method}>
                    {["Cash", "Bank Transfer", "Card", "Cheque", "Online"].map((m) => <option key={m}>{m}</option>)}
                  </select>
                </label>
                <label><span>Reference</span>
                  <input onChange={(e) => setAdvanceForm({ ...advanceForm, reference: e.target.value })} value={advanceForm.reference} />
                </label>
                <label className="span-2"><span>Notes</span>
                  <input onChange={(e) => setAdvanceForm({ ...advanceForm, notes: e.target.value })} value={advanceForm.notes} />
                </label>
              </div>
            </div>
            <div className="form-modal-foot student-form-actions">
              <button
                className="btn primary"
                disabled={advanceBusy === "record" || !advanceForm.admissionNo || !advanceForm.amount}
                onClick={() => void recordAdvance()}
                type="button"
              >
                {advanceBusy === "record" ? "Recording…" : "Record Advance"}
              </button>
              <button className="btn secondary" onClick={() => setAdvanceOpen(false)} type="button">Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/* ----------------------------------------------------------- empty state */

function EmptyState({ loading }: { loading: boolean }) {
  return (
    <section className="dues-empty">
      <Receipt size={30} />
      <h3>{loading ? "Loading options…" : "No statement generated yet"}</h3>
      <p>
        Pick a family — or a campus and class — set the cut-off date, then press Generate.
        Every invoice issued on or before that date will be listed with its balance.
      </p>
    </section>
  );
}

/* ----------------------------------------------------------- family block */

function FamilyBlock({
  family,
  onRecordAdvance,
}: {
  family: FamilySummary;
  onRecordAdvance: () => void;
}) {
  const invoiceCount = family.children.reduce((sum, child) => sum + child.invoices.length, 0);

  return (
    <section className="dues-family">
      <header className="dues-family-head">
        <div>
          <h3>
            <span className="dues-family-id">{family.familyId}</span>
            {family.familyName}
          </h3>
          <div className="dues-family-guardians">
            <Users size={11} /> {family.guardians.join(" · ") || "No guardian on file"}
          </div>
        </div>
        <button className="btn secondary" onClick={onRecordAdvance} type="button">
          <HandCoins size={15} />Record Advance
        </button>
      </header>

      {family.warnings.length ? (
        <div className="dues-warnings">
          <strong><AlertTriangle size={14} /> Reconciliation needs attention</strong>
          <ul>{family.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </div>
      ) : null}

      {family.children.length === 0 ? (
        <div className="dues-empty-note" style={{ margin: "16px 20px" }}>
          <Info size={14} /> No children are linked to this family.
        </div>
      ) : null}

      {family.children.map((child) => (
        <ChildBlock child={child} key={child.admissionNo} />
      ))}

      {invoiceCount === 0 && family.children.length > 0 ? (
        <div className="dues-empty-note" style={{ margin: "0 20px 16px" }}>
          <FileText size={14} /> {family.children.length} child{family.children.length === 1 ? "" : "ren"} on file, no invoices on or before this cut-off.
        </div>
      ) : null}

      {/* Credit, deliberately not a deduction. Its own colour, its own block,
          and the arithmetic that has to hold is printed underneath. */}
      <div className="dues-advance">
        <div className="dues-advance-head">
          <HandCoins size={15} />
          <strong>Advances held</strong>
          <small>not deducted from the dues above</small>
        </div>
        <dl className="dues-advance-grid">
          <div>
            <dt>Outstanding dues</dt>
            <dd>{moneyText(family.balanceTotal)}</dd>
          </div>
          <div>
            <dt>Advance received</dt>
            <dd>{moneyText(family.advanceApplied + family.advanceHeld)}</dd>
          </div>
          <div>
            <dt>Applied to invoices</dt>
            <dd>{moneyText(family.advanceApplied)}</dd>
          </div>
          <div>
            <dt>Unapplied (credit)</dt>
            <dd className="dues-credit">{moneyText(family.advanceHeld)}</dd>
          </div>
        </dl>
        <p className="dues-identity">
          <CheckCircle2 size={12} /> <b>{moneyText(family.advanceApplied + family.advanceHeld)}</b> received
          = <b>{moneyText(family.advanceApplied)}</b> applied
          + <b>{moneyText(family.advanceHeld)}</b> still held. The unapplied figure is what this family can
          set against a future bill.
        </p>
      </div>

      <div className="dues-total">
        <span>Family total</span>
        <span className="dues-total-item"><small>Invoiced</small><b>{moneyText(family.invoiceTotal)}</b></span>
        <span className="dues-total-item"><small>Paid</small><b>{moneyText(family.paidTotal)}</b></span>
        <span className="dues-total-item is-due"><small>Due</small><b>{moneyText(family.balanceTotal)}</b></span>
        <span className="dues-total-item is-late">
          <small>Overdue · {family.overdueInvoices} bill{family.overdueInvoices === 1 ? "" : "s"}</small>
          <b>{moneyText(family.overdueAmount)}</b>
        </span>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ child block */

function ChildBlock({ child }: { child: ChildSummary }) {
  return (
    <div className="dues-child">
      <div className="dues-child-head">
        <span className="dues-avatar" aria-hidden="true">{initials(child.studentName)}</span>
        <span className="dues-child-name">
          <strong>{child.studentName}</strong>
          <small>{child.className} {child.sectionName} · {child.admissionNo}</small>
        </span>
        <span className="dues-child-net">
          <span>Balance</span>
          <strong className="dues-money">{moneyText(child.balanceTotal)}</strong>
        </span>
      </div>

      {child.invoices.length === 0 ? (
        <div className="dues-empty-note">
          <Sparkles size={14} /> Nothing billed to {child.studentName.split(" ")[0]} on or before this cut-off.
        </div>
      ) : (
        <div className="dues-invoices">
          <div className="dues-invoice-row head">
            <span>Invoice</span>
            <span>Issued</span>
            <span>Due</span>
            <span className="dues-money">Total</span>
            <span className="dues-money">Paid</span>
            <span className="dues-money">of advance</span>
            <span className="dues-money">Balance</span>
            <span>Status</span>
          </div>
          {child.invoices.map((invoice) => (
            <InvoiceLine invoice={invoice} key={invoice.invoiceNo} />
          ))}
          <div className="dues-invoice-row dues-row-total">
            <span>Child total</span>
            <span />
            <span />
            <span className="dues-money">{moneyText(child.invoiceTotal)}</span>
            <span className="dues-money">{moneyText(child.paidTotal)}</span>
            <span />
            <span className="dues-money">{moneyText(child.balanceTotal)}</span>
            <span />
          </div>
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------------- invoice line */

function InvoiceLine({ invoice }: { invoice: InvoiceRow }) {
  const late = invoice.balance > 0 && (invoice.daysOverdue ?? 0) > 0;
  const chip = invoice.balance <= 0
    ? { className: "clear", label: "Settled" }
    : late
      ? { className: "late", label: `${invoice.daysOverdue}d late` }
      : { className: "due", label: "Due" };

  return (
    <div className={`dues-invoice-row body${late ? " is-late" : ""}`}>
      <span className="dues-invoice-no">
        {invoice.invoiceNo}
        <small>{invoice.sessionName || invoice.campus}</small>
      </span>
      <span>{prettyDate(invoice.issueDate)}</span>
      <span>{invoice.dueDate ? prettyDate(invoice.dueDate) : "—"}</span>
      <span className="dues-money">{moneyText(invoice.total)}</span>
      <span className="dues-money">{moneyText(invoice.paid)}</span>
      {/* Shown for information only. It already sits inside Paid, so taking it
          off Balance again is the double-count this whole layout avoids. */}
      <span className="dues-money muted-cell" title="Part of Paid was settled by advance">{moneyText(invoice.advanceApplied)}</span>
      <span className="dues-money"><strong>{moneyText(invoice.balance)}</strong></span>
      <span><span className={`dues-chip ${chip.className}`}>{chip.label}</span></span>
    </div>
  );
}