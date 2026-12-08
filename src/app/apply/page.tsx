"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { CheckCircle2, FileText, Loader2 } from "lucide-react";
import { GUARDIAN_RELATIONS } from "@/lib/admission-requests";

type Boot = { classes: { name: string }[]; campuses: string[] };

const emptyDraft = {
  studentName: "",
  dateOfBirth: "",
  gender: "Male",
  desiredClass: "",
  campus: "",
  previousSchool: "",
  guardianName: "",
  guardianRelation: "Father",
  guardianMobile: "",
  guardianEmail: "",
  address: "",
  source: "Public Form",
};

const inputClass =
  "w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--navy)] outline-none placeholder:text-gray-400 focus:border-[var(--primary)]";
const labelClass = "mb-1.5 block text-xs font-medium text-[var(--muted)]";

/**
 * Public admission request form (/apply) — no login required.
 * Submits to POST /api/admission-requests/public and shows the request
 * number so the parent can track it. The officer triages it in
 * Admission Management > Admission Requests.
 */
export default function PublicAdmissionFormPage() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [createdNo, setCreatedNo] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/admission-requests/public")
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        if (Array.isArray((data as Boot).classes)) setBoot(data as Boot);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const update = (key: keyof typeof emptyDraft, value: string) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    if (!draft.studentName.trim() || !draft.desiredClass.trim() || !draft.guardianName.trim() || !draft.guardianMobile.trim()) {
      setError("Student name, desired class, guardian name and guardian mobile are required.");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/admission-requests/public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, campus: draft.campus || boot?.campuses[0] || "Main Campus" }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; requestNo?: string };
      if (!response.ok) throw new Error(data.error || "Admission request could not be submitted.");
      setCreatedNo(String(data.requestNo ?? ""));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Admission request could not be submitted.");
    } finally {
      setSaving(false);
    }
  };

  if (createdNo) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[var(--app-bg)] px-4 py-10">
        <div className="w-full max-w-md rounded-3xl border border-[var(--border)] bg-white p-7 text-center shadow-[var(--shadow)]">
          <CheckCircle2 size={40} className="mx-auto text-green-600" />
          <h1 className="mt-3 text-xl font-semibold text-[var(--navy)]">Request Submitted</h1>
          <p className="mb-5 mt-2 text-sm text-[var(--muted)]">
            Your admission request <strong>{createdNo}</strong> has been received.
            Our admission officer will review it and contact you about the assessment / interview.
          </p>
          <div className="flex gap-2">
            <button className="flex-1 rounded-xl border border-[var(--border)] py-2.5 text-sm font-semibold" onClick={() => { setCreatedNo(""); setDraft(emptyDraft); }} type="button">
              Submit Another
            </button>
            <Link className="flex-1 rounded-xl bg-[var(--navy)] py-2.5 text-sm font-semibold text-white" href="/login">Staff Login</Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--app-bg)] px-4 py-10">
      <div className="w-full max-w-2xl rounded-3xl border border-[var(--border)] bg-white p-7 shadow-[var(--shadow)]">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Admissions</p>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-[var(--navy)]"><FileText size={22} /> Admission Request Form</h1>
        <p className="mb-5 mt-1 text-sm text-[var(--muted)]">Fill in the student and guardian details. The school will verify documents and schedule an assessment.</p>
        {error ? <p className="mb-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-[var(--error)]">{error}</p> : null}
        <form onSubmit={submit}>
          <h2 className="mb-3 text-sm font-semibold text-[var(--navy)]">Student</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div><label className={labelClass}>Student Name *</label><input className={inputClass} onChange={(e) => update("studentName", e.target.value)} value={draft.studentName} placeholder="e.g. Ahmed Ali" /></div>
            <div><label className={labelClass}>Date of Birth</label><input className={inputClass} onChange={(e) => update("dateOfBirth", e.target.value)} type="date" value={draft.dateOfBirth} /></div>
            <div><label className={labelClass}>Gender</label><select className={inputClass} onChange={(e) => update("gender", e.target.value)} value={draft.gender}><option>Male</option><option>Female</option><option>Other</option></select></div>
            <div><label className={labelClass}>Desired Class *</label>
              <select className={inputClass} onChange={(e) => update("desiredClass", e.target.value)} value={draft.desiredClass}>
                <option value="">Select Class</option>
                {boot?.classes.map((c) => <option key={c.name}>{c.name}</option>)}
              </select>
            </div>
            <div><label className={labelClass}>Campus</label>
              <select className={inputClass} onChange={(e) => update("campus", e.target.value)} value={draft.campus}>
                <option value="">Default Campus</option>
                {boot?.campuses.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div><label className={labelClass}>Previous School</label><input className={inputClass} onChange={(e) => update("previousSchool", e.target.value)} value={draft.previousSchool} /></div>
          </div>
          <h2 className="mb-3 mt-6 text-sm font-semibold text-[var(--navy)]">Guardian</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div><label className={labelClass}>Guardian Name *</label><input className={inputClass} onChange={(e) => update("guardianName", e.target.value)} value={draft.guardianName} /></div>
            <div><label className={labelClass}>Relation</label><select className={inputClass} onChange={(e) => update("guardianRelation", e.target.value)} value={draft.guardianRelation}>{GUARDIAN_RELATIONS.map((v) => <option key={v}>{v}</option>)}</select></div>
            <div><label className={labelClass}>Mobile *</label><input className={inputClass} onChange={(e) => update("guardianMobile", e.target.value)} placeholder="+92 300 1234567" value={draft.guardianMobile} /></div>
            <div><label className={labelClass}>Email</label><input className={inputClass} onChange={(e) => update("guardianEmail", e.target.value)} type="email" value={draft.guardianEmail} /></div>
            <div><label className={labelClass}>Source</label><select className={inputClass} onChange={(e) => update("source", e.target.value)} value={draft.source}><option>Public Form</option><option>Parent Portal</option></select></div>
            <div><label className={labelClass}>Address</label><input className={inputClass} onChange={(e) => update("address", e.target.value)} value={draft.address} /></div>
          </div>
          <button className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--navy)] py-2.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60" disabled={saving} type="submit">
            {saving ? <><Loader2 size={15} className="animate-spin" />Submitting...</> : "Submit Admission Request"}
          </button>
        </form>
        <p className="mt-4 text-center text-xs text-[var(--muted)]">Already staff? <Link className="font-medium underline" href="/login">Login here</Link></p>
      </div>
    </main>
  );
}
