"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, CalendarDays, Download, Landmark, ReceiptText, SlidersHorizontal, Users, Wallet, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import layout from "./detailed-income-report-view.module.css";
import styles from "./staff-salary-report-view.module.css";

type Filters = { period: string; campus: string; departmentId: number };
type Salary = {
  lineId: number; runId: number; employeeId: string; employeeName: string; department: string; period: string; campus: string;
  runStatus: string; lineStatus: string; flags: string; baseSalary: number; allowances: number; overtime: number;
  attendanceDeduction: number; loanInstallment: number; manualAdjustment: number; arrears: number; gross: number;
  deductions: number; net: number; individualPaid: number; bulkPaid: number; paidAmount: number; outstanding: number;
  payslipIssued: boolean; payslipNo: string; payslipIssuedAt: string; payslipIssuedBy: string;
};
type Report = {
  filters: Filters;
  options: { departments: { id: number; name: string; code: string; campus: string | null }[]; campuses: string[]; periods: string[] };
  rows: Salary[];
  totals: { employees: number; gross: number; deductions: number; net: number; paid: number; outstanding: number };
  userRole: string;
};

const decimal = new Intl.NumberFormat("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("en-PK", { month: "long", year: "numeric", timeZone: "UTC" });
const money = (value: number) => decimal.format(value);
const cash = (value: number) => `PKR ${money(value)}`;
const month = (period: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? date.format(new Date(`${period}-01`)) : period;
const query = (filters: Filters) => new URLSearchParams({ ...filters, departmentId: String(filters.departmentId) });

function PayslipStatus({ salary }: { salary: Salary }) {
  return <span className={salary.payslipIssued ? "dpv-chip dpv-chip-green" : styles.pending}>{salary.payslipIssued ? "Issued" : "Awaiting issue"}</span>;
}

function SalaryDetail({ row }: { row: Salary }) {
  const items = [
    ["Base salary", row.baseSalary], ["Allowances", row.allowances], ["Overtime", row.overtime], ["Arrears", row.arrears],
    ["Attendance deduction", row.attendanceDeduction], ["Loan installment", row.loanInstallment],
    ["Manual adjustment", row.manualAdjustment], ["Gross salary", row.gross], ["Total deductions", row.deductions], ["Net salary", row.net],
    ["Direct payments", row.individualPaid], ["Allocated run payments", row.bulkPaid], ["Total paid", row.paidAmount], ["Outstanding", row.outstanding],
  ] as const;
  return (
    <div className={layout.receiptBody}>
      <p className={styles.detailContext}>Run #{row.runId} · {row.runStatus} · {month(row.period)} · {row.campus}</p>
      {row.department && <p>{row.department}{row.lineStatus !== row.runStatus && ` · ${row.lineStatus}`}</p>}
      <h3>Payslip</h3>
      <div className={styles.slipSummary}>
        <PayslipStatus salary={row} />
        {row.payslipIssued && <div><strong>{row.payslipNo || "Payslip on record"}</strong><small>{[row.payslipIssuedAt, row.payslipIssuedBy].filter(Boolean).join(" · ")}</small></div>}
      </div>
      <h3>Salary breakdown</h3>
      <dl className={layout.receiptGrid}>
        {items.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{cash(amount)}</dd></div>)}
      </dl>
      {row.flags && <p className={styles.flags}>{row.flags}</p>}
    </div>
  );
}

export default function StaffSalaryReportView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  const [filters, setFilters] = useState<Filters>({ period: "", campus, departmentId: 0 });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [selected, setSelected] = useState<Salary | null>(null);
  const applied = useRef(filters);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (next: Filters) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/reports/staff-salary?${query(next)}`, { signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The report could not be generated.");
      if (controller.signal.aborted) return;
      const result = data as Report;
      applied.current = result.filters;
      setReport(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        setReport(null);
        setError(err instanceof Error ? err.message : "The report could not be generated.");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const next = { ...applied.current, campus };
    setFilters(next);
    setSelected(null);
    void load(next);
    return () => request.current?.abort();
  }, [campus, load]);

  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const totals = report?.totals;
  const settled = totals && totals.net > 0 ? Math.max(0, Math.min(100, (totals.paid / totals.net) * 100)) : 0;
  const pending = report && (Object.keys(filters) as (keyof Filters)[]).some((key) => filters[key] !== report.filters[key]);
  const isAdmin = report?.userRole === "admin";
  const exportUrl = isAdmin && !busy && !pending ? `/api/reports/staff-salary?${query(report.filters)}&export=1` : "";
  const campusOptions = Array.from(new Set([...(report?.options.campuses ?? []), ...(filters.campus ? [filters.campus] : [])]));
  const metrics = [
    { label: "Employees", value: totals?.employees, caption: "Unique staff in this report", icon: Users, tone: layout.violet },
    { label: "Gross salary", value: totals && cash(totals.gross), caption: totals ? `${cash(totals.deductions)} in deductions` : "Before deductions", icon: ReceiptText, tone: layout.blue },
    { label: "Net salary", value: totals && cash(totals.net), caption: "After deductions", icon: Wallet, tone: layout.teal },
    { label: "Outstanding", value: totals && cash(totals.outstanding), caption: "Net salary less paid amounts", icon: CalendarDays, tone: layout.amber },
  ];

  return (
    <section className={`${layout.page} ${styles.page}`}>
      <header className={`${layout.hero} ${styles.hero}`}>
        <div>
          <p className={layout.eyebrow}><Landmark size={15} aria-hidden="true" /> {page.module}</p>
          <h1>{page.title}</h1>
          <p className={layout.intro}>Review what staff earned, what was paid, and which payslips have been issued.</p>
          <div className={layout.actions}>
            <a className={layout.jump} href="#staff-salary-register"><ArrowDown size={15} aria-hidden="true" /> View salary register</a>
            {isAdmin && (exportUrl
              ? <a className={layout.export} href={exportUrl} download><Download size={15} aria-hidden="true" /> Export CSV</a>
              : <button className={layout.export} type="button" disabled><Download size={15} aria-hidden="true" /> Export CSV</button>)}
            {report && !isAdmin && <span className={layout.notice}>CSV export is admin-only</span>}
          </div>
        </div>
        <section className={styles.summary} aria-label="Payroll payment summary">
          <div className={styles.summaryHead}><CalendarDays size={17} aria-hidden="true" /><span>{report ? report.filters.period ? month(report.filters.period) : "All payroll months" : busy ? "Loading payroll…" : "Payroll unavailable"}</span></div>
          {report && <small>{report.filters.campus || (isAdmin ? "All campuses" : "Assigned campuses")}</small>}
          <div className={styles.track} aria-hidden="true">{totals && totals.net > 0 && <span style={{ width: `${settled}%` }} />}</div>
          <dl className={styles.paymentAmounts}>
            <div><dt>Paid</dt><dd>{totals ? cash(totals.paid) : "—"}</dd></div>
            <div><dt>Outstanding</dt><dd>{totals ? cash(totals.outstanding) : "—"}</dd></div>
          </dl>
        </section>
      </header>

      <form className={layout.filters} aria-labelledby="salary-filter-heading" onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void load(filters);
      }}>
        <div className={layout.filterHeader}><h2 id="salary-filter-heading"><SlidersHorizontal size={17} aria-hidden="true" /> Payroll filters</h2></div>
        <div className={`${layout.filterGrid} ${styles.filterGrid}`}>
          <label>Payroll month<select value={filters.period} onChange={(event) => {
            const period = event.currentTarget.value;
            setFilters((current) => ({ ...current, period }));
          }}><option value="">All payroll months</option>{report?.options.periods.map((period) => <option key={period} value={period}>{month(period)}</option>)}</select></label>
          <label>Campus<select value={filters.campus} onChange={(event) => {
            const nextCampus = event.currentTarget.value;
            setFilters((current) => ({ ...current, campus: nextCampus }));
          }}><option value="">{isAdmin ? "All campuses" : "All available campuses"}</option>{campusOptions.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>
          <label>Department<select value={filters.departmentId} onChange={(event) => {
            const departmentId = Number(event.currentTarget.value);
            setFilters((current) => ({ ...current, departmentId }));
          }}><option value={0}>All departments</option>{report?.options.departments.map((department) => <option key={department.id} value={department.id}>{department.name}{department.code && ` · ${department.code}`}</option>)}</select></label>
        </div>
        <div className={layout.filterFoot}>
          <p>{pending ? "Generate the report to apply your changes." : "Filter by the payroll month recorded on the run."}</p>
          <button className={layout.generate} type="submit" disabled={busy}>{busy ? "Generating…" : "Generate report"}</button>
        </div>
      </form>

      {error && <div className="form-message error" role="alert">{error}</div>}
      <section className={layout.metrics} aria-label="Salary summary" aria-busy={busy}>
        {metrics.map(({ label, value, caption, icon: Icon, tone }) => (
          <article key={label} className={`${layout.metric} ${tone}`}>
            <div><span><Icon size={18} aria-hidden="true" /></span><h2>{label}</h2></div>
            <p><strong>{value ?? "—"}</strong></p><span>{caption}</span>
          </article>
        ))}
      </section>

      <section className={layout.transactions} id="staff-salary-register" aria-labelledby="staff-salary-register-title" aria-busy={busy}>
        <header className={layout.tableHeading}>
          <div><h2 id="staff-salary-register-title">Salary register</h2><p>{report ? `${report.rows.length} payroll ${report.rows.length === 1 ? "entry" : "entries"} · Amounts in PKR` : "Amounts in PKR"}</p></div>
          <details className={layout.basisNotes}>
            <summary>How payments are counted</summary>
            <p>Direct payments are counted for the employee. Run payments are split in proportion to each employee’s remaining net salary. Outstanding is net salary minus payments.</p>
            <p>The register includes all payroll statuses. A draft balance shows the amount calculated for that run and is still subject to approval.</p>
          </details>
        </header>
        {report?.rows.length && totals ? (
          <div className={layout.tableWrap} tabIndex={0} role="region" aria-label="Salary register table">
            <table className={`${layout.table} ${styles.table}`}>
              <thead><tr><th>Employee / payroll</th><th>Gross</th><th>Deductions</th><th>Net</th><th>Paid</th><th>Outstanding</th><th className={layout.receiptColumn}>Payslip</th></tr></thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.lineId}>
                    <td><b>{row.employeeName}</b><small>{[row.employeeId, row.department].filter(Boolean).join(" · ")}</small><small>{month(row.period)} · {row.campus} · {row.runStatus}</small></td>
                    <td>{money(row.gross)}</td><td>{money(row.deductions)}</td><td><b>{money(row.net)}</b></td>
                    <td>{money(row.paidAmount)}</td><td><b>{money(row.outstanding)}</b></td>
                    <td className={layout.receiptColumn}>
                      <div className={styles.rowActions}><PayslipStatus salary={row} /><button className={layout.receiptButton} type="button" onClick={() => setSelected(row)}>Details</button></div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th scope="row">Total</th><td>{money(totals.gross)}</td><td>{money(totals.deductions)}</td><td>{money(totals.net)}</td><td>{money(totals.paid)}</td><td>{money(totals.outstanding)}</td><td /></tr></tfoot>
            </table>
          </div>
        ) : <p className={layout.empty}>{busy ? "Loading payroll…" : report ? "No payroll entries match these filters." : "Payroll entries unavailable."}</p>}
      </section>

      {selected && (
        <dialog className={layout.dialog} aria-labelledby="salary-detail-title" ref={showDialog} onClose={() => setSelected(null)}>
          <div className={layout.dialogHead}>
            <div><h2 id="salary-detail-title">Salary details</h2><p>{selected.employeeName} · {selected.employeeId}</p></div>
            <button className={layout.close} type="button" aria-label="Close salary details" onClick={(event) => event.currentTarget.closest("dialog")?.close()}><X size={19} aria-hidden="true" /></button>
          </div>
          <SalaryDetail row={selected} />
        </dialog>
      )}
    </section>
  );
}
