"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArchiveRestore,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  Fingerprint,
  HardDrive,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Timer,
  Upload,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./database-backups-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type BackupFormat = "sql" | "xlsx";

type Backup = {
  id: number; backupNo: string; scope: string; destination: string; format: BackupFormat; filePath: string; fileSizeBytes: number | null; checksum: string; status: string; requestedBy: string; startedAt: string; finishedAt: string; restorePoint: boolean; restoreTested: boolean; notes: string;
};

function formatSize(bytes: number | null) {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatStamp(raw: string) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" })}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}

const FORMAT_LABEL: Record<BackupFormat, string> = { sql: "MySQL (.sql)", xlsx: "Excel (.xlsx)" };

export default function DatabaseBackupsView({ page }: { page: PageSpec }) {
  const [backups, setBackups] = useState<Backup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [armingId, setArmingId] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [format, setFormat] = useState<BackupFormat>("sql");
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const fileInput = useRef<HTMLInputElement | null>(null);

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/database-backups", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Backups could not be loaded.");
      const d = payload as { backups: Backup[]; userRole: string };
      setBackups(d.backups);
      setIsAdmin(d.userRole === "admin");
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Backups could not be loaded."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/database-backups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
    return payload;
  };

  const start = async () => {
    setBusy(true); setStarting(true);
    setError("");
    try {
      const payload = await act({ kind: "start", scope: "full", destination: "local", format });
      notify(String((payload as { message?: string }).message || "Backup run recorded."));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Backup failed."); }
    finally { setBusy(false); setStarting(false); }
  };

  const upload = async (file: File) => {
    setUploading(true);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/database-backups", { method: "POST", body });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "The backup could not be uploaded.");
      notify(String((payload as { message?: string }).message || "Backup uploaded."));
      setUploadName("");
      if (fileInput.current) fileInput.current.value = "";
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "The backup could not be uploaded."); }
    finally { setUploading(false); }
  };

  const restore = async (id: number) => {
    if (!armingId) return;
    setBusy(true);
    setError("");
    try {
      const payload = await act({ kind: "restore", id, confirm: true });
      notify(String((payload as { message?: string }).message || "Restore recorded."));
      setArmingId(null);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Restore failed."); }
    finally { setBusy(false); }
  };

  const latest = backups[0] ?? null;
  const success = backups.filter((b) => b.status === "Success").length;
  const failed = backups.filter((b) => b.status === "Failed").length;
  const uploaded = backups.filter((b) => b.destination === "upload").length;
  const lastSuccess = backups.find((b) => b.status === "Success");
  const lastRestored = backups.find((b) => b.status === "Restored");
  const metrics = [
    { label: "Backup runs", value: String(backups.length), icon: Database },
    { label: "Successful", value: String(success), icon: CheckCircle2 },
    { label: "Uploaded", value: String(uploaded), icon: Upload },
    { label: "Latest size", value: latest ? formatSize(latest.fileSizeBytes) : "—", icon: HardDrive },
  ];

  const pillClass = (status: string) =>
    status === "Success" ? styles.pillSuccess
      : status === "Failed" ? styles.pillFailed
        : status === "Running" ? styles.pillRunning
          : status === "Restored" ? styles.pillRestored
            : styles.pillOther;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Server size={17} /> {page.module}</p>
          <h1>Database backups &amp; restore</h1>
          <p>
            Run an on-demand backup, download it as a MySQL dump or an Excel workbook, and restore it later by
            uploading the same file back.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#bk-history">Backup history <ArchiveRestore size={15} /></a>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><Database size={44} /></div>
          <span><ShieldCheck size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Backup totals">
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
          <b>Backups &amp; restore discipline.</b> Every run is checksum verified and can be downloaded in the format
          of your choice. A restore always takes a safety snapshot of the live database first, so nothing is ever
          overwritten without a way back.
        </span>
        <span className={`${styles.tag} ${lastSuccess || lastRestored ? styles.tagGreen : styles.tagAmber}`}>
          {lastSuccess
            ? `Last good: ${formatStamp(lastSuccess.finishedAt)}`
            : lastRestored
              ? "Verified restore point marked restored"
              : loading
                ? "Checking…"
                : "No verified backup yet"}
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

      {/* --------------------------------------------------- run a backup */}
      <div className={styles.panel} id="bk-run">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Start an on-demand backup</h2>
              <p>Runs a full consistent-snapshot export with SHA-256 verification. {starting ? "Running — this can take a moment…" : ""}</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagSlate}`}><Database size={12} /> Scope: full (schema + records)</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}><HardDrive size={12} /> Destination: server local</span>
          </div>
        </div>

        <div className={styles.formatRow}>
          <span className={styles.formatLabel}>Backup format</span>
          <div className={styles.formatSwitch} role="group" aria-label="Backup format">
            <button
              aria-pressed={format === "sql"}
              className={`${styles.formatOption} ${format === "sql" ? styles.formatOptionOn : ""}`}
              onClick={() => setFormat("sql")}
              type="button"
            >
              <FileText size={14} /> MySQL dump <small>.sql</small>
            </button>
            <button
              aria-pressed={format === "xlsx"}
              className={`${styles.formatOption} ${format === "xlsx" ? styles.formatOptionOn : ""}`}
              onClick={() => setFormat("xlsx")}
              type="button"
            >
              <FileSpreadsheet size={14} /> Excel workbook <small>.xlsx</small>
            </button>
          </div>
          <p className={styles.formatHint}>
            {format === "sql"
              ? "A MySQL dump carries every table and record — the canonical format for a byte-exact restore."
              : "An Excel workbook carries every table and record on its own sheet, so the backup can be opened, checked and archived like a normal spreadsheet."}
          </p>
        </div>

        <div className={styles.facts}>
          <div className={styles.fact}>
            <Timer size={17} />
            <span><small>Trigger</small><b>On demand (admin)</b></span>
          </div>
          <div className={styles.fact}>
            <Fingerprint size={17} />
            <span><small>Integrity</small><b>SHA-256 checksum per run</b></span>
          </div>
          <div className={styles.fact}>
            <Clock3 size={17} />
            <span><small>Timestamp</small><b>Server time, recorded on each run</b></span>
          </div>
          <div className={styles.fact}>
            <Server size={17} />
            <span><small>Export access</small><b>Restricted — admin download only</b></span>
          </div>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <ShieldCheck size={13} />
            Runs are versioned as BP-YYYY-NNNN and become protected restore points on success.
          </span>
          <div className={styles.btnRow}>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || loading} onClick={() => void start()} type="button">
              <Play className={starting ? styles.spin : undefined} size={14} />
              {starting ? "Backing up…" : `Start ${FORMAT_LABEL[format]} Backup`}
            </button>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------- upload a backup */}
      <div className={styles.panel} id="bk-upload">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Upload a backup file</h2>
              <p>Bring back a file you downloaded earlier — a <code>.sql</code> dump or an <code>.xlsx</code> workbook.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagSlate}`}><Upload size={12} /> Max 120 MB</span>
            <span className={`${styles.tag} ${styles.tagGreen}`}><ShieldCheck size={12} /> Verified on upload</span>
          </div>
        </div>
        <div className={styles.uploadRow}>
          <input
            accept=".sql,.xlsx"
            aria-label="Backup file"
            className={styles.fileInput}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) { setUploadName(file.name); void upload(file); }
            }}
            ref={fileInput}
            type="file"
          />
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
            type="button"
          >
            <Upload className={uploading ? styles.spin : undefined} size={14} />
            {uploading ? "Uploading…" : "Choose backup file"}
          </button>
          <span className={styles.uploadName}>{uploading ? `Uploading ${uploadName}…` : uploadName || "No file selected"}</span>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <ShieldCheck size={13} />
            The uploaded file is checksum verified and kept as a restore point. Restoring it replaces the live database
            with the contents of that file.
          </span>
        </div>
      </div>

      {/* -------------------------------------------------- backup history */}
      <div className={styles.panel} id="bk-history">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Backup history</h2>
              <p>Every run with its checksum, size and restore discipline.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagGreen}`}>{success} success</span>
            {failed ? <span className={`${styles.tag} ${styles.tagRed}`}>{failed} failed</span> : null}
            <span className={`${styles.tag} ${styles.tagSlate}`}>{backups.length} run(s)</span>
          </div>
        </div>
        {backups.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Backup</th><th>Format</th><th>Scope</th><th>Size</th><th>Checksum</th>
                  <th>Status</th><th>Requested by</th><th>Download / Restore</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr className={b.status === "Restored" ? styles.restoredRow : undefined} key={b.id}>
                    <td>
                      <span className={styles.backupNo}>{b.backupNo}</span>
                      <small className={styles.cellSmall}>started {formatStamp(b.startedAt)}</small>
                      <small className={styles.cellSmall}>finished {formatStamp(b.finishedAt)}</small>
                    </td>
                    <td>
                      <span className={`${styles.tag} ${b.format === "xlsx" ? styles.tagPurple : styles.tagSlate}`}>
                        {b.format === "xlsx" ? <FileSpreadsheet size={12} /> : <FileText size={12} />} {FORMAT_LABEL[b.format]}
                      </span>
                      {b.destination === "upload" ? <small className={styles.cellSmall}>uploaded</small> : null}
                    </td>
                    <td>{b.scope}</td>
                    <td>{formatSize(b.fileSizeBytes)}</td>
                    <td>{b.checksum ? <span className={styles.checksum} title={b.checksum}>{b.checksum}</span> : "—"}</td>
                    <td>
                      <span className={`${styles.pill} ${pillClass(b.status)}`}>
                        {b.status === "Running" ? <RefreshCw className={styles.spin} size={9} /> : null}
                        {b.status}
                      </span>
                      {b.restorePoint ? <small className={styles.cellSmall}>restore point{b.restoreTested ? " · tested" : ""}</small> : null}
                      {b.notes ? <small className={styles.notes}>{b.notes}</small> : null}
                    </td>
                    <td>{b.requestedBy}</td>
                    <td>
                      <div className={styles.rowActions}>
                        {b.status === "Failed" || b.status === "Queued" || b.status === "Running" ? (
                          <span className={styles.callout}><ShieldAlert size={11} /> No file to hand out</span>
                        ) : (
                          <>
                            <a className={styles.miniBtn} download href={`/api/database-backups?download=${b.id}&format=${b.format}`}>
                              <Download size={11} /> Download {b.format === "xlsx" ? "Excel" : "SQL"}
                            </a>
                            <a className={styles.miniBtn} download href={`/api/database-backups?download=${b.id}&format=sql`}>
                              <FileText size={11} /> .sql
                            </a>
                            <a className={styles.miniBtn} download href={`/api/database-backups?download=${b.id}&format=xlsx`}>
                              <FileSpreadsheet size={11} /> .xlsx
                            </a>
                          </>
                        )}
                        {b.status === "Success" || b.status === "Tested" ? (
                          isAdmin ? (
                            armingId === b.id ? (
                              <>
                                <button className={`${styles.miniBtn} ${styles.miniBtnDanger}`} disabled={busy} onClick={() => void restore(b.id)} type="button">
                                  <ShieldAlert size={11} /> Confirm restore
                                </button>
                                <button className={styles.miniBtn} disabled={busy} onClick={() => setArmingId(null)} type="button">Cancel</button>
                              </>
                            ) : (
                              <button className={styles.miniBtn} onClick={() => setArmingId(b.id)} type="button">
                                <ArchiveRestore size={11} /> Restore
                              </button>
                            )
                          ) : (
                            <span className={styles.callout}><ShieldAlert size={11} /> Admin only</span>
                          )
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
            <Database size={22} />
            <div>
              <b>{loading ? "Loading runs…" : "No backups yet"}</b>
              <p>Start the first backup above — it will appear here as a protected restore point once verified.</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
