"use client";

import Link from "next/link";
import { ArrowRight, BarChart3, BookOpenCheck, CheckCircle2, GraduationCap, Layers3, MapPin, Pencil, Plus, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useCampusValue } from "@/lib/campus-context";
import { examGradesReadOnly, type ExamScale, type GradeExam, type GradeExamDetail, type GradePreview, type GradeStudent } from "@/lib/exam-grades";
import styles from "./exam-grades-particular-view.module.css";

const API = "/api/exam-management/exam-grades/for-particular-exam";
const showPct = (value: number | null) => value === null ? "—" : value + "%";
const outcome = (value: boolean | null) => value === null ? "—" : value ? "Pass" : "Fail";
type Directory = { exams: GradeExam[]; scales: ExamScale[]; userRole: string };
type BandDraft = { id: number; grade: string; minPct: string; maxPct: string; label: string; isPass: boolean };
type ScaleDraft = { scaleId: number; name: string; version: string; description: string; bands: BandDraft[] };
type OverrideDraft = { student: GradeStudent; finalGrade: string; reason: string };

function blankBand(id: number): BandDraft {
  return { id, grade: "", minPct: "", maxPct: "", label: "", isPass: false };
}

function buildEditor(scale?: ExamScale, copy = false): ScaleDraft {
  return {
    scaleId: copy ? 0 : scale?.id ?? 0,
    name: scale?.name ?? "", version: copy ? "" : scale?.version ?? "v1", description: scale?.description ?? "",
    bands: scale?.bands.length ? scale.bands.map((band, id) => ({ ...band, id, minPct: String(band.minPct), maxPct: String(band.maxPct) })) :
      [{ ...blankBand(0), minPct: "0" }, { ...blankBand(1), maxPct: "100" }],
  };
}

async function request<T>(suffix = "", options: RequestInit = {}) {
  const response = await fetch(API + suffix, { cache: "no-store", ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The grading request could not be completed.");
  return result as T;
}

export default function ExamGradesView() {
  const campus = useCampusValue();
  return <ExamGradesWorkspace key={campus} campus={campus} />;
}

function ExamGradesWorkspace({ campus }: { campus: string }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [examId, setExamId] = useState(0);
  const [detail, setDetail] = useState<GradeExamDetail | null>(null);
  const [scaleId, setScaleId] = useState(0);
  const [search, setSearch] = useState("");
  const [previewMarks, setPreviewMarks] = useState("");
  const [preview, setPreview] = useState<GradePreview[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [editor, setEditor] = useState<ScaleDraft | null>(null);
  const [override, setOverride] = useState<OverrideDraft | null>(null);
  const controller = useRef<AbortController | null>(null);
  const jumpToDetail = useRef(false);

  const load = useCallback(async (id: number, includeDirectory: boolean, preserveScale: boolean) => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const { signal } = next;
    setLoading(true);
    setError("");

    try {
      let selected = id;
      if (includeDirectory) {
        const catalog = await request<Directory>("", { signal });
        if (signal.aborted) return;
        setDirectory(catalog);
        if (!selected) {
          const linked = Number(new URLSearchParams(window.location.search).get("examId"));
          if (catalog.exams.some((exam) => exam.id === linked)) selected = linked;
        }
        if (selected && !catalog.exams.some((exam) => exam.id === selected)) {
          setExamId(0);
          setDetail(null);
          setError("The selected exam is no longer available in this campus.");
          return;
        }
      }
      if (selected) {
        const payload = await request<GradeExamDetail>(`?examId=${selected}`, { signal });
        if (signal.aborted) return;
        setExamId(selected);
        setDetail(payload);
        if (!preserveScale) setScaleId(payload.assignedScale?.id ?? 0);
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Grades could not be loaded.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(0, true, false);
    return () => controller.current?.abort();
  }, [load]);

  useEffect(() => {
    if (!detail || !jumpToDetail.current) return;
    jumpToDetail.current = false;
    const panel = document.getElementById("exam-scale-panel");
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [detail]);

  const openExam = (id: number) => {
    if (detail?.exam.id === id) return;
    setExamId(id);
    setDetail(null);
    setPreview(null);
    setPreviewMarks("");
    setNotice("");
    jumpToDetail.current = true;
    void load(id, false, false);
  };

  const apply = async (body: Record<string, unknown>, fromForm = false) => {
    setBusy(true);
    setError("");
    setNotice("");
    setFormError("");
    try {
      const result = await request<{ message?: string; scaleId?: number; preview?: GradePreview[] }>("", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (result.preview) {
        setPreview(result.preview);
      } else {
        setNotice(result.message || "Changes saved.");
        if (result.scaleId) {
          setScaleId(result.scaleId);
          setEditor(null);
          setPreview(null);
        }
        if (body.kind === "override-grade") setOverride(null);
        await load(examId, Boolean(result.scaleId), true);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "The grading request failed.";
      if (fromForm) setFormError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const openEditor = (scale?: ExamScale, copy = false) => {
    setFormError("");
    setEditor(buildEditor(scale, copy));
  };

  const scales = directory?.scales ?? [];
  const choices = detail?.assignedScale && !scales.some((scale) => scale.id === detail.assignedScale?.id) ? [...scales, detail.assignedScale] : scales;
  const selected = choices.find((scale) => scale.id === scaleId);
  const locked = detail ? examGradesReadOnly(detail.exam.status) : false;
  const canApprove = directory?.userRole === "admin" && !locked;
  const inputDisabled = loading || busy;
  const term = search.trim().toLowerCase();
  const exams = (directory?.exams ?? []).filter((exam) => [exam.name, exam.examNo, exam.className, exam.subjectName].some((value) => value.toLowerCase().includes(term)));

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><GraduationCap size={17} /> Exam management</p>
          <h1>Exam grades</h1>
          <p>Set grade bands for an individual exam, check sample results, and calculate student grades from Marks Entry.</p>
          <div className={styles.heroActions}>
            <button className={styles.heroPrimary} type="button" disabled={inputDisabled} onClick={() => openEditor()}><Plus size={17} /> New grading scale</button>
            <button className={styles.heroSecondary} type="button" disabled={inputDisabled} onClick={() => { setPreview(null); void load(examId, true, true); }}><RefreshCw size={15} className={loading ? styles.spin : undefined} /> Refresh</button>
          </div>
        </div>
        <div className={styles.art} aria-hidden="true"><div className={styles.orbit} /><div className={styles.paper}><Layers3 size={24} /><i /><i /><i /></div><div className={styles.artTile}><ShieldCheck size={29} /></div></div>
      </header>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
      <section className={styles.panel} aria-labelledby="grade-exam-heading" aria-busy={loading}>
        <div className={styles.panelHead}>
          <div className={styles.heading}><span className={styles.icon}><BookOpenCheck size={20} /></span><div><h2 id="grade-exam-heading">Choose an exam</h2><p>Review the scale and grades for one exam at a time.</p></div></div>
          <span className={styles.campus}><MapPin size={14} /> {campus || "All campuses"}</span>
        </div>
        {directory?.exams.length ? (
          <>
            <label className={styles.search}><Search size={15} /><input type="search" aria-label="Search exams" placeholder="Exam name, number, class, or subject" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            {exams.length ? <ul className={styles.examList}>
              {exams.map((exam) => <li key={exam.id}>
                <button className={styles.exam} type="button" aria-label={`Open ${exam.name} (${exam.examNo})`} aria-pressed={examId === exam.id} disabled={busy} onClick={() => openExam(exam.id)}>
                  <span><strong>{exam.name}</strong><small>{[exam.examNo, exam.campus].filter(Boolean).join(" · ")}</small></span>
                  <span className={styles.subject}><strong>{[exam.className, exam.subjectName].filter(Boolean).join(" · ")}</strong><small>Maximum {exam.maxMarks} marks</small></span>
                  <span className={styles.examAction}><span className={styles.badge} data-status={exam.status}>{exam.status}</span><ArrowRight size={16} /></span>
                </button>
              </li>)}
            </ul> : <p className={styles.empty}>No exams match your search.</p>}
          </>
        ) : (
          <div className={styles.empty}>
            <p>{loading ? "Loading exams…" : error ? "Refresh to try loading exams again." : "No active exams are available in this campus."}</p>
            {!loading && !error && <Link href="/exam-management/exam-list">Go to Exam List <ArrowRight size={14} /></Link>}
          </div>
        )}
      </section>

      {detail && (
        <>
          <div className={styles.grid}>
            <section className={styles.panel} aria-labelledby="grade-scale-title" id="exam-scale-panel" tabIndex={-1}>
              <div className={styles.panelHead}>
                <div className={styles.heading}><span className={styles.icon}><Layers3 size={19} /></span><div><h2 id="grade-scale-title">Grading scale</h2><p>{detail.exam.name} · {detail.exam.subjectName}</p></div></div>
                <span className={styles.badge} data-status={detail.scaleApproved ? "Approved" : "Pending"}>{locked ? "Read-only" : detail.scaleApproved ? "Approved" : detail.assignedScale ? "Approval pending" : "Unassigned"}</span>
              </div>
              {detail.assignedScale && <p className={styles.assignment}><strong>{detail.assignedScale.name} ({detail.assignedScale.version})</strong>{detail.scaleApproved && detail.approvedBy ? ` · Approved by ${detail.approvedBy}` : " · Assigned to this exam"}</p>}
              <div className={styles.field}>
                <label htmlFor="exam-grading-scale">Scale to review or preview</label>
                <select id="exam-grading-scale" value={scaleId || ""} disabled={inputDisabled} onChange={(event) => { setScaleId(Number(event.target.value)); setPreview(null); }}>
                  <option value="">Choose a grading scale</option>
                  {choices.map((scale) => <option value={scale.id} key={scale.id}>{scale.name} ({scale.version}){scale.isActive ? "" : " · Inactive"}</option>)}
                </select>
              </div>
              {selected && <div className={styles.bandList} aria-label="Grade bands">
                {selected.bands.map((band) => <div className={styles.band} key={band.grade} data-status={band.isPass ? "Pass" : "Fail"} title={band.label || undefined}>
                  <strong>{band.grade}</strong><small>{band.minPct}%–{band.maxPct}%</small><span>{band.isPass ? "Pass" : "Fail"}</span>
                </div>)}
              </div>}
              <div className={styles.actions}>
                <button className={styles.primary} type="button" disabled={inputDisabled || locked || detail.scaleApproved || !selected?.isActive || selected.id === detail.assignedScale?.id}
                  onClick={() => void apply({ kind: "assign-scale", examId, scaleId })}>Assign scale</button>
                <button className={styles.secondary} type="button" disabled={inputDisabled || !canApprove || detail.scaleApproved || !detail.assignedScale?.isActive}
                  onClick={() => { if (window.confirm("Approve and freeze the assigned grading scale for this exam?")) void apply({ kind: "approve-scale", examId, scaleId: detail.assignedScale?.id }); }}>
                  <ShieldCheck size={15} /> Approve scale
                </button>
                {selected && <>
                  <button className={styles.secondary} type="button" disabled={inputDisabled || !selected.isActive || (detail.scaleApproved && selected.id === detail.assignedScale?.id)} onClick={() => openEditor(selected)}><Pencil size={14} /> Edit scale</button>
                  <button className={styles.secondary} type="button" disabled={inputDisabled} onClick={() => openEditor(selected, true)}><Plus size={14} /> New version</button>
                </>}
              </div>
            </section>

            <section className={styles.panel} aria-labelledby="grade-preview-title">
              <div className={styles.panelHead}><div className={styles.heading}><span className={styles.icon}><BarChart3 size={19} /></span><div><h2 id="grade-preview-title">Sample calculation</h2><p>Maximum {detail.exam.maxMarks} · subject pass mark {detail.exam.passMarks}</p></div></div></div>
              <form className={styles.previewFields} onSubmit={(event) => {
                event.preventDefault();
                setPreview(null);
                void apply({ kind: "preview", examId, scaleId, marks: previewMarks.split(",") });
              }}>
                <div className={styles.field}><label htmlFor="exam-sample-marks">Sample marks, separated by commas</label>
                  <input id="exam-sample-marks" value={previewMarks} placeholder="e.g. 0, 24.5, 40" maxLength={450}
                    onChange={(event) => { setPreviewMarks(event.target.value); setPreview(null); }} />
                </div>
                <button className={styles.primary} disabled={inputDisabled || !selected || !previewMarks.trim()} type="submit">Preview</button>
              </form>
              {preview && <div className={styles.tableWrap}>
                <table className={styles.previewTable} aria-label="Sample grade results">
                  <thead><tr><th>Marks</th><th>Score</th><th>Grade</th><th>Band outcome</th><th>Subject outcome</th></tr></thead>
                  <tbody>{preview.map((item, index) => <tr key={index}><td>{item.marks ?? "Blank"}</td><td>{showPct(item.percentage)}</td><td>{item.grade}</td><td>{outcome(item.isPass)}</td><td>{outcome(item.subjectPass)}</td></tr>)}</tbody>
                </table>
              </div>}
            </section>
          </div>

          <section className={styles.panel} aria-labelledby="grade-student-title">
            <div className={styles.panelHead}>
              <div className={styles.heading}><span className={styles.icon}><CheckCircle2 size={19} /></span><div><h2 id="grade-student-title">Student grades</h2><p>Grades use recorded marks. Overrides change the final grade for that score.</p></div></div>
              <div className={styles.actions}>
                <Link className={styles.secondary} href={`/exam-management/marks-entry?examId=${examId}`}>Marks Entry <ArrowRight size={14} /></Link>
                <button className={styles.primary} disabled={inputDisabled || locked || !detail.scaleApproved || !detail.students.some((student) => student.recorded && student.marks !== null)} type="button"
                  onClick={() => void apply({ kind: "save-student-grades", examId })}>Calculate &amp; save grades</button>
              </div>
            </div>
            {detail.students.length ? <div className={styles.tableWrap}><table className={styles.students} aria-label="Student grades">
              <thead><tr><th>Student</th><th>Marks</th><th>Score</th><th>Calculated</th><th>Final grade</th>{canApprove && <th>Action</th>}</tr></thead>
              <tbody>{detail.students.map((student) => <tr key={student.studentId}>
                <th scope="row"><strong>{student.studentName}</strong><small>{[student.admissionNo, student.section].filter(Boolean).join(" · ")}</small></th>
                <td data-label="Marks">{student.marks ?? student.status}</td><td data-label="Score">{showPct(student.percentage)}</td><td data-label="Calculated">{student.calculatedGrade}</td>
                <td data-label="Final grade"><strong>{student.finalGrade}</strong>{student.overrideReason && <small>Override · {student.overrideReason}</small>}
                  {student.recorded && student.marks !== null && !student.saved && detail.scaleApproved && <small>Unsaved</small>}</td>
                {canApprove && <td data-action>{student.recorded && student.saved && student.marks !== null && detail.scaleApproved ? (
                  <button className={styles.secondary} type="button" aria-label={`Override grade for ${student.studentName}`} disabled={inputDisabled}
                    onClick={() => { setFormError(""); setOverride({ student, finalGrade: student.finalGrade, reason: "" }); }}>Override</button>
                ) : "—"}</td>}
              </tr>)}</tbody>
            </table></div> : <p className={styles.empty}>No students are assigned to this exam roster.</p>}
          </section>
        </>
      )}

      {editor && (
        <GradeDialog title={editor.scaleId ? "Edit grading scale" : "New grading scale"} dismiss={() => { if (!busy) setEditor(null); }} busy={busy}>
          <form className={styles.dialogBody} onChange={() => { if (formError) setFormError(""); }} onSubmit={(event) => { event.preventDefault(); if (!busy) void apply({ kind: "save-scale", ...editor }, true); }}>
            {formError && <p className={styles.error} role="alert">{formError}</p>}
            <fieldset className={styles.editorFields} disabled={busy}>
              <div className={styles.field}><label htmlFor="exam-scale-name">Scale name</label><input id="exam-scale-name" value={editor.name} required maxLength={120} onChange={(event) => setEditor({ ...editor, name: event.target.value })} /></div>
              <div className={styles.field}><label htmlFor="exam-scale-version">Version</label><input id="exam-scale-version" value={editor.version} required maxLength={40} onChange={(event) => setEditor({ ...editor, version: event.target.value })} /></div>
              <div className={styles.description}><label htmlFor="exam-scale-description">Description <small>(optional)</small></label><input id="exam-scale-description" value={editor.description} maxLength={255} onChange={(event) => setEditor({ ...editor, description: event.target.value })} /></div>
              <div className={styles.bandGuide}><strong>Grade bands</strong><small>Cover 0% to 100% with no gaps or overlap. For example, end at 59.99% and start the next band at 60%.</small></div>
              {editor.bands.map((band, index) => (
                <fieldset className={styles.bandEditor} key={band.id}>
                  <legend>Band {index + 1}</legend>
                  <div className={styles.field}><label htmlFor={`band-grade-${band.id}`}>Grade</label><input id={`band-grade-${band.id}`} aria-label={`Grade for band ${index + 1}`} value={band.grade} required maxLength={12} onChange={(event) => changeBand(band.id, { grade: event.target.value })} /></div>
                  <div className={styles.field}><label htmlFor={`band-min-${band.id}`}>Min %</label><input id={`band-min-${band.id}`} aria-label={`Minimum for band ${index + 1}`} type="number" min="0" max="100" step=".01" value={band.minPct} required onChange={(event) => changeBand(band.id, { minPct: event.target.value })} /></div>
                  <div className={styles.field}><label htmlFor={`band-max-${band.id}`}>Max %</label><input id={`band-max-${band.id}`} aria-label={`Maximum for band ${index + 1}`} type="number" min="0" max="100" step=".01" value={band.maxPct} required onChange={(event) => changeBand(band.id, { maxPct: event.target.value })} /></div>
                  <div className={styles.field}><label htmlFor={`band-label-${band.id}`}>Label</label><input id={`band-label-${band.id}`} aria-label={`Label for band ${index + 1}`} value={band.label} maxLength={60} onChange={(event) => changeBand(band.id, { label: event.target.value })} /></div>
                  <label className={styles.check}><input type="checkbox" aria-label={`Passing band ${index + 1}`} checked={band.isPass} onChange={(event) => changeBand(band.id, { isPass: event.target.checked })} /> Pass</label>
                  <button className={styles.iconButton} type="button" disabled={editor.bands.length <= 1} aria-label={`Remove band ${index + 1}`}
                    onClick={() => setEditor({ ...editor, bands: editor.bands.filter((item) => item.id !== band.id) })}><X size={15} /></button>
                </fieldset>
              ))}
              <button className={styles.secondary} type="button" disabled={editor.bands.length >= 30}
                onClick={() => setEditor({ ...editor, bands: [...editor.bands, blankBand(Math.max(...editor.bands.map((band) => band.id)) + 1)] })}><Plus size={15} /> Add band</button>
            </fieldset>
            <div className={styles.dialogActions}><button className={styles.secondary} type="button" disabled={busy} onClick={() => setEditor(null)}>Cancel</button><button className={styles.primary} disabled={busy} type="submit">Save scale</button></div>
          </form>
        </GradeDialog>
      )}
      {override && detail && <GradeDialog title="Override final grade" dismiss={() => { if (!busy) setOverride(null); }} busy={busy}>
        <form className={styles.dialogBody} onChange={() => { if (formError) setFormError(""); }} onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void apply({ kind: "override-grade", examId, studentId: override.student.studentId, finalGrade: override.finalGrade, reason: override.reason }, true);
        }}>
          {formError && <p className={styles.error} role="alert">{formError}</p>}
          <p>{override.student.studentName} · Calculated grade {override.student.calculatedGrade}</p>
          <div className={styles.field}><label htmlFor="exam-final-grade">Final grade</label><select id="exam-final-grade" value={override.finalGrade} required disabled={busy} onChange={(event) => setOverride({ ...override, finalGrade: event.target.value })}>
            {detail.assignedScale?.bands.map((band) => <option key={band.grade}>{band.grade}</option>)}
          </select></div>
          <div className={styles.field}><label htmlFor="exam-override-reason">Reason</label><textarea id="exam-override-reason" required maxLength={255} disabled={busy} value={override.reason} onChange={(event) => setOverride({ ...override, reason: event.target.value })} rows={3} /></div>
          <div className={styles.dialogActions}><button className={styles.secondary} type="button" disabled={busy} onClick={() => setOverride(null)}>Cancel</button><button className={styles.primary} type="submit" disabled={busy}>Save override</button></div>
        </form>
      </GradeDialog>}
    </section>
  );

  function changeBand(id: number, values: Partial<BandDraft>) {
    setEditor((current) => current ? { ...current, bands: current.bands.map((item) => item.id === id ? { ...item, ...values } : item) } : current);
  }
}

function GradeDialog({ title, dismiss, busy, children }: { title: string; dismiss: () => void; busy: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog className={styles.dialog} ref={ref} aria-labelledby="exam-grade-dialog-title"
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <header className={styles.dialogHead}><h2 id="exam-grade-dialog-title">{title}</h2><button className={styles.iconButton} type="button" disabled={busy} aria-label="Close dialog" onClick={dismiss}><X size={17} /></button></header>
      {children}
    </dialog>
  );
}
