"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import {
  BookOpen, CalendarClock, Download, Eye, FileText, IdCard, LayoutGrid,
  Lock, RefreshCw, Receipt, Rows3, Search, ShieldAlert, User, Users, Wallet, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  ClassDistribution,
  PersonCard,
  SmartPhoto,
  ViewToggle,
  studentStyles,
} from "./student-management-ui";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "./staff-console-ui";
import {
  EDITABLE_FIELDS,
  FEE_PLAN_NOTE,
  LOCKED_FIELDS,
  LOCKED_REASON,
  PENDING_TABS,
  PROFILE_TABS,
  SENSITIVE_FIELDS,
  STATUS_GROUPS,
  STUDENT_STATUSES,
  api,
  type ProfileTab,
  type PresentedStudent,
} from "@/lib/students";

type Boot = { classes: { name: string }[]; campuses: string[] };

type Enrollments = {
  id: number; sessionName: string; className: string; sectionName: string;
  rollNumber: string; campus: string; shift: string; status: string; createdAt: string;
};
type Guardians = {
  id: number; fullName: string; relationship: string; relation: string;
  phone: string; email: string; cnic: string; occupation: string; address: string; isPrimary: boolean;
};
type Documents = {
  id: number; docType: string; fileName: string; fileType: string; fileSize: number;
  verification: string; reviewedBy: string | null; reviewNote: string | null;
  uploadedAt: string; applicationNo: string;
};
type Invoices = {
  id: number; invoiceNo: string; className: string; sessionName: string;
  issueDate: string; dueDate: string; subtotal: number; discount: number;
  total: number; paidAmount: number; balance: number; status: string;
};
type Activity = {
  id: number; category: string; event: string; oldValue: string | null;
  newValue: string | null; reason: string | null; approvedBy: string | null;
  actor: string; effectiveDate: string | null; createdAt: string;
};
type Transfers = {
  id: number; actionType: string; actionDate: string;
  destinationSchool: string; reason: string; createdAt: string;
};

type Profile = {
  student: {
    admissionNo: string; name: string; photo: string; gender: string; dateOfBirth: string;
    bFormNo: string; bloodGroup: string; nationality: string; religion: string;
    medicalConditions: string; assistanceNotes: string; previousSchool: string;
    admissionDate: string; admissionType: string; campus: string; grade: string;
    section: string; rollNumber: string; familyCode: string; guardianName: string;
    guardianMobile: string; address: string; city: string; status: string; createdAt: string;
  };
  admission: {
    id: number; applicationNo: string; status: string; admissionSource: string; admissionType: string;
    previousSchool: string; bFormNo: string; discountReason: string; discountApprovedBy: string;
  } | null;
  enrollments: Enrollments[];
  family: {
    familyCode: string; familyName: string; primaryContactName: string; primaryMobile: string;
    cnic: string; address: string; city: string; notes: string;
  } | null;
  guardians: Guardians[];
  documents: Documents[];
  invoices: Invoices[];
  transfers: Transfers[];
  activity: Activity[];
};

const statusBadge = (status: string) => {
  if (status === "Active") return "active";
  if (status === "Inactive") return "under review";
  if (["Transferred", "Dropped", "Alumni"].includes(status)) return "rejected";
  return "info";
};

const fileSizeLabel = (bytes: number) =>
  bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

const TAB_ICONS: Record<string, typeof User> = {
  personal: User, family: Users, enrollments: CalendarClock, documents: FileText,
  fees: Wallet, attendance: IdCard, results: BookOpen, lms: BookOpen,
  behavior: ShieldAlert, transport: Users, activity: CalendarClock,
};

export default function StudentsView({ page }: { page: PageSpec }) {
  const [rows, setRows] = useState<PresentedStudent[]>([]);
  const [totals, setTotals] = useState({ total: 0, active: 0, inactive: 0, left: 0 });
  const [boot, setBoot] = useState<Boot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  // `search` is what the officer has typed; `applied` is what the list reflects.
  // The two are separate so the Search button (or Enter) is the explicit action.
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [classFilter, setClassFilter] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [appliedClass, setAppliedClass] = useState("All");
  const [appliedStatus, setAppliedStatus] = useState("All");

  // Profile
  const [profile, setProfile] = useState<Profile | null>(null);
  const [tab, setTab] = useState<ProfileTab>("personal");
  const [saving, setSaving] = useState(false);

  // Edit
  const [editOpen, setEditOpen] = useState(false);
  const [editMode, setEditMode] = useState<"update" | "identity">("update");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [editError, setEditError] = useState("");

  // Deactivate
  const [statusOpen, setStatusOpen] = useState(false);
  const [nextStatus, setNextStatus] = useState("Inactive");
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [statusReason, setStatusReason] = useState("");

  /** Builds the query string. "All" for class/status omits the filter entirely. */
  const queryFor = (q: string, className: string, status: string) => {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (className && className !== "All") params.set("class", className);
    if (status && status !== "All") params.set("status", status);
    const query = params.toString();
    return query ? `?${query}` : "";
  };

  const fetchStudents = useCallback(async (q: string, className: string, status: string) => {
    setError("");
    try {
      const data = (await api(`/api/students${queryFor(q, className, status)}`)) as PresentedStudent[];
      setRows(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Students could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  /** School-wide counts, so the metric cards never change meaning on filter. */
  const fetchTotals = useCallback(async () => {
    try {
      const data = (await api("/api/students?summary=1")) as {
        total: number; Active: number; Inactive: number; Left: number;
      };
      setTotals({ total: data.total ?? 0, active: data.Active ?? 0, inactive: data.Inactive ?? 0, left: data.Left ?? 0 });
    } catch { /* the list itself is what matters; leave the last known counts */ }
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    await Promise.all([fetchStudents(appliedSearch, appliedClass, appliedStatus), fetchTotals()]);
  }, [appliedSearch, appliedClass, appliedStatus, fetchStudents, fetchTotals]);

  useEffect(() => {
    let active = true;
    // Unfiltered first paint: every student in the school.
    Promise.all([api("/api/students"), api("/api/students?summary=1"), api("/api/admission-applications/boot")])
      .then(([studentRows, summaryData, bootData]) => {
        if (!active) return;
        setRows(studentRows as PresentedStudent[]);
        const s = summaryData as { total: number; Active: number; Inactive: number; Left: number };
        setTotals({ total: s.total ?? 0, active: s.Active ?? 0, inactive: s.Inactive ?? 0, left: s.Left ?? 0 });
        const raw = bootData as { classes?: { name: string }[]; campuses?: string[] };
        setBoot({ classes: raw.classes ?? [], campuses: raw.campuses ?? [] });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Students could not be loaded.");
        setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const refresh = () => { void reload(); };
    window.addEventListener("students-updated", refresh);
    return () => window.removeEventListener("students-updated", refresh);
  }, [reload]);

  /** The explicit Search action: Enter in the field or the Search button. */
  const runSearch = async (event?: { preventDefault?: () => void }) => {
    event?.preventDefault?.();
    setAppliedSearch(search);
    setAppliedClass(classFilter);
    setAppliedStatus(statusFilter);
    setLoading(true);
    await Promise.all([fetchStudents(search, classFilter, statusFilter), fetchTotals()]);
  };

  /** Picks only the classes that actually have students, plus "All". */
  const classOptions = useMemo(() => {
    const fromRows = new Set(rows.map((row) => row.className).filter(Boolean));
    for (const item of boot?.classes ?? []) fromRows.add(item.name);
    return [...fromRows].sort();
  }, [rows, boot]);

  const metrics = totals;
  const isFiltered = Boolean(appliedSearch.trim()) || appliedClass !== "All" || appliedStatus !== "All";

  /** Roster can be read as cards (visual) or as the dense record table. */
  const [view, setView] = useState<"cards" | "table">("cards");

  /** Class spread of the current result, used by the distribution bar. */
  const classSpread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = row.className || "Unassigned";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [rows]);

  const resetFilters = async () => {
    setSearch("");
    setClassFilter("All");
    setStatusFilter("All");
    setAppliedSearch("");
    setAppliedClass("All");
    setAppliedStatus("All");
    setLoading(true);
    await Promise.all([fetchStudents("", "All", "All"), fetchTotals()]);
  };

  const openProfile = async (row: PresentedStudent) => {
    setProfile(null);
    setTab("personal");
    setMessage("");
    setError("");
    try {
      setProfile((await api(`/api/students/${encodeURIComponent(row.admissionNo)}`)) as Profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The student profile could not be loaded.");
    }
  };

  const openEdit = (mode: "update" | "identity") => {
    if (!profile) return;
    setEditMode(mode);
    setReason("");
    setEditError("");
    const source = profile.student as unknown as Record<string, unknown>;
    const fields = mode === "identity" ? SENSITIVE_FIELDS : EDITABLE_FIELDS;
    const next: Record<string, string> = {};
    for (const column of Object.keys(fields)) next[column] = String(source[column] ?? "");
    setDraft(next);
    setEditOpen(true);
  };

  const submitEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!profile) return;
    setEditError("");
    if (editMode === "identity" && !reason.trim()) {
      setEditError("A reason is required for identity changes.");
      return;
    }
    setSaving(true);
    try {
      await api(`/api/students/${encodeURIComponent(profile.student.admissionNo)}`, {
        method: "PATCH",
        body: JSON.stringify({ action: editMode, ...draft, reason }),
      });
      setEditOpen(false);
      setMessage(editMode === "identity" ? "Identity details updated and logged." : "Profile updated.");
      await openProfile({ admissionNo: profile.student.admissionNo } as PresentedStudent);
      await reload();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "The change could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const submitStatus = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!profile) return;
    setEditError("");
    if (!statusReason.trim()) {
      setEditError("A reason is required so the status change is explainable later.");
      return;
    }
    setSaving(true);
    try {
      await api(`/api/students/${encodeURIComponent(profile.student.admissionNo)}`, {
        method: "PATCH",
        body: JSON.stringify({
          action: nextStatus === "Active" ? "reactivate" : "deactivate",
          status: nextStatus,
          effectiveDate,
          reason: statusReason,
        }),
      });
      setStatusOpen(false);
      setStatusReason("");
      setMessage("Status updated — history preserved.");
      await openProfile({ admissionNo: profile.student.admissionNo } as PresentedStudent);
      await reload();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "The status could not be changed.");
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const header = ["Admission No", "Name", "Class", "Section", "Roll", "Campus", "Primary Contact", "Mobile", "Status"];
    const body = rows.map((r) => [r.admissionNo, r.name, r.className, r.section, r.rollNumber, r.campus, r.primaryContact, r.guardianMobile, r.statusLabel].map(csvCell).join(","));
    downloadFile("students.csv", [header.join(","), ...body].join("\n"));
  };

  const renderTab = () => {
    if (!profile) return null;
    if (PENDING_TABS[tab]) {
      return (
        <div className="issued-note">
          <Lock size={14} /> {PENDING_TABS[tab]}
        </div>
      );
    }
    const s = profile.student;

    if (tab === "personal") {
      return (
        <section className="student-form-section">
          <h3><User size={16} />Identity</h3>
          <div className="student-field-grid">
            <label><span>Admission No</span><input readOnly value={s.admissionNo} /></label>
            <label><span>Name</span><input readOnly value={s.name} /></label>
            <label><span>Date of Birth</span><input readOnly value={s.dateOfBirth || "—"} /></label>
            <label><span>Gender</span><input readOnly value={s.gender || "—"} /></label>
            <label><span>Blood Group</span><input readOnly value={s.bloodGroup || "—"} /></label>
            <label><span>B-Form</span><input readOnly value={s.bFormNo || "—"} /></label>
            <label><span>Nationality</span><input readOnly value={s.nationality || "—"} /></label>
            <label><span>Religion</span><input readOnly value={s.religion || "—"} /></label>
          </div>
          <h3><Lock size={16} />Enrollment (read-only here)</h3>
          <div className="student-field-grid">
            <label><span>Campus</span><input readOnly value={s.campus || "—"} /></label>
            <label><span>Class</span><input readOnly value={s.grade || "—"} /></label>
            <label><span>Section</span><input readOnly value={s.section || "—"} /></label>
            <label><span>Roll Number</span><input readOnly value={s.rollNumber || "—"} /></label>
            <label><span>Admission Date</span><input readOnly value={s.admissionDate || "—"} /></label>
            <label><span>Admission Type</span><input readOnly value={s.admissionType || "—"} /></label>
          </div>
          <p className="form-hint"><Lock size={13} /> {LOCKED_REASON}</p>
          <h3><FileText size={16} />Health &amp; Assistance</h3>
          <div className="student-field-grid">
            <label><span>Medical Conditions</span><textarea readOnly rows={2} value={s.medicalConditions || "—"} /></label>
            <label><span>Assistance Notes</span><textarea readOnly rows={2} value={s.assistanceNotes || "—"} /></label>
          </div>
          {profile.admission ? (
            <>
              <h3><BookOpen size={16} />Admission Record</h3>
              <div className="student-field-grid">
                <label><span>Application No</span><input readOnly value={profile.admission.applicationNo || "—"} /></label>
                <label><span>Admission Status</span><input readOnly value={profile.admission.status || "—"} /></label>
                <label><span>Source</span><input readOnly value={profile.admission.admissionSource || "—"} /></label>
                <label><span>Previous School</span><input readOnly value={profile.admission.previousSchool || "—"} /></label>
              </div>
              <p className="form-hint"><Lock size={13} /> {FEE_PLAN_NOTE}</p>
            </>
          ) : null}
        </section>
      );
    }

    if (tab === "family") {
      return (
        <section className="student-form-section">
          <h3><Users size={16} />Family</h3>
          {profile.family ? (
            <div className="student-field-grid">
              <label><span>Family Code</span><input readOnly value={profile.family.familyCode} /></label>
              <label><span>Family Name</span><input readOnly value={profile.family.familyName} /></label>
              <label><span>Primary Contact</span><input readOnly value={profile.family.primaryContactName || "—"} /></label>
              <label><span>Primary Mobile</span><input readOnly value={profile.family.primaryMobile || "—"} /></label>
              <label><span>Address</span><input readOnly value={profile.family.address || "—"} /></label>
              <label><span>City</span><input readOnly value={profile.family.city || "—"} /></label>
            </div>
          ) : (
            <p className="issued-note">No family record is linked to this student.</p>
          )}
          <h3><User size={16} />Guardians</h3>
          {profile.guardians.length ? (
            <div className="request-documents">
              {profile.guardians.map((g) => (
                <div className="document-file" key={g.id}>
                  <span className="document-file-name">{g.fullName}{g.isPrimary ? " — primary" : ""}</span>
                  <span className="document-file-meta">{g.relationship || g.relation || "Guardian"} · {g.phone || "no phone"}{g.email ? ` · ${g.email}` : ""}</span>
                  {g.cnic ? <span className="document-file-meta">CNIC {g.cnic}</span> : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="issued-note">No guardian accounts are linked to this student.</p>
          )}
        </section>
      );
    }

    if (tab === "enrollments") {
      return (
        <section className="student-form-section">
          <h3><CalendarClock size={16} />Enrollment History</h3>
          {profile.enrollments.length ? (
            <div className="records-table">
              <div className="records-row promotion-row records-row-head">
                <span>Session</span><span>Class</span><span>Section</span><span>Roll</span><span>Campus</span><span>Status</span><span>Since</span>
              </div>
              {profile.enrollments.map((e) => (
                <div className="records-row promotion-row" key={e.id}>
                  <span>{e.sessionName}</span>
                  <span>{e.className}</span>
                  <span>{e.sectionName || "—"}</span>
                  <span>{e.rollNumber || "—"}</span>
                  <span>{e.campus || "—"}</span>
                  <span><b className={`status-badge ${statusBadge(e.status === "Active" ? "Active" : "Transferred")}`}>{e.status}</b></span>
                  <span>{e.createdAt}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="issued-note">No enrollment history recorded.</p>
          )}
          <p className="form-hint"><Lock size={13} /> {LOCKED_REASON}</p>
          {profile.transfers.length ? (
            <>
              <h3><FileText size={16} />Transfer / TC</h3>
              <div className="request-documents">
                {profile.transfers.map((t) => (
                  <div className="document-file" key={t.id}>
                    <span className="document-file-name">{t.actionType} — {t.actionDate}</span>
                    <span className="document-file-meta">{t.destinationSchool || "—"}</span>
                    {t.reason ? <small className="muted">{t.reason}</small> : null}
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </section>
      );
    }

    if (tab === "documents") {
      return (
        <section className="student-form-section">
          <h3><FileText size={16} />Documents</h3>
          {profile.documents.length ? (
            <div className="request-documents">
              {profile.documents.map((d) => (
                <div className="document-file" key={d.id}>
                  <span className="document-file-name">{d.docType} — {d.fileName || "no file"}</span>
                  <span className="document-file-meta">
                    {fileSizeLabel(d.fileSize)}{d.fileType ? ` · ${d.fileType}` : ""} · {d.uploadedAt}
                    {d.applicationNo ? ` · ${d.applicationNo}` : ""}
                  </span>
                  <span className={`doc-status-badge ${d.verification.toLowerCase()}`}>{d.verification}</span>
                  {d.reviewNote ? <small className="muted">{d.reviewNote}</small> : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="issued-note">No documents are attached to the admission record for this student.</p>
          )}
        </section>
      );
    }

    if (tab === "fees") {
      const total = profile.invoices.reduce((sum, i) => sum + i.total, 0);
      const paid = profile.invoices.reduce((sum, i) => sum + i.paidAmount, 0);
      return (
        <section className="student-form-section">
          <h3><Wallet size={16} />Fee Summary</h3>
          <div className="student-field-grid">
            <label><span>Invoices</span><input readOnly value={profile.invoices.length} /></label>
            <label><span>Total Billed</span><input readOnly value={total.toFixed(2)} /></label>
            <label><span>Total Paid</span><input readOnly value={paid.toFixed(2)} /></label>
            <label><span>Outstanding</span><input readOnly value={(total - paid).toFixed(2)} /></label>
          </div>
          <p className="form-hint"><Lock size={13} /> {FEE_PLAN_NOTE}</p>
          <h3><Receipt size={16} />Invoices</h3>
          {profile.invoices.length ? (
            <div className="records-table">
              <div className="records-row promotion-row records-row-head">
                <span>Invoice</span><span>Class</span><span>Issued</span><span>Due</span><span>Total</span><span>Paid</span><span>Balance</span><span>Status</span>
              </div>
              {profile.invoices.map((i) => (
                <div className="records-row promotion-row" key={i.id}>
                  <span><strong>{i.invoiceNo}</strong><small>{i.sessionName}</small></span>
                  <span>{i.className || "—"}</span>
                  <span>{i.issueDate || "—"}</span>
                  <span>{i.dueDate || "—"}</span>
                  <span>{i.total.toFixed(2)}</span>
                  <span>{i.paidAmount.toFixed(2)}</span>
                  <span>{i.balance.toFixed(2)}</span>
                  <span><b className={`status-badge ${i.status === "Paid" ? "active" : "under review"}`}>{i.status}</b></span>
                </div>
              ))}
            </div>
          ) : (
            <p className="issued-note">No invoices have been raised for this student.</p>
          )}
        </section>
      );
    }

    // activity
    return (
      <section className="student-form-section">
        <h3><CalendarClock size={16} />Activity Log</h3>
        {profile.activity.length ? (
          <div className="request-timeline">
            {profile.activity.map((a) => (
              <div className="timeline-entry" key={a.id}>
                <strong>{a.event}</strong>
                <span>{a.category} · {a.actor} · {a.createdAt}</span>
                {a.oldValue || a.newValue ? (
                  <small>{a.oldValue || "—"} → {a.newValue || "—"}</small>
                ) : null}
                {a.reason ? <p>Reason: {a.reason}</p> : null}
                {a.approvedBy ? <p>Approved by: {a.approvedBy}</p> : null}
                {a.effectiveDate ? <p>Effective: {a.effectiveDate}</p> : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="issued-note">No recorded changes yet. Profile edits, identity changes and status changes are logged here.</p>
        )}
      </section>
    );
  };

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button
            className={`${staffStyles.btn} ${staffStyles.btnPrimary}`}
            disabled={loading}
            onClick={() => { setLoading(true); void reload(); }}
            type="button"
          >
            <RefreshCw size={15} />{loading ? "Refreshing…" : "Refresh"}
          </button>
          <button
            className={staffStyles.heroLink}
            disabled={!rows.length}
            onClick={exportCsv}
            style={{ border: 0, cursor: !rows.length ? "not-allowed" : "pointer", opacity: !rows.length ? 0.55 : 1 }}
            type="button"
          >
            <Download size={15} />Export CSV
          </button>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<Users size={17} />}
        tag="Live Register"
        title="Student register overview"
      >
        {metrics.total
          ? `${metrics.total} students registered · ${metrics.active} currently active · Class and section changes run through Promotion or Transfer.`
          : "No students registered yet. Activated admissions appear automatically in this register."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Total Students", value: metrics.total, icon: <Users size={18} /> },
        { label: "Active", value: metrics.active, icon: <User size={18} /> },
        { label: "Inactive", value: metrics.inactive, icon: <ShieldAlert size={18} /> },
        { label: "Left", value: metrics.left, icon: <FileText size={18} /> },
      ]} />

      <StaffRail active={isFiltered ? 1 : profile ? 2 : 0} steps={["Roster", "Filters", "Student profile"]} />

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}

      <StaffPanel
        controls={
          <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>
            Showing {isFiltered ? `${rows.length} of ${metrics.total}` : metrics.total}
          </span>
        }
        step="01"
        subtitle="Search by admission number, name, class or guardian mobile — then narrow by class and status."
        title="Find students"
      >
        <form
          className={`${studentStyles.fieldGrid} ${studentStyles.filterBar}`}
          onSubmit={(event) => { void runSearch(event); }}
        >
          <label className={studentStyles.searchField}>
            <span>Search</span>
            <div className={studentStyles.inputIcon}>
              <Search size={15} />
              <input
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Admission number, name, class or guardian mobile..."
                value={search}
              />
            </div>
          </label>
          <label>
            <span>Class</span>
            <select onChange={(e) => setClassFilter(e.target.value)} value={classFilter}>
              <option value="All">All Classes</option>
              {classOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>
            <span>Status</span>
            <select onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
              <option value="All">All Statuses</option>
              {STATUS_GROUPS.map((group) => <option key={group} value={group}>{group}</option>)}
            </select>
          </label>
          <div className={studentStyles.controls}>
            <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={loading} type="submit">
              <Search size={15} />{loading ? "Searching…" : "Search"}
            </button>
            {isFiltered ? (
              <button className={staffStyles.btn} disabled={loading} onClick={() => { void resetFilters(); }} type="button">
                Clear filters
              </button>
            ) : null}
          </div>
        </form>
        <p className={studentStyles.fieldHint}>
          Leave Class and Status as &quot;All&quot; and press Search to list every student in the school.
        </p>
      </StaffPanel>

      <StaffPanel
        controls={<>
          <span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>
            {metrics.active} Active
          </span>
          <ViewToggle
            onChange={setView}
            options={[
              { value: "cards", label: "Cards", icon: <LayoutGrid size={13} /> },
              { value: "table", label: "Table", icon: <Rows3 size={13} /> },
            ]}
            value={view}
          />
        </>}
        step="02"
        subtitle="Showing each student's current class and enrollment session. Class and section changes go through Promotion or Transfer."
        title="All students"
      >
        {rows.length ? (
          <div className={studentStyles.panelInner}>
            <div className={studentStyles.spreadHead}>
              <span>Class spread in this result</span>
              <small>{classSpread.length} class{classSpread.length === 1 ? "" : "es"} represented</small>
            </div>
            <ClassDistribution rows={classSpread} />
          </div>
        ) : null}
        {view === "cards" ? (
          loading ? (
            <div aria-label="Loading students" className={studentStyles.skeletonGrid} role="status">
              {Array.from({ length: 8 }).map((_, index) => (
                <div aria-hidden="true" className={studentStyles.skeletonCard} key={index}>
                  <span className={`${studentStyles.skBlock} ${studentStyles.skAvatar}`} />
                  <div className={studentStyles.skLines}>
                    <span className={`${studentStyles.skBlock} ${studentStyles.skLine}`} />
                    <span className={`${studentStyles.skBlock} ${studentStyles.skLine} ${studentStyles.skLineShort}`} />
                    <span className={`${studentStyles.skBlock} ${studentStyles.skLine} ${studentStyles.skLineMid}`} />
                  </div>
                </div>
              ))}
            </div>
          ) : rows.length ? (
          <div className={`${studentStyles.personGrid} ${studentStyles.rosterGrid}`}>
            {rows.map((row) => (
              <PersonCard
                action={<button className={studentStyles.cardAction} onClick={() => { void openProfile(row); }} type="button"><Eye size={13} />View profile</button>}
                code={row.admissionNo}
                key={row.admissionNo}
                meta={<>
                  <span className={studentStyles.metaTags}>
                    <span className={studentStyles.metaTag}>{row.className || "Unassigned"}</span>
                    {row.section ? <span className={studentStyles.metaTagSoft}>Section {row.section}</span> : null}
                    {row.rollNumber ? <span className={studentStyles.metaTagSoft}>Roll {row.rollNumber}</span> : null}
                  </span>
                  <span className={studentStyles.metaContact}>
                    <User size={12} />
                    {row.primaryContact || "No contact"}{row.guardianMobile ? ` · ${row.guardianMobile}` : ""}
                  </span>
                </>}
                name={row.name}
                photo={row.photo}
                status={{ label: row.statusLabel, tone: row.statusGroup === "Active" ? "green" : row.statusGroup === "Inactive" ? "amber" : row.statusGroup === "Left" ? "rose" : "slate" }}
              />
            ))}
          </div>
          ) : (
            <div className={studentStyles.emptyState}>
              <span className={studentStyles.emptyIcon}><Users size={22} /></span>
              <strong>No students found</strong>
              <p>No students match these filters. Try a different search, or clear the filters to see the whole roster.</p>
              {isFiltered ? (
                <button className={studentStyles.filterBtn} disabled={loading} onClick={() => { void resetFilters(); }} type="button">Clear filters</button>
              ) : null}
            </div>
          )
        ) : (
        <div className={studentStyles.tableScroll}>
        <div className="records-table students-list-table">
          <div className="records-row promotion-row records-row-head students-list-row">
            <span>Photo</span><span>Admission No</span><span>Student</span><span>Current Class / Session</span><span>Primary Contact</span><span>Status</span><span>Actions</span>
          </div>
          {loading ? (
            Array.from({ length: 5 }).map((_, index) => (
              <div aria-hidden="true" className="records-row promotion-row students-list-row" key={index}>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skAvatarSm}`} /></span>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skLine}`} /></span>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skLine}`} /></span>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skLine}`} /></span>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skLine}`} /></span>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skLine} ${studentStyles.skLineShort}`} /></span>
                <span><span className={`${studentStyles.skBlock} ${studentStyles.skLine}`} /></span>
              </div>
            ))
          ) : rows.length ? (
            rows.map((row) => (
              <div className="records-row promotion-row students-list-row" key={row.admissionNo}>
                <span className="students-list-photo">
                  {/* profile_photo can be a data URI or a stored file name; fall back when it cannot load. */}
                  <span className="student-avatar">
                    <SmartPhoto imgClassName="avatar-photo" name={row.name} photo={row.photo} />
                  </span>
                </span>
                <span className="students-list-admission" data-label="Admission No"><strong>{row.admissionNo}</strong><small>{row.campus || "—"}</small></span>
                <span className="students-list-name" data-label="Student"><strong>{row.name}</strong><small>{row.gender}{row.dateOfBirth ? ` · ${row.dateOfBirth}` : ""}</small></span>
                <span className="students-list-class" data-label="Current Class / Session"><strong>{row.className || "—"}</strong><small>{row.section ? `Section ${row.section}` : "No section"}{row.rollNumber ? ` · Roll ${row.rollNumber}` : ""}{row.session ? ` · ${row.session}` : ""}</small></span>
                <span className="students-list-contact" data-label="Primary Contact"><strong>{row.primaryContact || "—"}</strong><small>{row.guardianMobile || "—"}</small></span>
                <span className="students-list-status" data-label="Status"><b className={`status-badge ${statusBadge(row.status)}`}>{row.statusLabel}</b></span>
                <span className="record-actions">
                  <button aria-label={`View ${row.name}'s profile`} onClick={() => { void openProfile(row); }} type="button"><Eye size={15} />View profile</button>
                </span>
              </div>
            ))
          ) : (
            <div className={studentStyles.emptyState}>
              <span className={studentStyles.emptyIcon}><Users size={22} /></span>
              <strong>No students found</strong>
              <p>No students match these filters. Students appear here once an admission is activated.</p>
              {isFiltered ? (
                <button className={studentStyles.filterBtn} disabled={loading} onClick={() => { void resetFilters(); }} type="button">Clear filters</button>
              ) : null}
            </div>
          )}
        </div>
        </div>
        )}
      </StaffPanel>

      {profile ? (
        <div className="xml-modal-backdrop" onClick={() => (saving ? null : setProfile(null))}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Profile ${profile.student.admissionNo}`}>
            <div className="xml-modal-head">
              <div>
                <h2><User size={18} />{profile.student.name}</h2>
                <p>
                  {profile.student.admissionNo} · {profile.student.grade} {profile.student.section ? `- ${profile.student.section}` : ""} ·{" "}
                  <b className={`status-badge ${statusBadge(profile.student.status)}`}>{profile.student.status}</b>
                </p>
              </div>
              <button aria-label="Close profile" className="icon-btn" onClick={() => setProfile(null)} type="button"><X size={18} /></button>
            </div>

            <div className="wizard-steps" style={{ padding: "12px 16px 0" }}>
              {PROFILE_TABS.map((t) => {
                const Icon = TAB_ICONS[t.id] ?? User;
                return (
                  <li className={t.id === tab ? "done current" : ""} key={t.id}>
                    <button className="step-no" onClick={() => setTab(t.id)} type="button"><Icon size={13} /></button>
                    <button className="step-label" onClick={() => setTab(t.id)} type="button">{t.label}</button>
                  </li>
                );
              })}
            </div>

            <div className="student-form form-modal-body">
              {message ? <div className="form-message saved">{message}</div> : null}
              {renderTab()}
            </div>

            <div className="student-form-actions form-modal-foot">
              {profile.admission?.id ? <Link className="btn secondary" href={`/admissions/new?id=${profile.admission.id}&profile=1`}>Edit Profile</Link> : <button className="btn secondary" onClick={() => openEdit("update")} type="button">Edit Profile</button>}
              <button className="btn secondary" onClick={() => openEdit("identity")} type="button">Change Identity Details</button>
              <button
                className="btn secondary"
                onClick={() => {
                  setNextStatus(profile.student.status === "Active" ? "Inactive" : "Active");
                  setEffectiveDate(new Date().toISOString().slice(0, 10));
                  setStatusReason("");
                  setEditError("");
                  setStatusOpen(true);
                }}
                type="button"
              >
                {profile.student.status === "Active" ? "Deactivate" : "Reactivate"}
              </button>
              <button className="btn primary" onClick={() => setProfile(null)} type="button">Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {editOpen && profile ? (
        <div className="xml-modal-backdrop" onClick={() => (saving ? null : setEditOpen(false))}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Edit student">
            <div className="xml-modal-head">
              <div>
                <h2>{editMode === "identity" ? "Change Identity Details" : "Edit Profile"}</h2>
                <p>{profile.student.name} · {profile.student.admissionNo}</p>
              </div>
              <button aria-label="Close edit" className="icon-btn" onClick={() => setEditOpen(false)} type="button"><X size={18} /></button>
            </div>
            <form className="student-form form-modal-body" id="student-edit-form" onSubmit={submitEdit}>
              {editError ? <div className="form-message error">{editError}</div> : null}
              {editMode === "identity" ? (
                <div className="form-message saved">
                  <ShieldAlert size={14} /> Identity details change who the student is. The old value, new value and reason are recorded in the Activity Log.
                </div>
              ) : null}
              <div className="student-field-grid">
                {(editMode === "identity" ? SENSITIVE_FIELDS : EDITABLE_FIELDS)
                  ? Object.entries(editMode === "identity" ? SENSITIVE_FIELDS : EDITABLE_FIELDS).map(([column, label]) => (
                    <label key={column} className={column === "address" || column === "medical_conditions" ? "wide-field" : undefined}>
                      <span>{label}</span>
                      {column === "date_of_birth" ? (
                        <input onChange={(e) => setDraft((d) => ({ ...d, [column]: e.target.value }))} type="date" value={draft[column] ?? ""} />
                      ) : column === "medical_conditions" || column === "assistance_notes" ? (
                        <textarea onChange={(e) => setDraft((d) => ({ ...d, [column]: e.target.value }))} rows={2} value={draft[column] ?? ""} />
                      ) : (
                        <input onChange={(e) => setDraft((d) => ({ ...d, [column]: e.target.value }))} value={draft[column] ?? ""} />
                      )}
                    </label>
                  ))
                  : null}
                <label className="wide-field">
                  <span>Reason {editMode === "identity" ? "*" : "(optional, recorded either way)"}</span>
                  <textarea onChange={(e) => setReason(e.target.value)} rows={2} value={reason} placeholder="Why is this change being made?" />
                </label>
              </div>
              {editMode === "update" ? (
                <p className="form-hint"><Lock size={13} /> {LOCKED_FIELDS.grade}, {LOCKED_FIELDS.section} and {LOCKED_FIELDS.roll_number} are not editable here — {LOCKED_REASON}</p>
              ) : null}
            </form>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" disabled={saving} onClick={() => setEditOpen(false)} type="button">Cancel</button>
              <button className="btn primary" disabled={saving} form="student-edit-form" type="submit">{saving ? "Saving..." : "Save Changes"}</button>
            </div>
          </div>
        </div>
      ) : null}

      {statusOpen && profile ? (
        <div className="xml-modal-backdrop" onClick={() => (saving ? null : setStatusOpen(false))}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Change student status">
            <div className="xml-modal-head">
              <div>
                <h2>{nextStatus === "Active" ? "Reactivate Student" : "Deactivate Student"}</h2>
                <p>{profile.student.name} · {profile.student.admissionNo}</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setStatusOpen(false)} type="button"><X size={18} /></button>
            </div>
            <form className="student-form form-modal-body" id="student-status-form" onSubmit={submitStatus}>
              {editError ? <div className="form-message error">{editError}</div> : null}
              <div className="student-field-grid">
                <label><span>New Status</span>
                  <select onChange={(e) => setNextStatus(e.target.value)} value={nextStatus}>
                    {STUDENT_STATUSES.map((s) => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label><span>Effective Date</span><input onChange={(e) => setEffectiveDate(e.target.value)} type="date" value={effectiveDate} /></label>
                <label className="wide-field"><span>Reason *</span><textarea onChange={(e) => setStatusReason(e.target.value)} rows={3} value={statusReason} placeholder="Why is this status change being made?" /></label>
              </div>
              <div className="form-message saved">
                No record is deleted. Fees, attendance, results and the enrollment history stay available exactly as they are.
              </div>
            </form>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" disabled={saving} onClick={() => setStatusOpen(false)} type="button">Cancel</button>
              <button className="btn primary" disabled={saving} form="student-status-form" type="submit">{saving ? "Saving..." : "Confirm"}</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

