"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BadgeCheck, CalendarRange, CheckCircle2, Coins, FileUp, Globe2, History, RefreshCw,
  Save, ScrollText, ShieldCheck, SlidersHorizontal,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./general-settings-view.module.css";

type Version = {
  id: number; versionNo: string; schoolName: string; logo: string; address: string; phone: string; email: string; website: string;
  timezone: string; currency: string; sessionName: string; termName: string; language: string; dateFormat: string;
  admissionPrefix: string; admissionNextNo: number; rollPrefix: string; rollNextNo: number; workingWeek: string;
  documentRequirements: string[]; activationPolicy: string[]; isActive: boolean; activatedBy: string; activatedAt: string;
  createdBy: string; createdAt: string;
};

type Options = {
  timezones: string[]; currencies: string[]; languages: string[]; dateFormats: string[];
  workingDays: string[]; documentRequirements: string[]; activationPolicies: string[];
};

const TIMEZONES = ["Asia/Karachi", "Asia/Dubai", "Asia/Kolkata", "Europe/London", "America/New_York", "UTC"];
const CURRENCIES = ["PKR", "USD", "EUR", "GBP", "AED", "INR", "SAR"];
const LANGUAGES = ["en", "ur", "ar"];
const DATE_FORMATS = ["DD MMM YYYY", "YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DOCS = ["Birth certificate", "Transfer certificate", "Immunization record", "CNIC copy", "Passport photo"];
const POLICIES = ["Payment before activation", "Documents before activation", "Admin approval only", "Auto-activate on admission"];

const emptyForm = {
  schoolName: "EduFusion School", logo: "", address: "", phone: "", email: "", website: "",
  timezone: "Asia/Karachi", currency: "PKR", sessionName: "", termName: "", language: "en", dateFormat: "DD MMM YYYY",
  admissionPrefix: "ADM", admissionNextNo: 1, rollPrefix: "R", rollNextNo: 1,
  workingWeek: ["Mon", "Tue", "Wed", "Thu", "Fri"], documentRequirements: [] as string[], activationPolicy: [] as string[],
};

export default function GeneralSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [form, setForm] = useState({ ...emptyForm });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [preview, setPreview] = useState<{ admissionNumber: string; rollNumber: string; formattedDate: string; workingWeek: string; currencyNote: string } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (text: string, bad = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, bad });
    timer.current = setTimeout(() => setToast(null), 9000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/general-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Settings could not be loaded.");
      const d = payload as { versions: Version[]; options: Options; userRole: string };
      setVersions(d.versions);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) setForm({
        schoolName: active.schoolName, logo: active.logo, address: active.address, phone: active.phone, email: active.email, website: active.website,
        timezone: active.timezone, currency: active.currency, sessionName: active.sessionName, termName: active.termName, language: active.language, dateFormat: active.dateFormat,
        admissionPrefix: active.admissionPrefix, admissionNextNo: active.admissionNextNo, rollPrefix: active.rollPrefix, rollNextNo: active.rollNextNo,
        workingWeek: active.workingWeek.split(",").filter(Boolean), documentRequirements: active.documentRequirements, activationPolicy: active.activationPolicy,
      });
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/general-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
    if (!form.schoolName.trim()) return notify("A school name is required.", true);
    await act({
      kind: "save",
      schoolName: form.schoolName, logo: form.logo || undefined, address: form.address, phone: form.phone, email: form.email, website: form.website,
      timezone: form.timezone, currency: form.currency, sessionName: form.sessionName, termName: form.termName, language: form.language, dateFormat: form.dateFormat,
      admissionPrefix: form.admissionPrefix, admissionNextNo: form.admissionNextNo, rollPrefix: form.rollPrefix, rollNextNo: form.rollNextNo,
      workingWeek: form.workingWeek.join(","), documentRequirements: form.documentRequirements, activationPolicy: form.activationPolicy,
    });
  };

  const runPreview = async () => {
    try {
      const res = await fetch("/api/general-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        kind: "preview", admissionPrefix: form.admissionPrefix, admissionNextNo: form.admissionNextNo, rollPrefix: form.rollPrefix, rollNextNo: form.rollNextNo, dateFormat: form.dateFormat, workingWeek: form.workingWeek.join(","),
      }) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Preview failed.");
      setPreview((payload as { preview: typeof preview }).preview);
      notify("Preview updated from the current form.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Preview failed.", true);
    }
  };

  const toggleDay = (d: string) => setForm((f) => ({ ...f, workingWeek: f.workingWeek.includes(d) ? f.workingWeek.filter((x) => x !== d) : [...f.workingWeek, d] }));
  const toggleDoc = (d: string) => setForm((f) => ({ ...f, documentRequirements: f.documentRequirements.includes(d) ? f.documentRequirements.filter((x) => x !== d) : [...f.documentRequirements, d] }));
  const togglePolicy = (p: string) => setForm((f) => ({ ...f, activationPolicy: f.activationPolicy.includes(p) ? f.activationPolicy.filter((x) => x !== p) : [...f.activationPolicy, p] }));

  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1_000_000) return notify("Logo must be under 1 MB.", true);
    const r = new FileReader();
    r.onload = () => setForm((f) => ({ ...f, logo: String(r.result) }));
    r.readAsDataURL(file);
  };

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const workingLabel = form.workingWeek.length ? form.workingWeek.join(" ") : "none";

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>General Settings</h1>
          <p className={styles.lead}>
            The school-wide configuration: profile and logo, timezone, currency, session and term, language
            and date format, admission and roll numbering, working week, document requirements and the
            activation policy. Every save is a new draft version — preview it, then activate.
          </p>
          <div className={styles.heroActions}>
            <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={loading ? styles.spin : undefined} />
              Refresh
            </button>
            <a className={styles.btn} href="#gs-save">
              <Save size={15} />
              Save version
            </a>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artCard}><span /><span /><span /></div>
          <div className={styles.artGear}><SlidersHorizontal size={22} /></div>
          <div className={styles.artDot} />
        </div>
      </section>

      {/* ---------------------------------------------------------- metrics */}
      <div className={styles.metrics}>
        <div className={styles.metric}>
          <BadgeCheck size={17} />
          <div>
            <span>Active version</span>
            <strong>{activeVersion ? activeVersion.versionNo : "None yet"}</strong>
            <small>{activeVersion ? `by ${activeVersion.activatedBy || "—"}` : "Save and activate a draft"}</small>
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
            <span>Currency</span>
            <strong>{form.currency}</strong>
            <small>Display only — no re-denomination</small>
          </div>
        </div>
        <div className={styles.metric}>
          <CalendarRange size={17} />
          <div>
            <span>Session · Term</span>
            <strong style={{ fontSize: 15 }}>{form.sessionName || "—"} · {form.termName || "—"}</strong>
            <small>{form.timezone}</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldCheck size={16} />
        <div>
          <b>Versioned &amp; permission-based.</b> Every save creates a new DRAFT version; only an
          administrator can ACTIVATE it. Currency is a display setting — historical invoices keep their
          original currency (no re-denomination). Activating a version deactivates the previous one.
        </div>
      </div>

      {/* ------------------------------------------------- 01 school profile */}
      <section className={styles.panel} id="gs-profile">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>School profile</h2>
              <p>The identity used across the app — transfer certificates and printed documents read the active version.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>School name</span>
            <input className={styles.input} maxLength={160} onChange={(e) => setForm((f) => ({ ...f, schoolName: e.target.value }))} value={form.schoolName} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Address</span>
            <input className={styles.input} maxLength={255} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} value={form.address} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Phone</span>
            <input className={styles.input} maxLength={40} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} value={form.phone} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Email</span>
            <input className={styles.input} maxLength={150} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} value={form.email} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Website</span>
            <input className={styles.input} maxLength={160} onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))} value={form.website} />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>Logo (under 1 MB)</span>
            <div className={styles.logoRow}>
              <div className={styles.logoBox}>
                {form.logo ? <img alt="School logo preview" src={form.logo} /> : <Globe2 size={20} />}
              </div>
              <label className={styles.logoBtn}>
                <FileUp size={14} />
                Choose file
                <input accept="image/*" className={styles.logoFile} onChange={(e) => pickLogo(e.target.files?.[0])} type="file" />
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* ----------------------------------------------- 02 locale & format */}
      <section className={styles.panel} id="gs-locale">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Locale &amp; academic period</h2>
              <p>Timezone keeps all school dates consistent; the session and term shown here are the default context for new records.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Timezone</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))} value={form.timezone}>
              {(options?.timezones ?? TIMEZONES).map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Currency</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))} value={form.currency}>
              {(options?.currencies ?? CURRENCIES).map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Language</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, language: e.target.value }))} value={form.language}>
              {(options?.languages ?? LANGUAGES).map((l) => <option key={l}>{l}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Date format</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, dateFormat: e.target.value }))} value={form.dateFormat}>
              {(options?.dateFormats ?? DATE_FORMATS).map((d) => <option key={d}>{d}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Session</span>
            <input className={styles.input} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, sessionName: e.target.value }))} placeholder="2026-2027" value={form.sessionName} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Term</span>
            <input className={styles.input} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, termName: e.target.value }))} placeholder="Term 1" value={form.termName} />
          </label>
        </div>
      </section>

      {/* --------------------------------------- 03 numbering & working week */}
      <section className={styles.panel} id="gs-numbering">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Numbering &amp; working week</h2>
              <p>The next admission/roll number continues from these values; the working week drives attendance eligibility.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Admission prefix</span>
            <input className={styles.input} maxLength={20} onChange={(e) => setForm((f) => ({ ...f, admissionPrefix: e.target.value }))} value={form.admissionPrefix} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Admission next no.</span>
            <input className={styles.input} min={1} onChange={(e) => setForm((f) => ({ ...f, admissionNextNo: Number(e.target.value) || 1 }))} type="number" value={form.admissionNextNo} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Roll prefix</span>
            <input className={styles.input} maxLength={20} onChange={(e) => setForm((f) => ({ ...f, rollPrefix: e.target.value }))} value={form.rollPrefix} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Roll next no.</span>
            <input className={styles.input} min={1} onChange={(e) => setForm((f) => ({ ...f, rollNextNo: Number(e.target.value) || 1 }))} type="number" value={form.rollNextNo} />
          </label>
          <div className={styles.field} style={{ gridColumn: "1 / -1" }}>
            <span className={styles.label}>Working week</span>
            <div className={styles.chipRow}>
              {DAYS.map((d) => (
                <button aria-pressed={form.workingWeek.includes(d)} className={`${styles.chip} ${form.workingWeek.includes(d) ? styles.chipOn : ""}`} key={d} onClick={() => toggleDay(d)} type="button">{d}</button>
              ))}
            </div>
            <p className={styles.hint}>{form.workingWeek.length || "No"} working day(s) selected.</p>
          </div>
        </div>
      </section>

      {/* --------------------------------- 04 documents & activation policy */}
      <section className={styles.panel} id="gs-policy">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>04</span>
            <div>
              <h2>Documents &amp; activation policy</h2>
              <p>What a student must submit before admission is activated.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <div className={styles.field} style={{ gridColumn: "1 / -1" }}>
            <span className={styles.label}>Required documents</span>
            <div className={styles.chipRow}>
              {DOCS.map((d) => (
                <button aria-pressed={form.documentRequirements.includes(d)} className={`${styles.chip} ${form.documentRequirements.includes(d) ? styles.chipOn : ""}`} key={d} onClick={() => toggleDoc(d)} type="button">{d}</button>
              ))}
            </div>
          </div>
          <div className={styles.field} style={{ gridColumn: "1 / -1" }}>
            <span className={styles.label}>Activation policy</span>
            <div className={styles.chipRow}>
              {POLICIES.map((p) => (
                <button aria-pressed={form.activationPolicy.includes(p)} className={`${styles.chip} ${form.activationPolicy.includes(p) ? styles.chipOn : ""}`} key={p} onClick={() => togglePolicy(p)} type="button">{p}</button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ 05 preview & save */}
      <section className={styles.panel} id="gs-save">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>05</span>
            <div>
              <h2>Preview &amp; save version</h2>
              <p>Verify the resulting numbers and date format before committing a draft.</p>
            </div>
          </div>
        </div>
        {preview ? (
          <div className={styles.previewCard}>
            <div className={styles.previewTile}><span>Admission no.</span><b>{preview.admissionNumber}</b></div>
            <div className={styles.previewTile}><span>Roll no.</span><b>{preview.rollNumber}</b></div>
            <div className={styles.previewTile}><span>Sample date</span><b>{preview.formattedDate}</b></div>
            <div className={styles.previewTile}><span>Working week</span><b style={{ fontSize: 12.5 }}>{preview.workingWeek}</b></div>
          </div>
        ) : (
          <p className={styles.hint}>Run a preview to see the admission/roll number and a sample formatted date.</p>
        )}
        {preview ? <p className={styles.previewNote}>{preview.currencyNote}</p> : null}
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — nothing changes for users until an administrator activates it.
          </span>
          <div style={{ display: "flex", gap: 9 }}>
            <button className={styles.activateBtn} disabled={loading} onClick={() => void runPreview()} type="button">
              <ScrollText size={14} />
              Preview
            </button>
            <button className={styles.saveBtn} disabled={loading || !form.schoolName.trim()} onClick={() => void save()} type="button">
              <span className={styles.sendIcon}><Save size={12} /></span>
              Save version (draft)
            </button>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------- 06 version history */}
      <section className={styles.panel} id="gs-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>06</span>
            <div>
              <h2>Version history</h2>
              <p>{versions.length} version(s) — activating a draft makes it the school-wide configuration.</p>
            </div>
          </div>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr><th>Version</th><th>School</th><th>Session / Term</th><th>Currency</th><th>Status</th><th>By</th><th /></tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.schoolName}<small>{v.timezone}</small></td>
                    <td>{v.sessionName || "—"} / {v.termName || "—"}</td>
                    <td>{v.currency}</td>
                    <td>
                      <span className={`${styles.tag} ${v.isActive ? styles.tagGreen : styles.tagSlate}`}>
                        {v.isActive ? "ACTIVE" : "Draft"}
                      </span>
                    </td>
                    <td>{v.createdBy}<small>{v.activatedBy ? `activated by ${v.activatedBy} · ${String(v.activatedAt).slice(0, 16)}` : ""}</small></td>
                    <td>
                      {!v.isActive && isAdmin ? (
                        <button className={styles.activateBtn} disabled={loading} onClick={() => void act({ kind: "activate", versionId: v.id })} type="button">
                          <ShieldCheck size={13} />
                          Activate
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.hint}>
            {loading ? "Loading versions…" : "No versions yet — configure the sections above and save the first draft."}
          </p>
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
