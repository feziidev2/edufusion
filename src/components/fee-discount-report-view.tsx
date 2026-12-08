"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, BadgeCheck, CalendarDays, ChevronDown, CircleDollarSign, Clock3, Download, SlidersHorizontal, Tag, Users, type LucideIcon } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import report from "./class-wise-basic-reports-view.module.css";
import styles from "./fee-discount-report-view.module.css";

type Filters = { fromDate: string; toDate: string; session: string; type: string; approver: string; campus: string };
type Student = { admissionNo: string; studentName: string; className: string; campus: string; sessionName: string };
type Applied = Student & { invoiceNo: string; discount: number; total: number; status: string; createdAt: string; approvedBy: string };
type Concession = Student & { id: number; discountType: string; discountValue: number; reason: string; approvedBy: string; approvedAt: string; effectiveFrom: string; effectiveTo: string };
type Pending = Student & { id: number; discountType: string; discountValue: number; status: string; effectiveFrom: string; requestedBy: string; recordedAt: string };

type Listing = {
  dateBasis: string;
  filters: Filters;
  options: { sessions: string[]; approvers: string[]; types: string[]; campuses: string[] };
  appliedDiscounts: Applied[];
  approvedConcessions: Concession[];
  pendingEligibility: Pending[];
  totals: { appliedCount: number; appliedAmount: number; approvedCount: number; pendingCount: number; affectedStudents: number };
  userRole: string;
};

const reportUrl = "/api/reports/fee-discount";
const initialFilters: Filters = { fromDate: "", toDate: "", session: "", type: "", approver: "", campus: "" };
const currency = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const displayDate = new Intl.DateTimeFormat("en-PK", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

function formatDate(value: string) {
  const date = Date.parse(value + "T00:00:00Z");
  return Number.isNaN(date) ? "—" : displayDate.format(date);
}

function discountValue(row: Concession | Pending) {
  return row.discountType === "Percent" ? row.discountValue + "%" : "PKR " + currency.format(row.discountValue);
}

function dateRange({ fromDate, toDate }: Filters) {
  if (fromDate && toDate) return formatDate(fromDate) + " – " + formatDate(toDate);
  if (fromDate) return "From " + formatDate(fromDate);
  if (toDate) return "Through " + formatDate(toDate);
  return "All dates";
}

function StudentCells({ row }: { row: Student }) {
  return <>
    <td><strong>{row.studentName}</strong><small>{row.admissionNo}</small></td>
    <td>{row.className || "—"}<small>{[row.campus, row.sessionName].filter(Boolean).join(" · ")}</small></td>
  </>;
}

function ReportTable({ id, title, description, icon: Icon, tone, columns, count, empty, children }: {
  id: string; title: string; description: string; icon: LucideIcon; tone: string;
  columns: string[]; count: number | undefined; empty: string; children: ReactNode;
}) {
  return (
    <section className={report.panel} aria-labelledby={id}>
      <div className={report.panelHeader + " " + styles.panelHeader}>
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon + " " + tone}><Icon size={19} aria-hidden="true" /></span>
          <div><h2 id={id} tabIndex={-1}>{title}</h2><p>{description}</p></div>
        </div>
        {count !== undefined && <span className={report.resultCount + " " + tone}>{count} {count === 1 ? "record" : "records"}</span>}
      </div>
      <div className={report.tableWrap + " " + styles.table} role="region" aria-label={title + " table"} tabIndex={0}>
        <table className="dpv-table">
          <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>{count ? children : <tr><td className={report.empty} colSpan={columns.length}>{empty}</td></tr>}</tbody>
        </table>
      </div>
    </section>
  );
}

export default function FeeDiscountReportView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [filters, setFilters] = useState(initialFilters);
  const [busy, setBusy] = useState(true);

  async function load(apply: Filters, signal?: AbortSignal) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(reportUrl + "?" + new URLSearchParams(apply), { signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((data as { error?: string }).error || "The report could not be generated.");
      if (!signal?.aborted) setListing(data as Listing);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(initialFilters, controller.signal);
    return () => controller.abort();
  }, []);

  function setFilter(key: keyof Filters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  const totals = listing?.totals;
  const exportParams = listing?.userRole === "admin" && new URLSearchParams({ ...listing.filters, export: "1" });
  const options = listing?.options;
  const scope = listing && [dateRange(listing.filters), listing.filters.campus, listing.filters.session, listing.filters.type, listing.filters.approver].filter(Boolean).join(" · ");
  const statusText = busy ? "Loading report…" : "Report unavailable.";
  const metrics = [
    { label: "Discounted invoices", count: totals?.appliedCount, icon: Tag, tone: styles.mint, href: "#applied-discounts" },
    { label: "Approved concessions", count: totals?.approvedCount, icon: BadgeCheck, tone: styles.blue, href: "#approved-concessions" },
    { label: "Draft and pending", count: totals?.pendingCount, icon: Clock3, tone: styles.amber, href: "#pending-concessions" },
    { label: "Students in report", count: totals?.affectedStudents, icon: Users, tone: styles.violet },
  ];

  return (
    <section className={report.page + " " + styles.page}>
      <header className={report.hero + " " + styles.hero}>
        <div>
          <p className={report.eyebrow}><Tag size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={report.intro}>Track discounts already applied to invoices and review approved concessions and requests awaiting approval.</p>
          <div className={report.heroActions + " no-print"}>
            <a className={report.startButton + " " + styles.start} href="#fee-discount-filters">Set report filters <ArrowRight size={14} aria-hidden="true" /></a>
            {exportParams ? <a className={report.exportButton} href={reportUrl + "?" + exportParams} download>
              <Download size={15} aria-hidden="true" /> Export CSV
            </a> : listing && <span className={report.exportNote}>CSV export is for admins</span>}
          </div>
        </div>
        <div className={report.snapshot + " " + styles.snapshot} aria-live="polite">
          <span className={report.snapshotIcon}><CircleDollarSign size={21} aria-hidden="true" /></span>
          <div><span>Applied discounts (PKR)</span><strong>{totals ? currency.format(totals.appliedAmount) : "—"}</strong>
            {scope && <small>{scope}</small>}
          </div>
        </div>
      </header>

      <section className={report.metrics + " " + styles.metrics} aria-label="Discount report summary">
        {metrics.map(({ label, count, icon: Icon, tone, href }) => {
          const content = <>
            <span className={report.metricIcon + " " + tone}><Icon size={19} aria-hidden="true" /></span>
            <div><span>{label}</span><strong>{count === undefined ? "—" : count.toLocaleString("en-PK")}</strong></div>
          </>;
          return href ? (
            <a className={report.metric + " " + styles.metricLink} key={label} href={href}>{content}<ArrowRight size={14} aria-hidden="true" /></a>
          ) : <article className={report.metric} key={label}>{content}</article>;
        })}
      </section>

      <section className={report.panel + " no-print"} aria-labelledby="fee-discount-filters">
        <div className={report.sectionTitle}>
          <span className={report.sectionIcon + " " + styles.mint}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div><h2 id="fee-discount-filters" tabIndex={-1}>Report filters</h2><p>Leave dates blank to include all available records.</p></div>
        </div>
        <form className={report.filters + " " + styles.filters} onSubmit={(event) => { event.preventDefault(); void load(filters); }}>
          <label><span>From date</span><input type="date" value={filters.fromDate} max={filters.toDate || undefined} onInput={(event) => setFilter("fromDate", event.currentTarget.value)} /></label>
          <label><span>To date</span><input type="date" value={filters.toDate} min={filters.fromDate || undefined} onInput={(event) => setFilter("toDate", event.currentTarget.value)} /></label>
          <label><span>Campus</span><select value={filters.campus} onChange={(event) => setFilter("campus", event.target.value)}>
            <option value="">All campuses</option>{options?.campuses.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <label><span>Session</span><select value={filters.session} onChange={(event) => setFilter("session", event.target.value)}>
            <option value="">All sessions</option>{options?.sessions.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <label><span>Type</span><select value={filters.type} onChange={(event) => setFilter("type", event.target.value)}>
            <option value="">All types</option>{options?.types.map((type) => <option key={type} value={type}>{type === "Percent" ? "Percentage" : "Fixed amount"}</option>)}
          </select></label>
          <label><span>Approver</span><select value={filters.approver} onChange={(event) => setFilter("approver", event.target.value)}>
            <option value="">All approvers</option>{options?.approvers.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <button type="submit" className={styles.generate} disabled={busy}><Tag size={15} aria-hidden="true" />{busy ? "Generating…" : "Generate report"}</button>
        </form>
        {error && <p role="alert" className="form-message error">{error}</p>}
        {listing && <details className={report.dateBasis}>
          <summary><CalendarDays size={15} aria-hidden="true" /> How dates and filters are applied <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>{listing.dateBasis}</p>
        </details>}
      </section>

      <div className={styles.results} aria-busy={busy}>
        <ReportTable id="applied-discounts" title="Applied discounts" description="Discounts recorded on issued invoices." icon={Tag} tone={styles.mint}
          columns={["Invoice / student", "Class / session", "Discount (PKR)", "Invoice total (PKR)", "Status", "Approved by", "Invoice created"]}
          count={totals?.appliedCount} empty={listing ? "No applied discounts match these filters." : statusText}>
          {listing?.appliedDiscounts.map((row) => <tr key={row.invoiceNo}>
            <td><strong>{row.invoiceNo}</strong><small>{row.studentName} · {row.admissionNo}</small></td>
            <td>{row.className || "—"}<small>{[row.campus, row.sessionName].filter(Boolean).join(" · ")}</small></td>
            <td className={styles.amount}>{currency.format(row.discount)}</td>
            <td className={styles.number}>{currency.format(row.total)}</td>
            <td><span className={styles.chip}>{row.status}</span></td><td>{row.approvedBy || "—"}</td><td>{formatDate(row.createdAt)}</td>
          </tr>)}
        </ReportTable>

        <ReportTable id="approved-concessions" title="Approved concessions" description="Approved amounts, rates, and effective dates." icon={BadgeCheck} tone={styles.blue}
          columns={["Student", "Class / session", "Value", "Reason", "Approval", "Effective dates"]}
          count={totals?.approvedCount} empty={listing ? "No approved concessions match these filters." : statusText}>
          {listing?.approvedConcessions.map((row) => <tr key={row.id}>
            <StudentCells row={row} /><td className={styles.number}><strong>{discountValue(row)}</strong></td><td>{row.reason || "—"}</td>
            <td>{row.approvedBy || "—"}<small>{formatDate(row.approvedAt)}</small></td>
            <td>{formatDate(row.effectiveFrom)}<small>{row.effectiveTo ? "Through " + formatDate(row.effectiveTo) : "Open-ended"}</small></td>
          </tr>)}
        </ReportTable>

        <ReportTable id="pending-concessions" title="Draft and pending concessions" description="Requests awaiting approval." icon={Clock3} tone={styles.amber}
          columns={["Student", "Class / session", "Requested value", "Status", "Requested by", "Recorded date", "Effective from"]}
          count={totals?.pendingCount} empty={listing ? (listing.filters.approver ? "Requests awaiting approval have no approver." : "No draft or pending concessions match these filters.") : statusText}>
          {listing?.pendingEligibility.map((row) => <tr key={row.id}>
            <StudentCells row={row} /><td className={styles.number}><strong>{discountValue(row)}</strong></td>
            <td><span className={styles.chip + " " + styles.amber}>{row.status}</span></td>
            <td>{row.requestedBy || "—"}</td><td>{formatDate(row.recordedAt)}</td><td>{formatDate(row.effectiveFrom)}</td>
          </tr>)}
        </ReportTable>
      </div>
    </section>
  );
}
