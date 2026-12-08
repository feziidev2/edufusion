"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDown,
  Clock3,
  Copy,
  Fingerprint,
  History,
  Hourglass,
  Layers,
  RefreshCw,
  Save,
  ScanLine,
  ShieldCheck,
  Timer,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./biometric-att-settings-view.module.css";

type Version = {
  id: number; versionNo: string; deviceTimezone: string; shiftName: string; lateThresholdMinutes: number;
  duplicatePunchWindowSec: number; checkinMapping: string; checkoutMapping: string; offlineGraceMinutes: number;
  approvalRule: string; rawEventsPreserved: boolean;
  samplePunchResult: { punchTime: string; shiftStart: string; lateMinutes: number; isLate: boolean; isDuplicate: boolean; verdict: string; rawEventPreserved: boolean } | null;
  isActive: boolean; activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

type SimResult = NonNullable<Version["samplePunchResult"]>;

export default function BiometricAttSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [form, setForm] = useState({
    deviceTimezone: "Asia/Karachi", shiftName: "Morning", lateThresholdMinutes: 10, duplicatePunchWindowSec: 60,
    checkinMapping: "first-in", checkoutMapping: "last-out", offlineGraceMinutes: 30, approvalRule: "admin",
    rawEventsPreserved: true, punchTime: "08:05", shiftStart: "08:00", secondsSinceLastPunch: 10,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [simResult, setSimResult] = useState<SimResult | null>(null);

  const notify = (text: string, tone: "ok" | "bad" = "ok") => {
    setToast({ text, tone });
    window.setTimeout(() => setToast(null), 10000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/biometric-att-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Biometric settings could not be loaded.");
      const d = payload as { versions: Version[]; userRole: string };
      setVersions(d.versions);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) {
        setForm((f) => ({
          ...f,
          deviceTimezone: active.deviceTimezone, shiftName: active.shiftName,
          lateThresholdMinutes: active.lateThresholdMinutes, duplicatePunchWindowSec: active.duplicatePunchWindowSec,
          checkinMapping: active.checkinMapping, checkoutMapping: active.checkoutMapping,
          offlineGraceMinutes: active.offlineGraceMinutes, approvalRule: active.approvalRule,
          rawEventsPreserved: active.rawEventsPreserved,
        }));
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Biometric settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>, whileBusy?: () => void) => {
    if (whileBusy) whileBusy();
    try {
      const res = await fetch("/api/biometric-att-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", "bad");
    } finally {
      if (whileBusy) whileBusy();
    }
  };

  const save = () => {
    void act(
      {
        kind: "save",
        deviceTimezone: form.deviceTimezone, shiftName: form.shiftName,
        lateThresholdMinutes: form.lateThresholdMinutes, duplicatePunchWindowSec: form.duplicatePunchWindowSec,
        checkinMapping: form.checkinMapping, checkoutMapping: form.checkoutMapping,
        offlineGraceMinutes: form.offlineGraceMinutes, approvalRule: form.approvalRule,
        rawEventsPreserved: form.rawEventsPreserved, samplePunchResult: simResult,
      },
      () => setSaving((s) => !s),
    );
  };

  const simulate = async () => {
    setSimulating(true);
    try {
      const res = await fetch("/api/biometric-att-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "simulate",
          punchTime: form.punchTime, shiftStart: form.shiftStart,
          lateThresholdMinutes: form.lateThresholdMinutes, duplicateWindowSec: form.duplicatePunchWindowSec,
          secondsSinceLastPunch: form.secondsSinceLastPunch,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Simulate failed.");
      setSimResult((payload as { preview: SimResult }).preview);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Simulate failed.", "bad");
    } finally {
      setSimulating(false);
    }
  };

  const activate = (versionId: number) => {
    void act({ kind: "activate", versionId }, () => setActivatingId((cur) => (cur === versionId ? null : versionId)));
  };

  const activeVersion = versions.find((v) => v.isActive) || null;
  const draftCount = versions.filter((v) => !v.isActive).length;
  const metrics = [
    { label: "Active version", value: activeVersion ? activeVersion.versionNo : "—", icon: Fingerprint },
    { label: "Late threshold", value: `${form.lateThresholdMinutes} min`, icon: Timer },
    { label: "Duplicate window", value: `${form.duplicatePunchWindowSec}s`, icon: Copy },
    { label: "Offline grace", value: `${form.offlineGraceMinutes} min`, icon: Hourglass },
  ];

  const verdictTone = simResult ? (simResult.isDuplicate ? "dup" : simResult.isLate ? "late" : "ok") : "ok";
  const verdictIcon = simResult?.isDuplicate ? <Copy size={19} /> : simResult?.isLate ? <Clock3 size={19} /> : <CheckIcon />;

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><Fingerprint size={15} /> {page.module}</p>
          <h1>Biometric attendance rules</h1>
          <p className={styles.lead}>
            Tune the device timezone, shift, late threshold, duplicate-punch window and approval flow — test a sample
            punch, then save a version and activate it. Raw events are always preserved.
          </p>
          <div className={styles.actions}>
            <a className={styles.heroLink} href="#bio-rules">Configure rules <ArrowDown size={15} /></a>
            <button className={styles.headBtn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}>
            <ScanLine size={30} strokeWidth={1.55} />
            <span />
            <span />
            <span />
            <small>Shift {form.shiftName}</small>
          </div>
          <div className={styles.artScan}><Fingerprint size={26} strokeWidth={1.8} /></div>
          <i className={styles.artDot} />
        </div>
      </header>

      <div className={styles.channel}>
        <span className={styles.channelIcon}><Fingerprint size={19} /></span>
        <div>
          <b>{activeVersion ? `Biometric engine live · ${activeVersion.versionNo}` : "Biometric engine idle — no active version"}</b>
          <div>
            {activeVersion
              ? `${activeVersion.shiftName} shift · late > ${activeVersion.lateThresholdMinutes} min · duplicate < ${activeVersion.duplicatePunchWindowSec}s · approval: ${activeVersion.approvalRule}`
              : "Save a rule set below, then activate it to start applying these rules to punch events."}
          </div>
        </div>
        <span className={`${styles.channelTag} ${activeVersion ? styles.channelTagOn : ""}`}>
          {activeVersion ? "Rules active" : loading ? "Checking…" : "Setup required"}
        </span>
        <Link className={styles.settingsLink} href="/manage-biometric-devices">Manage devices</Link>
      </div>

      <div className={styles.metrics} aria-label="Rule totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={styles.metric} key={label}>
            <Icon size={17} aria-hidden="true" />
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      {error ? (
        <div className={styles.notice} role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.text}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}

      {/* ------------------------------------------------ rules panel */}
      <div className={styles.panel} id="bio-rules">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Device &amp; shift rules</h2>
              <p>How every raw punch event is interpreted and recorded.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagSlate}`}>
              <Layers size={12} /> {versions.length} version{versions.length === 1 ? "" : "s"}
            </span>
            <span className={`${styles.tag} ${styles.tagAmber}`}>Saves as draft</span>
          </div>
        </div>
        <div className={styles.grid}>
          <label className={styles.field}>
            <span>Device timezone</span>
            <select onChange={(e) => setForm((f) => ({ ...f, deviceTimezone: e.target.value }))} value={form.deviceTimezone}>
              <option>Asia/Karachi</option>
              <option>UTC</option>
            </select>
            <span className={styles.fieldHint}>Used to normalise every device clock.</span>
          </label>
          <label className={styles.field}>
            <span>Shift</span>
            <select onChange={(e) => setForm((f) => ({ ...f, shiftName: e.target.value }))} value={form.shiftName}>
              <option>Morning</option>
              <option>Evening</option>
              <option>Night</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Late threshold (min)</span>
            <input min={0} onChange={(e) => setForm((f) => ({ ...f, lateThresholdMinutes: Number(e.target.value) || 0 }))} type="number" value={form.lateThresholdMinutes} />
          </label>
          <label className={styles.field}>
            <span>Duplicate punch window (sec)</span>
            <input min={1} onChange={(e) => setForm((f) => ({ ...f, duplicatePunchWindowSec: Number(e.target.value) || 60 }))} type="number" value={form.duplicatePunchWindowSec} />
          </label>
          <label className={styles.field}>
            <span>Check-in mapping</span>
            <select onChange={(e) => setForm((f) => ({ ...f, checkinMapping: e.target.value }))} value={form.checkinMapping}>
              <option value="first-in">First in</option>
              <option value="last-in">Last in</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Check-out mapping</span>
            <select onChange={(e) => setForm((f) => ({ ...f, checkoutMapping: e.target.value }))} value={form.checkoutMapping}>
              <option value="last-out">Last out</option>
              <option value="first-out">First out</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Offline grace (min)</span>
            <input min={0} onChange={(e) => setForm((f) => ({ ...f, offlineGraceMinutes: Number(e.target.value) || 0 }))} type="number" value={form.offlineGraceMinutes} />
          </label>
          <label className={styles.field}>
            <span>Approval rule</span>
            <select onChange={(e) => setForm((f) => ({ ...f, approvalRule: e.target.value }))} value={form.approvalRule}>
              <option value="admin">Admin</option>
              <option value="hr">HR</option>
              <option value="auto">Auto</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Raw events preserved</span>
            <select onChange={(e) => setForm((f) => ({ ...f, rawEventsPreserved: e.target.value === "yes" }))} value={form.rawEventsPreserved ? "yes" : "no"}>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
            <span className={styles.fieldHint}>Keep the original punch log for audit.</span>
          </label>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <ShieldCheck size={14} />
            Recalculation of affected periods needs admin authorization after activation.
          </span>
          <div className={styles.btnRow}>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={loading || saving} onClick={save} type="button">
              <Save size={14} />
              {saving ? "Saving…" : "Save version (draft)"}
            </button>
          </div>
        </div>
      </div>

      {/* ------------------------------------------- simulation panel */}
      <div className={styles.panel} id="bio-simulate">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Sample punch simulation</h2>
              <p>Dry-run one punch against the current rules before saving.</p>
            </div>
          </div>
        </div>
        <div className={styles.grid}>
          <label className={styles.field}>
            <span>Punch time (HH:MM)</span>
            <input onChange={(e) => setForm((f) => ({ ...f, punchTime: e.target.value }))} value={form.punchTime} />
          </label>
          <label className={styles.field}>
            <span>Shift start (HH:MM)</span>
            <input onChange={(e) => setForm((f) => ({ ...f, shiftStart: e.target.value }))} value={form.shiftStart} />
          </label>
          <label className={styles.field}>
            <span>Seconds since last punch</span>
            <input min={0} onChange={(e) => setForm((f) => ({ ...f, secondsSinceLastPunch: Number(e.target.value) || 0 }))} type="number" value={form.secondsSinceLastPunch} />
          </label>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <ScanLine size={14} />
            Late threshold {form.lateThresholdMinutes} min · duplicate window {form.duplicatePunchWindowSec}s are taken from the rules above.
          </span>
          <div className={styles.btnRow}>
            <button className={styles.btn} disabled={simulating} onClick={() => void simulate()} type="button">
              <Fingerprint className={simulating ? styles.spin : undefined} size={14} />
              {simulating ? "Running…" : "Simulate punch"}
            </button>
          </div>
        </div>
        {simResult ? (
          <div className={styles.readout} role="status">
            <div className={styles.readoutHead}>
              <span className={styles.readoutLive} />
              Device readout · {simResult.punchTime} vs shift {simResult.shiftStart}
            </div>
            <div className={styles.readoutBody}>
              <div className={styles.verdict}>
                <span className={`${styles.verdictIcon} ${verdictTone === "late" ? styles.verdictIconLate : ""} ${verdictTone === "dup" ? styles.verdictIconDup : ""}`}>
                  {verdictIcon}
                </span>
                <b>{simResult.verdict}</b>
                <small>
                  {simResult.isDuplicate
                    ? `Ignored — only ${form.secondsSinceLastPunch}s since the previous punch (window ${form.duplicatePunchWindowSec}s).`
                    : simResult.isLate
                      ? `Arrived ${simResult.lateMinutes} min after the ${form.lateThresholdMinutes}-min grace.`
                      : "Inside the late threshold."}
                </small>
              </div>
              <div className={styles.readoutStats}>
                <div className={styles.stat}>
                  <small>Late minutes</small>
                  <b className={simResult.lateMinutes > 0 ? styles.statBad : undefined}>{simResult.lateMinutes}</b>
                </div>
                <div className={styles.stat}>
                  <small>Duplicate</small>
                  <b>{simResult.isDuplicate ? "Yes" : "No"}</b>
                </div>
                <div className={styles.stat}>
                  <small>Raw event kept</small>
                  <b>{simResult.rawEventPreserved ? "Yes" : "No"}</b>
                </div>
              </div>
            </div>
            <div className={styles.readoutFoot}>
              <ShieldCheck size={13} />
              This preview is attached when you save the next version.
            </div>
          </div>
        ) : null}
      </div>

      {/* --------------------------------------------- versions panel */}
      <div className={styles.panel} id="bio-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Version history</h2>
              <p>Only one rule set can be active; activating replaces it.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagGreen}`}>{activeVersion ? "1 active" : "None active"}</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}>{draftCount} draft{draftCount === 1 ? "" : "s"}</span>
          </div>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Version</th><th>Shift</th><th>Late threshold</th><th>Dup window</th><th>Offline grace</th>
                  <th>Approval</th><th>Status</th><th>Saved by</th><th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr className={v.isActive ? styles.activeRow : undefined} key={v.id}>
                    <td>
                      <span className={styles.versionNo}>{v.versionNo}</span>
                      <small className={styles.cellSmall}>{formatStamp(v.createdAt)}</small>
                    </td>
                    <td>
                      {v.shiftName}
                      <small className={styles.cellSmall}>{v.deviceTimezone}</small>
                    </td>
                    <td>{v.lateThresholdMinutes} min</td>
                    <td>{v.duplicatePunchWindowSec}s</td>
                    <td>{v.offlineGraceMinutes} min</td>
                    <td>{v.approvalRule}</td>
                    <td>
                      <span className={`${styles.pill} ${v.isActive ? styles.pillActive : styles.pillDraft}`}>
                        {v.isActive ? "ACTIVE" : "DRAFT"}
                      </span>
                    </td>
                    <td>
                      {v.createdBy}
                      {v.activatedBy ? <small className={styles.cellSmall}>activated by {v.activatedBy}</small> : null}
                    </td>
                    <td>
                      {!v.isActive && isAdmin ? (
                        <button
                          className={styles.activateBtn}
                          disabled={activatingId === v.id}
                          onClick={() => activate(v.id)}
                          type="button"
                        >
                          <ShieldCheck size={12} />
                          {activatingId === v.id ? "Activating…" : "Activate"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.empty}>
            <History size={22} />
            <div>
              <b>{loading ? "Loading versions…" : "No rule versions yet"}</b>
              <p>Configure the rules above and press “Save version (draft)” — it will appear here for activation.</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function CheckIcon() {
  return <ShieldCheck size={19} />;
}

function formatStamp(raw: string) {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" })}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}
