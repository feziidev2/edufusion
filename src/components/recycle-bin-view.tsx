"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  AlertTriangle,
  Ban,
  Building2,
  FileClock,
  Filter,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  User,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./recycle-bin-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type Record_ = {
  id: number; module: string; recordType: string; recordId: number; deletedBy: string; deletedAt: string; reason: string; restored: boolean; restoredAt: string; restoredBy: string; purged: boolean; purgedAt: string; purgedBy: string;
};

function formatStamp(raw: string) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" })}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}

export default function RecycleBinView({ page }: { page: PageSpec }) {
  const [records, setRecords] = useState<Record_[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [moduleFilter, setModuleFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [deletedByFilter, setDeletedByFilter] = useState("");
  const [armingId, setArmingId] = useState<number | null>(null);

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (moduleFilter.trim()) qs.set("module", moduleFilter.trim());
      if (typeFilter.trim()) qs.set("record_type", typeFilter.trim());
      if (deletedByFilter.trim()) qs.set("deleted_by", deletedByFilter.trim());
      const query = qs.toString() ? `?${qs.toString()}` : "";
      const res = await fetch(`/api/recycle-bin${query}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Recycle bin could not be loaded.");
      const d = payload as { records: Record_[]; userRole: string };
      setRecords(d.records);
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Recycle bin could not be loaded."); }
    finally { setLoading(false); }
  }, [moduleFilter, typeFilter, deletedByFilter]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/recycle-bin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
    return payload;
  };

  const restore = async (id: number) => {
    setActingId(id);
    setError("");
    try {
      const p = await act({ kind: "restore", id });
      notify(String((p as { message?: string }).message));
      setArmingId(null);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Restore failed."); }
    finally { setActingId(null); }
  };

  const purge = async (id: number) => {
    if (armingId !== id) return;
    setActingId(id);
    setError("");
    try {
      const p = await act({ kind: "purge", id });
      notify(String((p as { message?: string }).message));
      setArmingId(null);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Purge failed."); }
    finally { setActingId(null); }
  };

  const archived = records.filter((r) => !r.restored && !r.purged).length;
  const restored = records.filter((r) => r.restored).length;
  const purged = records.filter((r) => r.purged).length;
  const modules = useMemo(() => Array.from(new Set(records.map((r) => r.module))).filter(Boolean), [records]);

  const metrics = [
    { label: "In bin (archived)", value: String(archived), icon: Archive },
    { label: "Restored", value: String(restored), icon: RotateCcw },
    { label: "Purged (this view)", value: String(purged), icon: Trash2 },
    { label: "Modules touched", value: String(modules.length), icon: Building2 },
  ];

  const hasFilters = Boolean(moduleFilter.trim() || typeFilter.trim() || deletedByFilter.trim());

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><ArchiveRestore size={17} /> {page.module}</p>
          <h1>Recycle bin &amp; recovery</h1>
          <p>
            Inspect every soft-deleted record with module, type and deleted-by filters — restore when allowed, and purge
            permanently only through the authorized two-step flow. Posted finance records never enter this bin.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#rb-records">Archived records <Archive size={15} /></a>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><ArchiveRestore size={44} /></div>
          <span><RotateCcw size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Bin totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.statusRow} style={{ borderRadius: 12 }}>
        <ShieldAlert size={19} />
        <span className={styles.statusText}>
          <b>Soft-delete with restore.</b> Restore is blocked for posted financial records — those go through the
          posted-finance reversal/adjustment workflow. Permanent purge is admin-only and audited; the bin keeps a
          receipt until retention policy purges it.
        </span>
        <span className={`${styles.tag} ${archived ? styles.tagAmber : styles.tagGreen}`}>
          {loading ? "Checking…" : archived ? `${archived} awaiting review` : "Bin clear"}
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

      {/* ---------------------------------------------- archived records */}
      <div className={styles.panel} id="rb-records">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Archived records</h2>
              <p>Filter by module, record type or who deleted it — then restore or purge.</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Building2 size={14} />
              <input onChange={(e) => setModuleFilter(e.target.value)} placeholder="Module" value={moduleFilter} />
            </label>
            <label className={styles.search}>
              <Filter size={14} />
              <input onChange={(e) => setTypeFilter(e.target.value)} placeholder="Record type" value={typeFilter} />
            </label>
            <label className={styles.search}>
              <User size={14} />
              <input onChange={(e) => setDeletedByFilter(e.target.value)} placeholder="Deleted by" value={deletedByFilter} />
            </label>
            {hasFilters ? (
              <button
                className={styles.miniBtn}
                onClick={() => { setModuleFilter(""); setTypeFilter(""); setDeletedByFilter(""); }}
                type="button"
              >
                <X size={11} /> Clear
              </button>
            ) : null}
          </div>
        </div>
        {records.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Module</th><th>Record</th><th>Deleted by</th><th>Date</th><th>Reason</th><th>Status</th><th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {records.map((r) => {
                  const locked = r.recordType.startsWith("fee_");
                  const life = r.purged ? "purged" : r.restored ? "restored" : "archived";
                  return (
                    <tr className={r.purged ? styles.purgedRow : r.restored ? styles.restoredRow : undefined} key={r.id}>
                      <td><span className={styles.moduleName}><Building2 size={13} />{r.module}</span></td>
                      <td className={styles.recordCell}>
                        {r.recordType}
                        <small className={styles.cellSmall}>#{r.recordId}</small>
                      </td>
                      <td>
                        {r.deletedBy}
                        <small className={styles.cellSmall}>{formatStamp(r.deletedAt)}</small>
                      </td>
                      <td>
                        {r.reason || "—"}
                        {r.restored ? <small className={styles.cellSmall}>restored by {r.restoredBy}</small> : null}
                        {r.purged ? <small className={styles.cellSmall}>purged by {r.purgedBy}</small> : null}
                      </td>
                      <td>
                        <span className={`${styles.pill} ${life === "restored" ? styles.pillRestored : life === "purged" ? styles.pillPurged : locked ? styles.pillLocked : styles.pillArchived}`}>
                          {locked && life === "archived" ? "protected" : life}
                        </span>
                      </td>
                      <td>
                        <div className={styles.rowActions}>
                          {!r.purged && life === "archived" ? (
                            locked ? (
                              <span className={`${styles.callout} ${styles.calloutLocked}`}>
                                <Ban size={11} /> Posted finance — use reversal workflow
                              </span>
                            ) : (
                              <button
                                className={`${styles.miniBtn} ${styles.miniBtnPrimary}`}
                                disabled={actingId === r.id}
                                onClick={() => void restore(r.id)}
                                type="button"
                              >
                                <RotateCcw className={actingId === r.id ? styles.spin : undefined} size={11} />
                                {actingId === r.id ? "Restoring…" : "Restore"}
                              </button>
                            )
                          ) : null}
                          {!r.purged ? (
                            armingId === r.id ? (
                              <>
                                <button
                                  className={`${styles.miniBtn} ${styles.miniBtnDanger}`}
                                  disabled={actingId === r.id}
                                  onClick={() => void purge(r.id)}
                                  type="button"
                                >
                                  <ShieldAlert size={11} /> Confirm purge
                                </button>
                                <button className={styles.miniBtn} disabled={actingId === r.id} onClick={() => setArmingId(null)} type="button">Cancel</button>
                              </>
                            ) : (
                              <button className={styles.miniBtn} onClick={() => setArmingId(r.id)} type="button">
                                <Trash2 size={11} /> Purge
                              </button>
                            )
                          ) : (
                            <span className={styles.callout}><FileClock size={11} /> {life === "restored" ? `Restored ${formatStamp(r.restoredAt)}` : `Purged ${formatStamp(r.purgedAt)}`}</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.empty}>
            <ArchiveRestore size={22} />
            <div>
              <b>{loading ? "Loading the bin…" : hasFilters ? "No records match these filters" : "The recycle bin is empty"}</b>
              <p>{hasFilters ? "Clear a filter to widen the search." : "Soft-deleted records will appear here for inspection and recovery."}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
