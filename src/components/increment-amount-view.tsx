"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUpRight,
  BadgeCheck,
  Banknote,
  ChevronDown,
  ClipboardList,
  History,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./salary-increment-view.module.css";

/**
 * Salary & Loan Management > Generate Salary Increment (By Amount) (PRD).
 *
 *   "Employees/components, fixed amount, effective date, reason >
 *    per-employee impact preview > approve > future salary version.
 *    Duplicate batch block; minimum/maximum policy validation if
 *    configured."
 */

type StaffOpt = { id: number; employeeId: string; name: string; campus: string; status: string; structure: { baseSalary: number; allowances: number; isActive: boolean } | null };

type PreviewRow = {
  staffId: number;
  employeeId: string;
  name: string;
  currentBase: number;
  currentAllowances: number;
  currentTotal: number;
  appliedOn: string;
  baseForIncrement: number;
  increment: number;
  newBase: number;
  newAllowances: number;
  newTotal: number;
  delta: number;
};

type Version = {
  id: number;
  staffId: number;
  employeeId: string;
  employeeName: string;
  effectiveDate: string;
  baseSalary: number;
  allowances: number;
  incrementType: string;
  incrementValue: number;
  appliedOn: string;
  reason: string;
  status: string;
  approvedBy: string;
  approvedAt: string;
  createdAt: string;
};

type Listing = { options: { staff: StaffOpt[]; policy: { min: number | null; max: number | null } | null }; versions: Version[]; userRole: string };

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data;
}

export default function IncrementAmountView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const notify = (message: string) => setToast(message);
  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(null), 14000);
    return () => clearTimeout(timeout);
  }, [toast]);

  const [listing, setListing] = useState<Listing | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [amount, setAmount] = useState("");
  const [appliedOn, setAppliedOn] = useState<"Base" | "Total">("Base");
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<{ rows: PreviewRow[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = (await api("/api/salary-management/increment-amount")) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The increment screen could not be loaded.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const toggleSelect = (id: number) => {
    setPreview(null);
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runPreview = async () => {
    if (!selected.length) { notify("Select at least one employee."); return; }
    if (!amount || Number(amount) <= 0) { notify("Fixed amount required."); return; }
    if (!reason.trim()) { notify("Reason required."); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/increment-amount", {
        method: "POST",
        body: JSON.stringify({ kind: "preview", staffIds: selected, amount: Number(amount), appliedOn, effectiveDate, reason }),
      })) as { rows: PreviewRow[] };
      setPreview(data);
      notify(`Preview loaded for ${data.rows.length} employee(s).`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The preview could not be loaded.");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!preview) { notify("Run the preview first."); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/increment-amount", {
        method: "POST",
        body: JSON.stringify({ kind: "save", staffIds: selected, amount: Number(amount), appliedOn, effectiveDate, reason }),
      })) as { message?: string };
      notify(data.message || "Draft saved.");
      setPreview(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The increment could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  const approve = async (versionIds: number[]) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/increment-amount", {
        method: "POST",
        body: JSON.stringify({ kind: "approve", versionIds }),
      })) as { message?: string };
      notify(data.message || "Approved.");
      setPreview(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The approval could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const isAdmin = listing?.userRole === "admin";
  const staff = listing?.options.staff ?? [];
  const versions = listing?.versions ?? [];
  const { min, max } = listing?.options.policy ?? {};
  const summary = [
    { label: "Employees", value: staff.length, detail: "Active or on probation", Icon: Users, tone: styles.blue },
    { label: "Draft versions", value: versions.filter((v) => v.status === "Draft").length, detail: "Awaiting approval", Icon: ClipboardList, tone: styles.amber },
    { label: "Approved", value: versions.filter((v) => v.status === "Approved").length, detail: "Applied to salary structure", Icon: BadgeCheck, tone: styles.mint },
    { label: "Total versions", value: versions.length, detail: "All fixed-amount increments", Icon: History, tone: styles.violet },
  ];

  return (
    <section className={styles.page}>
      <header className={`${styles.hero} ${styles.amountHero}`}>
        <div>
          <p className={styles.eyebrow}><TrendingUp size={15} aria-hidden="true" />{page.module}</p>
          <h1>Salary Increment <span>by Amount</span></h1>
          <p className={styles.intro}>Preview a fixed PKR increase for selected employees, then save a draft for approval.</p>
          <div className={styles.heroActions}>
            <a className={styles.startButton} href="#increment-fixed-amount"><ArrowDown size={15} aria-hidden="true" /> Set up increment</a>
            <button className={styles.refreshButton} disabled={busy} onClick={() => { setPreview(null); void load(); }} type="button">
              <RefreshCw size={15} aria-hidden="true" /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}><TrendingUp size={90} strokeWidth={1.1} /></div>
          <span className={styles.artBadge}><Banknote size={31} strokeWidth={1.7} /></span>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Increment summary">
        {summary.map(({ label, value, detail, Icon, tone }) => (
          <article className={styles.metric} key={label}>
            <span className={`${styles.metricIcon} ${tone}`}><Icon size={19} aria-hidden="true" /></span>
            <div>
              <span>{label}</span>
              <strong>{listing ? value : "—"}</strong>
              <small>{detail}</small>
            </div>
          </article>
        ))}
      </section>

      {error ? <div className="form-message error" role="alert">{error}</div> : null}
      {toast ? <div className={`form-message saved ${styles.notice}`} role="status">{toast}</div> : null}

      <section aria-labelledby="increment-setup" className={`${styles.panel} no-print`}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitle}>
            <span className={styles.sectionIcon}><SlidersHorizontal size={19} aria-hidden="true" /></span>
            <div>
              <h2 id="increment-setup">Increment setup</h2>
              <p>Set the amount each selected employee will receive.</p>
            </div>
          </div>
          {min != null || max != null ? (
            <div className={styles.limits} id="increment-amount-limits">
              <span>Policy limits</span>
              {min != null ? <small>Min PKR {money(min)}</small> : null}
              {max != null ? <small>Max PKR {money(max)}</small> : null}
            </div>
          ) : null}
        </div>
        <div className={styles.fields}>
          <label>
            <span>Fixed amount (PKR) *</span>
            <input aria-describedby={min != null || max != null ? "increment-amount-limits" : undefined} disabled={busy} id="increment-fixed-amount" onChange={(e) => { setPreview(null); setAmount(e.target.value); }} placeholder="e.g. 5000" step="0.01" type="number" value={amount} />
          </label>
          <label>
            <span>Apply on *</span>
            <select disabled={busy} onChange={(e) => { setPreview(null); setAppliedOn(e.target.value as "Base" | "Total"); }} value={appliedOn}>
              <option value="Base">Base salary</option>
              <option value="Total">Total salary (base + allowances)</option>
            </select>
          </label>
          <label>
            <span>Effective date *</span>
            <input disabled={busy} onInput={(e) => { setPreview(null); setEffectiveDate(e.currentTarget.value); }} type="date" value={effectiveDate} />
          </label>
          <label>
            <span>Reason *</span>
            <input disabled={busy} onChange={(e) => { setPreview(null); setReason(e.target.value); }} placeholder="e.g. Annual salary review" type="text" value={reason} />
          </label>
        </div>
        <details className={styles.policy}>
          <summary><ShieldCheck size={16} aria-hidden="true" /> Payroll and approval rules <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>Total salary includes base pay and allowances. Duplicate batches with the same employees, effective date, and reason are blocked. Authorized arrears for backdated increases go into the next payroll. Paid payroll stays unchanged. Drafts require administrator approval.</p>
        </details>
        <div className={styles.employeeHeader}>
          <h3>Select employees</h3>
          <span>{selected.length} selected</span>
        </div>
        <div aria-label="Employees and salary structures" className={styles.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th scope="col"><span className="sr-only">Select employee</span></th>
                <th>Employee</th>
                <th>Base (PKR)</th>
                <th>Allowances (PKR)</th>
                <th>Total (PKR)</th>
                <th>Structure</th>
              </tr>
            </thead>
            <tbody>
              {staff.length ? (
                staff.map((s) => (
                  <tr className={selected.includes(s.id) ? styles.selected : undefined} key={s.id}>
                    <td>
                      <input
                        aria-label={`Select ${s.name} (${s.employeeId})`}
                        checked={selected.includes(s.id)}
                        disabled={busy}
                        onChange={() => toggleSelect(s.id)}
                        type="checkbox"
                      />
                    </td>
                    <td>
                      <b>{s.name}</b>
                      <small>{s.employeeId} · {s.campus}</small>
                    </td>
                    <td>{s.structure ? money(s.structure.baseSalary) : "-"}</td>
                    <td>{s.structure ? money(s.structure.allowances) : "-"}</td>
                    <td>{s.structure ? money(s.structure.baseSalary + s.structure.allowances) : "-"}</td>
                    <td>
                      {s.structure?.isActive ? (
                        <span className="dpv-chip dpv-chip-green">active</span>
                      ) : (
                        <span className="dpv-chip dpv-chip-gray">no structure</span>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={styles.empty} colSpan={6}>{listing ? "No eligible employees found." : error ? "Employees are unavailable." : "Loading employees…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className={styles.actions}>
          <button className="btn primary" disabled={busy || !listing} onClick={() => void runPreview()} type="button">
            Preview salary changes <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* -------- preview -------- */}
      {preview ? (
        <section aria-labelledby="increment-preview" className={`${styles.panel} no-print`}>
          <div className={styles.sectionHeader}>
            <div className={styles.sectionTitle}>
              <span className={styles.sectionIcon}><TrendingUp size={19} aria-hidden="true" /></span>
              <div>
                <h2 id="increment-preview">Salary change preview</h2>
                <p>PKR {money(Number(amount))} per employee on {appliedOn === "Base" ? "base salary" : "total salary"} · Effective {effectiveDate} · Amounts in PKR</p>
              </div>
            </div>
            <div className={styles.impact}>
              <span>Total monthly increase</span>
              <strong>PKR {money(preview.rows.reduce((total, row) => total + row.delta, 0))}</strong>
            </div>
          </div>
          <div aria-label="Current and proposed salary amounts" className={styles.tableWrap} role="region" tabIndex={0}>
            <table className="dpv-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Current base</th>
                  <th>Current allow.</th>
                  <th>Current total</th>
                  <th>Applied on</th>
                  <th>Base for increment</th>
                  <th>Increment</th>
                  <th>New base</th>
                  <th>New allow.</th>
                  <th>New total</th>
                  <th>Delta</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.staffId}>
                    <td><b>{r.name}</b><small>{r.employeeId}</small></td>
                    <td>{money(r.currentBase)}</td>
                    <td>{money(r.currentAllowances)}</td>
                    <td>{money(r.currentTotal)}</td>
                    <td>{r.appliedOn}</td>
                    <td>{money(r.baseForIncrement)}</td>
                    <td><b>{money(r.increment)}</b></td>
                    <td>{money(r.newBase)}</td>
                    <td>{money(r.newAllowances)}</td>
                    <td><b>{money(r.newTotal)}</b></td>
                    <td><b className={styles.delta}>+{money(r.delta)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.actions}>
            <button className="btn primary" disabled={busy} onClick={() => void save()} type="button">
              <Save size={14} />
              Save draft version
            </button>
            <button className="btn secondary" onClick={() => setPreview(null)} type="button">Discard</button>
          </div>
        </section>
      ) : null}

      {/* -------- versions register -------- */}
      <section aria-labelledby="increment-versions" className={`${styles.panel} no-print`}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><History size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="increment-versions">Increment versions</h2>
            <p>Review saved drafts and approved fixed-amount increases.</p>
          </div>
        </div>
        <div aria-label="Increment version history" className={styles.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Version / Employee</th>
                <th>Effective date</th>
                <th>Applied on</th>
                <th>Increment (PKR)</th>
                <th>New base (PKR)</th>
                <th>New allowances (PKR)</th>
                <th>Reason</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {versions.length ? (
                versions.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <b>#{v.id} · {v.employeeName}</b>
                      <small>{v.employeeId}</small>
                    </td>
                    <td>{v.effectiveDate}</td>
                    <td>{v.appliedOn}</td>
                    <td><b>{money(v.incrementValue)}</b></td>
                    <td>{money(v.baseSalary)}</td>
                    <td>{money(v.allowances)}</td>
                    <td><small>{v.reason}</small></td>
                    <td>
                      <span className={v.status === "Approved" ? "dpv-chip dpv-chip-green" : "dpv-chip dpv-chip-orange"}>{v.status}</span>
                      {v.approvedBy ? <small>by {v.approvedBy}</small> : null}
                    </td>
                    <td>
                      {v.status === "Draft" && isAdmin ? (
                        <button className="btn primary dpv-smallbtn" disabled={busy} onClick={() => void approve([v.id])} type="button">
                          <BadgeCheck size={12} />
                          Approve
                        </button>
                      ) : v.status === "Draft" ? (
                        <small className="dpv-warn">admin-only</small>
                      ) : (
                        <span className="dpv-chip dpv-chip-green">
                          <BadgeCheck size={11} /> approved
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td className={styles.empty} colSpan={9}>{listing ? "No increment versions yet." : error ? "Increment versions are unavailable." : "Loading increment versions…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}
