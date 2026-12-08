"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowDownRight,
  BadgeCheck,
  Banknote,
  ChevronDown,
  ClipboardList,
  History,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  TrendingDown,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./salary-increment-view.module.css";

/**
 * Salary & Loan Management > Generate Salary Decrement (By Amount) (PRD).
 *
 *   "Same process with fixed amount > affected component aur net impact
 *    show > approve > future version. Retroactive correction explicit
 *    adjustment route se; approved payroll overwrite na ho."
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
  baseForDecrement: number;
  decrement: number;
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

type Listing = { options: { staff: StaffOpt[] }; versions: Version[]; userRole: string };

function money(value: number) {
  return (Number(value) || 0).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error((data as { error?: string }).error || "Request failed."), { payload: data });
  return data;
}

export default function DecrementAmountView({ page }: { page: PageSpec }) {
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ message: string; isError: boolean } | null>(null);
  const notify = (message: string, isError = false) => setToast({ message, isError });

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
      const data = (await api("/api/salary-management/decrement-amount")) as Listing;
      setListing(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The decrement screen could not be loaded.");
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
    if (!selected.length) { notify("Select at least one employee.", true); return; }
    if (!amount || Number(amount) <= 0) { notify("Enter a fixed amount greater than zero.", true); return; }
    if (!reason.trim()) { notify("Enter a reason for the reduction.", true); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/decrement-amount", {
        method: "POST",
        body: JSON.stringify({ kind: "preview", staffIds: selected, amount: Number(amount), appliedOn, effectiveDate, reason }),
      })) as { rows: PreviewRow[] };
      setPreview(data);
      notify(`Preview loaded for ${data.rows.length} employee(s).`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The preview could not be loaded.", true);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!preview) { notify("Run the preview first.", true); return; }
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/decrement-amount", {
        method: "POST",
        body: JSON.stringify({ kind: "save", staffIds: selected, amount: Number(amount), appliedOn, effectiveDate, reason }),
      })) as { message?: string };
      notify(data.message || "Draft saved.");
      setPreview(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The decrement could not be saved.", true);
    } finally {
      setBusy(false);
    }
  };

  const approve = async (versionIds: number[]) => {
    setBusy(true);
    try {
      const data = (await api("/api/salary-management/decrement-amount", {
        method: "POST",
        body: JSON.stringify({ kind: "approve", versionIds }),
      })) as { message?: string };
      notify(data.message || "Approved.");
      setPreview(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The approval could not be completed.", true);
    } finally {
      setBusy(false);
    }
  };

  const isAdmin = listing?.userRole === "admin";
  const staff = listing?.options.staff ?? [];
  const versions = listing?.versions ?? [];
  const summary = [
    { label: "Employees", value: staff.length, detail: "Active or on probation", Icon: Users, tone: styles.blue },
    { label: "Draft versions", value: versions.filter((v) => v.status === "Draft").length, detail: "Awaiting approval", Icon: ClipboardList, tone: styles.amber },
    { label: "Approved", value: versions.filter((v) => v.status === "Approved").length, detail: "Applied to salary structure", Icon: BadgeCheck, tone: styles.mint },
    { label: "Total versions", value: versions.length, detail: "All fixed-amount reductions", Icon: History, tone: styles.violet },
  ];

  return (
    <section className={`${styles.page} ${styles.decrement} ${styles.decrementAmount}`}>
      <header className={styles.hero}>
        <div>
          <p className={styles.eyebrow}><TrendingDown size={15} aria-hidden="true" />{page.module}</p>
          <h1>Salary Decrement <span>by Amount</span></h1>
          <p className={styles.intro}>Preview a fixed PKR reduction for selected employees before saving a draft for approval.</p>
          <div className={styles.heroActions}>
            <a className={styles.startButton} href="#decrement-amount"><ArrowDown size={15} aria-hidden="true" /> Set up decrement</a>
            <button className={styles.refreshButton} disabled={busy} onClick={() => { setPreview(null); void load(); }} type="button">
              <RefreshCw size={15} aria-hidden="true" /> Refresh
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}><TrendingDown size={90} strokeWidth={1.1} /></div>
          <span className={styles.artBadge}><Banknote size={31} strokeWidth={1.7} /></span>
        </div>
      </header>

      <section className={styles.metrics} aria-label="Decrement summary">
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
      {toast ? (
        <div className={`form-message ${toast.isError ? "error" : "saved"} ${styles.notice}`} role={toast.isError ? "alert" : "status"}>
          {toast.message}
        </div>
      ) : null}

      <section aria-labelledby="decrement-setup" className={`${styles.panel} no-print`}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><SlidersHorizontal size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="decrement-setup">Decrement setup</h2>
            <p>Set the PKR reduction for each selected employee.</p>
          </div>
        </div>
        <div className={styles.fields}>
          <label>
            <span>Fixed amount (PKR) *</span>
            <input disabled={busy} id="decrement-amount" onChange={(e) => { setPreview(null); setAmount(e.target.value); }} placeholder="e.g. 2000" step="0.01" type="number" value={amount} />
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
            <input disabled={busy} onChange={(e) => { setPreview(null); setReason(e.target.value); }} placeholder="e.g. Salary structure review" type="text" value={reason} />
          </label>
        </div>
        <details className={styles.policy}>
          <summary><ShieldCheck size={16} aria-hidden="true" /> Payroll and approval rules <ChevronDown size={15} aria-hidden="true" /></summary>
          <p>A reduction can apply to base or total salary. The preview blocks reductions that would make a salary component negative. Drafts require administrator approval. Approved reductions apply to future payroll runs, with authorized backdated recoveries included in the next run. Use Manage Salaries for corrections to paid payroll and payroll deductions for loan repayments or one-off penalties.</p>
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
            Preview salary changes <ArrowDownRight size={16} aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* -------- preview -------- */}
      {preview ? (
        <section aria-labelledby="decrement-preview" className={`${styles.panel} no-print`}>
          <div className={styles.sectionHeader}>
            <div className={styles.sectionTitle}>
              <span className={styles.sectionIcon}><TrendingDown size={19} aria-hidden="true" /></span>
              <div>
                <h2 id="decrement-preview">Salary change preview</h2>
                <p>PKR {money(Number(amount))} per employee on {appliedOn === "Base" ? "base salary" : "total salary"} · Effective {effectiveDate} · Amounts in PKR</p>
              </div>
            </div>
            <div className={styles.impact}>
              <span>Total monthly reduction</span>
              <strong>PKR {money(Math.abs(preview.rows.reduce((total, row) => total + row.delta, 0)))}</strong>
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
                  <th>Affected component</th>
                  <th>Salary basis</th>
                  <th>Decrement</th>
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
                    <td>{r.appliedOn === "Base" ? "Base salary" : "Allowances"}</td>
                    <td>{money(r.baseForDecrement)}</td>
                    <td><b>{money(r.decrement)}</b></td>
                    <td className={r.appliedOn === "Base" ? styles.changedComponent : undefined}>{money(r.newBase)}</td>
                    <td className={r.appliedOn === "Total" ? styles.changedComponent : undefined}>{money(r.newAllowances)}</td>
                    <td><b>{money(r.newTotal)}</b></td>
                    <td><b className={styles.delta}>{money(r.delta)}</b></td>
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
      <section aria-labelledby="decrement-versions" className={`${styles.panel} no-print`}>
        <div className={styles.sectionTitle}>
          <span className={styles.sectionIcon}><History size={19} aria-hidden="true" /></span>
          <div>
            <h2 id="decrement-versions">Decrement versions</h2>
            <p>Review saved drafts and approved fixed-amount reductions.</p>
          </div>
        </div>
        <div aria-label="Decrement version history" className={styles.tableWrap} role="region" tabIndex={0}>
          <table className="dpv-table">
            <thead>
              <tr>
                <th>Version / Employee</th>
                <th>Effective date</th>
                <th>Applied on</th>
                <th>Decrement (PKR)</th>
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
                <tr><td className={styles.empty} colSpan={9}>{listing ? "No decrement versions yet." : error ? "Decrement versions are unavailable." : "Loading decrement versions…"}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}
