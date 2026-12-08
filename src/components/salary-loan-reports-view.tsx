"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Banknote,
  CalendarDays,
  ClipboardList,
  Download,
  HandCoins,
  Landmark,
  ReceiptText,
  RotateCcw,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./salary-loan-reports-view.module.css";

/**
 * Salary & Loan Management > Salary & Loan Reports (PRD).
 *
 *   "Month, campus, department, employee aur payment status filter >
 *    gross/net salary register, unpaid salaries, deduction summary,
 *    bank/cash payout aur loan outstanding/repayment schedule generate.
 *    Drill down payslip/disbursement > export with restricted salary-
 *    data access."
 */

type RunLine = {
  lineId: number;
  runId: number;
  staffId: number;
  employeeId: string;
  employeeName: string;
  department: string;
  period: string;
  campus: string;
  runStatus: string;
  baseSalary: number;
  allowances: number;
  overtime: number;
  attendanceDeduction: number;
  loanInstallment: number;
  manualAdjustment: number;
  arrears: number;
  gross: number;
  deductions: number;
  net: number;
  flags: string;
  paidAmount: number;
  staffPaid: number;
  remaining: number;
};

type Unpaid = { runId: number; period: string; campus: string; department: string; status: string; netTotal: number; paidAmount: number; remaining: number };

type Payout = { method: string; accountName: string; paymentCount: number; totalAmount: number };

type LoanOut = { id: number; staffId: number; employeeId: string; employeeName: string; department: string; campus: string; amount: number; principal: number; disbursed: number; repaid: number; remaining: number; status: string; installmentAmount: number; repaymentStart: string };

type Sched = { id: number; loanId: number; staffId: number; employeeName: string; amount: number; repaymentDate: string; repaymentType: string; status: string; installmentAmount: number };

type Listing = {
  filters: { period: string; campus: string; departmentId: number; staffId: number; paymentStatus: string };
  options: { campuses: string[]; departments: { id: number; name: string; code: string }[]; staff: { id: number; employeeId: string; name: string }[]; periods: string[]; paymentStatuses: string[] };
  register: RunLine[];
  unpaid: Unpaid[];
  deductionSummary: { attendanceDeduction: number; loanInstallment: number; manualAdjustment: number; arrears: number; totalDeductions: number; totalGross: number; totalNet: number; lineCount: number };
  payout: Payout[];
  loanOutstanding: LoanOut[];
  schedule: Sched[];
  counters: { totalRuns: number; unpaidRuns: number; totalNet: number; totalPaid: number; totalRemaining: number; activeLoans: number; loanOutstandingTotal: number };
  userRole: string;
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string) {
  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data;
}

const REPORTS = [
  { name: "Salary Register", icon: ClipboardList, description: "Earnings, deductions and payment balances by employee." },
  { name: "Unpaid Salaries", icon: Banknote, description: "Payroll runs with a balance still payable." },
  { name: "Deduction Summary", icon: ReceiptText, description: "Attendance deductions, loan installments and payroll adjustments." },
  { name: "Bank/Cash Payout", icon: Landmark, description: "Recorded payments by method and account." },
  { name: "Loan Outstanding", icon: HandCoins, description: "Amounts disbursed, repaid and still due on active loans." },
  { name: "Repayment Schedule", icon: CalendarDays, description: "Loan repayment dates, amounts and posting status." },
] as const;
type Tab = (typeof REPORTS)[number]["name"];
const EMPTY_FILTERS = { period: "", campus: "", departmentId: 0, staffId: 0, paymentStatus: "" };

export default function SalaryLoanReportsView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [tab, setTab] = useState<Tab>("Salary Register");
  const [filters, setFilters] = useState(EMPTY_FILTERS);

  const load = useCallback(async (apply: typeof filters) => {
    try {
      const params = new URLSearchParams();
      if (apply.period) params.set("period", apply.period);
      if (apply.campus) params.set("campus", apply.campus);
      if (apply.departmentId) params.set("departmentId", String(apply.departmentId));
      if (apply.staffId) params.set("staffId", String(apply.staffId));
      if (apply.paymentStatus) params.set("paymentStatus", apply.paymentStatus);
      const data = (await api(`/api/salary-management/reports?${params.toString()}`)) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The reports could not be loaded.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(EMPTY_FILTERS);
  }, [load]);

  const setFilter = (key: keyof typeof filters, value: string | number) => {
    const next = { ...filters, [key]: value };
    setFilters(next);
    void load(next);
  };

  const isAdmin = listing?.userRole === "admin";
  const counters = listing?.counters;
  const paidShare = counters && counters.totalNet > 0
    ? Math.max(0, Math.min(100, (counters.totalPaid / counters.totalNet) * 100))
    : 0;
  const activeReport = REPORTS.find((report) => report.name === tab)!;
  const ActiveReportIcon = activeReport.icon;
  const metrics = [
    { label: "Net payroll", value: counters && money(counters.totalNet), detail: "Across all payroll runs", currency: true, icon: ClipboardList, tone: styles.teal },
    { label: "Unpaid salaries", value: counters && money(counters.totalRemaining), detail: "Remaining payroll balance", currency: true, icon: Banknote, tone: styles.amber },
    { label: "Loan outstanding", value: counters && money(counters.loanOutstandingTotal), detail: counters ? `${counters.activeLoans} active loans` : "Active loans", currency: true, icon: HandCoins, tone: styles.blue },
    { label: "Unpaid runs", value: counters?.unpaidRuns, detail: counters ? `Of ${counters.totalRuns} payroll runs` : "Awaiting payment", currency: false, icon: Wallet, tone: styles.violet },
  ];
  const exportParams = new URLSearchParams({
    export: "1",
    period: filters.period,
    campus: filters.campus,
    departmentId: String(filters.departmentId),
    staffId: String(filters.staffId),
  });

  return (
    <section className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroIntro}>
          <p className={styles.eyebrow}><Landmark size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={styles.intro}>Review salary payments, deductions and staff loan balances.</p>
          <div className={styles.heroActions}>
            <a className={styles.reportLink} href="#payroll-reports">View reports</a>
            {isAdmin ? (
              <a className={styles.exportLink} href={`/api/salary-management/reports?${exportParams}`} target="_blank" rel="noreferrer">
                <Download size={15} aria-hidden="true" />
                Export salary CSV
              </a>
            ) : listing ? <span className={styles.exportNote}><AlertTriangle size={14} aria-hidden="true" /> CSV export is admin-only</span> : null}
          </div>
        </div>
        <section className={styles.paymentCard} aria-label="Payroll payments across all runs">
          <div className={styles.paymentHeading}><Wallet size={17} aria-hidden="true" /><h2>Payroll payments</h2></div>
          <p>Across all payroll runs</p>
          <div className={styles.paymentTrack} aria-hidden="true">
            {counters && counters.totalNet > 0 && (
              <div className={styles.paymentBar}><span style={{ width: `${paidShare}%` }} /></div>
            )}
          </div>
          <dl className={styles.paymentAmounts}>
            <div><dt><span className={styles.paidDot} /> Paid</dt><dd>{counters ? `PKR ${money(counters.totalPaid)}` : "—"}</dd></div>
            <div><dt><span className={styles.unpaidDot} /> Remaining</dt><dd>{counters ? `PKR ${money(counters.totalRemaining)}` : "—"}</dd></div>
          </dl>
        </section>
      </header>

      <section className={styles.metrics} aria-label="Report summary">
        {metrics.map(({ label, value, detail, currency, icon: Icon, tone }) => (
          <article className={`${styles.metric} ${tone}`} key={label}>
            <div className={styles.metricHeading}>
              <span className={styles.metricIcon}><Icon size={18} aria-hidden="true" /></span>
              <span>{label}</span>
            </div>
            <div className={styles.metricValue}>{currency && <span>PKR</span>}<strong>{value ?? "—"}</strong></div>
            <small>{detail}</small>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}

      {/* -------- filters -------- */}
      <section className={`${styles.filters} no-print`} aria-labelledby="payroll-filter-heading">
        <div className={styles.filterHeader}>
          <h2 id="payroll-filter-heading"><SlidersHorizontal size={17} aria-hidden="true" /> Report filters</h2>
          <button className={styles.reset} type="button" disabled={!Object.values(filters).some(Boolean)} onClick={() => {
            setFilters(EMPTY_FILTERS);
            void load(EMPTY_FILTERS);
          }}><RotateCcw size={14} aria-hidden="true" /> Reset filters</button>
        </div>
        <div className={styles.filterGrid}>
          <label>
            <span>Period</span>
            <select onChange={(e) => setFilter("period", e.target.value)} value={filters.period}>
              <option value="">All periods</option>
              {(listing?.options.periods ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label>
            <span>Campus</span>
            <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All campuses</option>
              {(listing?.options.campuses ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>
            <span>Department</span>
            <select onChange={(e) => setFilter("departmentId", Number(e.target.value) || 0)} value={filters.departmentId}>
              <option value={0}>All departments</option>
              {(listing?.options.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label>
            <span>Employee</span>
            <select onChange={(e) => setFilter("staffId", Number(e.target.value) || 0)} value={filters.staffId}>
              <option value={0}>All employees</option>
              {(listing?.options.staff ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label>
            <span>Payment status</span>
            <select onChange={(e) => setFilter("paymentStatus", e.target.value)} value={filters.paymentStatus}>
              <option value="">All</option>
              {(listing?.options.paymentStatuses ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>
      </section>

      <section className={`${styles.reports} no-print`} id="payroll-reports" aria-labelledby="payroll-report-heading">
        <nav className={styles.reportNav} aria-label="Report views">
          {REPORTS.map(({ name, icon: Icon }) => (
            <button
              aria-pressed={tab === name}
              className={styles.reportTab}
              key={name}
              onClick={() => setTab(name)}
              type="button"
            >
              <Icon size={16} aria-hidden="true" />
              {name}
            </button>
          ))}
        </nav>
        <div className={styles.reportHeading}>
          <span className={styles.reportIcon}><ActiveReportIcon size={20} aria-hidden="true" /></span>
          <div><h2 id="payroll-report-heading">{tab}</h2><p>{activeReport.description}</p></div>
        </div>

      {/* -------- Salary Register -------- */}
      {tab === "Salary Register" ? (
        <div className={styles.reportBody}>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>Period / Employee</th>
                  <th>Base</th>
                  <th>Allow.</th>
                  <th>OT</th>
                  <th>Att. ded.</th>
                  <th>Loan</th>
                  <th>Adj.</th>
                  <th>Arrears</th>
                  <th>Gross</th>
                  <th>Ded.</th>
                  <th>Net</th>
                  <th>Paid / Rem.</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(listing?.register ?? []).length ? (
                  (listing?.register ?? []).map((r) => (
                    <tr key={r.lineId}>
                      <td>
                        <b>{r.employeeName}</b>
                        <small>{r.employeeId} · {r.department}</small>
                        <small>{r.period} · {r.campus}</small>
                      </td>
                      <td>{money(r.baseSalary)}</td>
                      <td>{money(r.allowances)}</td>
                      <td>{money(r.overtime)}</td>
                      <td>{money(r.attendanceDeduction)}</td>
                      <td>{money(r.loanInstallment)}</td>
                      <td>{money(r.manualAdjustment)}</td>
                      <td>{money(r.arrears)}</td>
                      <td><b>{money(r.gross)}</b></td>
                      <td>{money(r.deductions)}</td>
                      <td><b>{money(r.net)}</b></td>
                      <td>
                        <small>paid {money(r.staffPaid)}</small>
                        <small>rem {money(r.remaining)}</small>
                      </td>
                      <td>
                        <span className={r.runStatus === "Paid" ? "dpv-chip dpv-chip-green" : r.runStatus === "Partially Paid" ? "dpv-chip dpv-chip-orange" : "dpv-chip dpv-chip-gray"}>{r.runStatus}</span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr><td colSpan={13}>{listing ? "No salary register rows." : "Loading…"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* -------- Unpaid Salaries -------- */}
      {tab === "Unpaid Salaries" ? (
        <div className={styles.reportBody}>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>Run / Period</th>
                  <th>Campus · Dept</th>
                  <th>Net total</th>
                  <th>Paid</th>
                  <th>Remaining</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(listing?.unpaid ?? []).length ? (
                  (listing?.unpaid ?? []).map((r) => (
                    <tr key={r.runId}>
                      <td><b>#{r.runId}</b><small>{r.period}</small></td>
                      <td><small>{r.campus}</small><small>{r.department}</small></td>
                      <td><b>{money(r.netTotal)}</b></td>
                      <td>{money(r.paidAmount)}</td>
                      <td><b>{money(r.remaining)}</b></td>
                      <td><span className="dpv-chip dpv-chip-orange">{r.status}</span></td>
                    </tr>
                  ))
                ) : (
                  <tr><td colSpan={6}>{listing ? "No unpaid salaries." : "Loading…"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* -------- Deduction Summary -------- */}
      {tab === "Deduction Summary" ? (
        <div className={styles.reportBody}>
          <dl className="svr-infogrid">
            <div><dt>Lines</dt><dd><b>{listing?.deductionSummary.lineCount ?? 0}</b></dd></div>
            <div><dt>Total gross</dt><dd>PKR {money(listing?.deductionSummary.totalGross ?? 0)}</dd></div>
            <div><dt>Attendance deduction</dt><dd>PKR {money(listing?.deductionSummary.attendanceDeduction ?? 0)}</dd></div>
            <div><dt>Loan installment</dt><dd>PKR {money(listing?.deductionSummary.loanInstallment ?? 0)}</dd></div>
            <div><dt>Manual adjustment</dt><dd>PKR {money(listing?.deductionSummary.manualAdjustment ?? 0)}</dd></div>
            <div><dt>Arrears</dt><dd>PKR {money(listing?.deductionSummary.arrears ?? 0)}</dd></div>
            <div><dt>Total deductions</dt><dd><b>PKR {money(listing?.deductionSummary.totalDeductions ?? 0)}</b></dd></div>
            <div><dt>Total net</dt><dd><b>PKR {money(listing?.deductionSummary.totalNet ?? 0)}</b></dd></div>
          </dl>
        </div>
      ) : null}

      {/* -------- Bank/Cash Payout -------- */}
      {tab === "Bank/Cash Payout" ? (
        <div className={styles.reportBody}>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Account</th>
                  <th>Payments</th>
                  <th>Total amount</th>
                </tr>
              </thead>
              <tbody>
                {(listing?.payout ?? []).length ? (
                  (listing?.payout ?? []).map((p, i) => (
                    <tr key={i}>
                      <td>{p.method}</td>
                      <td>{p.accountName || "-"}</td>
                      <td>{p.paymentCount}</td>
                      <td><b>{money(p.totalAmount)}</b></td>
                    </tr>
                  ))
                ) : (
                  <tr><td colSpan={4}>{listing ? "No payouts recorded." : "Loading…"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* -------- Loan Outstanding -------- */}
      {tab === "Loan Outstanding" ? (
        <div className={styles.reportBody}>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>Loan / Employee</th>
                  <th>Amount</th>
                  <th>Principal</th>
                  <th>Disbursed</th>
                  <th>Repaid</th>
                  <th>Remaining</th>
                  <th>Installment</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(listing?.loanOutstanding ?? []).length ? (
                  (listing?.loanOutstanding ?? []).map((l) => (
                    <tr key={l.id}>
                      <td>
                        <b>#{l.id} · {l.employeeName}</b>
                        <small>{l.employeeId} · {l.department}</small>
                      </td>
                      <td>{money(l.amount)}</td>
                      <td>{money(l.principal)}</td>
                      <td>{money(l.disbursed)}</td>
                      <td>{money(l.repaid)}</td>
                      <td><b>{money(l.remaining)}</b></td>
                      <td>{money(l.installmentAmount)}</td>
                      <td><span className="dpv-chip dpv-chip-blue">{l.status}</span></td>
                    </tr>
                  ))
                ) : (
                  <tr><td colSpan={8}>{listing ? "No outstanding loans." : "Loading…"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* -------- Repayment Schedule -------- */}
      {tab === "Repayment Schedule" ? (
        <div className={styles.reportBody}>
          <div className="dpv-table-wrap">
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Loan / Employee</th>
                  <th>Type</th>
                  <th>Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(listing?.schedule ?? []).length ? (
                  (listing?.schedule ?? []).map((s) => (
                    <tr key={s.id}>
                      <td>{s.repaymentDate}</td>
                      <td>
                        <b>#{s.loanId} · {s.employeeName}</b>
                      </td>
                      <td><span className="dpv-chip dpv-chip-gray">{s.repaymentType}</span></td>
                      <td><b>{money(s.amount)}</b></td>
                      <td>
                        <span className={s.status === "Posted" ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-orange"}>{s.status}</span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr><td colSpan={5}>{listing ? "No repayment schedule." : "Loading…"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      </section>
    </section>
  );
}
