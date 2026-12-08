"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  CalendarClock,
  ClipboardList,
  RefreshCw,
  Send,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./student-vouchers-view.module.css";
import salaryStyles from "./generate-salary-view.module.css";

/**
 * Salary & Loan Management > Generate Salary (PRD).
 *
 *   "Month, campus, department/employees select > effective base
 *    salary, allowances, approved attendance deductions, overtime,
 *    loan installments aur manual approved adjustments load >
 *    per-staff gross/deductions/net preview. Missing attendance/rates
 *    flag > Generate Draft Payroll > HR review > finance approve.
 *    Unique employee+period rule duplicate payroll roke."
 */

type Structure = { baseSalary: number; allowances: number; deductionRate: number; overtimeRate: number; isActive: boolean } | null;

type StaffRow = {
  id: number;
  employeeId: string;
  name: string;
  departmentId: number | null;
  departmentName: string;
  designation: string;
  campus: string;
  status: string;
  structure: Structure;
};

type PreviewRow = {
  staffId: number;
  employeeId: string;
  name: string;
  department: string;
  baseSalary: number;
  allowances: number;
  overtime: number;
  overtimeRate: number;
  attendanceDeduction: number;
  loanInstallment: number;
  manualAdjustment: number;
  arrears: number;
  gross: number;
  deductions: number;
  net: number;
  absentDays: number;
  halfDays: number;
  lateDays: number;
  presentDays: number;
  totalMarked: number;
  hasAttendance: boolean;
  hasStructure: boolean;
  flags: string;
};

type Run = {
  id: number;
  period: string;
  campus: string;
  departmentId: number | null;
  departmentName: string;
  status: string;
  generatedBy: string;
  generatedAt: string;
  approvedBy: string;
  approvedAt: string;
  lineCount: number;
  netTotal: number;
};

type Listing = {
  options: {
    departments: { id: number; name: string; code: string; campus: string }[];
    staff: StaffRow[];
    periods: string[];
    campuses: string[];
    runs: Run[];
  };
  userRole: string;
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data;
}

function statusChip(status: string) {
  if (status === "Approved") return "dpv-chip dpv-chip-green";
  if (status === "HR Review") return "dpv-chip dpv-chip-blue";
  if (status === "Posted") return "dpv-chip dpv-chip-purple";
  return "dpv-chip dpv-chip-orange";
}

export default function GenerateSalaryView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 14000);
  };

  const [listing, setListing] = useState<Listing | null>(null);
  const [campus, setCampus] = useState("Main Campus");
  const [period, setPeriod] = useState("");
  const [departmentId, setDepartmentId] = useState(0);
  const [adjustments, setAdjustments] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ rows: PreviewRow[]; totals: Record<string, number>; daysInMonth: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const listingRequest = useRef(0);
  const runs = listing?.options.runs ?? [];

  const load = useCallback(async () => {
    const request = ++listingRequest.current;
    setLoading(true);
    try {
      const data = (await api(`/api/salary-management/generate?campus=${encodeURIComponent(campus)}&departmentId=${departmentId}`, { cache: "no-store" })) as Listing;
      if (request !== listingRequest.current) return;
      setListing(data);
      setPeriod((current) => current || data.options.periods[0] || "");
      setError("");
    } catch (err) {
      if (request === listingRequest.current) setError(err instanceof Error ? err.message : "The salary screen could not be loaded.");
    } finally {
      if (request === listingRequest.current) setLoading(false);
    }
  }, [campus, departmentId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const staffFiltered = listing?.options.staff.filter((s) => s.campus === campus && (!departmentId || s.departmentId === departmentId)) ?? [];
  const previewStale = Boolean(preview?.rows.some((row) => Number(adjustments[row.staffId] ?? row.manualAdjustment) !== row.manualAdjustment));
  const previewHeading = useRef<HTMLHeadingElement | null>(null);
  const previewButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  const clearPreview = () => {
    setPreview(null);
    setAdjustments({});
  };

  const runPreview = async () => {
    if (!period) { notify("Choose the payroll month."); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/generate", {
        method: "POST",
        body: JSON.stringify({ kind: "preview", period, campus, departmentId, adjustments }),
      })) as { rows: PreviewRow[]; totals: Record<string, number>; daysInMonth: number };
      setPreview(data);
      setAdjustments(Object.fromEntries(data.rows.map((row) => [row.staffId, String(row.manualAdjustment)])));
      notify(`Preview loaded for ${data.rows.length} employee(s) - ${period}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The preview could not be loaded.");
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    if (!preview || !preview.rows.length) { notify("Run the preview first."); return; }
    if (previewStale) { notify("Recalculate the preview before generating a draft."); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/generate", {
        method: "POST",
        body: JSON.stringify({
          kind: "generate",
          period,
          campus,
          departmentId: departmentId || null,
          departmentName: listing?.options.departments.find((d) => d.id === departmentId)?.name || "",
          rows: preview.rows,
        }),
      })) as { message?: string };
      notify(data.message || "Draft payroll generated.");
      clearPreview();
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The payroll could not be generated.");
    } finally {
      setBusy(false);
    }
  };

  const move = async (kind: string, run: Run) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/generate", {
        method: "POST",
        body: JSON.stringify({ kind, runId: run.id }),
      })) as { message?: string };
      notify(data.message || "Payroll updated.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The payroll action could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const adjust = (staffId: number, value: string) => {
    setAdjustments((prev) => ({ ...prev, [staffId]: value }));
  };

  const isAdmin = listing?.userRole === "admin";

  const draftCount = runs.filter((r) => r.status === "Draft").length;
  const reviewCount = runs.filter((r) => r.status === "HR Review").length;
  const approvedCount = runs.filter((r) => r.status === "Approved").length;
  const values = listing ? [loading ? "—" : staffFiltered.length, draftCount, reviewCount, approvedCount] : [];
  const metricIcons = [Users, CalendarClock, ClipboardList, BadgeCheck];

  return (
    <section className={`dpv-page ${styles.page} ${salaryStyles.page}`}>
      <header className={`${styles.hero} ${salaryStyles.hero}`}>
        <div>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>{page.title}</h1>
          <p>Review employee pay and deductions before sending a payroll draft for approval.</p>
        </div>
        <ol className={salaryStyles.workflow} aria-label="Payroll approval stages">
          <li><ClipboardList size={17} />Draft payroll</li>
          <li><Users size={17} />HR review</li>
          <li><BadgeCheck size={17} />Finance approval</li>
        </ol>
      </header>

      <section className={styles.metrics} aria-label="Payroll summary">
        {page.metrics.map((metric, index) => {
          const Icon = metricIcons[index];
          return (
            <article className={styles.metric} key={metric.label}>
              <span className={styles.metricIcon} data-tone={metric.tone}><Icon size={18} /></span>
              <div><span>{metric.label}</span><strong>{values[index] ?? "—"}</strong></div>
            </article>
          );
        })}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className="form-message saved" role="status">{toast}</div> : null}

      {/* -------- scope selectors -------- */}
      <section className={styles.register} aria-labelledby="payroll-scope-heading">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><CalendarClock size={19} /></span>
            <div>
              <h2 id="payroll-scope-heading">Payroll scope</h2>
              <p>Choose which employees and pay period to include.</p>
            </div>
          </div>
        </div>
        <div className={`dpv-grid ${styles.filters} ${salaryStyles.filters}`}>
          <label>
            <span>Payroll month *</span>
            <select disabled={busy} onChange={(e) => { setPeriod(e.target.value); clearPreview(); }} value={period}>
              {(listing?.options.periods ?? []).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Campus *</span>
            <select disabled={busy} onChange={(e) => { setCampus(e.target.value); setDepartmentId(0); clearPreview(); }} value={campus}>
              {(listing?.options.campuses ?? ["Main Campus"]).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Department</span>
            <select disabled={busy} onChange={(e) => { setDepartmentId(Number(e.target.value) || 0); clearPreview(); }} value={departmentId}>
              <option value={0}>All departments</option>
              {(listing?.options.departments ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.code})
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className={styles.filterActions}>
          <button className="btn primary" ref={previewButton} disabled={busy || loading || !period || !listing} onClick={() => void runPreview()} type="button">
            Load payroll preview <ArrowRight size={16} />
          </button>
          <small className={salaryStyles.hint}>Review flags and approved manual adjustments before creating a draft.</small>
        </div>
      </section>

      {preview ? (
        <section className={styles.preview} aria-labelledby="salary-preview-heading">
          <div className={styles.sectionHead}>
            <div className={styles.headingGroup}>
              <span className={styles.sectionIcon}><ClipboardList size={19} /></span>
              <div>
                <h2 id="salary-preview-heading" tabIndex={-1} ref={previewHeading}>Payroll preview</h2>
                <p>{period} · {campus} · {preview.rows.length} {preview.rows.length === 1 ? "employee" : "employees"}</p>
              </div>
            </div>
            <button className="btn secondary" disabled={busy} onClick={() => {
              clearPreview();
              previewButton.current?.focus();
            }} type="button">Discard preview</button>
          </div>
          <dl className={salaryStyles.totals} aria-label="Payroll totals">
            <div><dt>Gross pay</dt><dd>PKR {money(preview.totals.gross)}</dd></div>
            <div><dt>Deductions</dt><dd>PKR {money(preview.totals.deductions)}</dd></div>
            <div><dt>Net pay</dt><dd>PKR {money(preview.totals.net)}</dd></div>
          </dl>
          {preview.rows.length ? (
            <details className={salaryStyles.breakdown}>
              <summary>Payroll totals by component</summary>
              <dl className={salaryStyles.components}>
                {[
                  ["Base salary", preview.totals.base],
                  ["Allowances", preview.totals.allowances],
                  ["Overtime", preview.totals.overtime],
                  ["Attendance deductions", preview.totals.attendanceDeduction],
                  ["Loan installments", preview.totals.loanInstallment],
                  ["Manual adjustments", preview.totals.manualAdjustment],
                  ["Arrears", preview.rows.reduce((sum, row) => sum + row.arrears, 0)],
                ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>PKR {money(Number(value))}</dd></div>)}
              </dl>
            </details>
          ) : <p className={salaryStyles.empty}>No employees match this payroll scope.</p>}
          <div className={salaryStyles.employeeGrid}>
            {preview.rows.map((row) => (
              <article className={salaryStyles.employee} key={row.staffId} aria-labelledby={`salary-employee-${row.staffId}`}>
                <div className={salaryStyles.employeeHead}>
                  <div><h3 id={`salary-employee-${row.staffId}`}>{row.name}</h3><small>{row.employeeId}{row.department ? ` · ${row.department}` : ""}</small></div>
                  <strong>PKR {money(row.net)}<small>Net pay</small></strong>
                </div>
                <small className={salaryStyles.attendance}>{row.presentDays} present · {row.absentDays} absent · {row.halfDays} half days · {row.lateDays} late</small>
                <span className={row.flags ? (row.hasAttendance && row.hasStructure ? "dpv-chip dpv-chip-orange" : "dpv-chip dpv-chip-red") : "dpv-chip dpv-chip-green"}>
                  {row.flags || "No flags"}
                </span>
                <dl className={salaryStyles.components}>
                  {[
                    ["Base salary", row.baseSalary], ["Allowances", row.allowances], ["Overtime", row.overtime],
                    ["Arrears", row.arrears], ["Attendance deductions", row.attendanceDeduction], ["Loan installment", row.loanInstallment],
                    ["Gross pay", row.gross], ["Total deductions", row.deductions],
                  ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(Number(value))}</dd></div>)}
                </dl>
                <label className={salaryStyles.adjustment}>
                  <span>Manual adjustment (PKR)</span>
                  <input aria-label={`Manual adjustment for ${row.name}`} disabled={busy} onChange={(e) => adjust(row.staffId, e.target.value)} type="number" step="0.01" value={adjustments[row.staffId] ?? row.manualAdjustment} />
                </label>
              </article>
            ))}
          </div>
          {preview.rows.length ? (
            <div className={styles.filterActions}>
              {previewStale ? (
                <button className="btn secondary" disabled={busy} onClick={() => void runPreview()} type="button">
                  <RefreshCw size={14} />Recalculate preview
                </button>
              ) : null}
              <button className="btn primary" disabled={busy || previewStale} onClick={() => void generate()} type="button">
                <Send size={14} />Generate Draft Payroll
              </button>
              {previewStale ? <small className={salaryStyles.hint} role="status">Recalculate to include the edited adjustments.</small> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* -------- runs register -------- */}
      <section className={styles.register} aria-labelledby="salary-runs-heading">
        <div className={styles.sectionHead}>
          <div className={styles.headingGroup}>
            <span className={styles.sectionIcon}><Users size={19} /></span>
            <div>
              <h2 id="salary-runs-heading">Payroll runs</h2>
              <p>Review drafts and track their approval status.</p>
            </div>
          </div>
          <button className="btn secondary" disabled={loading || busy} onClick={() => void load()} type="button">
            <RefreshCw size={15} />Refresh
          </button>
        </div>
        {runs.length ? (
          <div className={styles.tableWrap} aria-busy={loading}>
            <table className={`dpv-table ${styles.invoiceTable} ${salaryStyles.runTable}`} role="table" aria-label="Payroll run history">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">Run / period</th>
                  <th scope="col" role="columnheader">Campus · department</th>
                  <th scope="col" role="columnheader">Employees</th>
                  <th scope="col" role="columnheader">Net total (PKR)</th>
                  <th scope="col" role="columnheader">Status</th>
                  <th scope="col" role="columnheader">Actions</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
              {
                runs.map((run) => (
                  <tr role="row" key={run.id}>
                    <td role="cell" className={salaryStyles.runIdentity}>
                      <b>#{run.id}</b>
                      <small>{run.period}</small>
                      <small>by {run.generatedBy} {run.generatedAt}</small>
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Campus · department</span>
                      <small>{run.campus}</small>
                      <small>{run.departmentName || "All departments"}</small>
                    </td>
                    <td role="cell"><span className={styles.cellLabel}>Employees</span>{run.lineCount}</td>
                    <td role="cell"><span className={styles.cellLabel}>Net total (PKR)</span><b>{money(run.netTotal)}</b></td>
                    <td role="cell">
                      <span className={styles.cellLabel}>Status</span>
                      <span className={statusChip(run.status)}>{run.status}</span>
                      {run.approvedBy ? <small>approved by {run.approvedBy} {run.approvedAt}</small> : null}
                    </td>
                    <td role="cell" className={styles.actionCell}>
                      <div className="dpv-btnrow">
                        {run.status === "Draft" ? (
                          <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void move("hr-review", run)} type="button">
                            <Send size={12} />
                            HR Review
                          </button>
                        ) : null}
                        {run.status === "HR Review" ? (
                          isAdmin ? (
                            <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void move("finance-approve", run)} type="button">
                              <BadgeCheck size={12} />
                              Finance Approve
                            </button>
                          ) : (
                            <small className="dpv-warn">
                              <AlertTriangle size={12} /> finance approval admin-only
                            </small>
                          )
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              }
              </tbody>
            </table>
          </div>
        ) : (
          <div className={salaryStyles.empty}>
            <CalendarClock size={23} />
            <strong>{loading ? "Loading payroll runs…" : listing ? "No payroll runs yet" : "Payroll runs unavailable"}</strong>
            {listing && !loading ? <span>Generated drafts and their approvals will appear here.</span> : null}
          </div>
        )}
      </section>
    </section>
  );
}
