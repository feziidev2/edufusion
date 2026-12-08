"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  BadgeCheck,
  Calculator,
  CalendarDays,
  ClipboardList,
  Clock3,
  History,
  Layers3,
  ReceiptText,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import layout from "./salary-increment-view.module.css";
import styles from "./salary-settings-view.module.css";

/**
 * Salary & Loan Management > Salary Settings (PRD).
 *
 *   "Payroll period, pay date, earning/deduction components, working-
 *    day denominator, leave/late rules, rounding, bank export layout,
 *    approvals aur payslip template configure > sample employee
 *    calculation preview > Save Version. Statutory/tax deductions
 *    school ke approved configuration se hon; koi rate hard-code na ho."
 */

type Version = {
  id: number;
  versionNo: string;
  payrollPeriod: string;
  payDateRule: string;
  workingDaysDenominator: number;
  leaveRule: string;
  lateRule: string;
  lateThresholdMinutes: number;
  roundingRule: string;
  bankExportLayout: string;
  approvalRule: string;
  payslipTemplate: string;
  earningComponents: string;
  deductionComponents: string;
  taxMode: string;
  isActive: boolean;
  activatedBy: string;
  activatedAt: string;
  createdBy: string;
  createdAt: string;
};

type Listing = {
  options: {
    payrollPeriods: string[];
    payDateRules: string[];
    roundingRules: string[];
    bankExportLayouts: string[];
    payslipTemplates: string[];
    taxModes: string[];
    leaveRules: string[];
    lateRules: string[];
  };
  versions: Version[];
  userRole: string;
};

const EMPTY_FORM = {
  payrollPeriod: "Monthly",
  payDateRule: "Last working day",
  workingDaysDenominator: "30",
  leaveRule: "Unpaid leave deducts 1 day per absent",
  lateRule: "Late beyond threshold deducts half day",
  lateThresholdMinutes: "15",
  roundingRule: "2 decimals",
  bankExportLayout: "Standard CSV",
  approvalRule: "HR review then finance approve",
  payslipTemplate: "Standard payslip",
  earningComponents: '[{"name":"Basic Salary","code":"BASIC","type":"Earning"},{"name":"House Rent Allowance","code":"HRA","type":"Earning"},{"name":"Medical Allowance","code":"MED","type":"Earning"}]',
  deductionComponents: '[{"name":"Provident Fund","code":"PF","type":"Deduction","rate":"school approved"},{"name":"Income Tax","code":"TAX","type":"Deduction","rate":"school approved slabs"}]',
  taxMode: "School approved slabs",
};

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function componentCount(json: string) {
  try {
    const components: unknown = JSON.parse(json);
    return Array.isArray(components) ? components.length : null;
  } catch {
    return null;
  }
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data;
}

export default function SalarySettingsView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ message: string; isError: boolean } | null>(null);
  const notify = (message: string, isError = false) => setToast({ message, isError });

  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(null), 14000);
    return () => clearTimeout(timeout);
  }, [toast]);

  const [listing, setListing] = useState<Listing | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [versionToDelete, setVersionToDelete] = useState<Version | null>(null);
  const showDeleteDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  /* sample preview inputs */
  const [sampleBase, setSampleBase] = useState("60000");
  const [sampleAllowances, setSampleAllowances] = useState("5000");
  const [sampleAbsent, setSampleAbsent] = useState("0");
  const [sampleLate, setSampleLate] = useState("0");
  const [sampleResult, setSampleResult] = useState<Record<string, number> | null>(null);

  const load = useCallback(async () => {
    try {
      const data = (await api("/api/salary-management/settings")) as Listing;
      setListing(data);
      setError("");
      setSampleResult(null);
      const active = data.versions.find((v) => v.isActive);
      if (active) {
        setForm({
          payrollPeriod: active.payrollPeriod,
          payDateRule: active.payDateRule,
          workingDaysDenominator: String(active.workingDaysDenominator),
          leaveRule: active.leaveRule,
          lateRule: active.lateRule,
          lateThresholdMinutes: String(active.lateThresholdMinutes),
          roundingRule: active.roundingRule,
          bankExportLayout: active.bankExportLayout,
          approvalRule: active.approvalRule,
          payslipTemplate: active.payslipTemplate,
          earningComponents: active.earningComponents,
          deductionComponents: active.deductionComponents,
          taxMode: active.taxMode,
        });
      } else {
        setForm(EMPTY_FORM);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The settings could not be loaded.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const setField = (key: keyof typeof EMPTY_FORM, value: string) => {
    setSampleResult(null);
    setForm((p) => ({ ...p, [key]: value }));
  };

  const save = async () => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/settings", {
        method: "POST",
        body: JSON.stringify({ kind: "save", ...form }),
      })) as { message?: string; versionNo?: string };
      notify(data.message || "Version saved.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The settings could not be saved.", true);
    } finally {
      setBusy(false);
    }
  };

  const activate = async (versionId: number) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/settings", {
        method: "POST",
        body: JSON.stringify({ kind: "activate", versionId }),
      })) as { message?: string };
      notify(data.message || "Activated.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The version could not be activated.", true);
    } finally {
      setBusy(false);
    }
  };

  const runPreview = async () => {
    setSampleResult(null);
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/settings", {
        method: "POST",
        body: JSON.stringify({
          kind: "preview",
          baseSalary: Number(sampleBase),
          allowances: Number(sampleAllowances),
          workingDaysDenominator: Number(form.workingDaysDenominator),
          absentDays: Number(sampleAbsent),
          lateDays: Number(sampleLate),
          lateThresholdMinutes: Number(form.lateThresholdMinutes),
        }),
      })) as { sample: Record<string, number> };
      setSampleResult(data.sample);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The preview could not be loaded.", true);
    } finally {
      setBusy(false);
    }
  };

  const deleteVersion = async (version: Version, reason: string) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/settings", {
        method: "POST",
        body: JSON.stringify({ kind: "delete", versionId: version.id, isActive: version.isActive, reason }),
      })) as { message: string };
      notify(data.message);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The version could not be deleted.", true);
    } finally {
      setBusy(false);
    }
  };

  const isAdmin = listing?.userRole === "admin";
  const versions = listing?.versions ?? [];
  const active = versions.find((version) => version.isActive);
  const earningCount = active ? componentCount(active.earningComponents) : null;
  const deductionCount = active ? componentCount(active.deductionComponents) : null;
  const summary = [
    { label: "Settings versions", value: versions.length, detail: "All saved configurations", Icon: History, tone: layout.blue },
    { label: "Active versions", value: versions.filter((version) => version.isActive).length, detail: "In use for payroll", Icon: BadgeCheck, tone: layout.mint },
    { label: "Drafts", value: versions.filter((version) => !version.isActive).length, detail: "Available for activation", Icon: ClipboardList, tone: layout.amber },
    { label: "Pay components", value: earningCount === null || deductionCount === null ? null : earningCount + deductionCount, detail: "Earnings and deductions in use", Icon: Layers3, tone: layout.violet },
  ];

  return (
    <section className={`${layout.page} ${styles.page}`}>
      <header className={`${layout.hero} ${styles.hero}`}>
        <div>
          <p className={layout.eyebrow}><Settings2 size={15} aria-hidden="true" />{page.module}</p>
          <h1>{page.title}</h1>
          <p className={layout.intro}>Set the payroll schedule, attendance rules, and pay components. Try a sample calculation before saving a new version.</p>
          <div className={layout.heroActions}>
            <a className={layout.startButton} href="#salary-settings-config"><ArrowDown size={15} aria-hidden="true" /> Configure payroll</a>
            <a className={layout.refreshButton} href="#salary-settings-sample"><Calculator size={15} aria-hidden="true" /> Sample calculation</a>
            <button className={layout.refreshButton} disabled={busy} onClick={() => void load()} type="button">
              <RefreshCw size={15} aria-hidden="true" /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.activeCard}>
          <span className={styles.activeIcon}><ReceiptText size={22} aria-hidden="true" /></span>
          <span>Active configuration</span>
          <strong>{active?.versionNo ?? (listing ? "None active" : "—")}</strong>
          {active ? <small>{active.payrollPeriod} · {active.payDateRule}</small> : null}
        </div>
      </header>

      <section className={layout.metrics} aria-label="Settings summary">
        {summary.map(({ label, value, detail, Icon, tone }) => (
          <article className={layout.metric} key={label}>
            <span className={`${layout.metricIcon} ${tone}`}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{listing ? value ?? "—" : "—"}</strong>
              <small>{detail}</small>
            </div>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? (
        <div className={`form-message ${toast.isError ? "error" : "saved"} ${layout.notice}`} role={toast.isError ? "alert" : "status"}>
          {toast.message}
        </div>
      ) : null}

      <section aria-labelledby="salary-settings-config" className={layout.panel + " no-print"}>
        <div className={layout.sectionTitle}>
          <span className={layout.sectionIcon}><Settings2 size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="salary-settings-config" tabIndex={-1}>Payroll configuration</h2>
            <p>Save your changes as a draft. An administrator can activate it from version history.</p>
          </div>
        </div>
        <div className={styles.configGrid}>
          <fieldset className={styles.settingGroup} disabled={busy || !listing}>
            <legend><CalendarDays size={16} aria-hidden="true" /> Pay schedule</legend>
            <div className={layout.fields + " " + styles.groupFields}>
              <label>
                <span>Payroll period</span>
                <select onChange={(e) => setField("payrollPeriod", e.target.value)} value={form.payrollPeriod}>
                  {(listing?.options.payrollPeriods ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label>
                <span>Pay date rule</span>
                <select onChange={(e) => setField("payDateRule", e.target.value)} value={form.payDateRule}>
                  {(listing?.options.payDateRules ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label>
                <span>Working-day denominator</span>
                <input onChange={(e) => setField("workingDaysDenominator", e.target.value)} type="number" value={form.workingDaysDenominator} />
              </label>
              <label>
                <span>Rounding</span>
                <select onChange={(e) => setField("roundingRule", e.target.value)} value={form.roundingRule}>
                  {(listing?.options.roundingRules ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
            </div>
          </fieldset>
          <fieldset className={styles.settingGroup} disabled={busy || !listing}>
            <legend><Clock3 size={16} aria-hidden="true" /> Attendance rules</legend>
            <div className={layout.fields + " " + styles.groupFields}>
              <label>
                <span>Leave rule</span>
                <select onChange={(e) => setField("leaveRule", e.target.value)} value={form.leaveRule}>
                  {(listing?.options.leaveRules ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label>
                <span>Late rule</span>
                <select onChange={(e) => setField("lateRule", e.target.value)} value={form.lateRule}>
                  {(listing?.options.lateRules ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label>
                <span>Late threshold (minutes)</span>
                <input onChange={(e) => setField("lateThresholdMinutes", e.target.value)} type="number" value={form.lateThresholdMinutes} />
              </label>
            </div>
          </fieldset>
          <fieldset className={styles.settingGroup + " " + styles.wideGroup} disabled={busy || !listing}>
            <legend><ReceiptText size={16} aria-hidden="true" /> Payslips, exports, and approvals</legend>
            <div className={layout.fields + " " + styles.outputFields}>
              <label>
                <span>Payslip template</span>
                <select onChange={(e) => setField("payslipTemplate", e.target.value)} value={form.payslipTemplate}>
                  {(listing?.options.payslipTemplates ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label>
                <span>Bank export layout</span>
                <select onChange={(e) => setField("bankExportLayout", e.target.value)} value={form.bankExportLayout}>
                  {(listing?.options.bankExportLayouts ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label>
                <span>Approval rule</span>
                <input onChange={(e) => setField("approvalRule", e.target.value)} type="text" value={form.approvalRule} />
              </label>
            </div>
          </fieldset>
          <fieldset className={styles.settingGroup + " " + styles.wideGroup} disabled={busy || !listing}>
            <legend><Layers3 size={16} aria-hidden="true" /> Pay components and tax</legend>
            <div className={layout.fields + " " + styles.groupFields}>
              <label>
                <span>Earning components (JSON)</span>
                <textarea onChange={(e) => setField("earningComponents", e.target.value)} rows={4} value={form.earningComponents} />
              </label>
              <label>
                <span>Deduction components (JSON)</span>
                <textarea onChange={(e) => setField("deductionComponents", e.target.value)} rows={4} value={form.deductionComponents} />
              </label>
              <label>
                <span>Tax mode</span>
                <select onChange={(e) => setField("taxMode", e.target.value)} value={form.taxMode}>
                  {(listing?.options.taxModes ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <p className={styles.policyNote}><ShieldCheck size={16} aria-hidden="true" /> Use school-approved rates for statutory and tax deductions.</p>
            </div>
          </fieldset>
        </div>
        <div className={layout.actions}>
          <button className="btn primary" disabled={busy || !listing} onClick={() => void save()} type="button">
            <Save size={14} aria-hidden="true" /> Save draft version
          </button>
        </div>
      </section>

      <section aria-labelledby="salary-settings-sample" className={layout.panel + " no-print"}>
        <div className={layout.sectionTitle}>
          <span className={layout.sectionIcon}><Calculator size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="salary-settings-sample" tabIndex={-1}>Sample payroll calculation</h2>
            <p>Estimate deductions and net pay using sample attendance and the working-day denominator.</p>
          </div>
        </div>
        <div className={layout.fields + " " + styles.sampleFields}>
          <label>
            <span>Base salary (PKR)</span>
            <input disabled={busy} onChange={(e) => { setSampleResult(null); setSampleBase(e.target.value); }} step="0.01" type="number" value={sampleBase} />
          </label>
          <label>
            <span>Allowances (PKR)</span>
            <input disabled={busy} onChange={(e) => { setSampleResult(null); setSampleAllowances(e.target.value); }} step="0.01" type="number" value={sampleAllowances} />
          </label>
          <label>
            <span>Absent days</span>
            <input disabled={busy} onChange={(e) => { setSampleResult(null); setSampleAbsent(e.target.value); }} type="number" value={sampleAbsent} />
          </label>
          <label>
            <span>Late days</span>
            <input disabled={busy} onChange={(e) => { setSampleResult(null); setSampleLate(e.target.value); }} type="number" value={sampleLate} />
          </label>
        </div>
        <div className={layout.actions}>
          <button className="btn primary" disabled={busy || !listing} onClick={() => void runPreview()} type="button">
            <Calculator size={14} aria-hidden="true" /> Calculate sample
          </button>
        </div>
        <div aria-live="polite">
          {sampleResult ? (
            <dl className={styles.sampleResults}>
              <div className={styles.netPay}><dt>Estimated net pay</dt><dd>PKR {money(sampleResult.net)}</dd></div>
              <div><dt>Gross pay</dt><dd>PKR {money(sampleResult.gross)}</dd></div>
              <div><dt>Total deductions</dt><dd>PKR {money(sampleResult.deductions)}</dd></div>
              <div><dt>Daily rate</dt><dd>PKR {money(sampleResult.perDay)}</dd></div>
              <div><dt>Leave deduction</dt><dd>PKR {money(sampleResult.leaveDeduction)}</dd></div>
              <div><dt>Late deduction</dt><dd>PKR {money(sampleResult.lateDeduction)}</dd></div>
            </dl>
          ) : null}
        </div>
      </section>

      <section aria-labelledby="salary-settings-versions" className={layout.panel + " no-print"}>
        <div className={layout.sectionTitle}>
          <span className={layout.sectionIcon}><History size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="salary-settings-versions">Settings version history</h2>
            <p>Review saved configurations and see which version is active.</p>
          </div>
        </div>
        <div aria-label="Salary settings versions" className={layout.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Version</th>
                <th>Period</th>
                <th>Pay date</th>
                <th>Denominator</th>
                <th>Bank layout</th>
                <th>Payslip template</th>
                <th>Tax mode</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {versions.length ? (
                versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>by {v.createdBy} {v.createdAt}</small></td>
                    <td>{v.payrollPeriod}</td>
                    <td>{v.payDateRule}</td>
                    <td>{v.workingDaysDenominator}</td>
                    <td>{v.bankExportLayout}</td>
                    <td>{v.payslipTemplate}</td>
                    <td>{v.taxMode}</td>
                    <td>
                      <span className={v.isActive ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-gray"}>{v.isActive ? "Active" : "Draft"}</span>
                    </td>
                    <td>
                      <div className={styles.versionActions}>
                        {v.isActive ? (
                          <span className="dpv-chip dpv-chip-green"><BadgeCheck size={11} /> Active</span>
                        ) : isAdmin ? (
                          <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void activate(v.id)} type="button">
                            <BadgeCheck size={12} />
                            Activate
                          </button>
                        ) : (
                          <small className="dpv-warn">admin-only</small>
                        )}
                        {isAdmin && (
                          <button
                            aria-label={`Delete version ${v.versionNo}`}
                            className="btn danger dpv-smallbtn"
                            disabled={busy}
                            onClick={() => setVersionToDelete(v)}
                            type="button"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={layout.empty} colSpan={9}>{listing ? "No settings versions yet." : error ? "Settings versions are unavailable." : "Loading settings versions…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {versionToDelete && (
        <dialog
          aria-labelledby="delete-salary-version-title"
          className={styles.deleteDialog}
          onClose={() => setVersionToDelete(null)}
          ref={showDeleteDialog}
        >
          <form
            className="xml-modal form-modal"
            onSubmit={(event) => {
              event.preventDefault();
              const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
              if (!reason) return;
              event.currentTarget.closest("dialog")?.close();
              void deleteVersion(versionToDelete, reason);
            }}
          >
            <div className="xml-modal-head">
              <div>
                <h2 id="delete-salary-version-title">Delete {versionToDelete.versionNo}?</h2>
                {versionToDelete.isActive && <p>No configuration will be active until you activate another version.</p>}
              </div>
            </div>
            <div className="form-modal-body student-form">
              <label>
                Reason for deletion
                <textarea name="reason" maxLength={255} required rows={3} />
              </label>
            </div>
            <div className="xml-modal-foot">
              <button className="btn secondary" onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">Cancel</button>
              <button className="btn danger" type="submit">Delete version</button>
            </div>
          </form>
        </dialog>
      )}
    </section>
  );
}
