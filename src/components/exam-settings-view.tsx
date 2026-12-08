"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Award, BarChart3, GraduationCap, RefreshCw, Save, Scissors, ShieldCheck,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-settings-view.module.css";

type Version = {
  id: number; versionNo: string; gradingDefault: string; maxMarksDefault: number; passMarksDefault: number;
  weightRounding: string; absentHandling: string; exemptHandling: string; tieRule: string;
  resultReleaseApproval: string; recheckWindowDays: number; marksheetTemplate: string;
  isActive: boolean; activatedBy: string; activatedAt: string; createdBy: string; createdAt: string;
};

type Preview = { maxMarks: number; passMarks: number; obtained: number; percentage: number; passed: boolean; tieRule: string; note: string };

export default function ExamSettingsView({ page }: { page: PageSpec }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [options, setOptions] = useState<{ gradingDefaults: string[]; tieRules: string[]; resultReleaseApprovals: string[]; marksheetTemplates: string[] } | null>(null);
  const [form, setForm] = useState({ gradingDefault: "percentage", maxMarksDefault: 100, passMarksDefault: 40, weightRounding: "2 decimals", absentHandling: "exclude", exemptHandling: "exclude", tieRule: "equal-rank", resultReleaseApproval: "principal", recheckWindowDays: 7, marksheetTemplate: "standard" });
  const [pform, setPform] = useState({ maxMarks: 100, passMarks: 40, obtained: 72 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (text: string, bad = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, bad });
    timer.current = setTimeout(() => setToast(null), 9000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/exam-settings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Exam settings could not be loaded.");
      const d = payload as { versions: Version[]; options: { gradingDefaults: string[]; tieRules: string[]; resultReleaseApprovals: string[]; marksheetTemplates: string[] }; userRole: string };
      setVersions(d.versions);
      setOptions(d.options);
      setIsAdmin(d.userRole === "admin");
      const active = d.versions.find((v) => v.isActive);
      if (active) setForm((f) => ({ ...f, gradingDefault: active.gradingDefault, maxMarksDefault: active.maxMarksDefault, passMarksDefault: active.passMarksDefault, weightRounding: active.weightRounding, absentHandling: active.absentHandling, exemptHandling: active.exemptHandling, tieRule: active.tieRule, resultReleaseApproval: active.resultReleaseApproval, recheckWindowDays: active.recheckWindowDays, marksheetTemplate: active.marksheetTemplate }));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Exam settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/exam-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
    if (form.passMarksDefault > form.maxMarksDefault) return notify("Pass marks default cannot exceed max marks default.", true);
    await act({ kind: "save", ...form });
  };

  const runPreview = async () => {
    if (pform.passMarks > pform.maxMarks) return notify("Pass marks cannot exceed max marks in the preview.", true);
    try {
      const res = await fetch("/api/exam-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "preview", maxMarks: pform.maxMarks, passMarks: pform.passMarks, obtained: pform.obtained }) });
      const payload = await res.json();
      if (!res.ok) throw new Error((payload as { error?: string }).error || "Preview failed.");
      setPreview((payload as { preview: Preview }).preview);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Preview failed.", true);
    }
  };

  /* number handler that preserves a legitimate 0 instead of falling back */
  const num = (raw: string) => { const n = Number(raw); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };

  const activeVersion = versions.find((v) => v.isActive);
  const drafts = versions.filter((v) => !v.isActive).length;
  const passFail = preview ? (preview.passed ? "Passed" : "Failed") : null;

  return (
    <section className={styles.page}>
      {/* ------------------------------------------------------------- hero */}
      <section className={styles.head}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{page.module}</p>
          <h1>Exam Settings</h1>
          <p className={styles.lead}>
            Grading defaults, max/pass marks rules, weight rounding, absent and exempt handling for
            the average, tie rules, result release approval, the recheck window and the marksheet
            template — preview a sample result, save a version, and activate. Already published
            results keep the version that was active at publication; nothing is recomputed.
          </p>
          <button className={styles.btn} disabled={loading} onClick={() => void load()} type="button">
            <RefreshCw size={15} className={loading ? styles.spin : undefined} />
            Refresh
          </button>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artSheet}><span /><span /><span /></div>
          <div className={styles.artBadge}><GraduationCap size={24} /></div>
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
            <small>{activeVersion ? `${activeVersion.gradingDefault} · ${activeVersion.marksheetTemplate} template` : "Save and activate a draft"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <BarChart3 size={17} />
          <div>
            <span>Default max/pass</span>
            <strong>{activeVersion ? `${activeVersion.maxMarksDefault}/${activeVersion.passMarksDefault}` : `${form.maxMarksDefault}/${form.passMarksDefault}`}</strong>
            <small>{activeVersion ? `rounding: ${activeVersion.weightRounding}` : "per your draft"}</small>
          </div>
        </div>
        <div className={styles.metric}>
          <Scissors size={17} />
          <div>
            <span>Tie rule</span>
            <strong style={{ fontSize: 15 }}>{activeVersion?.tieRule || form.tieRule}</strong>
            <small>applies to positions &amp; tabulation</small>
          </div>
        </div>
        <div className={styles.metric}>
          <ShieldCheck size={17} />
          <div>
            <span>Release approval</span>
            <strong style={{ fontSize: 15 }}>{activeVersion?.resultReleaseApproval || form.resultReleaseApproval}</strong>
            <small>recheck window: {activeVersion ? `${activeVersion.recheckWindowDays} day(s)` : `${form.recheckWindowDays} day(s)`}</small>
          </div>
        </div>
      </div>

      <div className={`${styles.notice} ${styles.noticeAmber}`}>
        <ShieldCheck size={16} />
        <div>
          <b>Published results keep their original version.</b> Already published results use the
          version that was active when they were published — they are never recomputed when the
          settings change. Absent marks are excluded from the denominator by default and never
          treated as a scored zero, unless a version decides otherwise.
        </div>
      </div>

      {/* ------------------------------------------- 01 grading & policy */}
      <section className={styles.panel} id="es-config">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Grading defaults &amp; policy</h2>
              <p>Each save is a new draft version. These defaults feed tests, exams, tabulation and publish flows; per-class and per-subject scopes can still override them.</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Grading default</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, gradingDefault: e.target.value }))} value={form.gradingDefault}>
              {(options?.gradingDefaults ?? ["percentage", "grade", "marks"]).map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Max marks default</span>
            <input className={styles.input} min={1} onChange={(e) => setForm((f) => ({ ...f, maxMarksDefault: Math.max(1, num(e.target.value)) }))} type="number" value={form.maxMarksDefault} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Pass marks default</span>
            <input className={styles.input} min={0} onChange={(e) => setForm((f) => ({ ...f, passMarksDefault: num(e.target.value) }))} type="number" value={form.passMarksDefault} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Weight/rounding</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, weightRounding: e.target.value }))} value={form.weightRounding}>
              {["2 decimals", "1 decimal", "nearest integer"].map((r) => <option key={r}>{r}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Absent handling</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, absentHandling: e.target.value }))} value={form.absentHandling}>
              <option value="exclude">Exclude from denominator</option>
              <option value="zero">Count as zero</option>
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Exempt handling</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, exemptHandling: e.target.value }))} value={form.exemptHandling}>
              <option value="exclude">Exclude from denominator</option>
              <option value="zero">Count as zero</option>
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Tie rule</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, tieRule: e.target.value }))} value={form.tieRule}>
              {(options?.tieRules ?? ["equal-rank", "roll-number", "alphabetical"]).map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Result release approval</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, resultReleaseApproval: e.target.value }))} value={form.resultReleaseApproval}>
              {(options?.resultReleaseApprovals ?? ["principal", "admin", "coordinator"]).map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Recheck window (days)</span>
            <input className={styles.input} min={0} onChange={(e) => setForm((f) => ({ ...f, recheckWindowDays: num(e.target.value) }))} type="number" value={form.recheckWindowDays} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Marksheet template</span>
            <select className={styles.select} onChange={(e) => setForm((f) => ({ ...f, marksheetTemplate: e.target.value }))} value={form.marksheetTemplate}>
              {(options?.marksheetTemplates ?? ["standard", "detailed", "compact"]).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
        </div>
        <div className={styles.foot}>
          <span className={styles.counter}>
            Saving stores a draft — activation (admin only) makes it the school-wide exam configuration.
          </span>
          <button className={styles.saveBtn} disabled={loading || form.passMarksDefault > form.maxMarksDefault} onClick={() => void save()} type="button">
            <span className={styles.sendIcon}><Save size={12} /></span>
            Save version (draft)
          </button>
        </div>
      </section>

      {/* ---------------------------------------------- 02 sample result preview */}
      <section className={styles.panel} id="es-preview">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Sample result preview</h2>
              <p>Enter a score as it would be recorded — a zero is a real score and stays a zero (blank marks are excluded from the denominator instead).</p>
            </div>
          </div>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span className={styles.label}>Max marks</span>
            <input className={styles.input} min={1} onChange={(e) => setPform((f) => ({ ...f, maxMarks: Math.max(1, num(e.target.value)) }))} type="number" value={pform.maxMarks} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Pass marks</span>
            <input className={styles.input} min={0} onChange={(e) => setPform((f) => ({ ...f, passMarks: num(e.target.value) }))} type="number" value={pform.passMarks} />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>Obtained</span>
            <input className={styles.input} min={0} onChange={(e) => setPform((f) => ({ ...f, obtained: num(e.target.value) }))} type="number" value={pform.obtained} />
          </label>
        </div>
        <div className={styles.foot}>
          <span className={styles.counter}>Preview computes percentage, pass/fail and the tie rule note — it touches no real record.</span>
          <button className={styles.ghostBtn} disabled={loading || pform.passMarks > pform.maxMarks} onClick={() => void runPreview()} type="button">
            Preview result
          </button>
        </div>
        {preview ? (
          <div className={styles.previewCard}>
            <div className={styles.prevTile}><b>{preview.obtained}/{preview.maxMarks}</b><small>Obtained / Max</small></div>
            <div className={styles.prevTile}><b>{preview.percentage}%</b><small>Percentage</small></div>
            <div className={`${styles.prevTile} ${preview.passed ? styles.prevTilePass : styles.prevTileFail}`}><b>{passFail}</b><small>Result</small></div>
            <div className={styles.prevTile}><small style={{ textTransform: "none" }}>Tie rule: {preview.tieRule}</small>{preview.note ? <div className={styles.prevNote}>{preview.note}</div> : null}</div>
          </div>
        ) : null}
      </section>

      {/* ---------------------------------------------- 03 versions */}
      <section className={styles.panel} id="es-versions">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Versions</h2>
              <p>Historic versions stay for already-published results; activating (admin only) makes a draft live.</p>
            </div>
          </div>
          <small>{versions.length} version(s)</small>
        </div>
        {versions.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Grading</th><th>Max/Pass</th><th>Rounding</th><th>Absent/Exempt</th><th>Tie rule</th><th>Release</th><th>Template</th><th>Status</th><th>By</th><th /></tr></thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td><b>{v.versionNo}</b><small>{String(v.createdAt).slice(0, 19)}</small></td>
                    <td>{v.gradingDefault}</td>
                    <td>{v.maxMarksDefault}/{v.passMarksDefault}</td>
                    <td><small>{v.weightRounding}</small></td>
                    <td><small>{v.absentHandling}/{v.exemptHandling}</small></td>
                    <td><small>{v.tieRule}</small></td>
                    <td><small>{v.resultReleaseApproval}</small></td>
                    <td><small>{v.marksheetTemplate}</small></td>
                    <td><span className={`${styles.tag} ${v.isActive ? styles.tagGreen : styles.tagSlate}`}>{v.isActive ? "ACTIVE" : "Draft"}</span></td>
                    <td>{v.createdBy}</td>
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
          <p className={styles.hint}>{loading ? "Loading versions…" : "No versions yet — configure the grading defaults above and save the first draft."}</p>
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
