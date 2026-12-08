"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, Layers, Pencil, Plus, Trash2, X } from "lucide-react";

const emptyCurriculum = { academicSessionId: "", classId: "", subjectId: "", curriculumTitle: "", description: "", status: "Active" };
const emptyTopic = { chapterNumber: 1, chapterTitle: "", topicTitle: "", description: "", learningObjectives: "", estimatedClasses: 1, status: "Active" };

async function api(url, options) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

export default function CurriculumView() {
  const [meta, setMeta] = useState({ years: [], classes: [], subjects: [] });
  const [data, setData] = useState({ stats: {}, curriculum: [], classSummary: [], recentSubjects: [] });
  const [filters, setFilters] = useState({ search: "", yearId: "", classId: "", subjectId: "" });
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null);
  const [selected, setSelected] = useState(null);
  const [topics, setTopics] = useState([]);
  const [topicForm, setTopicForm] = useState(null);
  const [toast, setToast] = useState(null);
  const [error, setError] = useState("");

  const notify = useCallback((text, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const loadMeta = useCallback(async () => {
    const [subjectMeta, classesData] = await Promise.all([
      api("/api/subjects/meta"),
      api("/api/classes"),
    ]);
    setMeta({ years: subjectMeta.years || [], classes: classesData.classes || [], subjects: subjectMeta.subjects || [] });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => { if (value) params.set(key, value); });
    try {
      setData(await api(`/api/curriculum?${params.toString()}`));
    } catch {
      notify("Could not load curriculum.", "error");
    } finally {
      setLoading(false);
    }
  }, [filters, notify]);

  useEffect(() => { loadMeta().catch(() => notify("Could not load dropdown data.", "error")); }, [loadMeta, notify]);
  useEffect(() => { load(); }, [load]);

  const stats = [
    ["Total Classes", data.stats.totalClasses || 0, "blue"],
    ["Active Classes", data.stats.activeClasses || 0, "green"],
    ["Total Sections", data.stats.totalSections || 0, "purple"],
    ["Total Subjects", data.stats.totalSubjects || 0, "teal"],
    ["Curriculum", data.stats.totalCurriculum || 0, "orange"],
    ["Topics", data.stats.totalTopics || 0, "red"],
  ];

  const formValues = form || emptyCurriculum;
  const setF = (key, value) => setForm((current) => ({ ...(current || emptyCurriculum), [key]: value }));

  const saveCurriculum = async (event) => {
    event.preventDefault();
    setError("");
    try {
      if (form.id) await api("/api/curriculum", { method: "PUT", body: JSON.stringify(form) });
      else await api("/api/curriculum", { method: "POST", body: JSON.stringify(form) });
      notify(form.id ? "Curriculum updated." : "Curriculum created.");
      setForm(null);
      load();
    } catch (saveError) {
      setError(saveError.message);
    }
  };

  const removeCurriculum = async (row) => {
    if (!window.confirm(`Delete "${row.curriculumTitle}"? If topics exist, it will be deactivated instead.`)) return;
    try {
      const result = await api(`/api/curriculum?id=${row.id}`, { method: "DELETE" });
      notify(result.deactivated ? "Curriculum has topics - deactivated instead." : "Curriculum deleted.");
      if (selected?.id === row.id) setSelected(null);
      load();
    } catch (deleteError) {
      notify(deleteError.message, "error");
    }
  };

  const openDetail = async (row) => {
    setSelected(row);
    setTopicForm(null);
    try {
      setTopics(await api(`/api/curriculum/topics?curriculumId=${row.id}`));
    } catch {
      notify("Could not load topics.", "error");
    }
  };

  const saveTopic = async (event) => {
    event.preventDefault();
    if (!selected) return;
    setError("");
    try {
      const payload = { ...topicForm, curriculumId: selected.id };
      if (topicForm.id) await api("/api/curriculum/topics", { method: "PUT", body: JSON.stringify(payload) });
      else await api("/api/curriculum/topics", { method: "POST", body: JSON.stringify(payload) });
      notify(topicForm.id ? "Chapter updated." : "Chapter added.");
      setTopicForm(null);
      openDetail(selected);
      load();
    } catch (saveError) {
      setError(saveError.message);
    }
  };

  const removeTopic = async (topic) => {
    if (!window.confirm(`Delete "${topic.topicTitle}"?`)) return;
    try {
      await api(`/api/curriculum/topics?id=${topic.id}`, { method: "DELETE" });
      notify("Chapter deleted.");
      openDetail(selected);
      load();
    } catch (deleteError) {
      notify(deleteError.message, "error");
    }
  };

  const selectedSubjectIds = useMemo(() => new Set(data.curriculum.map((row) => `${row.classId}-${row.subjectId}`)), [data.curriculum]);

  return (
    <>
      <section className="metric-grid curriculum-metrics" aria-label="Curriculum and classes summary">
        {stats.map(([label, value, tone]) => (
          <article className={`metric tone-${tone}`} key={label}>
            <div className="metric-icon"><Layers size={18} /></div>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>Curriculum & Classes</small>
          </article>
        ))}
      </section>

      <article className="advanced-search promotion-controls">
        <div className="advanced-search-head">
          <h2><BookOpen size={22} />Curriculum Management</h2>
          <button className="btn primary" type="button" onClick={() => setForm(emptyCurriculum)}><Plus size={15} />Add Curriculum</button>
        </div>
        <div className="records-filter-grid">
          <label><span>Search</span><input value={filters.search} onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))} placeholder="Title, class, subject..." /></label>
          <label><span>Academic Session</span><select value={filters.yearId} onChange={(event) => setFilters((current) => ({ ...current, yearId: event.target.value }))}><option value="">All Sessions</option>{meta.years.map((year) => <option value={year.id} key={year.id}>{year.name}</option>)}</select></label>
          <label><span>Class</span><select value={filters.classId} onChange={(event) => setFilters((current) => ({ ...current, classId: event.target.value }))}><option value="">All Classes</option>{meta.classes.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
          <label><span>Subject</span><select value={filters.subjectId} onChange={(event) => setFilters((current) => ({ ...current, subjectId: event.target.value }))}><option value="">All Subjects</option>{meta.subjects.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        </div>
      </article>

      {form ? (
        <form className="advanced-search promotion-controls" onSubmit={saveCurriculum}>
          <div className="advanced-search-head">
            <h2>{form.id ? `Edit Curriculum - ${form.curriculumTitle}` : "Add Curriculum"}</h2>
            <button className="btn secondary" type="button" onClick={() => setForm(null)}><X size={15} />Cancel</button>
          </div>
          {error ? <div className="form-message error">{error}</div> : null}
          <div className="records-filter-grid">
            <label><span>Academic Session<b>*</b></span><select value={formValues.academicSessionId} onChange={(event) => setF("academicSessionId", event.target.value)}><option value="">Select Session</option>{meta.years.map((year) => <option value={year.id} key={year.id}>{year.name}</option>)}</select></label>
            <label><span>Class<b>*</b></span><select value={formValues.classId} onChange={(event) => setF("classId", event.target.value)}><option value="">Select Class</option>{meta.classes.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
            <label><span>Subject<b>*</b></span><select value={formValues.subjectId} onChange={(event) => setF("subjectId", event.target.value)}><option value="">Select Subject</option>{meta.subjects.map((row) => <option value={row.id} key={row.id}>{row.name}{selectedSubjectIds.has(`${formValues.classId}-${row.id}`) && !form.id ? " (mapped)" : ""}</option>)}</select></label>
            <label><span>Status</span><select value={formValues.status} onChange={(event) => setF("status", event.target.value)}><option>Active</option><option>Inactive</option></select></label>
            <label className="wide-field"><span>Curriculum Title<b>*</b></span><input value={formValues.curriculumTitle} onChange={(event) => setF("curriculumTitle", event.target.value)} placeholder="e.g. Grade 5 Mathematics Curriculum" /></label>
            <label className="wide-field"><span>Description</span><input value={formValues.description || ""} onChange={(event) => setF("description", event.target.value)} placeholder="Optional" /></label>
          </div>
          <div className="student-form-actions"><button className="btn primary" type="submit">{form.id ? "Update Curriculum" : "Create Curriculum"}</button></div>
        </form>
      ) : null}

      <article className="records-table-card">
        <div className="promotion-table-head"><div><h2>Curriculum ({data.curriculum.length})</h2><p>Session, class and subject wise curriculum plans.</p></div></div>
        <div className="records-table">
          <div className="records-row promotion-row records-row-head cur-head">
            <span>#</span><span>Curriculum</span><span>Session</span><span>Class</span><span>Subject</span><span>Topics</span><span>Status</span><span>Actions</span>
          </div>
          {loading ? (
            <div className="records-row promotion-row cur-row"><span>1</span><span>Loading curriculum...</span><span /><span /><span /><span /><span /><span /></div>
          ) : data.curriculum.length ? data.curriculum.map((row, index) => (
            <div className="records-row promotion-row cur-row" key={row.id}>
              <span>{index + 1}</span>
              <span><strong>{row.curriculumTitle}</strong><small>{row.description || "No description"}</small></span>
              <span>{row.academicSession}</span>
              <span>{row.className}</span>
              <span>{row.subjectName}</span>
              <span>{row.topicCount}</span>
              <span><b className={`status ${row.status === "Active" ? "present" : "absent"}`}>{row.status}</b></span>
              <span className="record-actions">
                <button className="btn secondary" type="button" onClick={() => openDetail(row)}>View</button>
                <button className="btn secondary" type="button" onClick={() => setForm(row)}><Pencil size={13} /></button>
                <button className="btn secondary" type="button" onClick={() => removeCurriculum(row)}><Trash2 size={13} /></button>
              </span>
            </div>
          )) : (
            <div className="records-row promotion-row cur-row"><span>1</span><span>No curriculum found. Add your first curriculum.</span><span /><span /><span /><span /><span /><span /></div>
          )}
        </div>
      </article>

      {selected ? (
        <article className="advanced-search promotion-controls">
          <div className="advanced-search-head">
            <h2>{selected.curriculumTitle}</h2>
            <button className="btn secondary" type="button" onClick={() => setSelected(null)}><X size={15} />Close</button>
          </div>
          <div className="card-grid curriculum-summary">
            <div><span>Academic Session</span><strong>{selected.academicSession}</strong></div>
            <div><span>Class</span><strong>{selected.className}</strong></div>
            <div><span>Subject</span><strong>{selected.subjectName}</strong></div>
            <div><span>Total Chapters</span><strong>{topics.length}</strong></div>
          </div>
          <div className="student-form-actions"><button className="btn primary" type="button" onClick={() => setTopicForm(emptyTopic)}><Plus size={15} />Add Chapter</button></div>
          {topicForm ? (
            <form className="curriculum-topic-form" onSubmit={saveTopic}>
              {error ? <div className="form-message error">{error}</div> : null}
              <div className="records-filter-grid">
                <label><span>Chapter No.<b>*</b></span><input type="number" min="1" value={topicForm.chapterNumber} onChange={(event) => setTopicForm((current) => ({ ...current, chapterNumber: event.target.value }))} /></label>
                <label><span>Chapter Title<b>*</b></span><input value={topicForm.chapterTitle} onChange={(event) => setTopicForm((current) => ({ ...current, chapterTitle: event.target.value }))} /></label>
                <label><span>Topic Title<b>*</b></span><input value={topicForm.topicTitle} onChange={(event) => setTopicForm((current) => ({ ...current, topicTitle: event.target.value }))} /></label>
                <label><span>Estimated Classes</span><input type="number" min="1" value={topicForm.estimatedClasses} onChange={(event) => setTopicForm((current) => ({ ...current, estimatedClasses: event.target.value }))} /></label>
                <label><span>Status</span><select value={topicForm.status} onChange={(event) => setTopicForm((current) => ({ ...current, status: event.target.value }))}><option>Active</option><option>Inactive</option></select></label>
                <label className="wide-field"><span>Learning Objectives</span><input value={topicForm.learningObjectives || ""} onChange={(event) => setTopicForm((current) => ({ ...current, learningObjectives: event.target.value }))} /></label>
              </div>
              <div className="student-form-actions">
                <button className="btn secondary" type="button" onClick={() => setTopicForm(null)}>Cancel</button>
                <button className="btn primary" type="submit">{topicForm.id ? "Update Chapter" : "Add Chapter"}</button>
              </div>
            </form>
          ) : null}
          <ol className="curriculum-topic-list">
            {topics.length ? topics.map((topic) => (
              <li key={topic.id}>
                <div>
                  <strong>Chapter {topic.chapterNumber}: {topic.chapterTitle}</strong>
                  <p>{topic.topicTitle}</p>
                  <small>{topic.learningObjectives || "No learning objectives"} | {topic.estimatedClasses} classes</small>
                </div>
                <span className="record-actions">
                  <button className="btn secondary" type="button" onClick={() => setTopicForm(topic)}><Pencil size={13} /></button>
                  <button className="btn secondary" type="button" onClick={() => removeTopic(topic)}><Trash2 size={13} /></button>
                </span>
              </li>
            )) : <li><div><strong>No chapters yet</strong><p>Add chapters and topics for this curriculum.</p></div></li>}
          </ol>
        </article>
      ) : null}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}
    </>
  );
}
