"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck, Globe, History, MessageCircle, RefreshCw, Save, ShieldCheck,
  Signal, Webhook,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./whatsapp-api-settings-view.module.css";

type Version = {
  id: number; versionNo: string; provider: string; businessNumber: string; phoneNumberId: string;
  accountId: string; wabaId: string; graphVersion: string;
  apiTokenMasked: string; webhookVerifyTokenMasked: string; templatesSynced: boolean; templateCount: number;
  permittedChannels: string; lastTestStatus: string; lastTestDetail: string; lastTestAt: string; isActive: boolean;
  activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

type ActiveState = {
  ready: boolean; reason?: string; provider?: string; versionNo?: string; displayNumber?: string;
  phoneNumberId?: string; wabaId?: string; graphVersion?: string; permittedChannels?: string[];
  templatesSynced?: boolean; templateCount?: number; webhookUrl?: string;
};

export default function WhatsAppApiSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [active, setActive] = useState<ActiveState | null>(null);
  const [options, setOptions] = useState<{ providers: string[]; channels: string[]; graphVersions?: string[] } | null>(null);
  const [form, setForm] = useState({
    provider: "Meta Cloud API", businessNumber: "", phoneNumberId: "", accountId: "", wabaId: "",
    graphVersion: "v21.0", apiToken: "", webhookVerifyToken: "", templatesSynced: false,
    permittedChannels: ["text", "template"] as string[],
  });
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
      const res = await fetch("/api/whatsapp-api-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "WhatsApp API settings could not be loaded.");
      const d = payload as { versions: Version[]; options: { providers: string[]; channels: string[]; graphVersions?: string[] }; userRole: string; active: ActiveState };
      setVersions(d.versions);
      setOptions(d.options);
      setActive(d.active ?? null);
      setIsAdmin(d.userRole === "admin");
      const activeVersion = d.versions.find((v) => v.isActive);
      if (activeVersion) {
        setForm((f) => ({
          ...f,
          provider: activeVersion.provider,
          businessNumber: activeVersion.businessNumber,
          phoneNumberId: activeVersion.phoneNumberId,
          accountId: activeVersion.accountId,
          wabaId: activeVersion.wabaId,
          graphVersion: activeVersion.graphVersion,
          permittedChannels: activeVersion.permittedChannels.split(",").map((s) => s.trim()).filter(Boolean),
          templatesSynced: activeVersion.templatesSynced,
        }));
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "WhatsApp API settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/whatsapp-api-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
    if (!form.businessNumber.trim()) return notify("Business number is required.", true);
    if (!form.phoneNumberId.trim()) return notify("Phone Number ID is required for the WhatsApp Cloud API.", true);
    if (!form.wabaId.trim()) return notify("WhatsApp Business Account (WABA) ID is required.", true);
    if (!form.apiToken.trim()) return notify("Permanent access token is required for the WhatsApp Cloud API.", true);
    await act({
      kind: "save", provider: form.provider, businessNumber: form.businessNumber, phoneNumberId: form.phoneNumberId,
      accountId: form.accountId, wabaId: form.wabaId, graphVersion: form.graphVersion,
      apiToken: form.apiToken, webhookVerifyToken: form.webhookVerifyToken,
      templatesSynced: form.templatesSynced, permittedChannels: form.permittedChannels.join(","),
    });
    setForm((f) => ({ ...f, apiToken: "", webhookVerifyToken: "" }));
  };

  const testConnection = (id: number) => { setBusyId(id); return act({ kind: "test-connection", versionId: id }).finally(() => setBusyId(null)); };
  const testTemplate = (id: number) => { setBusyId(id); return act({ kind: "test-template", versionId: id }).finally(() => setBusyId(null)); };

  const toggleChannel = (c: string) => setForm((f) => ({ ...f, permittedChannels: f.permittedChannels.includes(c) ? f.permittedChannels.filter((x) => x !== c) : [...f.permittedChannels, c] }));

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const lastTest = versions.find((v) => v.lastTestStatus)?.lastTestStatus;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>WhatsApp API Settings</h1>
          <p className={styles.lead}>
            Provider and business number, Phone Number ID, WABA ID, Graph API version, permanent access
            token, webhook verification, template sync and permitted channels — then a connection test, a
            template test, and activation. This installation runs the WhatsApp Cloud API (Meta) only, and
            inbound events are authenticity-checked via the webhook verify token.
          </p>
          <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
            <RefreshCw size={15} className={loading ? styles.spin : undefined} />
            Refresh
          </button>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artBubble}><span /><span /><span /></div>
          <div className={styles.artWa}><MessageCircle size={24} /></div>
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
            <small>{activeVersion ? `${activeVersion.provider} · +${activeVersion.businessNumber.replace(/\D/g, "").slice(0, 12)}` : "Save and activate a draft"}</small>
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
          <Globe size={17} />
          <div>
            <span>Permitted channels</span>
            <strong style={{ fontSize: 15 }}>{activeVersion?.permittedChannels || form.permittedChannels.join(", ") || "—"}</strong>
            <small>{activeVersion?.templatesSynced || form.templatesSynced ? "templates synced" : "templates not synced"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Signal size={17} />
          <div>
            <span>Last connection test</span>
            <strong style={{ fontSize: 15 }}>{lastTest || "Not tested"}</strong>
            <small>Real test against the Meta Graph API</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <Webhook size={16} />
        <div>
          <b>WhatsApp Cloud API (Meta) — real credentials, real delivery.</b>
          The access token and webhook verify token are stored encrypted on the server (AES-256-GCM, key derived
          from AUTH_SECRET) and are never returned to the browser, logged or exported. The screen shows only the
          masked form. “Test connection” really calls Meta, and “Test template” really reads the approved
          templates of your WABA.
          <br />
          <b>Webhook URL (paste in Meta):</b> <code className={styles.code}>{active?.webhookUrl ?? `${typeof window === "undefined" ? "" : window.location.origin}/api/whatsapp/webhook`}</code>
          {active && !active.ready ? <> <br /><b>Not ready:</b> {active.reason}</> : null}
        </div>
      </div>

      {/* ------------------------------------------- 01 provider configuration */}
      <section className={styles.panel} id="wa-config">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Provider configuration</h2>
              <p>Each save is a new draft version. Both secret fields are masked on screen and stored masked after save.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Provider</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))} value={form.provider}>
              {(options?.providers ?? ["Meta Cloud API"]).map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Business number</span>
            <input className={styles.input} maxLength={40} onChange={(e) => setForm((f) => ({ ...f, businessNumber: e.target.value }))} placeholder="+92 300 1234567" value={form.businessNumber} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Phone Number ID</span>
            <input className={styles.input} maxLength={40} onChange={(e) => setForm((f) => ({ ...f, phoneNumberId: e.target.value }))} placeholder="123456789012345" value={form.phoneNumberId} />
            <p className={styles.hint}>Meta → WhatsApp → API Setup → Phone number ID (digits only).</p>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>WhatsApp Business Account (WABA) ID</span>
            <input className={styles.input} maxLength={40} onChange={(e) => setForm((f) => ({ ...f, wabaId: e.target.value }))} placeholder="123456789012345" value={form.wabaId} />
            <p className={styles.hint}>Needed to read and sync the approved message templates.</p>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Account identifier</span>
            <input className={styles.input} maxLength={80} onChange={(e) => setForm((f) => ({ ...f, accountId: e.target.value }))} value={form.accountId} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Graph API version</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, graphVersion: e.target.value }))} value={form.graphVersion}>
              {(options?.graphVersions ?? ["v21.0"]).map((v) => <option key={v}>{v}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Permanent access token</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, apiToken: e.target.value }))} placeholder="EAAG… (masked after save)" type="password" value={form.apiToken} />
            <p className={styles.hint}>Meta → Developers → App → WhatsApp → Permanent access token. Stored encrypted on the server.</p>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Webhook verify token</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, webhookVerifyToken: e.target.value }))} placeholder="masked after save" type="password" value={form.webhookVerifyToken} />
            <p className={styles.hint}>Meta verifies the subscription with this token. Set the same value in your Meta webhook URL.</p>
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Permitted channels</span>
            <div className={styles.chipRow}>
              {(options?.channels ?? ["text", "template"]).map((c) => (
                <button aria-pressed={form.permittedChannels.includes(c)} className={`${styles.chip} ${form.permittedChannels.includes(c) ? styles.chipOn : ""}`} key={c} onClick={() => toggleChannel(c)} type="button">
                  {c}
                </button>
              ))}
            </div>
            <p className={styles.hint}>Only the selected channels may be used for outgoing dispatch; validation follows provider capability.</p>
          </div>
          <div className={styles.field}>
            <span className={styles.label}>Templates synced</span>
            <div>
              <button
                aria-pressed={form.templatesSynced}
                className={`${styles.optToggle} ${form.templatesSynced ? styles.optToggleOn : ""}`}
                onClick={() => setForm((f) => ({ ...f, templatesSynced: !f.templatesSynced }))}
                type="button"
              >
                {form.templatesSynced ? "synced" : "not synced"}
              </button>
            </div>
            <p className={styles.hint}>Flip after a successful template sync with the provider, if applicable.</p>
          </div>
        </div>
        <p className={styles.maskNote}>
          <ShieldCheck size={12} /> Stored masked: only the last 4 characters of each secret are kept;
          the full tokens are never retrievable, logged, or exportable.
        </p>
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — activation (admin only) makes it the school-wide WhatsApp gateway configuration.
          </span>
          <button className={styles.saveBtn} disabled={loading || !form.businessNumber.trim()} onClick={() => void save()} type="button">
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
      <section className={styles.panel} id="wa-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Versions</h2>
              <p>Test the connection and template sync per version; activating (admin only) makes it live.</p>
            </div>
          </div>
          <small>{versions.length} version(s)</small>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Provider</th><th>Business no.</th><th>Phone / WABA</th><th>Channels</th><th>Secrets</th><th>Templates</th><th>Last test</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.provider}<small>{v.graphVersion}</small></td>
                    <td>{v.businessNumber}<small>{v.accountId || "no account id"}</small></td>
                    <td><small>Phone {v.phoneNumberId || "—"}<br />WABA {v.wabaId || "—"}</small></td>
                    <td><small>{v.permittedChannels}</small></td>
                    <td><small>{v.apiTokenMasked || "no token"}<br />{v.webhookVerifyTokenMasked || "no verify token"}</small></td>
                    <td><span className={`${styles.tag} ${v.templatesSynced ? styles.tagGreen : styles.tagSlate}`}>{v.templatesSynced ? `SYNCED (${v.templateCount})` : "NOT SYNCED"}</span></td>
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
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testConnection(v.id)} type="button">
                          <Signal size={12} />
                          Test connection
                        </button>
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testTemplate(v.id)} type="button">
                          <MessageCircle size={12} />
                          Test template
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
          <span>{toast.text}</span>
          <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
        </div>
      ) : null}
    </section>
  );
}
