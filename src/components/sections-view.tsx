"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, CheckCircle2, Copy, Download, Pencil, Plus, Search, ShieldCheck, Trash2, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import SectionStudentsDialog from "./section-students-dialog";

type Section = { id: number; classId: number; className: string; code: string; session: string; campus: string; capacity: number; teacherId: number | null; teacher: string; room: string; shift: string; students: number; pastStudents: number; linkedEnrollments: number };
type SectionForm = Omit<Section, "id" | "students" | "pastStudents" | "teacher" | "linkedEnrollments"> & { id?: number };
type ClassOption = { id: number; name: string; campus: string };
type TeacherOption = { id: number; firstName: string; lastName: string; campus: string };
type Directory = { selectedCampus: string; sections: Section[]; classes: ClassOption[]; teachers: TeacherOption[]; campuses: string[]; sessions: string[]; activeSession: string; error?: string };

export default function SectionsView({ page }: { page: PageSpec }) {
  const [sections, setSections] = useState<Section[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [campuses, setCampuses] = useState<string[]>([]);
  const [selectedCampus, setSelectedCampus] = useState("");
  const [sessions, setSessions] = useState<string[]>([]);
  const [activeSession, setActiveSession] = useState("");
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<SectionForm | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Section | null>(null);
  const [studentTarget, setStudentTarget] = useState<Section | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/sections", { cache: "no-store" });
    const data = await response.json() as Directory;
    if (!response.ok) throw new Error(data.error || "Sections could not be loaded.");
    setSections(data.sections);
    setClasses(data.classes);
    setTeachers(data.teachers);
    setCampuses(data.campuses);
    setSelectedCampus(data.selectedCampus || "");
    setSessions(data.sessions);
    setActiveSession(data.activeSession);
    setError("");
  }, []);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void load().catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Sections could not be loaded."); }).finally(() => { if (active) setLoading(false); });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [load]);

  const filtered = useMemo(() => sections.filter((item) => `${item.className} ${item.code} ${item.teacher} ${item.campus}`.toLowerCase().includes(query.toLowerCase())), [sections, query]);
  const availableClasses = classes.filter((item) => item.campus === "All Campuses" || item.campus === form?.campus);
  const availableTeachers = teachers.filter((item) => item.campus === form?.campus);
  const newForm = (): SectionForm => ({ classId: 0, className: "", code: "", session: activeSession || sessions[0] || "", campus: selectedCampus || campuses[0] || "", capacity: 30, teacherId: null, room: "", shift: "Morning" });
  const edit = (item: Section) => setForm({ id: item.id, classId: item.classId, className: item.className, code: item.code, session: item.session, campus: item.campus, capacity: item.capacity, teacherId: item.teacherId, room: item.room, shift: item.shift });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/sections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Section could not be saved.");
      await load();
      setForm(null);
      setNotice(form.id ? "Section and teacher assignment saved." : "Section created and saved.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Section could not be saved."); }
    finally { setBusy(false); }
  }

  async function deleteSection() {
    if (!deleteTarget || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/sections", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: deleteTarget.id }) });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Section could not be deleted.");
      await load();
      setDeleteTarget(null);
      setNotice("Section removed from active lists. Its history remains in the database.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Section could not be deleted."); }
    finally { setBusy(false); }
  }

  function exportCsv() {
    const cell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const rows = [["Class", "Section code", "Session", "Campus", "Capacity", "Students", "Teacher", "Room", "Shift"], ...filtered.map((item) => [item.className, item.code, item.session, item.campus, item.capacity, item.students, item.teacher, item.room, item.shift])];
    const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "sections.csv"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <div className="sections-page">
    <section className="page-head"><div><p className="eyebrow">{page.module}</p><h1>{page.title}</h1><p>{page.subtitle}</p></div><div className="head-actions"><button className="btn secondary" disabled={loading || !filtered.length} onClick={exportCsv}><Download size={15} />Export</button><button className="btn primary" disabled={loading || Boolean(error)} onClick={() => setForm(newForm())}><Plus size={15} />Create Section</button></div></section>
    {error && <div className="notice" role="alert"><AlertTriangle size={16}/>{error}</div>}{notice && <div className="notice success" role="status"><CheckCircle2 size={16}/>{notice}</div>}
    <section className="metric-grid"><article className="metric tone-blue"><div className="metric-icon"><Users size={18}/></div><span>Total Sections</span><strong>{sections.length}</strong><small>Active sections</small></article><article className="metric tone-green"><div className="metric-icon"><ShieldCheck size={18}/></div><span>Students Assigned</span><strong>{sections.reduce((n,s) => n+s.students,0)}</strong><small>Matches Student Information</small></article><article className="metric tone-orange"><div className="metric-icon"><AlertTriangle size={18}/></div><span>At Capacity</span><strong>{sections.filter(s => s.students >= s.capacity).length}</strong><small>Roster capacity</small></article><article className="metric tone-purple"><div className="metric-icon"><Users size={18}/></div><span>Open Seats</span><strong>{sections.reduce((n,s) => n + Math.max(0,s.capacity-s.students),0)}</strong><small>Across active sections</small></article></section>
    <section className="records-table-card sections-card"><div className="sections-toolbar"><label><Search size={16}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search class, section, teacher or campus" /></label><span>{loading ? "Loading sections…" : `${filtered.length} sections shown`}</span></div><div className="table-wrap"><table><thead><tr><th>Class / section</th><th>Session / campus</th><th>Capacity</th><th>Class teacher</th><th>Room / shift</th><th>Actions</th></tr></thead><tbody>{filtered.map((item) => { const full = item.students >= item.capacity; return <tr key={item.id}><td><strong>{item.className}</strong><small className="muted">{item.code}</small></td><td><strong>{item.session}</strong><small className="muted">{item.campus}</small></td><td><div className="occupancy"><strong>{item.students} / {item.capacity}</strong><span><i style={{ width: `${Math.min(100, item.students / Math.max(1,item.capacity) * 100)}%` }} /></span><small className={full ? "full" : ""}>{full ? "Full" : String(item.capacity-item.students) + " seats open"}</small>{item.pastStudents > 0 ? <small className="muted">{item.pastStudents + " previous enrollment(s) in " + item.session}</small> : null}</div></td><td>{item.teacher || <span className="muted">Unassigned</span>}</td><td><strong>Room {item.room || "—"}</strong><small className="muted">{item.shift}</small></td><td><div className="row-actions"><button className="btn secondary" aria-label={`Edit ${item.code}`} onClick={() => edit(item)}><Pencil size={14}/></button><button className="btn secondary" aria-label={`Duplicate ${item.code}`} onClick={() => setForm({ ...newForm(), classId: item.classId, className: item.className, session: item.session, campus: item.campus, capacity: item.capacity, room: item.room, shift: item.shift })}><Copy size={14}/></button><button className="btn secondary" onClick={() => setStudentTarget(item)}>Students</button><button className="btn secondary" onClick={() => edit(item)}>Assign teacher</button><button className="btn secondary danger-action" aria-label={`Delete ${item.code}`} onClick={() => setDeleteTarget(item)}><Trash2 size={14}/></button></div></td></tr>; })}</tbody></table>{!loading && !filtered.length && <div className="permission-note">No sections found for this search.</div>}</div></section>
    {form && <div className="modal-backdrop" onMouseDown={() => !busy && setForm(null)}><form className="modal-card sections-modal" onSubmit={(event) => void save(event)} onMouseDown={(event) => event.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">Academic structure</p><h2>{form.id ? `Edit ${form.code}` : "Create section"}</h2></div><button type="button" className="icon-btn" disabled={busy} onClick={() => setForm(null)} aria-label="Close"><X size={18}/></button></div><div className="form-grid"><label>Class *<select required value={form.classId || ""} onChange={(event) => { const choice = classes.find((item) => item.id === Number(event.target.value)); setForm({ ...form, classId: choice?.id || 0, className: choice?.name || "" }); }}><option value="">Select class</option>{availableClasses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Section name / code *<input required maxLength={32} value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })} placeholder="e.g. G09-A"/></label><label>Session *<select required value={form.session} onChange={(event) => setForm({ ...form, session: event.target.value })}>{sessions.map((item) => <option key={item}>{item}</option>)}</select></label><label>Campus *<select required disabled={Boolean(selectedCampus)} value={form.campus} onChange={(event) => setForm({ ...form, campus: event.target.value, classId: 0, className: "", teacherId: null })}>{campuses.map((item) => <option key={item}>{item}</option>)}{form.campus && !campuses.includes(form.campus) ? <option key={form.campus}>{form.campus}</option> : null}</select>{selectedCampus ? <small className="muted">Following the campus selected in the top bar</small> : null}</label><label>Capacity *<input required type="number" min="1" max="9999" value={form.capacity} onChange={(event) => setForm({ ...form, capacity: Number(event.target.value) })}/></label><label>Class teacher<select value={form.teacherId || ""} onChange={(event) => setForm({ ...form, teacherId: event.target.value ? Number(event.target.value) : null })}><option value="">Unassigned</option>{availableTeachers.map((item) => <option key={item.id} value={item.id}>{`${item.firstName} ${item.lastName}`.trim()}</option>)}</select></label><label>Room<input maxLength={32} value={form.room} onChange={(event) => setForm({ ...form, room: event.target.value })} placeholder="e.g. 205"/></label><label>Shift<select value={form.shift} onChange={(event) => setForm({ ...form, shift: event.target.value })}><option>Morning</option><option>Afternoon</option><option>Evening</option></select></label></div><div className="permission-note"><ShieldCheck size={16}/>Changes are saved to the section record. Move current students before deleting a section; enrollment history is retained.</div><div className="head-actions"><button type="button" className="btn secondary" disabled={busy} onClick={() => setForm(null)}>Cancel</button><button type="submit" className="btn primary" disabled={busy}><CheckCircle2 size={15}/>{busy ? "Saving…" : "Save section"}</button></div></form></div>}
    {deleteTarget && <div className="modal-backdrop" onMouseDown={() => !busy && setDeleteTarget(null)}><div className="modal-card" role="dialog" aria-modal="true" aria-label="Delete section" onMouseDown={(event) => event.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">Academic structure</p><h2>Delete {deleteTarget.code}?</h2></div><button className="icon-btn" disabled={busy} onClick={() => setDeleteTarget(null)} aria-label="Close"><X size={18}/></button></div><p className="modal-copy">{deleteTarget.students > 0 ? "Move current students to another section first. Their records will update in Student Information." : "This section will leave active lists. Enrollment history will be retained."}</p><div className="head-actions">{deleteTarget.students > 0 ? <button className="btn secondary" disabled={busy} onClick={() => { setStudentTarget(deleteTarget); setDeleteTarget(null); }}>Move students</button> : null}<button className="btn secondary" disabled={busy} onClick={() => setDeleteTarget(null)}>Cancel</button><button className="btn secondary danger-action" disabled={busy || deleteTarget.students > 0} onClick={() => void deleteSection()}><Trash2 size={15}/>{busy ? "Deleting…" : "Delete section"}</button></div></div></div>}
    {studentTarget && <SectionStudentsDialog sectionId={studentTarget.id} onClose={() => setStudentTarget(null)} onSaved={load} onCreateSection={() => { setForm({ ...newForm(), classId: studentTarget.classId, className: studentTarget.className, campus: studentTarget.campus, session: studentTarget.session }); setStudentTarget(null); }} />}
  </div>;
}
