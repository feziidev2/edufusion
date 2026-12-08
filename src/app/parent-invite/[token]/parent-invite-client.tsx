"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Lock, ShieldCheck, XCircle } from "lucide-react";

type InviteInfo = {
  fullName: string;
  email: string;
  relationship: string;
  familyId: string;
  identityVerified: boolean;
  children: { name: string; grade: string; section: string }[];
};

export default function ParentInviteClient({ token }: { token: string }) {
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [email, setEmail] = useState("");
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/parent-invite/${encodeURIComponent(token)}`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "This invite link could not be opened.");
        setInfo(data as InviteInfo);
        // Pre-filled but not pre-verified: the guardian still has to confirm
        // the details belong to them.
        setEmail(String(data.email ?? ""));
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : "This invite link could not be opened."));
  }, [token]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (password.length < 8) { setError("Choose a password of at least 8 characters."); return; }
    if (password !== confirm) { setError("The two passwords do not match."); return; }

    setBusy(true);
    try {
      const response = await fetch(`/api/parent-invite/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, mobile, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Your account could not be activated.");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your account could not be activated.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="auth-card">
        <header className="auth-head">
          <p className="eyebrow">EduFusion Suite</p>
          <h1>Activate your guardian account</h1>
        </header>

        {loadError ? (
          <div className="form-message error"><XCircle size={16} /> {loadError}</div>
        ) : !info ? (
          <p className="form-hint">Checking your invite…</p>
        ) : done ? (
          <div className="form-message saved">
            <CheckCircle2 size={16} /> Your account is active. You can now sign in with {info.email}.
          </div>
        ) : (
          <form onSubmit={submit}>
            <section className="invite-summary">
              <h2>{info.fullName}</h2>
              <p>
                {info.relationship} · Family {info.familyId}
                {info.identityVerified ? " · identity confirmed by the school" : " · identity pending confirmation"}
              </p>
              {info.children.length ? (
                <ul>
                  {info.children.map((child) => (
                    <li key={child.name}>{child.name} — {child.grade} {child.section}</li>
                  ))}
                </ul>
              ) : (
                <p className="form-hint">No children are linked to this account yet.</p>
              )}
            </section>

            {error ? <div className="form-message error"><XCircle size={16} /> {error}</div> : null}

            <label className="auth-field">
              <span><ShieldCheck size={14} /> Email on file</span>
              <input autoComplete="username" onChange={(e) => setEmail(e.target.value)} required type="email" value={email} />
            </label>
            <label className="auth-field">
              <span><ShieldCheck size={14} /> Mobile on file</span>
              <input autoComplete="tel" onChange={(e) => setMobile(e.target.value)} placeholder="03xx…" required value={mobile} />
            </label>
            <label className="auth-field">
              <span><KeyRound size={14} /> New password</span>
              <input autoComplete="new-password" minLength={8} onChange={(e) => setPassword(e.target.value)} required type="password" value={password} />
            </label>
            <label className="auth-field">
              <span><Lock size={14} /> Confirm password</span>
              <input autoComplete="new-password" minLength={8} onChange={(e) => setConfirm(e.target.value)} required type="password" value={confirm} />
            </label>

            <button className="btn primary wide" disabled={busy} type="submit">
              {busy ? "Activating…" : "Activate my account"}
            </button>
            <p className="form-hint">
              You are setting your own password. If more than one guardian is registered for these children,
              each sets a separate password — no shared family login.
            </p>
          </form>
        )}
      </div>
    </main>
  );
}