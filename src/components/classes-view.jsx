"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArrowRight, BookOpen, CheckCircle2, GraduationCap, Layers3, Pencil, Plus, Search, Settings2, ShieldCheck, Users, X } from "lucide-react";
import styles from "./classes-view.module.css";

const blankForm = { name: "", code: "", order: "", campus: "All Campuses", level: "Primary", group: "Primary Core", next: "", status: "Active", final: false };

export default function ClassesView({ page }) {
  const [classes, setClasses] = useState([]);
  const [campuses, setCampuses] = useState([]);
  const [selectedCampus, setSelectedCampus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("Class Directory");
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("All levels");
  const [form, setForm] = useState(null);
  const [codeError, setCodeError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshClasses = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/classes");
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Classes could not be loaded.");
      setClasses(result.classes);
      setCampuses(result.campuses || []);
      setSelectedCampus(result.selectedCampus || "");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Classes could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void refreshClasses(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshClasses]);

  const flash = (message) => {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 2800);
  };

  const filtered = useMemo(() => classes.filter((row) => {
    const archivedMatch = tab === "Archived Classes" ? row.status === "Archived" : row.status !== "Archived";
    const searchMatch = `${row.name} ${row.code} ${row.campus} ${row.group}`.toLowerCase().includes(query.trim().toLowerCase());
    return archivedMatch && searchMatch && (level === "All levels" || row.level === level);
  }), [classes, level, query, tab]);
  const activeClasses = classes.filter((row) => row.status === "Active");
  const liveMetrics = [
    { value: activeClasses.length, detail: "In the class directory" },
    { value: activeClasses.reduce((sum, row) => sum + row.sections, 0), detail: "Active class sections" },
    { value: activeClasses.reduce((sum, row) => sum + row.students, 0), detail: "Current active students" },
    { value: activeClasses.filter((row) => !row.setup).length, detail: "Classes needing setup" },
  ];

  const validateCode = (code, editingId) => {
    const normalized = code.trim().toUpperCase();
    const duplicate = classes.some((row) => row.code.toUpperCase() === normalized && row.id !== editingId);
    setCodeError(!normalized ? "Class code is required." : duplicate ? "This code already exists. Use a unique code." : "");
    return Boolean(normalized) && !duplicate;
  };

  const persistClass = async (record) => {
    const response = await fetch("/api/classes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Class could not be saved.");
    await refreshClasses();
  };

  const saveClass = async (event) => {
    event.preventDefault();
    if (!form.name.trim() || !form.order || !validateCode(form.code, form.id)) return;
    const normalized = { ...form, code: form.code.trim().toUpperCase(), order: Number(form.order), next: form.final ? "Graduate" : form.next || "Not mapped" };
    try {
      await persistClass(normalized);
      flash(form.id ? `${normalized.name} updated successfully.` : `${normalized.name} created. Configure sections and fee structure next.`);
      setForm(null);
      setCodeError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Class could not be saved.");
    }
  };

  const changeArchive = async (row, action) => {
    try {
      const response = await fetch("/api/classes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, action }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Class could not be updated.");
      await refreshClasses();
      flash(action === "archive" ? `${row.name} archived. Student, section and fee references remain intact.` : `${row.name} restored as inactive.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Class could not be updated.");
    }
  };

  return <div className={styles.page}>
    <section className="page-head">
      <div><p className="eyebrow">{page.module}</p><h1>{page.title}</h1><p>{page.subtitle}</p></div>
      <div className="head-actions"><button className="btn secondary" onClick={() => flash("Class directory exported.")}>Export</button><button className="btn primary" onClick={() => setForm({ ...blankForm, campus: selectedCampus || "All Campuses" })}><Plus size={15} />Add Class</button></div>
    </section>
    {notice ? <div className={styles.notice}><CheckCircle2 size={17} />{notice}</div> : null}
    {error ? <div className="form-message error">{error}</div> : null}
    <section className="metric-grid" aria-label="Class summary">
      {page.metrics.map((metric, index) => <article className={`metric tone-${metric.tone}`} key={metric.label}><div className="metric-icon">{index === 0 ? <Layers3 size={18} /> : index === 1 ? <BookOpen size={18} /> : index === 2 ? <Users size={18} /> : <Settings2 size={18} />}</div><span>{metric.label}</span><strong>{liveMetrics[index]?.value ?? 0}</strong><small>{liveMetrics[index]?.detail ?? metric.detail}</small></article>)}
    </section>
    <div className="tabs" role="tablist" aria-label="Class management sections">{["Class Directory", "Promotion Map", "Archived Classes"].map((item) => <button role="tab" aria-selected={tab === item} className={tab === item ? "active" : ""} key={item} onClick={() => setTab(item)}>{item}{item === "Archived Classes" ? <span className={styles.count}>{classes.filter((row) => row.status === "Archived").length}</span> : null}</button>)}</div>

    {tab === "Promotion Map" ? <section className={styles.mapPanel}>
      <div className={styles.panelHead}><div><h2>Default promotion path</h2><p>Students inherit this next-class mapping during session promotion.</p></div><span className={styles.rule}><ShieldCheck size={15} />Final class exits as Graduate</span></div>
      <div className={styles.mapGrid}>{classes.filter((row) => row.status === "Active").sort((a, b) => a.order - b.order).map((row) => <article className={styles.mapCard} key={row.id}><div><span>Order {row.order}</span><strong>{row.name}</strong><small>{row.code} · {row.level}</small></div><ArrowRight size={18} /><div className={row.final ? styles.graduate : ""}><span>Next</span><strong>{row.final ? <><GraduationCap size={15} />Graduate</> : row.next}</strong><small>{row.final ? "Academic journey complete" : "Default destination"}</small></div></article>)}</div>
    </section> : <>
      <section className={styles.toolbar}><label><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search class, code, campus or group" /></label><select value={level} onChange={(event) => setLevel(event.target.value)}><option>All levels</option><option>Early Years</option><option>Primary</option><option>Middle</option><option>Secondary</option><option>Higher Secondary</option></select><div><strong>{filtered.length}</strong><span>{tab === "Archived Classes" ? "archived classes" : "classes shown"}</span></div></section>
      <section className={styles.tableCard}>
        <div className={styles.tableHead}><div><h2>{tab}</h2><p>{tab === "Archived Classes" ? "Archived records remain available for historical references." : "Configure progression, sections and fee readiness."}</p></div>{tab !== "Archived Classes" ? <span className={styles.helper}><Archive size={15} />Referenced classes are archived, never hard deleted</span> : null}</div>
        <div className={styles.tableWrap}><table><thead><tr><th>Order</th><th>Class</th><th>Campus / level</th><th>Subjects group</th><th>Sections / students</th><th>Next class</th><th>Setup</th><th>Actions</th></tr></thead><tbody>
          {filtered.map((row) => <tr key={row.id}><td><span className={styles.order}>{row.order}</span></td><td><div className={styles.className}><span className={styles.classIcon}>{row.final ? <GraduationCap size={16} /> : <Layers3 size={16} />}</span><div><strong>{row.name}</strong><small>{row.code}</small></div></div></td><td><strong className={styles.smallStrong}>{row.campus}</strong><small className={styles.muted}>{row.level}</small></td><td>{row.group}</td><td><strong>{row.sections}</strong> sections<small className={styles.muted}>{row.students} students</small></td><td>{row.final ? <span className={styles.graduatePill}><GraduationCap size={13} />Graduate</span> : <span className={styles.nextPill}>{row.next}<ArrowRight size={12} /></span>}</td><td>{row.setup ? <span className={styles.ready}><CheckCircle2 size={13} />Ready</span> : <button className={styles.pending} disabled={tab === "Archived Classes"} onClick={() => void persistClass({ ...row, setup: true }).then(() => flash(`${row.name} section and fee setup marked ready.`)).catch((cause) => setError(cause instanceof Error ? cause.message : "Setup could not be saved."))}>Setup pending</button>}</td><td><div className={styles.actions}>{tab === "Archived Classes" ? <button className="btn secondary" onClick={() => void changeArchive(row, "restore")}>Restore</button> : <><button className="btn secondary" aria-label={`Edit ${row.name}`} onClick={() => { setForm({ ...row, final: Boolean(row.final) }); setCodeError(""); }}><Pencil size={14} /></button><button className="btn secondary" onClick={() => flash(`Opening sections and fee structure for ${row.name}.`)}><Settings2 size={14} />Configure</button><button className="btn secondary" aria-label={`Archive ${row.name}`} onClick={() => void changeArchive(row, "archive")}><Archive size={14} /></button></>}</div></td></tr>)}
          {loading ? <tr><td colSpan={8}>Loading classes...</td></tr> : null}
        </tbody></table></div>
      </section>
    </>}

    {form ? <div className={styles.backdrop} onMouseDown={() => setForm(null)}><form className={styles.modal} onSubmit={saveClass} onMouseDown={(event) => event.stopPropagation()}>
      <div className={styles.modalHead}><div><p className="eyebrow">Academic structure</p><h2>{form.id ? `Edit ${form.name}` : "Add new class"}</h2><span>Required fields are marked with an asterisk.</span></div><button type="button" className="icon-btn" onClick={() => setForm(null)} aria-label="Close"><X size={18} /></button></div>
      <div className={styles.formGrid}><label>Class name *<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="e.g. Grade 9" /></label><label>Unique code *<input required value={form.code} onBlur={() => validateCode(form.code, form.id)} onChange={(event) => { setForm({ ...form, code: event.target.value.toUpperCase() }); setCodeError(""); }} placeholder="e.g. G09" />{codeError ? <small className={styles.error}>{codeError}</small> : <small>Used in reports and integrations</small>}</label><label>Sort / promotion order *<input required type="number" min="1" value={form.order} onChange={(event) => setForm({ ...form, order: event.target.value })} /></label><label>Campus scope<select value={form.campus} disabled={Boolean(selectedCampus)} onChange={(event) => setForm({ ...form, campus: event.target.value })}><option value="All Campuses">All Campuses</option>{campuses.map((name) => <option key={name} value={name}>{name}</option>)}{form.campus && form.campus !== "All Campuses" && !campuses.includes(form.campus) ? <option value={form.campus}>{form.campus}</option> : null}</select>{selectedCampus ? <small>Following the campus selected in the top bar</small> : null}</label><label>Academic level<select value={form.level} onChange={(event) => setForm({ ...form, level: event.target.value })}><option>Early Years</option><option>Primary</option><option>Middle</option><option>Secondary</option><option>Higher Secondary</option></select></label><label>Subjects group<input value={form.group} onChange={(event) => setForm({ ...form, group: event.target.value })} placeholder="e.g. Science / Arts" /></label><label>Next class mapping<select value={form.final ? "Graduate" : form.next} disabled={form.final} onChange={(event) => setForm({ ...form, next: event.target.value })}><option value="">Select next class</option>{classes.filter((row) => row.id !== form.id && row.status !== "Archived").sort((a, b) => a.order - b.order).map((row) => <option key={row.id}>{row.name}</option>)}<option>Graduate</option></select></label><label>Status<select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}><option>Active</option><option>Inactive</option></select></label><label className={styles.finalCheck}><input type="checkbox" checked={Boolean(form.final)} onChange={(event) => setForm({ ...form, final: event.target.checked, next: event.target.checked ? "Graduate" : "" })} /><span><strong>Final class</strong><small>Students graduate instead of moving to another class</small></span></label></div>
      <div className={styles.saveNote}><Settings2 size={16} /><span>After saving, configure sections and fee structure before admissions begin.</span></div>
      <div className="head-actions"><button type="button" className="btn secondary" onClick={() => setForm(null)}>Cancel</button><button type="submit" className="btn primary"><CheckCircle2 size={15} />{form.id ? "Save changes" : "Save class"}</button></div>
    </form></div> : null}
  </div>;
}
