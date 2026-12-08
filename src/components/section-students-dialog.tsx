"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import styles from "./section-students-dialog.module.css";

type Student = { admissionNo: string; name: string; section: string; session: string | null };
type SectionOption = { id: number; name: string; code: string };
type Payload = { source: { id: number; code: string; className: string; campus: string }; students: Student[]; sections: SectionOption[]; error?: string };

export default function SectionStudentsDialog({ sectionId, onClose, onSaved, onCreateSection }: { sectionId: number; onClose: () => void; onSaved: () => Promise<void>; onCreateSection: () => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busyStudent, setBusyStudent] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    const response = await fetch(`/api/sections/students?sectionId=${sectionId}`, { cache: "no-store" });
    const payload = await response.json() as Payload;
    if (!response.ok) throw new Error(payload.error || "Students could not be loaded.");
    setData(payload);
    setChoices(Object.fromEntries(payload.students.map((student) => [student.admissionNo, String(payload.sections.find((item) => item.name === student.section)?.id || "")])));
  }, [sectionId]);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => void load().catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Students could not be loaded."); }), 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [load]);

  async function save(student: Student) {
    const targetId = Number(choices[student.admissionNo]);
    if (!targetId || busyStudent) return;
    setBusyStudent(student.admissionNo); setError(""); setNotice("");
    try {
      const response = await fetch("/api/sections/students", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ admissionNo: student.admissionNo, sectionId: targetId }) });
      const payload = await response.json() as { error?: string; unchanged?: boolean };
      if (!response.ok) throw new Error(payload.error || "Student section could not be saved.");
      await load();
      await onSaved();
      setNotice(payload.unchanged ? "Student is already in this section." : "Student section updated in Student Information and enrollment records.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Student section could not be saved."); }
    finally { setBusyStudent(""); }
  }

  return <div className="modal-backdrop" onMouseDown={() => !busyStudent && onClose()}>
    <div className={`modal-card ${styles.dialog}`} role="dialog" aria-modal="true" aria-label="Manage section students" onMouseDown={(event) => event.stopPropagation()}>
      <div className="modal-heading"><div><p className="eyebrow">Student roster</p><h2>Manage {data?.source.code || "section"} students</h2></div><button type="button" className="icon-btn" disabled={Boolean(busyStudent)} onClick={onClose} aria-label="Close"><X size={18}/></button></div>
      <p className={styles.intro}>Choose a section for a current {data?.source.className || "class"} student. This updates Student Information and their active enrollment together.</p>
      {error && <div className={styles.error} role="alert"><AlertTriangle size={16}/>{error}</div>}{notice && <div className={styles.notice} role="status"><CheckCircle2 size={16}/>{notice}</div>}
      {!data && !error ? <p className={styles.empty}>Loading students…</p> : null}
      {data && !data.students.length ? <p className={styles.empty}>No current students are assigned to {data.source.className} at {data.source.campus}.</p> : null}
      {data && data.students.length > 0 && data.sections.length < 2 ? <div className={styles.empty}>Create another {data.source.className} section before moving these students. <button className="btn secondary" onClick={onCreateSection}>Create section</button></div> : null}
      {data && data.students.length > 0 ? <div className={styles.roster}>{data.students.map((student) => <div className={styles.student} key={student.admissionNo}><div><strong>{student.name}</strong><small>{student.admissionNo} · Current section {student.section || "Unassigned"}{student.session ? ` · ${student.session}` : ""}</small></div><label><span>Move to</span><select aria-label={`Section for ${student.name}`} value={choices[student.admissionNo] || ""} disabled={Boolean(busyStudent)} onChange={(event) => setChoices({ ...choices, [student.admissionNo]: event.target.value })}><option value="">Select section</option>{data.sections.map((item) => <option key={item.id} value={item.id}>{item.code}</option>)}</select></label><button className="btn primary" disabled={Boolean(busyStudent) || !choices[student.admissionNo] || Number(choices[student.admissionNo]) === data.sections.find((item) => item.name === student.section)?.id} onClick={() => void save(student)}>{busyStudent === student.admissionNo ? "Saving…" : "Save"}</button></div>)}</div> : null}
      <div className="head-actions"><button className="btn secondary" disabled={Boolean(busyStudent)} onClick={onClose}>Done</button></div>
    </div>
  </div>;
}
