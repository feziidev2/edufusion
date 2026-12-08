"use client";

import { BadgeCheck, Search, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CertificatePublicResult } from "@/lib/student-certificates";
import base from "./exam-grades-particular-view.module.css";
import theme from "./exam-tabulation-view.module.css";
import styles from "./student-certificates-view.module.css";

export default function VerifyStudentCertificateView() {
  const [code, setCode] = useState("");
  const [holder, setHolder] = useState("");
  const [result, setResult] = useState<CertificatePublicResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const verify = useCallback(async (verificationCode: string, name: string) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await fetch("/api/certification/verify", { method: "POST", signal, cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: verificationCode, holder: name }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not verify the certificate.");
      if (!signal.aborted) setResult(payload);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Could not verify the certificate.");
    } finally { if (!signal.aborted) setBusy(false); }
  }, []);

  useEffect(() => {
    const refresh = () => {
      const initial = window.location.hash.slice(1);
      if (initial) { setCode(initial); setHolder(""); void verify(initial, ""); }
    };
    refresh();
    window.addEventListener("hashchange", refresh);
    return () => { window.removeEventListener("hashchange", refresh); pending.current?.abort(); };
  }, [verify]);

  return <main className={`${base.workspace} ${theme.workspace} ${styles.verifyPage}`}>
    <header className={`${base.hero} ${theme.hero}`}>
      <div className={base.heroCopy}><p className={base.eyebrow}><ShieldCheck size={17} /> Certification</p>
        <h1>Verify a certificate</h1><p>Enter the code printed on the certificate. Add the holder’s name to check that it matches the school record.</p>
      </div>
      <div className={theme.art} aria-hidden="true"><div><BadgeCheck size={40} /></div><span><ShieldCheck size={24} /></span></div>
    </header>
    <section className={base.panel}>
      <form className={styles.verifyCard} onSubmit={(event) => { event.preventDefault(); void verify(code, holder); }}>
        <label><span>Verification code</span><input autoCapitalize="characters" autoComplete="off" spellCheck={false} required maxLength={64} value={code}
          onChange={(event) => { setCode(event.target.value); setResult(null); setError(""); }} /></label>
        <label><span>Holder name (optional)</span><input autoComplete="off" maxLength={160} value={holder} onChange={(event) => { setHolder(event.target.value); setResult(null); }} /></label>
        <div className={base.actions}><button type="submit" className={theme.primary} disabled={busy || !code.trim()}><Search size={14} />{busy ? "Checking…" : "Verify certificate"}</button></div>
      </form>
    </section>
    {error && <p className={base.error} role="alert">{error}</p>}
    {result && <section className={styles.verifyStatus} data-revoked={result.status === "Revoked"} role="status">
      <h2>{result.status === "Revoked" ? "Revoked certificate" : result.holderMatches === false ? "Holder name does not match" : "Valid certificate"}</h2>
      <p>{result.title} · {result.number}</p><p>{result.school} · Issued {result.issueDate}</p>
      {result.holderMatches === true && <p>The holder name matches the school record.</p>}
      {result.status === "Revoked" && result.holderMatches === false && <p>The holder name does not match the school record.</p>}
    </section>}
  </main>;
}

