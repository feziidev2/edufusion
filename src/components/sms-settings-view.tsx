"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck, CheckCircle2, Coins, History, KeyRound, MessageSquareText, RefreshCw,
  Save, Send, ShieldCheck, Signal,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./sms-settings-view.module.css";

type Version = {
  id: number; versionNo: string; provider: string; senderId: string; apiUrl: string; apiKeyMasked: string; apiSecretMasked: string;
  dailyLimit: number; monthlyLimit: number; testRecipient: string; lastTestStatus: string; lastTestDetail: string; lastTestAt: string;
  availableCredits: number | null; isActive: boolean; activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

const PROVIDERS = ["Twilio", "Jazz", "Telenor", "PTCL", "Custom HTTP"];
const SENDER_TYPES = ["Short code", "Alphanumeric", "Numeric"];

export default function SmsSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [options, setOptions] = useState<{ providers: string[]; senderTypes: string[] } | null>(null);
  const [form, setForm] = useState({ provider: "Twilio", senderId: "", apiUrl: "", apiKey: "", apiSecret: "", dailyLimit: 1000, monthlyLimit: 10000, testRecipient: "" });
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
      const res = await fetch("/api/sms-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "SMS settings could not be loaded.");
      const d = payload as { versions: Version[]; options: { providers: string[]; senderTypes: string[] }; userRole: string };
      setVersions(d.versions);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) setForm((f) => ({ ...f, provider: active.provider, senderId: active.senderId, apiUrl: active.apiUrl, dailyLimit: active.dailyLimit, monthlyLimit: active.monthlyLimit, testRecipient: active.testRecipient }));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "SMS settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/sms-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      await load();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
      return false;
    }
  };

  const save = async () => {
    if (!form.senderId.trim()) return notify("Sender ID is required.", true);
    await act({ kind: "save", provider: form.provider, senderId: form.senderId, apiUrl: form.apiUrl, apiKey: form.apiKey, apiSecret: form.apiSecret, dailyLimit: form.dailyLimit, monthlyLimit: form.monthlyLimit, testRecipient: form.testRecipient });
    setForm((f) => ({ ...f, apiKey: "", apiSecret: "" }));
  };

  const testConnection = async (id: number) => {
    setBusyId(id);
    const r = await fetch("/api/sms-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "test-connection", versionId: id }) });
    const p = await r.json();
    if (!r.ok) notify((p as { error?: string }).error || "Connection test failed.", true);
    else setTestResult({ status: (p as { status?: string }).status || "Failed", detail: (p as { detail?: string }).detail || "" });
    setBusyId(null);
    await load();
  };

  const testSend = async (id: number) => {
    const recipient = form.testRecipient || "";
    if (!recipient) return notify("Enter a test recipient number in the configuration first.", true);
    setBusyId(id);
    const r = await fetch("/api/sms-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "test-send", versionId: id, recipient }) });
    const p = await r.json();
    if (!r.ok) notify((p as { error?: string }).error || "Test send failed.", true);
    else setTestResult({ status: (p as { status?: string }).status || "Failed", detail: (p as { message?: string }).message || "" });
    setBusyId(null);
    await load();
  };

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const lastTest = versions.find((v) => v.lastTestStatus)?.lastTestStatus;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>SMS Settings</h1>
          <p className={styles.lead}>
            Provider, sender configuration and secret credentials with limits and a test recipient —
            connection test, one authorized test send, then activate. Credentials are masked and
            restricted; a failed SMS provider setup never blocks admission or attendance saves.
          </p>
          <div className={styles.heroActions}>
            <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} />
              Refresh
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}><span /><span /><span /></div>
          <div className={styles.artChat}><MessageSquareText size={22} /></div>
          <div className={styles.artDot} />
        </div>
      </section>

      {/* ---------------------------------------------------------- metrics */}
      <div className={styles.metrics}>
        <div className={styles.metric}>
          <BadgeCheck size={17} />
          <div>
            <span>Active version</span>
            <strong style={{ fontSize: 15 }}>{activeVersion ? activeVersion.versionNo : "None yet"}</strong>
            <small>{activeVersion ? `${activeVersion.provider} · ${activeVersion.senderId}` : "Save and activate a draft"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <History size={17} />
          <div>
            <span>Draft versions</span>
            <strong>{drafts}</strong>
            <small>{versions.length} total saved</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Coins size={17} />
          <div>
            <span>Rate limits</span>
            <strong style={{ fontSize: 15 }}>{activeVersion ? `${activeVersion.dailyLimit}/day` : "—"}</strong>
            <small>{activeVersion ? `${activeVersion.monthlyLimit}/month cap` : "Set on save"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Signal size={17} />
          <div>
            <span>Last connection test</span>
            <strong style={{ fontSize: 15 }}>{lastTest || "Not tested"}</strong>
            <small>Gateway not wired — honest recording</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldCheck size={16} />
        <div>
          <b>Credentials restricted &amp; masked.</b> Secrets are stored masked only (never shown in
          full or logged) and are not retained for dispatch — a live gateway must be wired through a
          configured relay. Failed SMS provider setup does not block admission/attendance saves; those
          modules keep working and queue honestly.
        </div>
      </div>

      {/* ------------------------------------------- 01 provider config */}
      <section className={styles.panel} id="ss-config">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Provider configuration</h2>
              <p>Each save is a new draft version. Secret fields are password-masked and stored masked after save.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Provider</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))} value={form.provider}>
              {(options?.providers ?? PROVIDERS).map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Sender ID</span>
            <input className={styles.input} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, senderId: e.target.value }))} value={form.senderId} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>API URL</span>
            <input className={styles.input} maxLength={255} onChange={(e) => setForm((f) => ({ ...f, apiUrl: e.target.value }))} value={form.apiUrl} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>API key (secret)</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))} placeholder="masked after save" type="password" value={form.apiKey} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>API secret (secret)</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, apiSecret: e.target.value }))} placeholder="masked after save" type="password" value={form.apiSecret} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Daily limit</span>
            <input className={styles.input} min={1} onChange={(e) => setForm((f) => ({ ...f, dailyLimit: Number(e.target.value) || 1000 }))} type="number" value={form.dailyLimit} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Monthly limit</span>
            <input className={styles.input} min={1} onChange={(e) => setForm((f) => ({ ...f, monthlyLimit: Number(e.target.value) || 10000 }))} type="number" value={form.monthlyLimit} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Test recipient</span>
            <input className={styles.input} maxLength={40} onChange={(e) => setForm((f) => ({ ...f, testRecipient: e.target.value }))} placeholder="+92 300 1234567" value={form.testRecipient} />
          </label>
        </div>
        <p className={styles.maskNote}>
          <KeyRound size={12} /> Stored masked: only the last 4 characters are kept; the full value is never
          retrievable, logged, or exportable. Sender types supported: {(options?.senderTypes ?? SENDER_TYPES).join(", ")}.
        </p>
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — activation (admin only) makes it the school-wide SMS configuration.
          </span>
          <button className={styles.saveBtn} disabled={loading || !form.senderId.trim()} onClick={() => void save()} type="button">
            <span className={styles.sendIcon}><Save size={12} /></span>
            Save version (draft)
          </button>
        </div>
      </section>

      {/* ---------------------------------------------- 02 test result */}
      {testResult ? (
        <div className={styles.testResult}>
          <ShieldCheck size={16} />
          <div>
            <b>Test result: {testResult.status}</b>
            <small>{testResult.detail}</small>
          </div>
        </div>
      ) : null}

      {/* ---------------------------------------------- 03 versions */}
      <section className={styles.panel} id="ss-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Versions</h2>
              <p>Test connection and one authorized test send per version; activating (admin only) makes it live.</p>
            </div>
          </div>
          <small>{versions.length} version(s)</small>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Provider</th><th>Sender</th><th>Limits</th><th>Last test</th><th>Credits</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.provider}</td>
                    <td>{v.senderId}<small>{v.apiKeyMasked || "no key"}</small></td>
                    <td>{v.dailyLimit}/day · {v.monthlyLimit}/mo</td>
                    <td>
                      {v.lastTestStatus
                        ? <span className={`${styles.tag} ${v.lastTestStatus === "Sent" ? styles.tagGreen : styles.tagRed}`}>{v.lastTestStatus}</span>
                        : <span className={`${styles.tag} ${styles.tagSlate}`}>Not tested</span>}
                      {v.lastTestDetail ? <small>{v.lastTestDetail}</small> : null}
                    </td>
                    <td>{v.availableCredits === null ? "—" : v.availableCredits}</td>
                    <td><span className={`${styles.tag} ${v.isActive ? styles.tagGreen : styles.tagSlate}`}>{v.isActive ? "ACTIVE" : "Draft"}</span></td>
                    <td>{v.createdBy}</td>
                    <td>
                      <div className={styles.rowActions}>
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testConnection(v.id)} type="button">
                          <Signal size={12} />
                          Test connection
                        </button>
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testSend(v.id)} type="button">
                          <Send size={12} />
                          Test send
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
          <p className={styles.maskNote}>{loading ? "Loading versions…" : "No versions yet — configure the provider above and save the first draft."}</p>
        )}
      </section>

      {error ? <div className={styles.notice}>{error}</div> : null}
      {toast ? (
        <div className={`${styles.toast} ${toast.bad ? styles.toastBad : ""}`} role="status">
          <span><CheckCircle2 size={14} /> {toast.text}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}
    </section>
  );
}
