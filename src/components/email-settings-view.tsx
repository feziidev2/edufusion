"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck, CheckCircle2, History, KeyRound, Mail, RefreshCw, Save,
  ShieldCheck, Signal,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./email-settings-view.module.css";

type Version = {
  id: number; versionNo: string; provider: string; host: string; port: number; username: string; passwordMasked: string;
  senderName: string; senderEmail: string; replyTo: string; useTls: boolean; testRecipient: string; lastTestStatus: string;
  lastTestDetail: string; lastTestAt: string; isActive: boolean; activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

const PROVIDERS = ["SMTP", "SendGrid", "Mailgun", "Amazon SES", "Custom"];

export default function EmailSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [options, setOptions] = useState<{ providers: string[]; tlsModes: string[] } | null>(null);
  const [form, setForm] = useState({ provider: "SMTP", host: "", port: 587, username: "", password: "", senderName: "", senderEmail: "", replyTo: "", useTls: true, testRecipient: "" });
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
      const res = await fetch("/api/email-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Email settings could not be loaded.");
      const d = payload as { versions: Version[]; options: { providers: string[]; tlsModes: string[] }; userRole: string };
      setVersions(d.versions);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) setForm((f) => ({ ...f, provider: active.provider, host: active.host, port: active.port, username: active.username, senderName: active.senderName, senderEmail: active.senderEmail, replyTo: active.replyTo, useTls: active.useTls, testRecipient: active.testRecipient }));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Email settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/email-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
    if (!form.host.trim()) return notify("Host is required.", true);
    if (!form.senderEmail.trim()) return notify("Sender email is required.", true);
    await act({ kind: "save", provider: form.provider, host: form.host, port: form.port, username: form.username, password: form.password, senderName: form.senderName, senderEmail: form.senderEmail, replyTo: form.replyTo, useTls: form.useTls, testRecipient: form.testRecipient });
    setForm((f) => ({ ...f, password: "" }));
  };

  const testAuth = async (id: number) => {
    setBusyId(id);
    const r = await fetch("/api/email-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "test-auth", versionId: id }) });
    const p = await r.json();
    if (!r.ok) notify((p as { error?: string }).error || "Auth test failed.", true);
    else setTestResult({ status: (p as { status?: string }).status || "Failed", detail: (p as { detail?: string }).detail || (p as { message?: string }).message || "" });
    setBusyId(null);
    await load();
  };

  const testSend = async (id: number) => {
    const recipient = form.testRecipient || "";
    if (!recipient) return notify("Enter a test recipient email in the configuration first.", true);
    setBusyId(id);
    const r = await fetch("/api/email-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "test-send", versionId: id, recipient }) });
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
          <h1>Email Settings</h1>
          <p className={styles.lead}>
            SMTP/API provider, host and port, sender name and email, restricted secret, reply-to and a
            test recipient — then an authentication test, one authorized test send, and activation.
            Sender verification follows what the provider supports; credentials never reach the logs.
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
          <div className={styles.artMail}><Mail size={22} /></div>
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
            <small>{activeVersion ? `${activeVersion.provider} · ${activeVersion.host}:${activeVersion.port}` : "Save and activate a draft"}</small>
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
          <Mail size={17} />
          <div>
            <span>Sender</span>
            <strong style={{ fontSize: 15 }}>{activeVersion?.senderName || form.senderName || "—"}</strong>
            <small>{activeVersion?.senderEmail || form.senderEmail || "Not configured"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Signal size={17} />
          <div>
            <span>Last auth test</span>
            <strong style={{ fontSize: 15 }}>{lastTest || "Not tested"}</strong>
            <small>Gateway not wired — honest recording</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldCheck size={16} />
        <div>
          <b>Credentials restricted &amp; masked.</b> Passwords are stored masked only (never shown in
          full or logged) and are not retained for dispatch — a live gateway must be wired through a
          configured relay. TLS/STARTTLS selection follows provider support. A failed provider setup
          never blocks other modules.
        </div>
      </div>

      {/* ------------------------------------------- 01 SMTP / API provider */}
      <section className={styles.panel} id="es-config">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>SMTP / API provider</h2>
              <p>Each save is a new draft version. The password field is masked on screen and stored masked after save.</p>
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
            <span className={styles.label}>Host</span>
            <input className={styles.input} maxLength={160} onChange={(e) => setForm((f) => ({ ...f, host: e.target.value }))} value={form.host} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Port</span>
            <input className={styles.input} min={1} onChange={(e) => setForm((f) => ({ ...f, port: Number(e.target.value) || 587 }))} type="number" value={form.port} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Username</span>
            <input className={styles.input} maxLength={160} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} value={form.username} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Password (secret)</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder="masked after save" type="password" value={form.password} />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Use TLS</span>
            <div>
              <button
                aria-pressed={form.useTls}
                className={`${styles.optToggle} ${form.useTls ? styles.optToggleOn : ""}`}
                onClick={() => setForm((f) => ({ ...f, useTls: !f.useTls }))}
                type="button"
              >
                {form.useTls ? "TLS on" : "TLS off"}
              </button>
            </div>
            <p className={styles.hint}>STARTTLS/none follows provider support — this switch records whether the transport should encrypt.</p>
          </div>
          <label className={styles.field}>
            <span className={styles.label}>Sender name</span>
            <input className={styles.input} maxLength={120} onChange={(e) => setForm((f) => ({ ...f, senderName: e.target.value }))} value={form.senderName} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Sender email</span>
            <input className={styles.input} maxLength={150} onChange={(e) => setForm((f) => ({ ...f, senderEmail: e.target.value }))} value={form.senderEmail} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Reply-to</span>
            <input className={styles.input} maxLength={150} onChange={(e) => setForm((f) => ({ ...f, replyTo: e.target.value }))} value={form.replyTo} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Test recipient</span>
            <input className={styles.input} maxLength={150} onChange={(e) => setForm((f) => ({ ...f, testRecipient: e.target.value }))} placeholder="name@example.com" value={form.testRecipient} />
          </label>
        </div>
        <p className={styles.maskNote}>
          <KeyRound size={12} /> Stored masked: only the last 4 characters are kept; the full password is never
          retrievable, logged, or exportable.
        </p>
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — activation (admin only) makes it the school-wide email configuration.
          </span>
          <button className={styles.saveBtn} disabled={loading || !form.host.trim() || !form.senderEmail.trim()} onClick={() => void save()} type="button">
            <span className={styles.sendIcon}><Save size={12} /></span>
            Save version (draft)
          </button>
        </div>
      </section>

      {/* ---------------------------------------------- test result */}
      {testResult ? (
        <div className={styles.testResult}>
          <ShieldCheck size={16} />
          <div>
            <b>Test result: {testResult.status}</b>
            <small>{testResult.detail}</small>
          </div>
        </div>
      ) : null}

      {/* ---------------------------------------------- 02 versions */}
      <section className={styles.panel} id="es-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Versions</h2>
              <p>Test authentication and one authorized test send per version; activating (admin only) makes it live.</p>
            </div>
          </div>
          <small>{versions.length} version(s)</small>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Provider</th><th>Host/Port</th><th>Sender</th><th>Last test</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.provider}</td>
                    <td>{v.host}:{v.port}<small>{v.useTls ? "TLS on" : "no TLS"} · {v.username || "no username"}</small></td>
                    <td>{v.senderName || "—"}<small>&lt;{v.senderEmail}&gt;</small></td>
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
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testAuth(v.id)} type="button">
                          <KeyRound size={12} />
                          Test auth
                        </button>
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testSend(v.id)} type="button">
                          <Mail size={12} />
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
          <p className={styles.hint}>{loading ? "Loading versions…" : "No versions yet — configure the provider above and save the first draft."}</p>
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
