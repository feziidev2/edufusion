"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck, History, Landmark, RefreshCw, Save, Scale, ShieldCheck,
  Wallet,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./payment-settings-view.module.css";

type Version = {
  id: number; versionNo: string; currency: string; enabledMethods: string; bankInstructions: string;
  sandboxMode: boolean; gatewayProvider: string; gatewayKeyMasked: string; gatewaySecretMasked: string;
  webhookVerifyTokenMasked: string; partialPaymentsAllowed: boolean; overpaymentPolicy: string; refundApproval: string;
  lastTestStatus: string; lastTestDetail: string; lastTestAt: string; isActive: boolean;
  activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

type RecStats = { pending: number; posted: number; postedTotal: number; rejected: number; demo: number };

export default function PaymentSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [options, setOptions] = useState<{ methods: string[]; gateways: string[]; overpaymentPolicies: string[]; refundApprovals: string[] } | null>(null);
  const [form, setForm] = useState({ currency: "PKR", enabledMethods: ["cash", "bank"] as string[], bankInstructions: "", sandboxMode: true, gatewayProvider: "", gatewayKey: "", gatewaySecret: "", webhookVerifyToken: "", partialPaymentsAllowed: true, overpaymentPolicy: "credit", refundApproval: "admin" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [testResult, setTestResult] = useState<{ status: string; detail: string } | null>(null);
  const [reconcile, setReconcile] = useState<{ detail: string; stats?: RecStats } | null>(null);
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
      const res = await fetch("/api/payment-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Payment settings could not be loaded.");
      const d = payload as { versions: Version[]; options: { methods: string[]; gateways: string[]; overpaymentPolicies: string[]; refundApprovals: string[] }; userRole: string };
      setVersions(d.versions);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) setForm((f) => ({ ...f, currency: active.currency, enabledMethods: active.enabledMethods.split(",").filter(Boolean), bankInstructions: active.bankInstructions, sandboxMode: active.sandboxMode, gatewayProvider: active.gatewayProvider, partialPaymentsAllowed: active.partialPaymentsAllowed, overpaymentPolicy: active.overpaymentPolicy, refundApproval: active.refundApproval }));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payment settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/payment-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      const msg = (payload as { message?: string }).message || "Done.";
      const detail = (payload as { detail?: string }).detail;
      if (detail) setTestResult({ status: (payload as { status?: string }).status || "Failed", detail });
      if (body.kind === "reconcile") setReconcile({ detail: msg, stats: (payload as { stats?: RecStats }).stats });
      notify(msg);
      if (body.kind !== "reconcile") await load();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", true);
      return false;
    }
  };

  const save = async () => {
    if (!form.enabledMethods.length) return notify("Enable at least one payment method.", true);
    await act({ kind: "save", currency: form.currency, enabledMethods: form.enabledMethods, bankInstructions: form.bankInstructions, sandboxMode: form.sandboxMode, gatewayProvider: form.gatewayProvider, gatewayKey: form.gatewayKey, gatewaySecret: form.gatewaySecret, webhookVerifyToken: form.webhookVerifyToken, partialPaymentsAllowed: form.partialPaymentsAllowed, overpaymentPolicy: form.overpaymentPolicy, refundApproval: form.refundApproval });
    setForm((f) => ({ ...f, gatewayKey: "", gatewaySecret: "", webhookVerifyToken: "" }));
  };

  const toggleMethod = (m: string) => setForm((f) => ({ ...f, enabledMethods: f.enabledMethods.includes(m) ? f.enabledMethods.filter((x) => x !== m) : [...f.enabledMethods, m] }));

  const testTransaction = (id: number) => { setBusyId(id); return act({ kind: "test-transaction", versionId: id }).finally(() => setBusyId(null)); };
  const runReconcile = () => act({ kind: "reconcile" });

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const lastTest = versions.find((v) => v.lastTestStatus)?.lastTestStatus;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Payment Settings</h1>
          <p className={styles.lead}>
            Currency, enabled cash/bank/gateway methods, bank instructions, sandbox or live mode,
            masked gateway credentials, webhook verification, partial payments and overpayment
            policy — then a transaction test, a live ledger reconciliation, and activation. Test
            payments never post to the live ledger; secret rotation and audit stay available.
          </p>
          <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
            <RefreshCw size={15} className={loading ? styles.spin : undefined} />
            Refresh
          </button>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artNote}><span /><span /><span /></div>
          <div className={styles.artCard}><Wallet size={22} /></div>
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
            <small>{activeVersion ? `${activeVersion.currency} · ${activeVersion.enabledMethods}` : "Save and activate a draft"}</small>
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
          <Landmark size={17} />
          <div>
            <span>Mode</span>
            <strong>{activeVersion ? (activeVersion.sandboxMode ? "Sandbox" : "Live") : form.sandboxMode ? "Sandbox" : "Live"}</strong>
            <small>{activeVersion ? `${activeVersion.gatewayProvider || "no gateway"} · ${activeVersion.gatewayKeyMasked || "no key"}` : "Gateway credentials masked"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Scale size={17} />
          <div>
            <span>Policy</span>
            <strong style={{ fontSize: 15 }}>{activeVersion?.overpaymentPolicy ? activeVersion.overpaymentPolicy[0].toUpperCase() + activeVersion.overpaymentPolicy.slice(1) : "—"}</strong>
            <small>Refund approval: {activeVersion?.refundApproval || form.refundApproval}</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldCheck size={16} />
        <div>
          <b>Test payments never post to the live ledger.</b> Gateway key, gateway secret and the
          webhook verify token are stored masked only (last 4 characters) and never logged or
          exportable. Secrets can be rotated by saving a new version; a failed provider setup never
          blocks cash or bank collection.
        </div>
      </div>

      {/* ------------------------------------------- 01 currency & methods */}
      <section className={styles.panel} id="ps-config">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Currency &amp; methods</h2>
              <p>Each save is a new draft version. Only enabled methods appear to collectors; policy decides overpayment and refunds.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Currency</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))} value={form.currency}>
              {["PKR", "USD", "EUR", "GBP", "AED"].map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Enabled methods</span>
            <div className={styles.chipRow}>
              {(options?.methods ?? ["cash", "bank", "gateway"]).map((m) => (
                <button aria-pressed={form.enabledMethods.includes(m)} className={`${styles.chip} ${form.enabledMethods.includes(m) ? styles.chipOn : ""}`} key={m} onClick={() => toggleMethod(m)} type="button">
                  {m}
                </button>
              ))}
            </div>
          </div>
          <label className={styles.field}>
            <span className={styles.label}>Sandbox mode</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, sandboxMode: e.target.value === "yes" }))} value={form.sandboxMode ? "yes" : "no"}>
              <option value="yes">Sandbox (test)</option>
              <option value="no">Live</option>
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Gateway provider</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, gatewayProvider: e.target.value }))} value={form.gatewayProvider}>
              <option value="">— none —</option>
              {(options?.gateways ?? ["JazzCash"]).map((g) => <option key={g}>{g}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Gateway key (secret)</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, gatewayKey: e.target.value }))} placeholder="masked after save" type="password" value={form.gatewayKey} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Gateway secret (secret)</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, gatewaySecret: e.target.value }))} placeholder="masked after save" type="password" value={form.gatewaySecret} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Webhook verify token</span>
            <input className={styles.input} onChange={(e) => setForm((f) => ({ ...f, webhookVerifyToken: e.target.value }))} placeholder="masked after save" type="password" value={form.webhookVerifyToken} />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Partial payments</span>
            <div className={styles.chipRow}>
              <button aria-pressed={form.partialPaymentsAllowed} className={`${styles.chip} ${form.partialPaymentsAllowed ? styles.chipOn : ""}`} onClick={() => setForm((f) => ({ ...f, partialPaymentsAllowed: !f.partialPaymentsAllowed }))} type="button">
                {form.partialPaymentsAllowed ? "allowed" : "not allowed"}
              </button>
            </div>
          </div>
          <label className={styles.field}>
            <span className={styles.label}>Overpayment policy</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, overpaymentPolicy: e.target.value }))} value={form.overpaymentPolicy}>
              {(options?.overpaymentPolicies ?? ["credit", "refund", "reject"]).map((p) => <option key={p} value={p}>{p === "credit" ? "Credit to account" : p === "refund" ? "Refund" : "Reject"}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Refund approval</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, refundApproval: e.target.value }))} value={form.refundApproval}>
              {(options?.refundApprovals ?? ["admin", "finance", "principal"]).map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label className={`${styles.field} ${styles.fieldWide}`}>
            <span className={styles.label}>Bank instructions (shown to parents)</span>
            <textarea className={styles.textarea} maxLength={1000} onChange={(e) => setForm((f) => ({ ...f, bankInstructions: e.target.value }))} value={form.bankInstructions} />
          </label>
        </div>
        <p className={styles.maskNote}>
          <ShieldCheck size={12} /> Stored masked: only the last 4 characters of each secret are kept;
          the full tokens are never retrievable, logged, or exportable.
        </p>
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — activation (admin only) makes it the school-wide payment configuration.
          </span>
          <button className={styles.saveBtn} disabled={loading || !form.enabledMethods.length} onClick={() => void save()} type="button">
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

      {/* ---------------------------------------------- 02 versions & reconcile */}
      <section className={styles.panel} id="ps-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Versions &amp; reconciliation</h2>
              <p>Run a sandbox transaction test per version, reconcile the live ledger, and activate (admin only).</p>
            </div>
          </div>
          <small>{versions.length} version(s)</small>
        </div>
        {reconcile ? (
          <div className={styles.reconcileCard}>
            <div>{reconcile.detail}</div>
            {reconcile.stats ? (
              <div className={styles.recStats}>
                <div className={styles.recStat}><b>{reconcile.stats.posted}</b><small>Posted</small></div>
                <div className={styles.recStat}><b className={reconcile.stats.pending ? styles.recWarn : undefined}>{reconcile.stats.pending}</b><small>Pending verification</small></div>
                <div className={styles.recStat}><b>{reconcile.stats.rejected}</b><small>Rejected / reversed</small></div>
                <div className={styles.recStat}><b>{reconcile.stats.demo}</b><small>Demo rows</small></div>
              </div>
            ) : null}
          </div>
        ) : null}
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Currency</th><th>Methods</th><th>Mode</th><th>Gateway</th><th>Policy</th><th>Last test</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.currency}</td>
                    <td><small>{v.enabledMethods}{v.partialPaymentsAllowed ? " · partial OK" : ""}</small></td>
                    <td><span className={`${styles.tag} ${v.sandboxMode ? styles.tagAmber : styles.tagGreen}`}>{v.sandboxMode ? "SANDBOX" : "LIVE"}</span></td>
                    <td><small>{v.gatewayProvider || "—"}<br />{v.gatewayKeyMasked || "no key"} · {v.webhookVerifyTokenMasked || "no verify token"}</small></td>
                    <td><small>Overpay: {v.overpaymentPolicy}<br />Refund: {v.refundApproval}</small></td>
                    <td>
                      {v.lastTestStatus
                        ? <span className={`${styles.tag} ${v.lastTestStatus === "Sent" || v.lastTestStatus === "Passed" ? styles.tagGreen : styles.tagRed}`}>{v.lastTestStatus}</span>
                        : <span className={`${styles.tag} ${styles.tagSlate}`}>Not tested</span>}
                      {v.lastTestDetail ? <small>{v.lastTestDetail}</small> : null}
                    </td>
                    <td><span className={`${styles.tag} ${v.isActive ? styles.tagGreen : styles.tagSlate}`}>{v.isActive ? "ACTIVE" : "Draft"}</span></td>
                    <td>{v.createdBy}</td>
                    <td>
                      <div className={styles.rowActions}>
                        <button className={styles.miniBtn} disabled={loading || busyId === v.id} onClick={() => void testTransaction(v.id)} type="button">
                          <Wallet size={12} />
                          Test transaction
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
          <p className={styles.hint}>{loading ? "Loading versions…" : "No versions yet — configure the currency and methods above and save the first draft."}</p>
        )}
        {isAdmin ? (
          <div className={styles.foot}>
            <span className={styles.counter}>Reconcile reviews the live ledger without changing anything — pending payments still need verification.</span>
            <button className={styles.miniBtn} disabled={loading} onClick={() => void runReconcile()} type="button">
              <Scale size={13} />
              Run reconciliation
            </button>
          </div>
        ) : null}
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
