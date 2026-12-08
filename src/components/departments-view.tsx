"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import { Archive, FileSpreadsheet, FileText, LayoutGrid, Pencil, Plus, Printer, Rows3, ShieldCheck, Trash2, Network, UserPlus, Users, X, BriefcaseBusiness } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { buildPdf } from "@/lib/pdf-table";
import {
  StaffCard,
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffMiniBtn,
  StaffPanel,
  StaffRail,
  StaffSearch,
  StaffSplitBar,
  staffStyles,
} from "@/components/staff-console-ui";

type Department = {
  id: number;
  name: string;
  code: string;
  campus: string;
  head: string;
  description: string;
  status: string;
  staffCount: number;
  createdAt: string;
};

type DepartmentDraft = {
  id: number | null;
  name: string;
  code: string;
  campus: string;
  head: string;
  description: string;
  status: string;
};

type CampusResponse = { campuses: string[] };

/** Staff option shown in the assign dropdown (from GET /api/staff). */
type StaffOption = {
  id: number;
  employeeId: string;
  firstName: string;
  lastName: string;
  departmentId: number;
  departmentName: string;
  designation: string;
  campus: string;
  status: string;
};

const PAGE_SIZES = [10, 25, 50, 100];
const STATUSES = ["Active", "Archived"];

const emptyDraft: DepartmentDraft = { id: null, name: "", code: "", campus: "Main Campus", head: "", description: "", status: "Active" };

/** Wraps fetch so every caller surfaces the server's error message. */
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}

function expectDepartments(data: unknown): Department[] {
  if (!Array.isArray(data)) throw new Error("Departments API returned an invalid response.");
  return data as Department[];
}

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Escapes quotes so a name containing a comma can't break the CSV columns. */
const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

export default function DepartmentsView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"list" | "add">("list");
  const [rows, setRows] = useState<Department[]>([]);
  const [campuses, setCampuses] = useState<string[]>(["Main Campus"]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [campusFilter, setCampusFilter] = useState("All");
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);
  const [sortKey, setSortKey] = useState<keyof Department>("id");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [sortAsc, setSortAsc] = useState(true);

  // Form state. `draft.id` null means "creating a new department".
  const [draft, setDraft] = useState<DepartmentDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  // Assign-staff modal: opens over the row's UserPlus button, lists every
  // staff member in a dropdown, and moves the picked member into the
  // department with a single PATCH.
  const [assignDept, setAssignDept] = useState<Department | null>(null);
  const [staffOptions, setStaffOptions] = useState<StaffOption[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [assignPick, setAssignPick] = useState("");
  const [assignSearch, setAssignSearch] = useState("");
  const [assignSaving, setAssignSaving] = useState(false);

  const notify = useCallback((text: string, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [data, campusData] = await Promise.all([api("/api/departments"), api("/api/campuses")]);
      setRows(expectDepartments(data));
      const configured = (campusData as CampusResponse).campuses;
      if (Array.isArray(configured) && configured.length) setCampuses(configured);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Departments could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([api("/api/departments"), api("/api/campuses")])
      .then(([data, campusData]) => {
        if (!active) return;
        setRows(expectDepartments(data));
        const configured = (campusData as CampusResponse).campuses;
        if (Array.isArray(configured) && configured.length) setCampuses(configured);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Departments could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== "All" && row.status !== statusFilter) return false;
      if (campusFilter !== "All" && row.campus !== campusFilter) return false;
      return !term || `${row.id} ${row.name} ${row.code} ${row.campus} ${row.head}`.toLowerCase().includes(term);
    });
  }, [rows, search, statusFilter, campusFilter]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      const result = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return sortAsc ? result : -result;
    });
    return list;
  }, [filtered, sortKey, sortAsc]);

  /** Head-count per campus, used by the campus spread bar. */
  const campusSpread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = row.campus || "No campus";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [rows]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const pageNo = Math.min(currentPage, totalPages);
  const pageRows = sorted.slice((pageNo - 1) * pageSize, pageNo * pageSize);

  const sortBy = (key: keyof Department) => {
    if (sortKey === key) setSortAsc(!sortAsc);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const update = (key: keyof DepartmentDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  const openCreate = () => {
    setDraft(emptyDraft);
    setFormError("");
    setTab("add");
  };

  const openEdit = (row: Department) => {
    setDraft({ id: row.id, name: row.name, code: row.code, campus: row.campus, head: row.head, description: row.description, status: row.status });
    setFormError("");
    setTab("add");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!draft.name.trim()) {
      setFormError("Department name is required.");
      return;
    }
    if (!draft.code.trim()) {
      setFormError("Department code is required.");
      return;
    }
    if (!draft.campus.trim()) {
      setFormError("Campus scope is required.");
      return;
    }
    setSaving(true);
    try {
      if (draft.id !== null) {
        await api("/api/departments", { method: "PUT", body: JSON.stringify(draft) });
        notify("Department updated.");
      } else {
        await api("/api/departments", { method: "POST", body: JSON.stringify(draft) });
        notify("Department created.");
      }
      setDraft(emptyDraft);
      setTab("list");
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Department could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row: Department) => {
    if (row.staffCount) {
      notify("Linked staff must be reassigned, or archive this department instead.", "error");
      return;
    }
    if (!window.confirm(`Delete department "${row.name}"? This cannot be undone.`)) return;
    try {
      await api(`/api/departments?id=${row.id}`, { method: "DELETE" });
      notify("Department deleted.");
      load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Department could not be deleted.", "error");
    }
  };

  const archive = async (row: Department) => {
    try {
      await api("/api/departments", { method: "PUT", body: JSON.stringify({ ...row, status: "Archived" }) });
      notify(`${row.name} archived. Linked staff records were preserved.`);
      load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Department could not be archived.", "error");
    }
  };

  /** Opens the assign dropdown; the staff list loads once and is reused. */
  const openAssign = async (row: Department) => {
    setAssignDept(row);
    setAssignPick("");
    setAssignSearch("");
    if (staffOptions.length) return;
    setStaffLoading(true);
    try {
      const data = (await api("/api/staff")) as StaffOption[];
      setStaffOptions(Array.isArray(data) ? data : []);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Staff list could not be loaded.", "error");
    } finally {
      setStaffLoading(false);
    }
  };

  const closeAssign = () => {
    setAssignDept(null);
    setAssignPick("");
    setAssignSearch("");
  };

  /** Moves the selected staff member into the department (PATCH /api/staff). */
  const assignStaff = async () => {
    if (!assignDept || !assignPick) return;
    const picked = staffOptions.find((option) => option.id === Number(assignPick));
    if (!picked) return;
    if (picked.departmentId === assignDept.id) {
      notify(`${picked.firstName} is already in ${assignDept.name}.`, "error");
      return;
    }
    setAssignSaving(true);
    try {
      await api("/api/staff", { method: "PATCH", body: JSON.stringify({ id: picked.id, departmentId: assignDept.id }) });
      notify(`${picked.firstName} ${picked.lastName || ""} assigned to ${assignDept.name}.`);
      setStaffOptions((current) => current.map((option) => (option.id === picked.id ? { ...option, departmentId: assignDept.id, departmentName: assignDept.name } : option)));
      setAssignPick("");
      load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The staff member could not be assigned.", "error");
    } finally {
      setAssignSaving(false);
    }
  };

  const exportHeader = ["Dept ID", "Name", "Code", "Campus", "Head", "Staff Count", "Status", "Description"];
  const exportRows = sorted.map((row) => [row.id, row.name, row.code, row.campus, row.head, row.staffCount, row.status, row.description]);

  const exportCsv = () => {
    const lines = [exportHeader.join(","), ...exportRows.map((row) => row.map(csvCell).join(","))];
    downloadFile("departments.csv", "text/csv", lines.join("\n"));
  };

  const exportExcel = () => {
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1"><thead><tr>${exportHeader
      .map((cell) => `<th>${cell}</th>`)
      .join("")}</tr></thead><tbody>${exportRows
      .map((row) => `<tr>${row.map((cell) => `<td>${String(cell ?? "")}</td>`).join("")}</tr>`)
      .join("")}</tbody></table></body></html>`;
    downloadFile("departments.xls", "application/vnd.ms-excel", html);
  };

  const exportPdf = () => {
    const pdf = buildPdf({
      title: "Departments",
      subtitle: `Exported from EduFusion Suite - ${exportRows.length} record(s)`,
      columns: exportHeader,
      rows: exportRows,
    });
    downloadFile("departments.pdf", "application/pdf", pdf);
  };

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={staffStyles.btn} disabled={loading || !sorted.length} onClick={exportCsv} type="button">
            <FileSpreadsheet size={15} />Export CSV
          </button>
          <button className={staffStyles.heroLink} onClick={openCreate} type="button">
            <Plus size={15} />Add Department
          </button>
        </>}
        art={<>
          <div className={staffStyles.artSheet}><Network size={30} strokeWidth={1.5} /><span /><span /><span /></div>
          <div className={staffStyles.artBadge}><Network size={24} strokeWidth={1.8} /></div>
          <i className={staffStyles.artDot} />
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel icon={<Network size={18} />} tag="Code unique per campus" title="Define first, assign second">
        A department needs a name, a unique code and its campus scope. Staff are assigned afterwards from Staff
        Management, so a department is never created twice for the same campus.
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: page.metrics[0]?.label ?? "Departments", value: rows.length, icon: <Network size={19} /> },
        { label: page.metrics[1]?.label ?? "Active", value: rows.filter((row) => row.status === "Active").length, icon: <ShieldCheck size={19} /> },
        { label: page.metrics[2]?.label ?? "Staff assigned", value: rows.reduce((sum, row) => sum + row.staffCount, 0), icon: <Users size={19} /> },
        { label: page.metrics[3]?.label ?? "Campuses", value: new Set(rows.map((row) => row.campus)).size, icon: <BriefcaseBusiness size={19} /> },
      ]} />

      <StaffRail
        active={tab === "add" ? 1 : 0}
        onSelect={(index) => { if (index === 0) setTab("list"); }}
        steps={["Department list", "Add / edit department", "Assign staff"]}
      />

      {tab === "add" ? (
        <StaffPanel
          step="02"
          subtitle="Define the department first, then assign staff from Staff Management."
          title={draft.id !== null ? `Edit Department - ${draft.name}` : "Add A Department"}
        >
        <form onSubmit={submit}>
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
            <button className="btn secondary" onClick={() => { setDraft(emptyDraft); setTab("list"); }} type="button">
              <X size={15} />Cancel
            </button>
          </div>
          <div className="department-flow" aria-label="Department setup workflow">
            <div><span>1</span><strong>Department details</strong><small>Name, unique code and campus scope</small></div>
            <div><span>2</span><strong>Save department</strong><small>Duplicate codes are blocked per campus</small></div>
            <div><span>3</span><strong>Assign staff</strong><small>Use Staff Management after saving</small></div>
          </div>
          {formError ? <div className="form-message error">{formError}</div> : null}
          {draft.id !== null && rows.find((row) => row.id === draft.id)?.staffCount ? <div className="department-linked-note"><Network size={18} /><div><strong>{rows.find((row) => row.id === draft.id)?.staffCount} staff member(s) linked</strong><span>Archive this department or reassign its staff before deletion.</span></div></div> : null}
          <div className="records-filter-grid">
            <label><span>Department Name<b>*</b></span><input onChange={(event) => update("name", event.target.value)} placeholder="e.g. Mathematics" value={draft.name} /></label>
            <label><span>Code<b>*</b></span><input maxLength={30} onChange={(event) => update("code", event.target.value.toUpperCase().replace(/\s+/g, "-"))} placeholder="e.g. MATH" value={draft.code} /><small className="field-help">Unique within the selected campus.</small></label>
            <label><span>Campus Scope<b>*</b></span><select onChange={(event) => update("campus", event.target.value)} value={draft.campus}><option value="">Select campus...</option>{campuses.map((campus) => <option key={campus} value={campus}>{campus}</option>)}</select></label>
            <label><span>Department Head</span><input onChange={(event) => update("head", event.target.value)} placeholder="e.g. Sneha Iyer" value={draft.head} /></label>
            <label><span>Status</span><select onChange={(event) => update("status", event.target.value)} value={draft.status}>{STATUSES.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label className="wide-field"><span>Description</span><textarea maxLength={255} onChange={(event) => update("description", event.target.value)} placeholder="Purpose, responsibilities or notes" value={draft.description} /></label>
          </div>
          <div className="student-form-actions split">
            {draft.id !== null ? <Link className="btn secondary" href={`/hr?departmentId=${draft.id}`}><UserPlus size={14} />Assign / Reassign Staff</Link> : <span />}
            <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : draft.id !== null ? "Update Department" : "Create Department"}</button>
          </div>
        </form>
        </StaffPanel>
      ) : (
        <StaffPanel
          controls={<>
            <StaffSearch
              label="Search departments"
              onChange={(value) => { setSearch(value); setCurrentPage(1); }}
              placeholder="Name, code or head..."
              value={search}
            />
            <select aria-label="Filter by status" className="records-filter" onChange={(event) => { setStatusFilter(event.target.value); setCurrentPage(1); }} value={statusFilter}><option value="All">All Statuses</option>{STATUSES.map((value) => <option key={value}>{value}</option>)}</select>
            <select aria-label="Filter by campus" className="records-filter" onChange={(event) => { setCampusFilter(event.target.value); setCurrentPage(1); }} value={campusFilter}><option value="All">All Campuses</option>{campuses.map((campus) => <option key={campus}>{campus}</option>)}</select>
            <StaffMiniBtn on={view === "cards" || undefined} onClick={() => setView("cards")}><LayoutGrid size={13} />Cards</StaffMiniBtn>
            <StaffMiniBtn on={view === "table" || undefined} onClick={() => setView("table")}><Rows3 size={13} />Table</StaffMiniBtn>
          </>}
          step="01"
          subtitle={loading ? "Loading departments..." : sorted.length ? `Showing ${(pageNo - 1) * pageSize + 1} to ${Math.min(pageNo * pageSize, sorted.length)} of ${sorted.length} departments` : "No departments yet."}
          title="Department list"
        >
          <div className="print-hide" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <label className="records-page-size">
              <select onChange={(event) => { setPageSize(Number(event.target.value)); setCurrentPage(1); }} value={pageSize}>
                {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
              <span>entries per page</span>
            </label>
            <div className="records-export-actions">
              <button className="btn export" disabled={loading || !sorted.length} onClick={exportExcel} type="button"><FileSpreadsheet size={14} />Excel</button>
              <button className="btn export csv" disabled={loading || !sorted.length} onClick={exportCsv} type="button"><FileText size={14} />CSV</button>
              <button className="btn export pdf" disabled={loading || !sorted.length} onClick={exportPdf} type="button"><FileText size={14} />PDF</button>
              <button className="btn export print" disabled={loading || !sorted.length} onClick={() => window.print()} type="button"><Printer size={14} />Print</button>
              <StaffMiniBtn onClick={openCreate}><Plus size={13} />Add Department</StaffMiniBtn>
            </div>
          </div>
          {sorted.length ? (
            <div style={{ marginBottom: 14 }}>
              <StaffSplitBar label="Head-count per campus" rows={campusSpread} />
            </div>
          ) : null}
          {view === "cards" ? (
            <div className={staffStyles.cardGrid}>
              {loading ? (
                <p className={staffStyles.empty}>Loading departments...</p>
              ) : pageRows.length ? pageRows.map((row) => (
                <StaffCard
                  code={row.code}
                  footer={<>
                    <button className="btn secondary" onClick={() => openEdit(row)} type="button"><Pencil size={13} />Edit</button>
                    <Link className="btn secondary" href={`/hr?departmentId=${row.id}`}><UserPlus size={13} />Staff</Link>
                  </>}
                  key={row.id}
                  name={row.name}
                  role={<>{row.head ? `Head: ${row.head}` : "No department head"} · {row.campus}</>}
                  status={row.status}
                  statusTone={row.status === "Active" ? "green" : "slate"}
                >
                  <p className={staffStyles.staffRole}>{row.staffCount} staff member{row.staffCount === 1 ? "" : "s"} assigned</p>
                </StaffCard>
              )) : (
                <p className={staffStyles.empty}>
                  <strong>No departments found</strong>
                  {search || statusFilter !== "All" || campusFilter !== "All" ? "Try clearing a filter." : "Create your first department."}
                </p>
              )}
            </div>
          ) : (
          <>
          <div className="records-table">
            <div className="records-row promotion-row fee-head">
              <span onClick={() => sortBy("code")} className="subject-sort">Code{sortKey === "code" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span onClick={() => sortBy("name")} className="subject-sort">Name{sortKey === "name" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span onClick={() => sortBy("campus")} className="subject-sort">Campus{sortKey === "campus" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span>Head</span>
              <span onClick={() => sortBy("staffCount")} className="subject-sort">Staff{sortKey === "staffCount" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span>Options</span>
            </div>
            {loading ? (
              <div className="records-row promotion-row fee-row"><span>—</span><span>Loading departments...</span><span /><span /><span /><span /></div>
            ) : pageRows.length ? (
              pageRows.map((row) => (
                <div className="records-row promotion-row fee-row" key={row.id}>
                  <span>{row.code}</span>
                  <span><strong>{row.name}</strong> <b className={`status ${row.status === "Active" ? "present" : "absent"}`}>{row.status}</b></span>
                  <span>{row.campus}</span>
                  <span>{row.head || "—"}</span>
                  <span>{row.staffCount}</span>
                  <span className="record-actions">
                    <button className="btn secondary" onClick={() => openEdit(row)} type="button"><Pencil size={13} />Edit</button>
                    <button className="btn secondary" onClick={() => { void openAssign(row); }} title={`Assign staff to ${row.name}`} type="button"><UserPlus size={13} /></button>
                    {row.staffCount ? <button className="btn secondary" disabled={row.status === "Archived"} onClick={() => archive(row)} title="Archive department" type="button"><Archive size={13} /></button> : <button className="btn secondary" onClick={() => remove(row)} title="Delete department" type="button"><Trash2 size={13} /></button>}
                  </span>
                </div>
              ))
            ) : (
              <div className="records-row promotion-row fee-row">
                <span>—</span>
                <span>{search ? "No records found." : "No records available."}</span>
                <span /><span /><span /><span />
              </div>
            )}
          </div>
          <div className="promotion-table-head print-hide">
            <span className="records-total">
              {loading ? "" : sorted.length ? `Showing ${(pageNo - 1) * pageSize + 1} to ${Math.min(pageNo * pageSize, sorted.length)} of ${sorted.length} entries` : "No records available."}
            </span>
            <span className="student-form-actions">
              <button className="btn secondary" disabled={pageNo <= 1} onClick={() => setCurrentPage(pageNo - 1)} type="button">Previous</button>
              <button className="btn secondary" disabled={pageNo >= totalPages} onClick={() => setCurrentPage(pageNo + 1)} type="button">Next</button>
            </span>
          </div>
          </>
          )}
        </StaffPanel>
      )}

      {assignDept ? (() => {
        const term = assignSearch.trim().toLowerCase();
        const options = staffOptions.filter((option) =>
          option.campus === assignDept.campus &&
          option.departmentId !== assignDept.id &&
          (!term || `${option.employeeId} ${option.firstName} ${option.lastName} ${option.designation}`.toLowerCase().includes(term)));
        const members = staffOptions.filter((option) => option.departmentId === assignDept.id);
        return (
          <div className="xml-modal-backdrop" onClick={closeAssign}>
            <div className="xml-modal form-modal assign-staff-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Assign staff to ${assignDept.name}`}>
              <div className="xml-modal-head">
                <div>
                  <h2><UserPlus size={18} />Assign Staff — {assignDept.name}</h2>
                  <p>{assignDept.campus} · currently {members.length} staff member(s) linked</p>
                </div>
                <button aria-label="Close assign staff" className="icon-btn" onClick={closeAssign} type="button"><X size={18} /></button>
              </div>
              <div className="student-form form-modal-body">
                <div className="student-field-grid">
                  <label>
                    <span>Search staff</span>
                    <input onChange={(event) => setAssignSearch(event.target.value)} placeholder="Name, employee id or designation..." value={assignSearch} />
                  </label>
                  <label>
                    <span>Select Staff<b>*</b></span>
                    <select onChange={(event) => setAssignPick(event.target.value)} value={assignPick}>
                      <option value="">{staffLoading ? "Loading staff..." : "Select staff..."}</option>
                      {options.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.employeeId} — {option.firstName} {option.lastName || ""} ({option.designation} · {option.departmentName})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {!staffLoading && !options.length ? (
                  <p className="issued-note">
                    {term
                      ? "No staff match this search."
                      : staffOptions.some((option) => option.departmentId === assignDept.id)
                        ? "All staff on this campus are already in this department."
                        : "No staff on this campus yet — add staff from Staff Management first."}
                  </p>
                ) : null}
                {members.length ? (
                  <div className="assign-members">
                    <span>Already in this department:</span>
                    <em>{members.map((member) => `${member.firstName} ${member.lastName || ""}`.trim()).join(", ")}</em>
                  </div>
                ) : null}
              </div>
              <div className="student-form-actions form-modal-foot">
                <button className="btn secondary" onClick={closeAssign} type="button">Cancel</button>
                <button className="btn primary" disabled={assignSaving || !assignPick} onClick={assignStaff} type="button">{assignSaving ? "Assigning..." : "Assign to Department"}</button>
              </div>
            </div>
          </div>
        );
      })() : null}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}
      {error && !loading ? <div className="form-message error">{error}</div> : null}
    </section>
  );
}
