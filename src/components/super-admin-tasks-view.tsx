"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Layers,
  Play,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./super-admin-tasks-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type Task = {
  id: number; taskNo: string; scopeType: string; schoolId: number | null; campusId: number | null; action: string; status: string; impactPreview: string; reason: string; createdBy: string; createdAt: string; approvedBy: string; approvedAt: string; executedBy: string; executedAt: string; resultDetail: string;
};

const ACTIONS = [
  { value: "school.create", label: "School create" },
  { value: "school.suspend", label: "School suspend" },
  { value: "plan.entitlements", label: "Plan / module entitlements" },
  { value: "service.health", label: "Service health" },
  { value: "jobs.failed_retry", label: "Failed background jobs retry" },
  { value: "tenant.setup", label: "Tenant setup" },
  { value: "support.session", label: "Support session" },
];

function formatStamp(raw: string) {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString(undefined, { day: "2-digit", month: "short" }) + ", " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export default function SuperAdminTasksView({ page }: { page: PageSpec }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [scopeType, setScopeType] = useState("school");
  const [action, setAction] = useState("school.create");
  const [schoolId, setSchoolId] = useState("");
  const [campusId, setCampusId] = useState("");
  const [reason, setReason] = useState("");
  const [impactPreview, setImpactPreview] = useState("");

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/super-admin-tasks", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Super admin tasks could not be loaded.");
      const d = payload as { tasks: Task[]; userRole: string };
      setTasks(d.tasks);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Super admin tasks could not be loaded."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/super-admin-tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
    return payload;
  };

  const create = async () => {
    if (!action) { setError("Choose an action for the task."); return; }
    setCreating(true);
    setError("");
    try {
      const payload = await act({ kind: "create", scopeType, action, schoolId, campusId, reason, impactPreview });
      notify(String((payload as { message?: string }).message || "Task created."));
      setSchoolId(""); setCampusId(""); setReason(""); setImpactPreview("");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Task creation failed."); }
    finally { setCreating(false); }
  };

  const approve = async (id: number) => {
    setBusyId(id);
    setError("");
    try {
      const p = await act({ kind: "approve", id });
      notify(String((p as { message?: string }).message));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Approve failed."); }
    finally { setBusyId(null); }
  };

  const execute = async (id: number) => {
    setBusyId(id);
    setError("");
    try {
      const p = await act({ kind: "execute", id });
      notify(String((p as { message?: string }).message));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Execute failed."); }
    finally { setBusyId(null); }
  };

  const pending = tasks.filter((t) => t.status === "Pending").length;
  const approved = tasks.filter((t) => t.status === "Approved").length;
  const executed = tasks.filter((t) => t.status === "Executed").length;
  const failed = tasks.filter((t) => t.status === "Failed").length;
  const metrics = [
    { label: "Tasks raised", value: String(tasks.length), icon: ClipboardList },
    { label: "Pending approval", value: String(pending), icon: ClipboardCheck },
    { label: "Executed", value: String(executed), icon: CheckCircle2 },
    { label: "Failed", value: String(failed), icon: AlertTriangle },
  ];

  const pillClass = (status: string) =>
    status === "Executed" ? styles.pillExecuted
      : status === "Failed" ? styles.pillFailed
        : status === "Approved" ? styles.pillApproved
          : styles.pillPending;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Layers size={17} /> {page.module}</p>
          <h1>Super admin platform tasks</h1>
          <p>
            Raise elevated multi-school operations — school create/suspend, entitlements, service health, failed job
            retries, tenant setup and support sessions — through an approve-then-execute flow with full audit.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#sa-request">Request a task <ClipboardList size={15} /></a>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><Layers size={44} /></div>
          <span><ShieldCheck size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Task totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.statusRow} style={{ borderRadius: 12 }}>
        <ShieldCheck size={19} />
        <span className={styles.statusText}>
          <b>Multi-school platform controls.</b> Suspension never deletes tenant data. Support sessions are time-limited,
          reason-based and fully audited — no silent impersonation. Failed bulk job retries are idempotent. Single-school
          deployments limit this menu to owner/system maintenance.
        </span>
        <span className={`${styles.tag} ${pending ? styles.tagAmber : styles.tagGreen}`}>
          {loading ? "Checking…" : pending ? `${pending} awaiting approval` : "Nothing pending"}
        </span>
      </div>

      {error ? (
        <div className={styles.notice} role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      {toast ? (
        <div className={styles.toast} role="status">
          <span>{toast}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}

      {/* ------------------------------------------------- request a task */}
      <div className={styles.panel} id="sa-request">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Request a task</h2>
              <p>Every task is created as Pending — execution only happens after approval.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagSlate}`}><Building2 size={12} /> {scopeType} scope</span>
            <span className={`${styles.tag} ${styles.tagAmber}`}>Needs approval</span>
          </div>
        </div>
        <div className={styles.grid}>
          <label className={styles.field}>
            <span>Scope</span>
            <select onChange={(e) => { setScopeType(e.target.value); if (e.target.value === "platform") { setSchoolId(""); setCampusId(""); } }} value={scopeType}>
              <option value="school">School</option>
              <option value="campus">Campus</option>
              <option value="platform">Platform</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Action</span>
            <select onChange={(e) => setAction(e.target.value)} value={action}>
              {ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
          </label>
          {scopeType === "school" || scopeType === "campus" ? (
            <label className={styles.field}>
              <span>School ID</span>
              <input onChange={(e) => setSchoolId(e.target.value)} type="number" min={1} value={schoolId} placeholder="e.g. 1" />
              {scopeType === "campus" ? <span className={styles.fieldHint}>Required for campus scope.</span> : null}
            </label>
          ) : null}
          {scopeType === "campus" ? (
            <label className={styles.field}>
              <span>Campus ID</span>
              <input onChange={(e) => setCampusId(e.target.value)} type="number" min={1} value={campusId} placeholder="e.g. 2" />
            </label>
          ) : null}
          <label className={`${styles.field} ${styles.gridWide}`}>
            <span>Impact preview</span>
            <textarea onChange={(e) => setImpactPreview(e.target.value)} rows={2} value={impactPreview} placeholder="What will change once this executes?" />
          </label>
          <label className={`${styles.field} ${styles.gridWide}`}>
            <span>Reason</span>
            <textarea onChange={(e) => setReason(e.target.value)} rows={2} value={reason} placeholder="Why this elevated operation is needed" />
          </label>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <ShieldCheck size={13} />
            Task is audited end-to-end: created → approved → executed, with tenant data never deleted on suspension.
          </span>
          <div className={styles.btnRow}>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={creating || !action} onClick={() => void create()} type="button">
              <ShieldCheck size={14} />
              {creating ? "Creating…" : "Create task"}
            </button>
          </div>
        </div>
      </div>

      {/* -------------------------------------------------- task ledger */}
      <div className={styles.panel} id="sa-ledger">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Task ledger</h2>
              <p>Approve pending requests, then execute approved ones — every step is stamped.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagAmber}`}>{pending} pending</span>
            <span className={`${styles.tag} ${styles.tagPurple}`}>{approved} approved</span>
            <span className={`${styles.tag} ${styles.tagGreen}`}>{executed} executed</span>
            {failed ? <span className={`${styles.tag} ${styles.tagRed}`}>{failed} failed</span> : null}
          </div>
        </div>
        {tasks.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Task</th><th>Scope</th><th>Action</th><th>Impact preview</th><th>Timeline</th><th>Status</th><th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr className={t.status === "Executed" ? styles.executedRow : t.status === "Failed" ? styles.failedRow : undefined} key={t.id}>
                    <td>
                      <span className={styles.taskNo}>{t.taskNo}</span>
                      <span className={styles.reason}>{t.reason || "No reason recorded"}</span>
                    </td>
                    <td>
                      <div className={styles.scopeChips}>
                        <span className={styles.actionChip}>{t.scopeType}</span>
                        {t.schoolId ? <span className={styles.actionChip}>school #{t.schoolId}</span> : null}
                        {t.campusId ? <span className={styles.actionChip}>campus #{t.campusId}</span> : null}
                      </div>
                    </td>
                    <td><span className={styles.actionChip}>{t.action}</span></td>
                    <td>
                      <span className={styles.impact}>{t.impactPreview || "—"}</span>
                      {t.resultDetail ? <small className={styles.resultDetail}>{t.resultDetail}</small> : null}
                    </td>
                    <td>
                      <div className={styles.timeline}>
                        <span><b>{t.createdBy}</b> · created {formatStamp(t.createdAt)}</span>
                        {t.approvedBy ? <span className={styles.timelineDone}>approved by <b>{t.approvedBy}</b> · {formatStamp(t.approvedAt)}</span> : <span>approval pending</span>}
                        {t.executedBy ? <span className={styles.timelineDone}>executed by <b>{t.executedBy}</b> · {formatStamp(t.executedAt)}</span> : null}
                      </div>
                    </td>
                    <td><span className={`${styles.pill} ${pillClass(t.status)}`}>{t.status}</span></td>
                    <td>
                      <div className={styles.rowActions}>
                        {t.status === "Pending" ? (
                          <button className={`${styles.miniBtn} ${styles.miniBtnPrimary}`} disabled={busyId === t.id} onClick={() => void approve(t.id)} type="button">
                            <ClipboardCheck size={11} />
                            {busyId === t.id ? "Approving…" : "Approve"}
                          </button>
                        ) : null}
                        {t.status === "Approved" || t.status === "Failed" ? (
                          <button className={styles.miniBtn} disabled={busyId === t.id} onClick={() => void execute(t.id)} type="button">
                            <Play className={busyId === t.id ? styles.spin : undefined} size={11} />
                            {busyId === t.id ? "Executing…" : t.status === "Failed" ? "Retry" : "Execute"}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.empty}>
            <ClipboardList size={22} />
            <div>
              <b>{loading ? "Loading tasks…" : "No super admin tasks yet"}</b>
              <p>Raise the first elevated task above — it lands here as Pending for approval.</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
