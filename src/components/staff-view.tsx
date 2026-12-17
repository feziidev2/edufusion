"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Image from "next/image";
import { ArrowLeft, ArrowRight, BriefcaseBusiness, FileSpreadsheet, FileText, GraduationCap, LayoutGrid, Pencil, Plus, Printer, Rows3, ShieldCheck, Trash2, UserRound, Users, X } from "lucide-react";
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

type StaffMember = {
  id: number;
  employeeId: string;
  firstName: string;
  lastName: string;
  dob: string;
  gender: string;
  cnic: string;
  mobile: string;
  email: string;
  address: string;
  emergencyContact: string;
  joiningDate: string;
  departmentId: number;
  departmentName: string;
  designation: string;
  campus: string;
  employmentType: string;
  shift: string;
  qualification: string;
  experience: string;
  reportingManager: string;
  status: string;
  createdAt: string;
  canDelete?: boolean;
};

type Department = { id: number; name: string; status: string };

type StaffDraft = {
  id: number | null;
  sourceCandidateId: number | null;
  firstName: string;
  lastName: string;
  dob: string;
  gender: string;
  cnic: string;
  mobile: string;
  email: string;
  address: string;
  emergencyContact: string;
  joiningDate: string;
  departmentId: string;
  designation: string;
  campus: string;
  employmentType: string;
  shift: string;
  qualification: string;
  experience: string;
  reportingManager: string;
  status: string;
  photoDataUrl: string;
  statusEffectiveDate: string;
  exitDate: string;
  exitReason: string;
  verificationStatus: string;
  accountStatus: string;
  roleName: string;
  salaryStructure: string;
  basicSalary: string;
  leavePolicy: string;
  bankName: string;
  accountTitle: string;
  iban: string;
  finalSettlementStatus: string;
  documents: StaffDocumentDraft[];
  assignments: TeachingAssignmentDraft[];
};

type StaffDocumentDraft = { name: string; type: string; reference: string; status: string; file?: File };
type TeachingAssignmentDraft = { className: string; sectionName: string; subjectName: string };
type ClassOption = { id: number; name: string; status?: string };
type SectionOption = { id: number; classId: number; className?: string; name: string; code?: string };
type SubjectOption = { id: number; name: string; classId: number | null; className?: string | null; status?: string };
type FormStep = "personal" | "employment" | "documents" | "payroll" | "access";

const PAGE_SIZES = [10, 25, 50, 100];
const GENDERS = ["Male", "Female", "Other"];
const EMPLOYMENT_TYPES = ["Full-Time", "Part-Time", "Contract", "Visiting"];
const SHIFTS = ["Morning", "Evening", "Night"];
const STATUSES = ["Probation", "Active", "On Leave", "Resigned", "Terminated"];
const VERIFICATION_STATUSES = ["Draft", "HR Verified", "Admin Approved"];
const ACCOUNT_STATUSES = ["Not Invited", "Invite Pending", "Active", "Revoked"];
const DOCUMENT_STATUSES = ["Pending", "Verified", "Rejected"];
const FORM_STEPS: { id: FormStep; label: string; hint: string; icon: typeof UserRound }[] = [
  { id: "personal", label: "Personal", hint: "Identity & contact", icon: UserRound },
  { id: "employment", label: "Employment", hint: "Job & status", icon: BriefcaseBusiness },
  { id: "documents", label: "Documents", hint: "HR verification", icon: FileText },
  { id: "payroll", label: "Salary & Leave", hint: "Restricted", icon: ShieldCheck },
  { id: "access", label: "Role & Teaching", hint: "Access & classes", icon: GraduationCap },
];
const STATUS_TONE: Record<string, string> = {
  Probation: "late",
  Active: "present",
  "On Leave": "late",
  Resigned: "absent",
  Terminated: "absent",
};

const emptyDraft: StaffDraft = {
  id: null,
  sourceCandidateId: null,
  firstName: "",
  lastName: "",
  dob: "",
  gender: "",
  cnic: "",
  mobile: "",
  email: "",
  address: "",
  emergencyContact: "",
  joiningDate: "",
  departmentId: "",
  designation: "",
  campus: "Main Campus",
  employmentType: "Full-Time",
  shift: "Morning",
  qualification: "",
  experience: "",
  reportingManager: "",
  status: "Probation",
  photoDataUrl: "",
  statusEffectiveDate: "",
  exitDate: "",
  exitReason: "",
  verificationStatus: "Draft",
  accountStatus: "Not Invited",
  roleName: "Staff",
  salaryStructure: "",
  basicSalary: "",
  leavePolicy: "",
  bankName: "",
  accountTitle: "",
  iban: "",
  finalSettlementStatus: "Not Required",
  documents: [],
  assignments: [],
};

const fullName = (row: StaffMember) => [row.firstName, row.lastName].filter(Boolean).join(" ");

/** Wraps fetch so every caller surfaces the server's error message. */
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { ...options, headers: options.body instanceof FormData ? undefined : { "Content-Type": "application/json" } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}

function expectArray<T>(data: unknown, label: string): T[] {
  if (!Array.isArray(data)) throw new Error(`${label} returned an invalid response.`);
  return data as T[];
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

export default function StaffView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"list" | "add">("list");
  const [rows, setRows] = useState<StaffMember[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [departmentFilter, setDepartmentFilter] = useState("All");
  const [pageSize, setPageSize] = useState(25);
  const [currentPage, setCurrentPage] = useState(1);
  const [sortKey, setSortKey] = useState<keyof StaffMember>("id");
  const [sortAsc, setSortAsc] = useState(true);
  const [view, setView] = useState<"cards" | "table">("cards");

  // Form state. `draft.id` null means "creating a new staff member".
  const [draft, setDraft] = useState<StaffDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [formStep, setFormStep] = useState<FormStep>("personal");
  const [loadingDetail, setLoadingDetail] = useState(false);
  // Picker lists for teaching assignments — sourced from Classes, Sections
  // and the Subject Catalog so assignments are picked, never free-typed.
  const [assignmentOptions, setAssignmentOptions] = useState<{ classes: ClassOption[]; sections: SectionOption[]; subjects: SubjectOption[] }>({ classes: [], sections: [], subjects: [] });
  const [canEditSensitive, setCanEditSensitive] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<StaffMember | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  const notify = useCallback((text: string, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [staffData, departmentData] = await Promise.all([api("/api/staff"), api("/api/departments")]);
      setRows(expectArray<StaffMember>(staffData, "Staff API"));
      setDepartments(expectArray<Department>(departmentData, "Departments API").filter((dept) => dept.status === "Active"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Staff could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const candidateId = params.get("candidateId");
    const candidateRequest = candidateId && /^\d+$/.test(candidateId) ? api(`/api/job-inquiries?id=${candidateId}`) : Promise.resolve(null);
    Promise.all([api("/api/staff"), api("/api/departments"), candidateRequest])
      .then(([staffData, departmentData, candidateData]) => {
        if (!active) return;
        setRows(expectArray<StaffMember>(staffData, "Staff API"));
        setDepartments(expectArray<Department>(departmentData, "Departments API").filter((dept) => dept.status === "Active"));
        const departmentId = params.get("departmentId");
        if (departmentId && /^\d+$/.test(departmentId)) {
          setDraft({ ...emptyDraft, departmentId });
          setFormStep("employment");
          setTab("add");
        } else if (candidateData && candidateId) {
          const candidate = (candidateData as { applications?: { applicantName: string; phone: string; email: string; position: string; campus: string; qualification: string; experience: string; expectedSalary: string; cvFilename: string; status: string }[] }).applications?.[0];
          if (candidate?.status === "Selected") {
            const nameParts = candidate.applicantName.trim().split(/\s+/);
            setDraft({ ...emptyDraft, sourceCandidateId: Number(candidateId), firstName: nameParts.shift() ?? "", lastName: nameParts.join(" "), mobile: candidate.phone, email: candidate.email, designation: candidate.position, campus: candidate.campus, qualification: candidate.qualification, experience: candidate.experience, basicSalary: candidate.expectedSalary, joiningDate: new Date().toISOString().slice(0, 10), documents: [{ name: candidate.cvFilename, type: "CV", reference: `/api/job-inquiries/${candidateId}/cv`, status: "Verified" }] });
            setFormStep("personal"); setTab("add");
          }
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Staff could not be loaded.");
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
      if (departmentFilter !== "All" && row.departmentName !== departmentFilter) return false;
      if (!term) return true;
      return `${row.employeeId} ${fullName(row)} ${row.departmentName} ${row.designation} ${row.campus} ${row.mobile}`.toLowerCase().includes(term);
    });
  }, [rows, search, statusFilter, departmentFilter]);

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

  /** Head-count per department, used by the team-spread bar. */
  const departmentSpread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = row.departmentName || "No department";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [rows]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const pageNo = Math.min(currentPage, totalPages);
  const pageRows = sorted.slice((pageNo - 1) * pageSize, pageNo * pageSize);
  const formStepIndex = FORM_STEPS.findIndex((item) => item.id === formStep);

  const sortBy = (key: keyof StaffMember) => {
    if (sortKey === key) setSortAsc(!sortAsc);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const update = (key: keyof StaffDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  const updateDocument = (index: number, key: keyof StaffDocumentDraft, value: string | File) => {
    setDraft((current) => ({ ...current, documents: current.documents.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item) }));
  };

  const updateAssignment = (index: number, key: keyof TeachingAssignmentDraft, value: string) => {
    setDraft((current) => ({ ...current, assignments: current.assignments.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item) }));
  };

  const updateAssignmentRow = (index: number, patch: Partial<TeachingAssignmentDraft>) => {
    setDraft((current) => ({ ...current, assignments: current.assignments.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) }));
  };

  // Load picker options once; failures just leave the lists empty (existing
  // saved values are still shown) rather than blocking the staff form.
  useEffect(() => {
    let active = true;
    Promise.allSettled([api("/api/classes"), api("/api/sections"), api("/api/subjects-catalog")]).then(([classResult, sectionResult, subjectResult]) => {
      if (!active) return;
      const classes = classResult.status === "fulfilled" ? ((classResult.value as { classes?: ClassOption[] }).classes ?? []) : [];
      // /api/sections returns only the section code (e.g. "G09-A"), while the
      // subject catalog carries the section name ("A") that assignments store.
      const catalogSections = subjectResult.status === "fulfilled" ? ((subjectResult.value as { sections?: SectionOption[] }).sections ?? []) : [];
      const apiSections = sectionResult.status === "fulfilled" ? ((sectionResult.value as { sections?: (SectionOption & { code?: string })[] }).sections ?? []) : [];
      const sections = catalogSections.length ? catalogSections : apiSections.map((item) => ({ ...item, name: item.name || item.code?.split("-").at(-1) || "" }));
      const subjects = subjectResult.status === "fulfilled" ? ((subjectResult.value as { subjects?: SubjectOption[] }).subjects ?? []) : [];
      setAssignmentOptions({
        classes: classes.filter((item) => !item.status || item.status === "Active"),
        sections,
        subjects: subjects.filter((item) => !item.status || item.status === "Active"),
      });
    });
    return () => { active = false; };
  }, []);

  /** Class → its sections; subjects mapped to that class (plus general ones). */
  const assignmentChoices = (assignment: TeachingAssignmentDraft) => {
    const dedupe = (names: string[]) => [...new Map(names.map((name) => [name.toLowerCase(), name])).values()];
    const classNames = dedupe(assignmentOptions.classes.map((item) => item.name));
    // Resolve the stored class to a real class even for legacy free-typed
    // values: "8", "grade8" and "Grade 8" all mean Grade 8, so its sections
    // and subjects still appear instead of an empty picker.
    const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
    const digitsOf = (value: string) => value.match(/\d+/)?.[0] ?? "";
    const selectedClass = assignmentOptions.classes.find((item) => item.name === assignment.className)
      ?? assignmentOptions.classes.find((item) => squash(item.name) === squash(assignment.className))
      ?? (digitsOf(assignment.className) ? assignmentOptions.classes.find((item) => /grade/i.test(item.name) && digitsOf(item.name) === digitsOf(assignment.className)) : undefined);
    const sectionsForClass = dedupe(assignmentOptions.sections
      .filter((item) => selectedClass ? Number(item.classId) === Number(selectedClass.id) : item.className === assignment.className)
      .map((item) => item.name)
      .filter(Boolean));
    // Unrecognized class, or a class with no sections yet: fall back to every
    // section name in the school (assignments store the name only, e.g. "A"),
    // so the picker is never empty while sections exist.
    const sectionNames = sectionsForClass.length ? sectionsForClass : dedupe(assignmentOptions.sections.map((item) => item.name).filter(Boolean));
    const forClass = assignmentOptions.subjects.filter((item) => item.classId == null || (selectedClass ? Number(item.classId) === Number(selectedClass.id) : item.className === assignment.className));
    // If nothing is mapped to the chosen class yet, fall back to the full
    // active catalog so the picker is never a dead end.
    const subjectNames = dedupe((assignment.className && forClass.length ? forClass : assignmentOptions.subjects).map((item) => item.name));
    return { classNames, sectionNames, subjectNames };
  };

  const validateStep = (step: FormStep) => {
    if (step === "personal" && !draft.firstName.trim()) return "First name is required.";
    if (step === "personal" && !draft.mobile.trim()) return "Mobile number is required.";
    if (step === "employment" && !draft.joiningDate) return "Joining date is required.";
    if (step === "employment" && !draft.departmentId) return "Department is required.";
    if (step === "employment" && !draft.designation.trim()) return "Designation is required.";
    if (step === "employment" && !draft.campus.trim()) return "Campus is required.";
    return "";
  };

  const goToStep = (next: FormStep) => {
    const currentIndex = FORM_STEPS.findIndex((item) => item.id === formStep);
    const nextIndex = FORM_STEPS.findIndex((item) => item.id === next);
    if (nextIndex > currentIndex) {
      const invalid = validateStep(formStep);
      if (invalid) { setFormError(invalid); return; }
    }
    setFormError("");
    setFormStep(next);
  };

  const openCreate = () => {
    setDraft(emptyDraft);
    setFormError("");
    setFormStep("personal");
    setCanEditSensitive(true);
    setTab("add");
  };

  const openEdit = async (row: StaffMember) => {
    setLoadingDetail(true);
    setFormError("");
    setFormStep("personal");
    setTab("add");
    try {
      const detail = await api(`/api/staff?id=${row.id}`) as Partial<StaffDraft> & { canEditSensitive?: boolean };
      setDraft({ ...emptyDraft, ...detail, id: row.id, departmentId: detail.departmentId ? String(detail.departmentId) : "" });
      setCanEditSensitive(detail.canEditSensitive !== false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Staff details could not be loaded.");
    } finally {
      setLoadingDetail(false);
    }
  };

  const deleteStaff = async () => {
    if (!deleteTarget) return;
    if (!deleteReason.trim()) { setDeleteError("A reason is required."); return; }
    setDeleting(true);
    setDeleteError("");
    try {
      await api("/api/staff", { method: "DELETE", body: JSON.stringify({ id: deleteTarget.id, reason: deleteReason.trim() }) });
      setDeleteTarget(null);
      setDeleteReason("");
      notify(`${fullName(deleteTarget)} moved to the Recycle Bin.`);
      await load();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Staff member could not be deleted.");
    } finally {
      setDeleting(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    for (const step of FORM_STEPS) {
      const invalid = validateStep(step.id);
      if (invalid) { setFormStep(step.id); setFormError(invalid); return; }
    }
    setSaving(true);
    try {
      const payload = { ...draft, departmentId: draft.departmentId ? Number(draft.departmentId) : null,
        documents: draft.documents.map((document) => ({ name: document.name, type: document.type, reference: document.reference, status: document.status })) };
      const form = new FormData();
      form.append("payload", JSON.stringify(payload));
      draft.documents.forEach((document, index) => {
        if (document.file) form.append(`documentFile${index}`, document.file);
      });
      if (draft.id !== null) {
        await api("/api/staff", { method: "PUT", body: form });
        notify("Staff member updated.");
      } else {
        await api("/api/staff", { method: "POST", body: form });
        notify("Staff member created.");
      }
      setDraft(emptyDraft);
      setTab("list");
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Staff member could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const exportHeader = ["Employee ID", "Name", "Department", "Designation", "Campus", "Employment Type", "Shift", "Mobile", "Joining Date", "Status"];
  const exportRows = sorted.map((row) => [
    row.employeeId,
    fullName(row),
    row.departmentName,
    row.designation,
    row.campus,
    row.employmentType,
    row.shift,
    row.mobile,
    row.joiningDate,
    row.status,
  ]);

  const exportCsv = () => {
    const lines = [exportHeader.join(","), ...exportRows.map((row) => row.map(csvCell).join(","))];
    downloadFile("staff-directory.csv", "text/csv", lines.join("\n"));
  };

  const exportExcel = () => {
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1"><thead><tr>${exportHeader
      .map((cell) => `<th>${cell}</th>`)
      .join("")}</tr></thead><tbody>${exportRows
      .map((row) => `<tr>${row.map((cell) => `<td>${String(cell ?? "")}</td>`).join("")}</tr>`)
      .join("")}</tbody></table></body></html>`;
    downloadFile("staff-directory.xls", "application/vnd.ms-excel", html);
  };

  const exportPdf = () => {
    const pdf = buildPdf({
      title: "Staff Directory",
      subtitle: `Exported from EduFusion Suite - ${exportRows.length} record(s)`,
      columns: exportHeader,
      rows: exportRows,
    });
    downloadFile("staff-directory.pdf", "application/pdf", pdf);
  };

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={staffStyles.btn} disabled={loading || !sorted.length} onClick={exportCsv} type="button">
            <FileSpreadsheet size={15} />Export CSV
          </button>
          <button className={staffStyles.heroLink} onClick={openCreate} type="button">
            <Plus size={15} />Add Staff
          </button>
        </>}
        art={<>
          <div className={staffStyles.artSheet}><Users size={30} strokeWidth={1.5} /><span /><span /><span /></div>
          <div className={staffStyles.artBadge}><BriefcaseBusiness size={24} strokeWidth={1.8} /></div>
          <i className={staffStyles.artDot} />
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel icon={<ShieldCheck size={18} />} tag="Employee ID auto" title="One staff record, one identity">
        Employee ID is generated automatically after the record is created. Access, payroll and attendance all key off it,
        so a staff member is never duplicated — transfer or amend the existing record instead.
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: page.metrics[0]?.label ?? "Staff", value: rows.length, icon: <Users size={19} /> },
        { label: page.metrics[1]?.label ?? "Active", value: rows.filter((row) => row.status === "Active").length, icon: <ShieldCheck size={19} /> },
        { label: page.metrics[2]?.label ?? "Probation", value: rows.filter((row) => row.status === "Probation").length, icon: <BriefcaseBusiness size={19} /> },
        { label: page.metrics[3]?.label ?? "Off duty", value: rows.filter((row) => row.status === "On Leave" || row.status === "Resigned" || row.status === "Terminated").length, icon: <UserRound size={19} /> },
      ]} />

      <StaffRail
        active={tab === "add" ? 1 : 0}
        onSelect={(index) => { if (index === 0) setTab("list"); }}
        steps={["Staff directory", "Add / edit staff", "Documents & access"]}
      />

      {tab === "add" ? (
        <StaffPanel
          step="02"
          subtitle={draft.id !== null ? `Editing ${fullName(draft as unknown as StaffMember)}` : "Employee ID is generated automatically after the record is created."}
          title={draft.id !== null ? `Edit Staff - ${draft.firstName} ${draft.lastName}` : "Add Staff"}
        >
        <form onSubmit={submit}>
          <div className="staff-form-actions" style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
            <button className="btn secondary" onClick={() => { setDraft(emptyDraft); setTab("list"); }} type="button">
              <X size={15} />Cancel
            </button>
          </div>
          <div className="staff-form-steps" role="tablist" aria-label="Add staff workflow">
            {FORM_STEPS.map((step, index) => {
              const Icon = step.icon;
              return (
                <button className={`${formStep === step.id ? "active" : ""} ${index < formStepIndex ? "complete" : ""}`} key={step.id} onClick={() => goToStep(step.id)} role="tab" type="button">
                  <span className="staff-step-icon"><Icon size={16} /></span>
                  <span><strong>{index + 1}. {step.label}</strong><small>{step.hint}</small></span>
                </button>
              );
            })}
          </div>
          {formError ? <div className="form-message error">{formError}</div> : null}
          {loadingDetail ? <div className="staff-form-loading">Loading staff profile...</div> : (
            <>
              {formStep === "personal" ? (
                <section className="staff-form-section" aria-labelledby="staff-personal-heading">
                  <div className="staff-section-heading"><div><h3 id="staff-personal-heading">Personal details</h3><p>Identity, contact information and staff photo.</p></div></div>
                  <div className="records-filter-grid">
                    <label className="staff-photo-field"><span>Photo</span><div className="staff-photo-control">{draft.photoDataUrl ? <Image alt="Staff preview" height={54} src={draft.photoDataUrl} unoptimized width={54} /> : <UserRound size={28} />}<input accept="image/png,image/jpeg,image/webp" onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 2_000_000) { setFormError("Photo must be smaller than 2 MB."); return; } const reader = new FileReader(); reader.onload = () => update("photoDataUrl", String(reader.result ?? "")); reader.readAsDataURL(file); }} type="file" /></div></label>
                    <label><span>First Name<b>*</b></span><input onChange={(event) => update("firstName", event.target.value)} placeholder="e.g. Ahmed" value={draft.firstName} /></label>
                    <label><span>Last Name</span><input onChange={(event) => update("lastName", event.target.value)} placeholder="e.g. Khan" value={draft.lastName} /></label>
                    <label><span>Date of Birth</span><input onChange={(event) => update("dob", event.target.value)} type="date" value={draft.dob} /></label>
                    <label><span>Gender</span><select onChange={(event) => update("gender", event.target.value)} value={draft.gender}><option value="">Select...</option>{GENDERS.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label><span>CNIC / Identity</span><input onChange={(event) => update("cnic", event.target.value)} placeholder="e.g. 35202-1234567-1" value={draft.cnic} /></label>
                    <label><span>Mobile<b>*</b></span><input onChange={(event) => update("mobile", event.target.value)} placeholder="e.g. 0300-1234567" value={draft.mobile} /></label>
                    <label><span>Email</span><input onChange={(event) => update("email", event.target.value)} placeholder="e.g. ahmed@edufusion.edu" type="email" value={draft.email} /></label>
                    <label><span>Emergency Contact</span><input onChange={(event) => update("emergencyContact", event.target.value)} placeholder="Name and phone" value={draft.emergencyContact} /></label>
                    <label className="wide-field"><span>Address</span><input onChange={(event) => update("address", event.target.value)} placeholder="Residential address" value={draft.address} /></label>
                  </div>
                </section>
              ) : null}

              {formStep === "employment" ? (
                <section className="staff-form-section" aria-labelledby="staff-employment-heading">
                  <div className="staff-section-heading"><div><h3 id="staff-employment-heading">Employment details</h3><p>Department, reporting line and employment lifecycle.</p></div></div>
                  <div className="records-filter-grid">
                    <label><span>Joining Date<b>*</b></span><input onChange={(event) => update("joiningDate", event.target.value)} type="date" value={draft.joiningDate} /></label>
                    <label><span>Department<b>*</b></span><select onChange={(event) => update("departmentId", event.target.value)} value={draft.departmentId}><option value="">Select...</option>{departments.map((dept) => <option key={dept.id} value={dept.id}>{dept.name}</option>)}</select></label>
                    <label><span>Designation<b>*</b></span><input onChange={(event) => update("designation", event.target.value)} placeholder="e.g. Senior Teacher" value={draft.designation} /></label>
                    <label><span>Campus<b>*</b></span><input onChange={(event) => update("campus", event.target.value)} placeholder="e.g. Main Campus" value={draft.campus} /></label>
                    <label><span>Employment Type<b>*</b></span><select onChange={(event) => update("employmentType", event.target.value)} value={draft.employmentType}>{EMPLOYMENT_TYPES.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label><span>Shift<b>*</b></span><select onChange={(event) => update("shift", event.target.value)} value={draft.shift}>{SHIFTS.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label><span>Status</span><select onChange={(event) => update("status", event.target.value)} value={draft.status}>{STATUSES.map((value) => <option key={value}>{value}</option>)}</select></label>
                    <label><span>Status Effective Date</span><input onChange={(event) => update("statusEffectiveDate", event.target.value)} type="date" value={draft.statusEffectiveDate} /></label>
                    <label><span>Qualification</span><input onChange={(event) => update("qualification", event.target.value)} placeholder="e.g. MSc Mathematics" value={draft.qualification} /></label>
                    <label><span>Experience</span><input onChange={(event) => update("experience", event.target.value)} placeholder="e.g. 5 years" value={draft.experience} /></label>
                    <label className="wide-field"><span>Reporting Manager</span><input onChange={(event) => update("reportingManager", event.target.value)} placeholder="e.g. Principal name" value={draft.reportingManager} /></label>
                    {(draft.status === "Resigned" || draft.status === "Terminated") ? <><label><span>Exit Date<b>*</b></span><input onChange={(event) => update("exitDate", event.target.value)} type="date" value={draft.exitDate} /></label><label className="wide-field"><span>Exit Reason</span><input onChange={(event) => update("exitReason", event.target.value)} placeholder="Reason / notes" value={draft.exitReason} /></label><label><span>Final Settlement</span><select onChange={(event) => update("finalSettlementStatus", event.target.value)} value={draft.finalSettlementStatus}><option>Pending</option><option>In Progress</option><option>Settled</option></select></label></> : null}
                  </div>
                </section>
              ) : null}

              {formStep === "documents" ? (
                <section className="staff-form-section" aria-labelledby="staff-documents-heading">
                  <div className="staff-section-heading"><div><h3 id="staff-documents-heading">Documents & verification</h3><p>Upload CV, identity, qualification and employment documents for HR review.</p></div><button className="btn secondary" disabled={draft.documents.length >= 20} onClick={() => setDraft((current) => ({ ...current, documents: [...current.documents, { name: "", type: "Identity", reference: "", status: "Pending" }] }))} type="button"><Plus size={14} />Add Document</button></div>
                  <div className="staff-repeat-list">
                    {draft.documents.length ? draft.documents.map((document, index) => (
                      <div className="staff-repeat-row staff-document-row" key={index}>
                        <label><span>Document Name</span><input onChange={(event) => updateDocument(index, "name", event.target.value)} placeholder="e.g. CNIC Copy" value={document.name} /></label>
                        <label><span>Type</span><select onChange={(event) => updateDocument(index, "type", event.target.value)} value={document.type}><option>Identity</option><option>CV</option><option>Qualification</option><option>Experience</option><option>Contract</option><option>Other</option></select></label>
                        <label><span>File / Reference</span><input onChange={(event) => updateDocument(index, "reference", event.target.value)} placeholder="Existing reference (optional)" value={document.reference} />{document.reference.startsWith("/api/") && !document.file ? <a href={document.reference} rel="noreferrer" target="_blank">Open saved file</a> : null}</label>
                        <label><span>Verification</span><select onChange={(event) => updateDocument(index, "status", event.target.value)} value={document.status}>{DOCUMENT_STATUSES.map((value) => <option key={value}>{value}</option>)}</select></label>
                        <button aria-label="Remove document" className="btn secondary icon-only" onClick={() => setDraft((current) => ({ ...current, documents: current.documents.filter((_, itemIndex) => itemIndex !== index) }))} type="button"><Trash2 size={15} /></button>
                        <label className="staff-document-upload"><span>Upload file (PDF, image or Word · max 5 MB)</span><input accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx" onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 5 * 1024 * 1024) { setFormError("Each document must be 5 MB or smaller."); event.target.value = ""; return; } setDraft((current) => ({ ...current, documents: current.documents.map((item, itemIndex) => itemIndex === index ? { ...item, name: item.name || file.name, status: "Pending", file } : item) })); setFormError(""); }} type="file" />{document.file ? <small>Selected: {document.file.name}</small> : null}</label>
                      </div>
                    )) : <div className="staff-empty-state"><FileText size={24} /><strong>No documents added</strong><span>Click Add Document to upload a file or add a reference.</span></div>}
                  </div>
                </section>
              ) : null}

              {formStep === "payroll" ? (
                <section className="staff-form-section" aria-labelledby="staff-payroll-heading">
                  <div className="staff-section-heading"><div><h3 id="staff-payroll-heading">Salary, leave policy & bank details</h3><p>Restricted HR information. These fields never appear in the staff directory or exports.</p></div><span className="staff-restricted-badge"><ShieldCheck size={14} />Admin only</span></div>
                  {!canEditSensitive ? <div className="form-message error">You do not have permission to view or edit salary and bank details.</div> : <div className="records-filter-grid">
                    <label><span>Salary Structure</span><input onChange={(event) => update("salaryStructure", event.target.value)} placeholder="e.g. Teaching Grade T-3" value={draft.salaryStructure} /></label>
                    <label><span>Basic Salary</span><input min="0" onChange={(event) => update("basicSalary", event.target.value)} placeholder="0.00" step="0.01" type="number" value={draft.basicSalary} /></label>
                    <label className="wide-field"><span>Leave Policy</span><input onChange={(event) => update("leavePolicy", event.target.value)} placeholder="e.g. Faculty Standard 2026" value={draft.leavePolicy} /></label>
                    <label><span>Bank Name</span><input onChange={(event) => update("bankName", event.target.value)} placeholder="Bank name" value={draft.bankName} /></label>
                    <label><span>Account Title</span><input onChange={(event) => update("accountTitle", event.target.value)} placeholder="Account holder" value={draft.accountTitle} /></label>
                    <label className="wide-field"><span>IBAN / Account Number</span><input onChange={(event) => update("iban", event.target.value)} placeholder="PK00 XXXX 0000 0000 0000" value={draft.iban} /></label>
                  </div>}
                </section>
              ) : null}

              {formStep === "access" ? (
                <section className="staff-form-section" aria-labelledby="staff-access-heading">
                  <div className="staff-section-heading"><div><h3 id="staff-access-heading">Role, access & teaching assignments</h3><p>HR verifies first; an admin approves activation and account invitation.</p></div></div>
                  <div className="staff-lifecycle-grid">
                    <label><span>HR / Admin Workflow</span><select onChange={(event) => update("verificationStatus", event.target.value)} value={draft.verificationStatus}>{VERIFICATION_STATUSES.map((value) => <option key={value}>{value}</option>)}</select><small>Draft → HR Verified → Admin Approved</small></label>
                    <label><span>Employee Account</span><select onChange={(event) => update("accountStatus", event.target.value)} value={draft.accountStatus}>{ACCOUNT_STATUSES.map((value) => <option key={value}>{value}</option>)}</select><small>Exit status automatically revokes access.</small></label>
                    <label><span>System Role</span><select onChange={(event) => update("roleName", event.target.value)} value={draft.roleName}><option>Staff</option><option>Teacher</option><option>HR</option><option>Accountant</option><option>Admission Officer</option><option>Transport Manager</option><option>School Admin</option></select><small>Controls the employee portal permissions.</small></label>
                  </div>
                  <div className="staff-section-heading assignments-heading"><div><h3>Teaching assignments</h3><p>Each assignment is its own record — pick class, section and subject from the lists.</p></div><button className="btn secondary" onClick={() => setDraft((current) => ({ ...current, assignments: [...current.assignments, { className: "", sectionName: "", subjectName: "" }] }))} type="button"><Plus size={14} />Add Assignment</button></div>
                  <div className="staff-repeat-list">
                    {draft.assignments.length ? draft.assignments.map((assignment, index) => {
                      const choices = assignmentChoices(assignment);
                      // Legacy free-typed values (e.g. class "8") stay selectable
                      // as "(existing)" so opening an old record never drops them.
                      const withExisting = (options: string[], value: string) => value && !options.includes(value) ? [value, ...options] : options;
                      const optionLabel = (options: string[], value: string, name: string) => name === value && !options.includes(value) ? `${name} (existing)` : name;
                      return (
                        <div className="staff-repeat-row assignment" key={index}>
                          <label><span>Class</span><select aria-label="Assignment class" onChange={(event) => updateAssignmentRow(index, { className: event.target.value, sectionName: "", subjectName: "" })} value={assignment.className}><option value="">{assignmentOptions.classes.length ? "Select class" : "No classes available"}</option>{withExisting(choices.classNames, assignment.className).map((name) => <option key={name} value={name}>{optionLabel(choices.classNames, assignment.className, name)}</option>)}</select></label>
                          <label><span>Section</span><select aria-label="Assignment section" disabled={!assignment.className} onChange={(event) => updateAssignment(index, "sectionName", event.target.value)} value={assignment.sectionName}><option value="">{!assignment.className ? "Select class first" : choices.sectionNames.length ? "Select section" : "No sections for this class"}</option>{withExisting(choices.sectionNames, assignment.sectionName).map((name) => <option key={name} value={name}>{optionLabel(choices.sectionNames, assignment.sectionName, name)}</option>)}</select></label>
                          <label><span>Subject</span><select aria-label="Assignment subject" disabled={!assignment.className} onChange={(event) => updateAssignment(index, "subjectName", event.target.value)} value={assignment.subjectName}><option value="">{!assignment.className ? "Select class first" : choices.subjectNames.length ? "Select subject" : "No subjects available"}</option>{withExisting(choices.subjectNames, assignment.subjectName).map((name) => <option key={name} value={name}>{optionLabel(choices.subjectNames, assignment.subjectName, name)}</option>)}</select></label>
                          <button aria-label="Remove assignment" className="btn secondary icon-only" onClick={() => setDraft((current) => ({ ...current, assignments: current.assignments.filter((_, itemIndex) => itemIndex !== index) }))} type="button"><Trash2 size={15} /></button>
                        </div>
                      );
                    }) : <div className="staff-empty-state"><GraduationCap size={24} /><strong>No teaching assignments</strong><span>Add assignments for teachers; other staff can remain unassigned.</span></div>}
                  </div>
                </section>
              ) : null}
            </>
          )}
          <div className="student-form-actions split staff-form-actions">
            <button className="btn secondary" disabled={formStepIndex === 0 || loadingDetail} onClick={() => goToStep(FORM_STEPS[formStepIndex - 1].id)} type="button"><ArrowLeft size={15} />Back</button>
            <span>Step {formStepIndex + 1} of {FORM_STEPS.length}</span>
            {formStepIndex < FORM_STEPS.length - 1 ? <button className="btn primary" disabled={loadingDetail} onClick={(event) => { event.preventDefault(); goToStep(FORM_STEPS[formStepIndex + 1].id); }} type="button">Next<ArrowRight size={15} /></button> : <button className="btn primary" disabled={saving || loadingDetail} type="submit">{saving ? "Saving..." : draft.id !== null ? "Update Staff Member" : "Create Staff Member"}</button>}
          </div>
        </form>
        </StaffPanel>
      ) : (
        <StaffPanel
          controls={<>
            <StaffSearch
              label="Search staff"
              onChange={(value) => { setSearch(value); setCurrentPage(1); }}
              placeholder="Name, ID, department..."
              value={search}
            />
            <select className="records-filter" onChange={(event) => { setStatusFilter(event.target.value); setCurrentPage(1); }} value={statusFilter}>
              <option value="All">All Statuses</option>
              {STATUSES.map((value) => <option key={value}>{value}</option>)}
            </select>
            <select className="records-filter" onChange={(event) => { setDepartmentFilter(event.target.value); setCurrentPage(1); }} value={departmentFilter}>
              <option value="All">All Departments</option>
              {departments.map((dept) => <option key={dept.id} value={dept.name}>{dept.name}</option>)}
            </select>
            <StaffMiniBtn on={view === "cards" || undefined} onClick={() => setView("cards")}><LayoutGrid size={13} />Cards</StaffMiniBtn>
            <StaffMiniBtn on={view === "table" || undefined} onClick={() => setView("table")}><Rows3 size={13} />Table</StaffMiniBtn>
          </>}
          step="01"
          subtitle={loading ? "Loading staff..." : sorted.length ? `Showing ${(pageNo - 1) * pageSize + 1} to ${Math.min(pageNo * pageSize, sorted.length)} of ${sorted.length} staff` : "No staff records yet."}
          title="Staff directory"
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
              <StaffMiniBtn onClick={openCreate}><Plus size={13} />Add Staff</StaffMiniBtn>
            </div>
          </div>
          {sorted.length ? (
            <div style={{ marginBottom: 14 }}>
              <StaffSplitBar label="Team spread by department" rows={departmentSpread} />
            </div>
          ) : null}
          {view === "cards" ? (
            <div className={staffStyles.cardGrid}>
              {loading ? (
                <p className={staffStyles.empty}>Loading staff...</p>
              ) : pageRows.length ? pageRows.map((row) => (
                <StaffCard
                  code={row.employeeId}
                  footer={<>
                    <button className="btn secondary" onClick={() => openEdit(row)} type="button"><Pencil size={13} />Edit</button>
                    {row.canDelete ? <button className="btn danger staff-delete-button" onClick={() => { setDeleteTarget(row); setDeleteReason(""); setDeleteError(""); }} type="button"><Trash2 size={13} />Delete</button> : null}
                  </>}
                  key={row.id}
                  name={fullName(row)}
                  role={<>{row.designation} · {row.campus}</>}
                  status={row.status}
                  statusTone={row.status === "Active" ? "green" : row.status === "Probation" ? "blue" : row.status === "On Leave" ? "amber" : row.status === "Resigned" || row.status === "Terminated" ? "rose" : "slate"}
                >
                  <p className={staffStyles.staffRole}>{row.departmentName || "No department"}</p>
                </StaffCard>
              )) : (
                <p className={staffStyles.empty}>
                  <strong>No records found</strong>
                  {search || statusFilter !== "All" || departmentFilter !== "All" ? "Try clearing a filter." : "Add your first staff member."}
                </p>
              )}
            </div>
          ) : (
          <>
          <div className="records-table">
            <div className="records-row promotion-row fee-head">
              <span onClick={() => sortBy("employeeId")} className="subject-sort">Emp ID{sortKey === "employeeId" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span onClick={() => sortBy("firstName")} className="subject-sort">Name{sortKey === "firstName" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span onClick={() => sortBy("departmentName")} className="subject-sort">Department{sortKey === "departmentName" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span onClick={() => sortBy("designation")} className="subject-sort">Designation{sortKey === "designation" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span onClick={() => sortBy("campus")} className="subject-sort">Campus{sortKey === "campus" ? (sortAsc ? " ▲" : " ▼") : ""}</span>
              <span>Status</span>
              <span>Options</span>
            </div>
            {loading ? (
              <div className="records-row promotion-row fee-row"><span>—</span><span>Loading staff...</span><span /><span /><span /><span /><span /></div>
            ) : pageRows.length ? (
              pageRows.map((row) => (
                <div className="records-row promotion-row fee-row" key={row.id}>
                  <span>{row.employeeId}</span>
                  <span><strong>{fullName(row)}</strong></span>
                  <span>{row.departmentName || "—"}</span>
                  <span>{row.designation}</span>
                  <span>{row.campus}</span>
                  <span><b className={`status ${STATUS_TONE[row.status] ?? "absent"}`}>{row.status}</b></span>
                  <span className="record-actions staff-row-actions">
                    <button className="btn secondary" onClick={() => openEdit(row)} type="button"><Pencil size={13} />Edit</button>
                    {row.canDelete ? <button className="btn danger staff-delete-button" onClick={() => { setDeleteTarget(row); setDeleteReason(""); setDeleteError(""); }} type="button"><Trash2 size={13} />Delete</button> : null}
                  </span>
                </div>
              ))
            ) : (
              <div className="records-row promotion-row fee-row">
                <span>—</span>
                <span>{search || statusFilter !== "All" || departmentFilter !== "All" ? "No records found." : "No records available."}</span>
                <span /><span /><span /><span /><span />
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

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}
      {error && !loading ? <div className="form-message error">{error}</div> : null}
      {deleteTarget ? (
        <div className="xml-modal-backdrop" onClick={() => { if (!deleting) setDeleteTarget(null); }}>
          <div className="xml-modal form-modal staff-delete-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Delete ${fullName(deleteTarget)}`}>
            <div className="xml-modal-head">
              <div><h2>Delete staff member</h2><p>{deleteTarget.employeeId} · {fullName(deleteTarget)}</p></div>
              <button aria-label="Close" className="icon-btn" disabled={deleting} onClick={() => setDeleteTarget(null)} type="button"><X size={18} /></button>
            </div>
            <div className="form-modal-body">
              <p className="form-hint">This removes the staff member from the directory. Their history is preserved and the record can be restored from the Recycle Bin.</p>
              <label className="staff-delete-reason"><span>Reason *</span><textarea autoFocus maxLength={255} onChange={(event) => { setDeleteReason(event.target.value); setDeleteError(""); }} placeholder="Why is this record being removed?" rows={3} value={deleteReason} /></label>
              {deleteError ? <div className="form-message error" role="alert">{deleteError}</div> : null}
              <div className="btn-row staff-delete-actions"><button className="btn secondary" disabled={deleting} onClick={() => setDeleteTarget(null)} type="button">Cancel</button><button className="btn danger" disabled={deleting} onClick={() => void deleteStaff()} type="button"><Trash2 size={14} />{deleting ? "Deleting…" : "Delete staff"}</button></div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
