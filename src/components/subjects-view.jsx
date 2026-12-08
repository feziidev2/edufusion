"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Printer, Search, Trash2, Users, X } from "lucide-react";

const CATEGORIES = ["Science", "Mathematics", "English", "Urdu", "Computer", "Islamiat", "Pakistan Studies", "Social Studies", "Arts", "Language", "Other"];
const TYPES = ["Theory", "Practical", "Theory + Practical"];
const REQUIREMENTS = ["Compulsory", "Elective"];
const PAGE_SIZE = 8;

const emptySubject = { name: "", code: "", shortName: "", groupId: "", category: "Other", subjectType: "Theory", requirement: "Compulsory", theoryMarks: 0, practicalMarks: 0, totalMarks: 100, passingMarks: 40, creditHours: 0, weeklyPeriods: 0, description: "", status: "Active" };

const groupCodeFromName = (name) => name
  .trim()
  .split(/\s+/)
  .map((part) => part[0] || "")
  .join("")
  .slice(0, 8)
  .toUpperCase();

async function api(url, options) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

export default function SubjectsView({ initialTab = "list" }) {
  const [tab, setTab] = useState(initialTab);
  const [toast, setToast] = useState(null);
  const [meta, setMeta] = useState({ years: [], teachers: [], grades: [], sections: [], subjects: [] });

  const notify = useCallback((text, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const refreshMeta = useCallback(() => {
    fetch("/api/subjects/meta").then((r) => (r.ok ? r.json() : Promise.reject())).then(setMeta).catch(() => undefined);
  }, []);

  useEffect(() => { refreshMeta(); }, [refreshMeta]);

  const tabs = [
    ["list", "Subject List"], ["groups", "Subject Groups"], ["class", "Class Subjects"],
    ["teachers", "Teacher Assignment"], ["marks", "Marks Settings"], ["reports", "Subject Reports"],
  ];

  return (
    <>
      <div className="tabs" role="tablist" aria-label="Subject management sections">
        {tabs.map(([key, label]) => <button className={tab === key ? "active" : ""} key={key} onClick={() => setTab(key)}>{label}</button>)}
      </div>

      {tab === "list" && <SubjectListTab notify={notify} />}
      {tab === "groups" && <GroupsTab notify={notify} />}
      {tab === "class" && <ClassSubjectsTab meta={meta} notify={notify} />}
      {tab === "teachers" && <TeacherAssignmentTab meta={meta} notify={notify} />}
      {tab === "marks" && <MarksSettingsTab meta={meta} notify={notify} />}
      {tab === "reports" && <ReportsTab meta={meta} />}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}
    </>
  );
}
function SubjectForm({ subject, groups, onDone, onCancel }) {
  const isEdit = Boolean(subject?.id);
  const [form, setForm] = useState(subject ?? emptySubject);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const set = (key, value) => setForm((current) => {
    if (key === "name" && !current.id && (!current.code || current.code === groupCodeFromName(current.name))) {
      return { ...current, name: value, code: groupCodeFromName(value) };
    }
    if (key === "code") return { ...current, code: value.toUpperCase() };
    return { ...current, [key]: value };
  });

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    if (!form.name.trim() || !form.code.trim()) { setError("Subject name and code are required."); return; }
    if (Number(form.passingMarks) > Number(form.totalMarks)) { setError("Passing marks cannot exceed total marks."); return; }
    if (Number(form.practicalMarks) > Number(form.totalMarks)) { setError("Practical marks cannot exceed total marks."); return; }
    setSaving(true);
    try {
      if (isEdit) await api(`/api/subjects/${form.id}`, { method: "PUT", body: JSON.stringify(form) });
      else await api("/api/subjects", { method: "POST", body: JSON.stringify(form) });
      onDone(isEdit ? "Subject updated." : "Subject created.");
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="advanced-search promotion-controls" onSubmit={submit}>
      <div className="advanced-search-head">
        <h2>{isEdit ? `Edit Subject - ${form.code}` : "Add Subject"}</h2>
        <button className="btn secondary" type="button" onClick={onCancel}><X size={15} />Cancel</button>
      </div>
      {error ? <div className="form-message error">{error}</div> : null}
      <div className="records-filter-grid">
        <label><span>Subject Name<b>*</b></span><input value={form.name} onChange={(event) => set("name", event.target.value)} placeholder="e.g. Physics" /></label>
        <label><span>Subject Code<b>*</b></span><input value={form.code} onChange={(event) => set("code", event.target.value)} placeholder="e.g. PHY101" /></label>
        <label><span>Short Name</span><input value={form.shortName ?? ""} onChange={(event) => set("shortName", event.target.value)} placeholder="e.g. Phy" /></label>
        <label><span>Subject Group</span><select value={form.groupId ?? ""} onChange={(event) => set("groupId", event.target.value)}><option value="">No Group</option>{(groups || []).map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
        <label><span>Category</span><select value={form.category} onChange={(event) => set("category", event.target.value)}>{CATEGORIES.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label><span>Subject Type</span><select value={form.subjectType} onChange={(event) => set("subjectType", event.target.value)}>{TYPES.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label><span>Requirement</span><select value={form.requirement} onChange={(event) => set("requirement", event.target.value)}>{REQUIREMENTS.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label><span>Theory Marks</span><input type="number" min="0" value={form.theoryMarks} onChange={(event) => set("theoryMarks", event.target.value)} /></label>
        <label><span>Practical Marks</span><input type="number" min="0" value={form.practicalMarks} onChange={(event) => set("practicalMarks", event.target.value)} /></label>
        <label><span>Total Marks</span><input type="number" min="0" value={form.totalMarks} onChange={(event) => set("totalMarks", event.target.value)} /></label>
        <label><span>Passing Marks</span><input type="number" min="0" value={form.passingMarks} onChange={(event) => set("passingMarks", event.target.value)} /></label>
        <label><span>Credit Hours</span><input type="number" min="0" step="0.5" value={form.creditHours} onChange={(event) => set("creditHours", event.target.value)} /></label>
        <label><span>Weekly Periods</span><input type="number" min="0" value={form.weeklyPeriods} onChange={(event) => set("weeklyPeriods", event.target.value)} /></label>
        <label><span>Status</span><select value={form.status} onChange={(event) => set("status", event.target.value)}><option>Active</option><option>Inactive</option></select></label>
        <label className="wide-field"><span>Description</span><input value={form.description ?? ""} onChange={(event) => set("description", event.target.value)} placeholder="Optional description" /></label>
      </div>
      <div className="student-form-actions">
        <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : isEdit ? "Update Subject" : "Create Subject"}</button>
      </div>
    </form>
  );
}
function SubjectListTab({ notify }) {
  const [rows, setRows] = useState([]);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ search: "", category: "All", group: "All", type: "All", status: "All" });
  const [sortKey, setSortKey] = useState("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [viewLoading, setViewLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/subjects").then((r) => (r.ok ? r.json() : Promise.reject())).then(setRows).catch(() => notify("Could not load subjects.", "error")).finally(() => setLoading(false));
  }, [notify]);
  useEffect(() => { load(); }, [load]);

  const loadGroups = useCallback(() => {
    fetch("/api/subjects/groups").then((r) => (r.ok ? r.json() : Promise.reject())).then(setGroups).catch(() => undefined);
  }, []);
  useEffect(() => { loadGroups(); }, [loadGroups]);

  const filtered = rows.filter((row) =>
    `${row.name} ${row.code}`.toLowerCase().includes(filters.search.trim().toLowerCase()) &&
    (filters.category === "All" || row.category === filters.category) &&
    (filters.group === "All" || String(row.groupId ?? "") === filters.group) &&
    (filters.type === "All" || row.subjectType === filters.type) &&
    (filters.status === "All" || row.status === filters.status),
  );

  const sorted = [...filtered].sort((a, b) => {
    const av = String(a[sortKey] ?? ""); const bv = String(b[sortKey] ?? "");
    return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
  });
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const pageRows = sorted.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const setFilter = (key, value) => { setFilters((f) => ({ ...f, [key]: value })); setPage(1); };
  const sortBy = (key) => { if (sortKey === key) setSortAsc(!sortAsc); else { setSortKey(key); setSortAsc(true); } };

  const openView = async (row) => {
    setViewing(row);
    setViewLoading(true);
    try {
      const data = await api(`/api/subjects/${row.id}`);
      setViewing({ ...row, ...data });
    } catch { notify("Could not load subject details.", "error"); }
    finally { setViewLoading(false); }
  };

  const removeSubject = async (row) => {
    if (!window.confirm(`Delete "${row.name}"? Subjects used in assignments will be deactivated instead.`)) return;
    try {
      const result = await api(`/api/subjects/${row.id}`, { method: "DELETE" });
      notify(result.deactivated ? "Subject is used by assignments - deactivated instead." : "Subject deleted.");
      load();
    } catch (deleteError) { notify(deleteError.message, "error"); }
  };

  if (editing) {
    return <SubjectForm subject={editing} groups={groups} onDone={(message) => { setEditing(null); notify(message); load(); }} onCancel={() => setEditing(null)} />;
  }
  return (
    <>
      <article className="advanced-search promotion-controls">
        <div className="advanced-search-head">
          <h2>Subjects ({filtered.length})</h2>
          <button className="btn primary" type="button" onClick={() => setEditing("new")}><Plus size={15} />Add Subject</button>
        </div>
        <div className="records-filter-grid">
          <label><span>Search</span><input value={filters.search} onChange={(event) => setFilter("search", event.target.value)} placeholder="Name or code..." /></label>
          <label><span>Category</span><select value={filters.category} onChange={(event) => setFilter("category", event.target.value)}><option value="All">All</option>{CATEGORIES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label><span>Group</span><select value={filters.group} onChange={(event) => setFilter("group", event.target.value)}><option value="All">All</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
          <label><span>Type</span><select value={filters.type} onChange={(event) => setFilter("type", event.target.value)}><option value="All">All</option>{TYPES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label><span>Status</span><select value={filters.status} onChange={(event) => setFilter("status", event.target.value)}><option value="All">All</option><option>Active</option><option>Inactive</option></select></label>
        </div>
      </article>

      {viewing ? (
        <article className="advanced-search promotion-controls">
          <div className="advanced-search-head">
            <h2>Subject Details - {viewing.name}</h2>
            <button className="btn secondary" type="button" onClick={() => setViewing(null)}><X size={15} />Close</button>
          </div>
          {viewLoading ? <p className="issued-note">Loading details...</p> : (
            <div className="student-field-grid">
              <label><span>Subject Name</span><input readOnly value={viewing.name} /></label>
              <label><span>Code</span><input readOnly value={viewing.code} /></label>
              <label><span>Short Name</span><input readOnly value={viewing.shortName || "—"} /></label>
              <label><span>Group</span><input readOnly value={viewing.groupName || "—"} /></label>
              <label><span>Category</span><input readOnly value={viewing.category} /></label>
              <label><span>Type</span><input readOnly value={viewing.subjectType} /></label>
              <label><span>Compulsory / Elective</span><input readOnly value={viewing.requirement} /></label>
              <label><span>Status</span><input readOnly value={viewing.status} /></label>
              <label><span>Theory Marks</span><input readOnly value={viewing.theoryMarks} /></label>
              <label><span>Practical Marks</span><input readOnly value={viewing.practicalMarks} /></label>
              <label><span>Total Marks</span><input readOnly value={viewing.totalMarks} /></label>
              <label><span>Passing Marks</span><input readOnly value={viewing.passingMarks} /></label>
              <label><span>Credit Hours</span><input readOnly value={viewing.creditHours} /></label>
              <label><span>Weekly Periods</span><input readOnly value={viewing.weeklyPeriods} /></label>
              <label><span>Assigned Classes</span><input readOnly value={(viewing.usage?.assignedClasses || []).join(", ") || "None"} /></label>
              <label><span>Assigned Sections</span><input readOnly value={(viewing.usage?.assignedSections || []).join(", ") || "None"} /></label>
              <label><span>Assigned Teachers</span><input readOnly value={(viewing.usage?.teachers || []).join(", ") || "None"} /></label>
              <label><span>Students Using Subject</span><input readOnly value={viewing.usage?.students ?? 0} /></label>
            </div>
          )}
        </article>
      ) : null}
      <article className="records-table-card">
        <div className="records-table">
          <div className="records-row promotion-row records-row-head subject-head">
            <span>#</span><span onClick={() => sortBy("name")} className="subject-sort">Subject Name{sortKey === "name" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("code")} className="subject-sort">Code{sortKey === "code" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("groupName")} className="subject-sort">Group{sortKey === "groupName" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("category")} className="subject-sort">Category{sortKey === "category" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("subjectType")} className="subject-sort">Type{sortKey === "subjectType" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("requirement")} className="subject-sort">Comp/Elec{sortKey === "requirement" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("totalMarks")} className="subject-sort">Total{sortKey === "totalMarks" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("passingMarks")} className="subject-sort">Passing{sortKey === "passingMarks" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("weeklyPeriods")} className="subject-sort">Periods{sortKey === "weeklyPeriods" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span onClick={() => sortBy("status")} className="subject-sort">Status{sortKey === "status" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
            <span>Actions</span>
          </div>
          {loading ? (
            <div className="records-row promotion-row subject-row"><span>1</span><span>Loading subjects...</span><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
          ) : pageRows.length ? (
            pageRows.map((row, index) => (
              <div className="records-row promotion-row subject-row" key={row.id}>
                <span>{(current - 1) * PAGE_SIZE + index + 1}</span>
                <span><strong>{row.name}</strong></span>
                <span>{row.code}</span>
                <span>{row.groupName || "—"}</span>
                <span>{row.category}</span>
                <span>{row.subjectType}</span>
                <span>{row.requirement}</span>
                <span>{row.totalMarks}</span>
                <span>{row.passingMarks}</span>
                <span>{row.weeklyPeriods}</span>
                <span><b className={`status ${row.status === "Active" ? "present" : "absent"}`}>{row.status}</b></span>
                <span className="record-actions">
                  <button className="btn secondary" type="button" onClick={() => openView(row)}>View</button>
                  <button className="btn secondary" type="button" onClick={() => setEditing(row)}><Pencil size={13} /></button>
                  <button className="btn secondary" type="button" onClick={() => removeSubject(row)}><Trash2 size={13} /></button>
                </span>
              </div>
            ))
          ) : (
            <div className="records-row promotion-row subject-row"><span>1</span><span>No subjects found. Add your first subject.</span><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
          )}
        </div>
        <div className="promotion-table-head print-hide">
          <span className="records-total">Page {current} of {totalPages}</span>
          <span className="student-form-actions">
            <button className="btn secondary" disabled={current <= 1} type="button" onClick={() => setPage(current - 1)}>Previous</button>
            <button className="btn secondary" disabled={current >= totalPages} type="button" onClick={() => setPage(current + 1)}>Next</button>
          </span>
        </div>
      </article>
    </>
  );
}
function GroupsTab({ notify }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ id: null, name: "", code: "", description: "", status: "Active" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/subjects/groups").then((r) => (r.ok ? r.json() : Promise.reject())).then(setRows).catch(() => notify("Could not load groups.", "error")).finally(() => setLoading(false));
  }, [notify]);
  useEffect(() => { load(); }, [load]);

  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    if (!form.name.trim() || !form.code.trim()) { setError("Group name and code are required."); return; }
    setSaving(true);
    try {
      const result = form.id
        ? await api("/api/subjects/groups", { method: "PUT", body: JSON.stringify(form) })
        : await api("/api/subjects/groups", { method: "POST", body: JSON.stringify(form) });
      notify(form.id ? "Group updated." : "Group created.");
      setForm({ id: null, name: "", code: "", description: "", status: "Active" });
      if (result.group) setRows((current) => [...current, result.group].sort((a, b) => a.name.localeCompare(b.name)));
      else load();
    } catch (submitError) { setError(submitError.message); }
    finally { setSaving(false); }
  };

  const removeGroup = async (row) => {
    if (!window.confirm(`Delete group "${row.name}"? Groups with subjects will be deactivated instead.`)) return;
    try {
      const result = await api(`/api/subjects/groups?id=${row.id}`, { method: "DELETE" });
      notify(result.deactivated ? "Group has subjects - deactivated instead." : "Group deleted.");
      load();
    } catch (deleteError) { notify(deleteError.message, "error"); }
  };

  return (
    <>
      <form className="advanced-search promotion-controls" onSubmit={submit}>
        <div className="advanced-search-head">
          <h2>{form.id ? `Edit Group - ${form.name}` : "Create Subject Group"}</h2>
          {form.id ? <button className="btn secondary" type="button" onClick={() => setForm({ id: null, name: "", code: "", description: "", status: "Active" })}><X size={15} />Cancel</button> : null}
        </div>
        {error ? <div className="form-message error">{error}</div> : null}
        <div className="records-filter-grid">
          <label><span>Group Name<b>*</b></span><input value={form.name} onChange={(event) => set("name", event.target.value)} placeholder="e.g. Science" /></label>
          <label><span>Group Code<b>*</b></span><input value={form.code} onChange={(event) => set("code", event.target.value)} placeholder="Auto, e.g. SCI" /></label>
          <label><span>Description</span><input value={form.description} onChange={(event) => set("description", event.target.value)} placeholder="e.g. Physics, Chemistry, Biology" /></label>
          <label><span>Status</span><select value={form.status} onChange={(event) => set("status", event.target.value)}><option>Active</option><option>Inactive</option></select></label>
        </div>
        <div className="student-form-actions">
          <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : form.id ? "Update Group" : "Create Group"}</button>
        </div>
      </form>

      <article className="records-table-card">
        <div className="records-table">
          <div className="records-row promotion-row records-row-head group-head">
            <span>#</span><span>Group Name</span><span>Code</span><span>Description</span><span>Subjects</span><span>Status</span><span>Actions</span>
          </div>
          {loading ? (
            <div className="records-row promotion-row group-row"><span>1</span><span>Loading groups...</span><span /><span /><span /><span /><span /></div>
          ) : rows.length ? (
            rows.map((row, index) => (
              <div className="records-row promotion-row group-row" key={row.id}>
                <span>{index + 1}</span>
                <span><strong>{row.name}</strong></span>
                <span>{row.code}</span>
                <span>{row.description || "—"}</span>
                <span>{row.subjectCount}</span>
                <span><b className={`status ${row.status === "Active" ? "present" : "absent"}`}>{row.status}</b></span>
                <span className="record-actions">
                  <button className="btn secondary" type="button" onClick={() => setForm({ id: row.id, name: row.name, code: row.code, description: row.description || "", status: row.status })}><Pencil size={13} /></button>
                  <button className="btn secondary" type="button" onClick={() => removeGroup(row)}><Trash2 size={13} /></button>
                </span>
              </div>
            ))
          ) : (
            <div className="records-row promotion-row group-row"><span>1</span><span>No groups yet.</span><span /><span /><span /><span /><span /></div>
          )}
        </div>
      </article>
    </>
  );
}
function ClassSubjectsTab({ meta, notify }) {
  const [yearId, setYearId] = useState("");
  const [grade, setGrade] = useState("");
  const [section, setSection] = useState("");
  const [assignments, setAssignments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    if (!yearId || !grade || !section) return;
    setLoading(true);
    fetch(`/api/subjects/assignments?yearId=${yearId}&grade=${encodeURIComponent(grade)}&section=${encodeURIComponent(section)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setAssignments)
      .catch(() => notify("Could not load assignments.", "error"))
      .finally(() => setLoading(false));
  }, [yearId, grade, section, notify]);
  useEffect(() => { load(); }, [load]);

  const startAssign = (subject) => setForm({
    subjectId: subject.id, subject, teacherId: "", weeklyPeriods: subject.weeklyPeriods || 0,
    theoryMarks: subject.theoryMarks ?? 0, practicalMarks: subject.practicalMarks ?? 0,
    totalMarks: subject.totalMarks ?? 100, passingMarks: subject.passingMarks ?? 40,
    requirement: subject.requirement || "Compulsory", status: "Active",
  });
  const resetForm = () => { setForm(null); setEditing(null); };

  const saveForm = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await api("/api/subjects/assignments", { method: "PUT", body: JSON.stringify({ id: editing.id, ...form }) });
        notify("Assignment updated.");
      } else {
        await api("/api/subjects/assignments", { method: "POST", body: JSON.stringify({ academicYearId: Number(yearId), grade, section, ...form }) });
        notify("Subject assigned.");
      }
      resetForm();
      load();
    } catch (saveError) { notify(saveError.message, "error"); }
    finally { setSaving(false); }
  };

  const removeAssignment = async (row) => {
    if (!window.confirm(`Remove "${row.subject}" from ${row.grade}-${row.section}?`)) return;
    try {
      await api(`/api/subjects/assignments?id=${row.id}`, { method: "DELETE" });
      notify("Assignment removed.");
      load();
    } catch (deleteError) { notify(deleteError.message, "error"); }
  };

  const assignedIds = new Set(assignments.map((row) => Number(row.subjectId)));
  const available = meta.subjects.filter((subject) => !assignedIds.has(Number(subject.id)));
  const formValues = form || editing;
  const setF = (key, value) => (form ? setForm((c) => ({ ...c, [key]: value })) : setEditing((c) => ({ ...c, [key]: value })));
  const startEdit = (row) => setEditing({ ...row });

  return (
    <>
      <article className="advanced-search promotion-controls">
        <div className="advanced-search-head">
          <h2>Class Subjects - Assign to Class</h2>
          <span className="records-total"><Users size={15} />{assignments.length} assigned</span>
        </div>
        <div className="records-filter-grid">
          <label><span>Academic Year<b>*</b></span><select value={yearId} onChange={(event) => { setYearId(event.target.value); resetForm(); }}><option value="">Select Year</option>{meta.years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</select></label>
          <label><span>Class<b>*</b></span><select value={grade} onChange={(event) => { setGrade(event.target.value); resetForm(); }}><option value="">Select Class</option>{meta.grades.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label><span>Section<b>*</b></span><select value={section} onChange={(event) => { setSection(event.target.value); resetForm(); }}><option value="">Select Section</option>{meta.sections.map((item) => <option key={item}>{item}</option>)}</select></label>
        </div>
      </article>

      {yearId && grade && section && (form || editing) ? (
        <form className="advanced-search promotion-controls" onSubmit={saveForm}>
          <div className="advanced-search-head">
            <h2>{editing ? `Edit - ${editing.subject}` : `Assign - ${formValues.subject.name}`}</h2>
            <button className="btn secondary" type="button" onClick={resetForm}><X size={15} />Cancel</button>
          </div>
          <div className="records-filter-grid">
            <label><span>Teacher</span><select value={formValues.teacherId || ""} onChange={(event) => setF("teacherId", event.target.value)}><option value="">Unassigned</option>{meta.teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}</select></label>
            <label><span>Weekly Periods</span><input type="number" min="0" value={formValues.weeklyPeriods} onChange={(event) => setF("weeklyPeriods", event.target.value)} /></label>
            <label><span>Theory Marks</span><input type="number" min="0" value={formValues.theoryMarks} onChange={(event) => setF("theoryMarks", event.target.value)} /></label>
            <label><span>Practical Marks</span><input type="number" min="0" value={formValues.practicalMarks} onChange={(event) => setF("practicalMarks", event.target.value)} /></label>
            <label><span>Total Marks</span><input type="number" min="0" value={formValues.totalMarks} onChange={(event) => setF("totalMarks", event.target.value)} /></label>
            <label><span>Passing Marks</span><input type="number" min="0" value={formValues.passingMarks} onChange={(event) => setF("passingMarks", event.target.value)} /></label>
            <label><span>Requirement</span><select value={formValues.requirement} onChange={(event) => setF("requirement", event.target.value)}>{REQUIREMENTS.map((item) => <option key={item}>{item}</option>)}</select></label>
            {editing ? <label><span>Status</span><select value={formValues.status} onChange={(event) => setF("status", event.target.value)}><option>Active</option><option>Inactive</option></select></label> : null}
          </div>
          <div className="student-form-actions">
            <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : editing ? "Update Assignment" : "Assign Subject"}</button>
          </div>
        </form>
      ) : null}
      <article className="records-table-card">
        <div className="records-table">
          <div className="records-row promotion-row records-row-head cs-head">
            <span>#</span><span>Subject</span><span>Teacher</span><span>Periods</span><span>Total Marks</span><span>Passing</span><span>Requirement</span><span>Status</span><span>Actions</span>
          </div>
          {!yearId || !grade || !section ? (
            <div className="records-row promotion-row cs-row"><span>1</span><span>Select academic year, class and section to manage subjects.</span><span /><span /><span /><span /><span /><span /><span /></div>
          ) : loading ? (
            <div className="records-row promotion-row cs-row"><span>1</span><span>Loading assignments...</span><span /><span /><span /><span /><span /><span /><span /></div>
          ) : assignments.length ? (
            assignments.map((row, index) => (
              <div className="records-row promotion-row cs-row" key={row.id}>
                <span>{index + 1}</span>
                <span><strong>{row.subject}</strong><small>{row.subjectCode}</small></span>
                <span>{row.teacher || "Unassigned"}</span>
                <span>{row.weeklyPeriods}</span>
                <span>{row.totalMarks}</span>
                <span>{row.passingMarks}</span>
                <span>{row.requirement}</span>
                <span><b className={`status ${row.status === "Active" ? "present" : "absent"}`}>{row.status}</b></span>
                <span className="record-actions">
                  <button className="btn secondary" type="button" onClick={() => startEdit(row)}><Pencil size={13} /></button>
                  <button className="btn secondary" type="button" onClick={() => removeAssignment(row)}><Trash2 size={13} /></button>
                </span>
              </div>
            ))
          ) : (
            <div className="records-row promotion-row cs-row"><span>1</span><span>No subjects assigned to this class yet. Pick a subject below.</span><span /><span /><span /><span /><span /><span /><span /></div>
          )}
        </div>
      </article>

      {yearId && grade && section && !form && !editing ? (
        <article className="advanced-search promotion-controls">
          <div className="advanced-search-head"><h2>Available Subjects (Active)</h2></div>
          {available.length ? (
            <div className="chip-row">
              {available.map((subject) => (
                <button className="chip pin" key={subject.id} type="button" onClick={() => startAssign(subject)}><Plus size={12} /> {subject.name}</button>
              ))}
            </div>
          ) : <p className="issued-note">All active subjects are already assigned to this class.</p>}
        </article>
      ) : null}
    </>
  );
}
function TeacherAssignmentTab({ meta, notify }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState({ id: null, academicYearId: "", teacherId: "", grade: "", section: "", subjectId: "", status: "Active" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/subjects/teacher-assignments").then((r) => (r.ok ? r.json() : Promise.reject())).then(setRows).catch(() => notify("Could not load teacher assignments.", "error")).finally(() => setLoading(false));
  }, [notify]);
  useEffect(() => { load(); }, [load]);

  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      if (form.id) await api("/api/subjects/teacher-assignments", { method: "PUT", body: JSON.stringify(form) });
      else await api("/api/subjects/teacher-assignments", { method: "POST", body: JSON.stringify(form) });
      notify(form.id ? "Assignment updated." : "Teacher assigned.");
      setForm({ id: null, academicYearId: "", teacherId: "", grade: "", section: "", subjectId: "", status: "Active" });
      load();
    } catch (submitError) { setError(submitError.message); }
    finally { setSaving(false); }
  };

  const removeRow = async (row) => {
    if (!window.confirm(`Remove ${row.teacher} - ${row.subject} from ${row.grade}-${row.section}?`)) return;
    try {
      await api(`/api/subjects/teacher-assignments?id=${row.id}`, { method: "DELETE" });
      notify("Assignment removed.");
      load();
    } catch (deleteError) { notify(deleteError.message, "error"); }
  };

  const filtered = rows.filter((row) => `${row.teacher} ${row.subject} ${row.grade} ${row.section}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      <form className="advanced-search promotion-controls" onSubmit={submit}>
        <div className="advanced-search-head">
          <h2>{form.id ? "Edit Teacher Assignment" : "Assign Teacher to Subject"}</h2>
          {form.id ? <button className="btn secondary" type="button" onClick={() => setForm({ id: null, academicYearId: "", teacherId: "", grade: "", section: "", subjectId: "", status: "Active" })}><X size={15} />Cancel</button> : null}
        </div>
        {error ? <div className="form-message error">{error}</div> : null}
        <div className="records-filter-grid">
          <label><span>Academic Year<b>*</b></span><select value={form.academicYearId} onChange={(event) => set("academicYearId", event.target.value)}><option value="">Select Year</option>{meta.years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</select></label>
          <label><span>Teacher<b>*</b></span><select value={form.teacherId} onChange={(event) => set("teacherId", event.target.value)}><option value="">Select Teacher</option>{meta.teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}</select></label>
          <label><span>Class<b>*</b></span><select value={form.grade} onChange={(event) => set("grade", event.target.value)}><option value="">Select Class</option>{meta.grades.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label><span>Section<b>*</b></span><select value={form.section} onChange={(event) => set("section", event.target.value)}><option value="">Select Section</option>{meta.sections.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label><span>Subject<b>*</b></span><select value={form.subjectId} onChange={(event) => set("subjectId", event.target.value)}><option value="">Select Subject</option>{meta.subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>
          {form.id ? <label><span>Status</span><select value={form.status} onChange={(event) => set("status", event.target.value)}><option>Active</option><option>Inactive</option></select></label> : null}
        </div>
        <div className="student-form-actions">
          <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : form.id ? "Update Assignment" : "Assign Teacher"}</button>
        </div>
      </form>

      <article className="records-table-card">
        <div className="promotion-table-head">
          <div>
            <h2>Teacher Assignments ({filtered.length})</h2>
            <div className="records-filter-grid"><label><span>Search</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Teacher, subject, class..." /></label></div>
          </div>
        </div>
        <div className="records-table">
          <div className="records-row promotion-row records-row-head ts-head">
            <span>#</span><span>Teacher</span><span>Year</span><span>Class</span><span>Section</span><span>Subject</span><span>Status</span><span>Actions</span>
          </div>
          {loading ? (
            <div className="records-row promotion-row ts-row"><span>1</span><span>Loading assignments...</span><span /><span /><span /><span /><span /><span /></div>
          ) : filtered.length ? (
            filtered.map((row, index) => (
              <div className="records-row promotion-row ts-row" key={row.id}>
                <span>{index + 1}</span>
                <span><strong>{row.teacher}</strong></span>
                <span>{row.year || "—"}</span>
                <span>{row.grade}</span>
                <span>{row.section}</span>
                <span>{row.subject}</span>
                <span><b className={`status ${row.status === "Active" ? "present" : "absent"}`}>{row.status}</b></span>
                <span className="record-actions">
                  <button className="btn secondary" type="button" onClick={() => setForm({ id: row.id, academicYearId: row.yearId, teacherId: row.teacherId, grade: row.grade, section: row.section, subjectId: row.subjectId, status: row.status })}><Pencil size={13} /></button>
                  <button className="btn secondary" type="button" onClick={() => removeRow(row)}><Trash2 size={13} /></button>
                </span>
              </div>
            ))
          ) : (
            <div className="records-row promotion-row ts-row"><span>1</span><span>No teacher assignments yet.</span><span /><span /><span /><span /><span /><span /></div>
          )}
        </div>
      </article>
    </>
  );
}
function MarksSettingsTab({ meta, notify }) {
  const [subjectId, setSubjectId] = useState("");
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const FIELDS = [["maxMarks", "Maximum Marks"], ["passingMarks", "Passing Marks"], ["theoryMarks", "Theory Marks"], ["practicalMarks", "Practical Marks"], ["midTerm", "Mid Term"], ["finalExam", "Final Exam"], ["monthlyTest", "Monthly Test"], ["quiz", "Quiz"], ["assignment", "Assignment"], ["practical", "Practical"], ["internalAssessment", "Internal Assessment"]];

  const load = useCallback(() => {
    if (!subjectId) return;
    setLoading(true);
    fetch(`/api/subjects/marks-settings?subjectId=${subjectId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => setSettings(data.settings || { maxMarks: 100, passingMarks: 40, theoryMarks: 0, practicalMarks: 0, midTerm: 0, finalExam: 0, monthlyTest: 0, quiz: 0, assignment: 0, practical: 0, internalAssessment: 0 }))
      .catch(() => notify("Could not load marks settings.", "error"))
      .finally(() => setLoading(false));
  }, [subjectId, notify]);
  useEffect(() => { load(); }, [load]);

  const save = async (event) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      await api("/api/subjects/marks-settings", { method: "POST", body: JSON.stringify({ subjectId: Number(subjectId), ...settings }) });
      notify("Marks settings saved.");
    } catch (saveError) { setError(saveError.message); }
    finally { setSaving(false); }
  };
  return (
    <>
      <article className="advanced-search promotion-controls">
        <div className="advanced-search-head"><h2>Subject-wise Marks Settings</h2></div>
        <div className="records-filter-grid">
          <label><span>Subject<b>*</b></span><select value={subjectId} onChange={(event) => setSubjectId(event.target.value)}><option value="">Select Subject</option>{meta.subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}</select></label>
        </div>
      </article>

      {subjectId ? (
        <form className="advanced-search promotion-controls" onSubmit={save}>
          <div className="advanced-search-head"><h2>Settings - {meta.subjects.find((s) => Number(s.id) === Number(subjectId))?.name}</h2></div>
          {error ? <div className="form-message error">{error}</div> : null}
          {loading ? <p className="issued-note">Loading settings...</p> : settings ? (
            <>
              <div className="records-filter-grid">
                {FIELDS.map(([key, label]) => (
                  <label key={key}><span>{label}</span><input type="number" min="0" value={settings[key]} onChange={(event) => setSettings((current) => ({ ...current, [key]: Number(event.target.value) || 0 }))} /></label>
                ))}
              </div>
              <div className="student-form-actions">
                <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : "Save Settings"}</button>
              </div>
            </>
          ) : null}
        </form>
      ) : null}
    </>
  );
}
function ReportsTab({ meta, notify }) {
  const [type, setType] = useState("subjects");
  const [yearId, setYearId] = useState("");
  const [grade, setGrade] = useState("");
  const [section, setSection] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    const params = new URLSearchParams({ type });
    if (type === "class") { params.set("yearId", yearId); params.set("grade", grade); params.set("section", section); }
    if (type === "teacher") params.set("teacherId", teacherId);
    try {
      const data = await api(`/api/subjects/reports?${params.toString()}`);
      setReport(data);
    } catch (loadError) { notify(loadError.message, "error"); }
    finally { setLoading(false); }
  };

  const print = () => {
    document.body.classList.add("printing");
    window.print();
    setTimeout(() => document.body.classList.remove("printing"), 500);
  };

  return (
    <>
      <article className="advanced-search promotion-controls print-hide">
        <div className="advanced-search-head">
          <h2>Subject Reports</h2>
          <button className="btn primary" type="button" onClick={print} disabled={!report}><Printer size={15} />Print Report</button>
        </div>
        <div className="records-filter-grid">
          <label><span>Report Type</span><select value={type} onChange={(event) => { setType(event.target.value); setReport(null); }}>
            <option value="subjects">Subject Report</option>
            <option value="class">Class Subject Report</option>
            <option value="teacher">Teacher Subject Report</option>
            <option value="usage">Subject Usage Report</option>
          </select></label>
          {type === "class" ? (
            <>
              <label><span>Academic Year</span><select value={yearId} onChange={(event) => setYearId(event.target.value)}><option value="">Select Year</option>{meta.years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</select></label>
              <label><span>Class</span><select value={grade} onChange={(event) => setGrade(event.target.value)}><option value="">Select Class</option>{meta.grades.map((item) => <option key={item}>{item}</option>)}</select></label>
              <label><span>Section</span><select value={section} onChange={(event) => setSection(event.target.value)}><option value="">Select Section</option>{meta.sections.map((item) => <option key={item}>{item}</option>)}</select></label>
            </>
          ) : null}
          {type === "teacher" ? (
            <label><span>Teacher</span><select value={teacherId} onChange={(event) => setTeacherId(event.target.value)}><option value="">Select Teacher</option>{meta.teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}</select></label>
          ) : null}
          <span className="student-form-actions"><button className="btn primary" type="button" onClick={load} disabled={loading}>{loading ? "Loading..." : "Generate Report"}</button></span>
        </div>
      </article>

      {report ? (
        <article className="records-table-card print-area">
          <div className="promotion-table-head">
            <div>
              <h2>{report.title}</h2>
              <p>Generated from the school database.</p>
            </div>
          </div>
          <div className="records-table">
            <div className="records-row promotion-row records-row-head report-head">
              {report.columns.map((column) => <span key={column}>{column}</span>)}
            </div>
            {report.rows.length ? report.rows.map((row, index) => (
              <div className="records-row promotion-row report-row" key={index}>
                {row.map((cell, cellIndex) => <span key={cellIndex}>{cell}</span>)}
              </div>
            )) : (
              <div className="records-row promotion-row report-row"><span>No data for this report.</span></div>
            )}
          </div>
        </article>
      ) : null}
    </>
  );
}







