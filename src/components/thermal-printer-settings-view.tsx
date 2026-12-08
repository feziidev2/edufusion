"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Award, Menu, Printer, RefreshCw, Save, ShieldCheck, Signal,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./thermal-printer-settings-view.module.css";

type Version = {
  id: number; versionNo: string; printerName: string; interfaceType: string; paperWidthMm: number;
  copies: number; marginMm: number; logoEnabled: boolean; receiptTemplate: string; station: string;
  lastTestStatus: string; lastTestDetail: string; lastTestAt: string; isActive: boolean;
  activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

export default function ThermalPrinterSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [options, setOptions] = useState<{ interfaces: string[]; paperWidths: number[]; templates: string[]; stations: string[] } | null>(null);
  const [form, setForm] = useState({ printerName: "", interfaceType: "USB", paperWidth: 80, copies: 1, margin: 2, logoEnabled: true, receiptTemplate: "standard", station: "main" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [testResult, setTestResult] = useState<{ status: string; detail: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (text: string, bad = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, bad });
    timer.current = setTimeout(() => setToast(null), 9000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/thermal-printer-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Thermal printer settings could not be loaded.");
      const d = payload as { versions: Version[]; options: { interfaces: string[]; paperWidths: number[]; templates: string[]; stations: string[] }; userRole: string };
      setVersions(d.versions);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) setForm((f) => ({ ...f, printerName: active.printerName, interfaceType: active.interfaceType, paperWidth: active.paperWidthMm, copies: active.copies, margin: active.marginMm, logoEnabled: active.logoEnabled, receiptTemplate: active.receiptTemplate, station: active.station }));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Thermal printer settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/thermal-printer-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      const msg = (payload as { message?: string }).message || "Done.";
      const detail = (payload as { detail?: string }).detail;
      if (detail) setTestResult({ status: (payload as { status?: string }).status || "Failed", detail });
      notify(msg);
      await load();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
      return false;
    }
  };

  const save = async () => {
    if (!form.printerName.trim()) return notify("Printer name is required.", true);
    await act({ kind: "save", printerName: form.printerName, interfaceType: form.interfaceType, paperWidth: form.paperWidth, copies: form.copies, margin: form.margin, logoEnabled: form.logoEnabled, receiptTemplate: form.receiptTemplate, station: form.station });
  };

  const testPrint = (id: number) => { setBusyId(id); return act({ kind: "test-print", versionId: id }).finally(() => setBusyId(null)); };

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const lastTest = versions.find((v) => v.lastTestStatus)?.lastTestStatus;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Thermal Printer Settings</h1>
          <p className={styles.lead}>
            Printer name, USB/Network/Bluetooth interface, 58/80 mm paper, copies, margins, logo,
            receipt template and the counter station — then a configuration test and activation.
            Printing happens from the counter device, so the console verifies configuration while
            the counter proves the hardware; reprints never create a duplicate payment.
          </p>
          <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
            <RefreshCw size={15} className={loading ? styles.spin : undefined} />
            Refresh
          </button>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSlip}><span /><span /><span /></div>
          <div className={styles.artPrint}><Printer size={22} /></div>
          <div className={styles.artDot} />
        </div>
      </section>

      {/* ---------------------------------------------------------- metrics */}
      <div className={styles.metrics}>
        <div className={styles.metric}>
          <Award size={17} />
          <div>
            <span>Active version</span>
            <strong style={{ fontSize: 15 }}>{activeVersion ? activeVersion.versionNo : "None yet"}</strong>
            <small>{activeVersion ? `${activeVersion.printerName} · ${activeVersion.station}` : "Save and activate a draft"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Menu size={17} />
          <div>
            <span>Draft versions</span>
            <strong>{drafts}</strong>
            <small>{versions.length} total saved</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Menu size={17} />
          <div>
            <span>Active setup</span>
            <strong style={{ fontSize: 15 }}>{activeVersion ? `${activeVersion.paperWidthMm}mm · ${activeVersion.copies} copy(ies)` : "—"}</strong>
            <small>{activeVersion ? `${activeVersion.interfaceType} · ${activeVersion.receiptTemplate} template${activeVersion.logoEnabled ? " · logo" : ""}` : "configure the printer above"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Signal size={17} />
          <div>
            <span>Last test print</span>
            <strong style={{ fontSize: 15 }}>{lastTest || "Not tested"}</strong>
            <small>no printer wired to server — honest recording</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <Printer size={16} />
        <div>
          <b>Reprint does not create a duplicate payment.</b> If browser/device direct print is
          unsupported at the counter, the printable-receipt fallback is used. Test print records
          per station; margins from 0 mm are allowed.
        </div>
      </div>

      {/* ------------------------------------------- 01 printer configuration */}
      <section className={styles.panel} id="tp-config">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Printer configuration (per station)</h2>
              <p>Each save is a new draft version. Widths, copies and margins are clamped to supported ranges.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Printer name</span>
            <input className={styles.input} maxLength={120} onChange={(e) => setForm((f) => ({ ...f, printerName: e.target.value }))} placeholder="e.g. Counter-EP-58" value={form.printerName} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Interface</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, interfaceType: e.target.value }))} value={form.interfaceType}>
              {(options?.interfaces ?? ["USB", "Network", "Bluetooth"]).map((i) => <option key={i}>{i}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Paper width (mm)</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, paperWidth: Number(e.target.value) }))} value={form.paperWidth}>
              {(options?.paperWidths ?? [58, 80]).map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Copies</span>
            <input className={styles.input} min={1} max={10} onChange={(e) => setForm((f) => ({ ...f, copies: Math.max(1, Math.min(10, Number(e.target.value) || 1)) }))} type="number" value={form.copies} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Margins (mm)</span>
            <input className={styles.input} min={0} max={50} onChange={(e) => setForm((f) => ({ ...f, margin: Math.max(0, Math.min(50, Number(e.target.value) || 0)) }))} type="number" value={form.margin} />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Logo on receipt</span>
            <div>
              <button
                aria-pressed={form.logoEnabled}
                className={`${styles.miniBtn} ${form.logoEnabled ? styles.tagGreen : ""}`}
                onClick={() => setForm((f) => ({ ...f, logoEnabled: !f.logoEnabled }))}
                type="button"
              >
                {form.logoEnabled ? "Logo on" : "Logo off"}
              </button>
            </div>
          </div>
          <label className={styles.field}>
            <span className={styles.label}>Receipt template</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, receiptTemplate: e.target.value }))} value={form.receiptTemplate}>
              {(options?.templates ?? ["standard", "compact", "detailed"]).map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Station</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, station: e.target.value }))} value={form.station}>
              {(options?.stations ?? ["main", "counter-1", "counter-2"]).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — activation (admin only) makes it the live printer configuration for that station.
          </span>
          <button className={styles.saveBtn} disabled={loading || !form.printerName.trim()} onClick={() => void save()} type="button">
            <span className={styles.sendIcon}><Save size={12} /></span>
            Save version (draft)
          </button>
        </div>
      </section>

      {/* ---------------------------------------------- test result */}
      {testResult ? (
        <div className={styles.testResult}>
          <Signal size={16} />
          <div>
            <b>Test result: {testResult.status}</b>
            <small>{testResult.detail}</small>
          </div>
        </div>
      ) : null}

      {/* ---------------------------------------------- 02 versions */}
      <section className={styles.panel} id="tp-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Versions</h2>
              <p>Configuration test per version; activating (admin only) makes it live.</p>
            </div>
          </div>
          <small>{versions.length} version(s)</small>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Printer</th><th>Interface</th><th>Paper</th><th>Copies/Margins</th><th>Template</th><th>Last test</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.printerName}<small>{v.station}</small></td>
                    <td>{v.interfaceType}</td>
                    <td>{v.paperWidthMm}mm</td>
                    <td><small>{v.copies} copy(ies) · {v.marginMm}mm{v.logoEnabled ? " · logo" : ""}</small></td>
                    <td><small>{v.receiptTemplate}</small></td>
                    <td>
                      {v.lastTestStatus
                        ? <span className={`${styles.tag} ${v.lastTestStatus === "Sent" ? styles.tagGreen : styles.tagRed}`}>{v.lastTestStatus}</span>
                        : <span className={`${styles.tag} ${styles.tagSlate}`}>Not tested</span>}
                      {v.lastTestDetail ? <small>{v.lastTestDetail}</small> : null}
                    </td>
                    <td><span className={`${styles.tag} ${v.isActive ? styles.tagGreen : styles.tagSlate}`}>{v.isActive ? "ACTIVE" : "Draft"}</span></td>
                    <td>{v.createdBy}</td>
                    <td>
                      <div className={styles.rowActions}>
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testPrint(v.id)} type="button">
                          <Printer size={12} />
                          Test print
                        </button>
                        {!v.isActive && isAdmin ? (
                          <button className={styles.activateBtn} disabled={loading || busyId === v.id} onClick={() => void act({ kind: "activate", versionId: v.id })} type="button">
                            <ShieldCheck size={13} />
                            Activate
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
          <p className={styles.hint}>{loading ? "Loading versions…" : "No versions yet — configure the printer above and save the first draft."}</p>
        )}
      </section>

      {error ? <div className={styles.notice}>{error}</div> : null}
      {toast ? (
        <div className={`${styles.toast} ${toast.bad ? styles.toastBad : ""}`} role="status">
          <span>{toast.text}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}
    </section>
  );
}
