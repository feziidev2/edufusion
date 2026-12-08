"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  CheckCircle2,
  Clock3,
  KeyRound,
  Link2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Timer,
  Unlock,
  X,
  XCircle,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./change-password-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type Policy = { minLength: number; requireUpper: boolean; requireLower: boolean; requireDigit: boolean; requireSpecial: boolean };
type Me = {
  policy: Policy;
  policyText: string;
  failedAttempts: number;
  lockedUntil: string;
  isLocked: boolean;
  passwordChangedAt: string;
  userRole: string;
};

export default function ChangePasswordView({ page }: { page: PageSpec }) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [copied, setCopied] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [resetEmail, setResetEmail] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [resetLink, setResetLink] = useState("");

  const [unlockUserId, setUnlockUserId] = useState("");

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/change-password", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Password settings could not be loaded.");
      const d = payload as { policy: Policy; policyText: string; failedAttempts: number; lockedUntil: string; isLocked: boolean; passwordChangedAt: string; userRole: string };
      setMe({ ...d, userRole: d.userRole });
      setIsAdmin(d.userRole === "admin");
      setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Password settings could not be loaded."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/change-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await res.json();
    if (!res.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
    return payload;
  };

  const change = async () => {
    if (!me) return;
    setBusy(true);
    setError("");
    try {
      const payload = await act({ kind: "change", currentPassword, newPassword, confirmPassword });
      notify(String((payload as { message?: string }).message || "Password updated."));
      setCurrentPassword(""); setNewPassword(""); setConfirmPassword("");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Password change failed."); }
    finally { setBusy(false); }
  };

  const requestReset = async () => {
    if (!resetEmail) { setError("Enter the account email to request a reset link."); return; }
    setBusy(true);
    setError("");
    try {
      const payload = await act({ kind: "request-reset", email: resetEmail });
      setResetLink((payload as { resetLink?: string }).resetLink || "");
      notify("Reset link issued (valid 30 minutes).");
    } catch (err) { setError(err instanceof Error ? err.message : "Reset request failed."); }
    finally { setBusy(false); }
  };

  const confirmReset = async () => {
    if (!resetEmail || !resetToken || !resetNewPassword) { setError("Email, reset token and new password are required."); return; }
    setBusy(true);
    setError("");
    try {
      const payload = await act({ kind: "confirm-reset", email: resetEmail, token: resetToken, newPassword: resetNewPassword });
      notify((payload as { message?: string }).message || "Password reset successful.");
      setResetToken(""); setResetNewPassword(""); setResetLink("");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Password reset failed."); }
    finally { setBusy(false); }
  };

  const unlock = async () => {
    if (!unlockUserId) { setError("Enter the user id to unlock."); return; }
    setBusy(true);
    setError("");
    try {
      const payload = await act({ kind: "unlock", userId: unlockUserId });
      notify((payload as { message?: string }).message || "Account unlocked.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Unlock failed."); }
    finally { setBusy(false); }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(location.origin + resetLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 4000);
    } catch { /* clipboard unavailable — the link stays selectable in the box */ }
  };

  const policy = me?.policy ?? { minLength: 8, requireUpper: true, requireLower: true, requireDigit: true, requireSpecial: true };
  const checks: { label: string; ok: boolean }[] = [
    { label: `At least ${policy.minLength} characters`, ok: newPassword.length >= policy.minLength },
    { label: "Uppercase letter (A–Z)", ok: !policy.requireUpper || /[A-Z]/.test(newPassword) },
    { label: "Lowercase letter (a–z)", ok: !policy.requireLower || /[a-z]/.test(newPassword) },
    { label: "Digit (0–9)", ok: !policy.requireDigit || /\d/.test(newPassword) },
    { label: "Special character (!@#…)", ok: !policy.requireSpecial || /[^A-Za-z0-9]/.test(newPassword) },
  ];
  const policyMet = checks.every((c) => c.ok);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canChange = Boolean(me) && !busy && currentPassword.length > 0 && newPassword.length > 0 && confirmPassword.length > 0 && policyMet && passwordsMatch;

  const metrics = [
    { label: "Password policy", value: `${policy.minLength}+ chars · all rules`, icon: ShieldCheck },
    { label: "Failed attempts", value: `${me?.failedAttempts ?? 0}${(me?.failedAttempts ?? 0) >= 4 ? " — lock near" : ""}`, icon: XCircle },
    { label: "Account lock", value: me?.isLocked ? "LOCKED" : "Open", icon: Lock },
    { label: "Last changed", value: me?.passwordChangedAt ? me.passwordChangedAt.slice(0, 10) : "never", icon: Clock3 },
  ];

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><KeyRound size={17} /> {page.module}</p>
          <h1>Account &amp; password security</h1>
          <p>
            Change your password under the active policy, issue a single-use expiring reset link, and recover locked
            accounts — every action is bcrypt-verified and audited.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#pw-change">Change password <ArrowDown size={15} /></a>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spin : undefined} size={15} />
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><Lock size={44} /></div>
          <span><KeyRound size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Security posture">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      <div className={styles.statusRow} style={{ borderRadius: 12 }}>
        <ShieldCheck size={19} />
        <span>
          <b>Security posture.</b> Current password is bcrypt-verified before any change; other sessions are revoked on
          success. Five wrong attempts lock the account for 15 minutes; forgotten passwords use a single-use token that
          expires in 30 minutes.
        </span>
        <span className={`${styles.tag} ${me?.isLocked ? styles.tagRed : styles.tagGreen}`} style={{ marginLeft: "auto" }}>
          {me?.isLocked ? "Locked" : loading ? "Checking…" : "Unlocked"}
        </span>
        <Link className={`${styles.tag} ${styles.tagSlate}`} href="/login-logs">
          Login logs
        </Link>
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

      {/* ------------------------------------------------ change password */}
      <div className={styles.panel} id="pw-change">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Change password</h2>
              <p>Verify your current password, then set the new one — sessions elsewhere are revoked.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${passwordMismatch ? styles.tagRed : passwordsMatch ? styles.tagGreen : styles.tagSlate}`}>
              {passwordMismatch ? "Passwords differ" : passwordsMatch ? "Passwords match" : "Awaiting confirm"}
            </span>
          </div>
        </div>
        <div className={styles.split}>
          <div className={styles.grid}>
            <label className={styles.field}>
              <span>Current password</span>
              <input onChange={(e) => setCurrentPassword(e.target.value)} type="password" value={currentPassword} />
            </label>
            <label className={styles.field}>
              <span>New password</span>
              <input onChange={(e) => setNewPassword(e.target.value)} type="password" value={newPassword} />
            </label>
            <label className={styles.field}>
              <span>Confirm new password</span>
              <input onChange={(e) => setConfirmPassword(e.target.value)} type="password" value={confirmPassword} />
              {passwordsMatch || passwordMismatch ? (
                <span className={`${styles.match} ${passwordsMatch ? styles.matchOn : styles.matchBad}`}>
                  {passwordsMatch ? <Check size={11} /> : <X size={11} />}
                  {passwordsMatch ? "Both entries match" : "Entries do not match"}
                </span>
              ) : null}
            </label>
          </div>
          <div className={styles.checklist} aria-label="Password policy checklist">
            <span className={styles.checklistTitle}>Policy checklist</span>
            {checks.map((c) => (
              <span className={styles.checkItem} key={c.label}>
                <span className={`${styles.checkDot} ${c.ok ? styles.checkOn : ""}`} aria-hidden="true"><Check size={11} /></span>
                <span>{c.label}</span>
                {c.ok ? <CheckCircle2 size={13} style={{ marginLeft: "auto", color: "#0b5c31" }} /> : null}
              </span>
            ))}
          </div>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <Lock size={13} />
            New password must meet every checklist rule before it can be saved.
          </span>
          <div className={styles.btnRow}>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={!canChange} onClick={() => void change()} type="button">
              <KeyRound size={14} />
              {busy ? "Updating…" : "Update securely"}
            </button>
          </div>
        </div>
      </div>

      {/* --------------------------------------------------- reset flow */}
      <div className={styles.panel} id="pw-reset">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Forgot / reset password</h2>
              <p>Issue a single-use token, then set a fresh password with it. Tokens expire in 30 minutes.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${styles.tagAmber}`}><Timer size={12} /> 30 min validity</span>
            <span className={`${styles.tag} ${styles.tagSlate}`}>Single use</span>
          </div>
        </div>
        <div className={styles.grid}>
          <label className={styles.field}>
            <span>Account email</span>
            <input onChange={(e) => setResetEmail(e.target.value)} type="email" value={resetEmail} />
            <span className={styles.fieldHint}>The response never reveals whether the email exists.</span>
          </label>
          <label className={styles.field}>
            <span>Reset token</span>
            <input onChange={(e) => setResetToken(e.target.value)} value={resetToken} />
          </label>
          <label className={styles.field}>
            <span>New password (reset)</span>
            <input onChange={(e) => setResetNewPassword(e.target.value)} type="password" value={resetNewPassword} />
          </label>
        </div>
        <div className={styles.panelFoot}>
          <span className={styles.footNote}>
            <Link2 size={13} />
            Email transport is not wired in this environment — deliver the link out-of-band.
          </span>
          <div className={styles.btnRow}>
            <button className={styles.btn} disabled={busy || !resetEmail} onClick={() => void requestReset()} type="button">
              Request reset link
            </button>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy || !resetToken || !resetNewPassword} onClick={() => void confirmReset()} type="button">
              Confirm reset
            </button>
          </div>
        </div>
        {resetLink ? (
          <div className={styles.linkRow}>
            <label className={styles.linkBox}>
              <Link2 size={15} />
              <input readOnly value={resetLink} />
            </label>
            <button className={styles.btn} onClick={() => void copyLink()} type="button">
              {copied ? <Check size={14} /> : <Link2 size={14} />}
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        ) : null}
      </div>

      {/* --------------------------------------------------- lock / unlock */}
      <div className={styles.panel} id="pw-lock">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Account lock / recovery</h2>
              <p>Admins can clear failed attempts and lift a 15-minute lock for any user id.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${isAdmin ? styles.tagGreen : styles.tagSlate}`}>
              {isAdmin ? "Admin actions available" : "Admin only"}
            </span>
          </div>
        </div>
        <div className={styles.grid}>
          <label className={styles.field}>
            <span>User id</span>
            <input onChange={(e) => setUnlockUserId(e.target.value)} type="number" value={unlockUserId} />
          </label>
          <div className={styles.statusList} style={{ marginTop: 0 }}>
            <div className={styles.statusRow}>
              <XCircle size={15} />
              <span>Failed attempts: <b>{me?.failedAttempts ?? 0}</b> · lock triggers at 5</span>
            </div>
            <div className={styles.statusRow}>
              <Lock size={15} />
              <span>Locked until: <b>{me?.lockedUntil || "—"}</b></span>
            </div>
            <div className={styles.statusRow}>
              <Clock3 size={15} />
              <span>Password changed: <b>{me?.passwordChangedAt || "never"}</b></span>
            </div>
          </div>
        </div>
        {isAdmin ? (
          <div className={styles.panelFoot}>
            <span className={styles.footNote}>
              <Unlock size={13} />
              Unlocking resets the failure counter; audit logged.
            </span>
            <div className={styles.btnRow}>
              <button className={styles.btn} disabled={busy || !unlockUserId} onClick={() => void unlock()} type="button">
                <Unlock size={14} />
                Unlock account
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
