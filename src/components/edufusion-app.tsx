"use client";

import Image from "next/image";
import Link from "next/link";
import type { ChangeEvent, FormEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BookOpen,
  Camera,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  Filter,
  GraduationCap,
  Hash,
  Menu,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { chartData, navItems, PageSpec, Panel, portalNav, Row, Tone } from "@/lib/data";
import SchoolIdCard, { type IdCardStudent } from "@/components/school-id-card";
import PrintButton from "@/components/print-button";

const tones: Tone[] = ["teal", "blue", "green", "purple", "orange", "red"];

type StudentRecord = { name: string; id: string; grade: string; section: string; status: string; father: string; profilePhoto?: string };
type TransferTcRecord = { admissionNo: string; studentName: string; grade: string; section: string; actionType: "Transfer" | "TC"; actionDate: string; destinationSchool: string | null; reason: string | null };

const admissionDefaults = {
  admissionNo: "",
  applicationNo: "",
  firstName: "John",
  profilePhoto: "",
  middleName: "",
  lastName: "Doe",
  dateOfBirth: "2015-01-01",
  gender: "Male",
  bloodGroup: "O+",
  grNumber: "",
  nationality: "Pakistan",
  placeOfBirth: "Karachi",
  religion: "Islam",
  maritalStatus: "Single",
  status: "Active",
  medium: "English",
  shift: "First",
  startDate: "2026-09-18",
  className: "",
  section: "A",
  admissionDate: "2026-09-18",
  admissionType: "Regular",
  previousSchool: "",
  rollNumber: "",
  address: "",
  birthCertificate: "",
  previousResult: "",
  fatherFirstName: "",
  fatherMiddleName: "",
  fatherLastName: "",
  cnicNumber: "",
  mobileNumber: "",
  parentEmail: "",
  motherFirstName: "",
  motherMobileNumber: "",
  motherOccupation: "",
  residentialAddress: "",
  emergencyContact: "",
  relationship: "Father",
};

export default function EduFusionApp({ page }: { page: PageSpec }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filteredPage = useMemo(() => filterPage(page, query), [page, query]);
  const actionHref = getActionHref(page);

  return (
    <div className="min-h-screen bg-[var(--app-bg)] text-[var(--navy)]">
      <div className="brand-strip">
        <div className="brand-lockup">
          <Logo />
          <div className="brand-name">EduFusion <span>Suite</span></div>
          <div className="tagline">One Platform. Every Learner. A Brighter Tomorrow.</div>
        </div>
        <div className="desktop-only top-links">
          <span>School Management</span>
          <span>Learning Management</span>
          <span>A Smarter Future</span>
        </div>
        <div className="script-mark">Education<br />Without Limits</div>
      </div>

      <div className="app-shell">
        <aside className={`sidebar ${drawerOpen ? "is-open" : ""}`}>
          <div className="sidebar-head">
            <Logo compact />
            <strong>EduFusion Suite</strong>
            <button aria-label="Close navigation" className="icon-btn mobile-only" onClick={() => setDrawerOpen(false)}>
              <X size={18} />
            </button>
          </div>
          <nav className="nav-list" aria-label="Primary navigation">
            {(page.role === "admin" ? navItems : portalNav[page.role].map((label) => ({ href: page.path, label, icon: BookOpen }))).map((item) => {
              const Icon = item.icon;
              const active = item.label === page.active;
              return (
                <Link className={`nav-item ${active ? "active" : ""}`} href={item.href} key={item.label}>
                  <Icon size={16} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
          <div className="sidebar-user">
            <div className="avatar">AU</div>
            <div>
              <span>Good morning,</span>
              <strong>{page.role === "admin" ? "Admin User" : page.role === "teacher" ? "Teacher User" : page.role === "student" ? "Student User" : "Parent User"}</strong>
            </div>
          </div>
        </aside>

        <main className="main-area">
          <Topbar query={query} setQuery={setQuery} onMenu={() => setDrawerOpen(true)} />
          {page.path === "/students/all" ? (
            <StudentRecordsView page={page} />
          ) : page.path === "/students/promotion" ? (
            <StudentPromotionView page={page} />
          ) : page.path === "/students/transfer-tc" ? (
            <StudentTransferTcView page={page} />
          ) : page.path === "/students/id-cards" ? (
            <StudentIdCardsView page={page} />
          ) : page.path === "/students/aarav-sharma" ? (
            <StudentProfileView page={page} />
          ) : (
            <>
          <section className="page-head">
            <div>
              <p className="eyebrow">{page.module}</p>
              <h1>{page.title}</h1>
              <p>{page.subtitle}</p>
            </div>
            <div className="head-actions">
              <button className="btn secondary"><Download size={15} />Export</button>
              {page.action && actionHref ? (
                <Link className="btn primary" href={actionHref}>{page.action.startsWith("+") ? <Plus size={15} /> : <ShieldCheck size={15} />}{page.action}</Link>
              ) : null}
              {page.path === "/admissions/new" ? (
                <button className="btn primary" form="admission-form" type="submit"><ShieldCheck size={15} />Save & Continue</button>
              ) : null}
              {page.action && !actionHref && page.path !== "/admissions/new" ? (
                <button className="btn primary">{page.action.startsWith("+") ? <Plus size={15} /> : <ShieldCheck size={15} />}{page.action}</button>
              ) : null}
            </div>
          </section>

          {page.tabs?.length ? (
            <div className="tabs" role="tablist" aria-label={`${page.title} sections`}>
              {page.tabs.map((tab, index) => <button className={index === 0 ? "active" : ""} key={tab}>{tab}</button>)}
            </div>
          ) : null}

          <section className="metric-grid" aria-label="Summary metrics">
            {filteredPage.metrics.map((metric) => (
              <article className={`metric tone-${metric.tone}`} key={metric.label}>
                <div className="metric-icon"><CalendarDays size={18} /></div>
                <span>{metric.label}</span>
                <strong>{metric.value}</strong>
                <small>{metric.detail}</small>
              </article>
            ))}
          </section>

          <section className="content-grid">
            {filteredPage.panels.map((panel) => <PanelView panel={panel} key={panel.title} />)}
          </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function StudentIdCardsView({ page }: { page: PageSpec }) {
  const fallbackRecords = useMemo(() => buildStudentRecords([{ name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" }, { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" }, { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" }]), []);
  const [records, setRecords] = useState<StudentRecord[]>(fallbackRecords);
  const [selected, setSelected] = useState<string[]>([]);
  const [settings, setSettings] = useState({ design: "Classic", school: "EduFusion Suite", session: "2026 - 2027", issueDate: "2026-09-18", validUntil: "2027-09-18", principal: "Admin User" });
  const selectedRows = records.filter((row) => selected.includes(row.id));
  const allSelected = records.length > 0 && selectedRows.length === records.length;

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setRecords(rows.length ? rows : fallbackRecords))
      .catch(() => setRecords(fallbackRecords));
  }, [fallbackRecords]);

  const update = (key: keyof typeof settings, value: string) => setSettings((current) => ({ ...current, [key]: value }));
  const toggleStudent = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected(allSelected ? [] : records.map((row) => row.id));
  const cards = selectedRows.length ? selectedRows : records;

  return (
    <section className="promotion-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <Link className="btn secondary" href="/students"><ChevronDown size={15} />Back to Students</Link>
          <PrintButton />
        </div>
      </section>

      <section className="metric-grid" aria-label="ID card summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon"><BookOpen size={18} /></div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? records.length : index === 1 ? selectedRows.length : metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      <section className="promotion-workspace">
        <article className="advanced-search promotion-controls no-print">
          <div className="advanced-search-head">
            <h2><BookOpen size={23} />ID Card Setup</h2>
            <span className="records-total"><Users size={15} />Selected: {selectedRows.length || records.length}</span>
          </div>
          <div className="records-filter-grid">
            <label><span>Design</span><select value={settings.design} onChange={(event) => update("design", event.target.value)}><option>Classic</option><option>Modern</option><option>Compact</option></select></label>
            <label><span>School Name</span><input value={settings.school} onChange={(event) => update("school", event.target.value)} /></label>
            <label><span>Session</span><input value={settings.session} onChange={(event) => update("session", event.target.value)} /></label>
            <label><span>Principal</span><input value={settings.principal} onChange={(event) => update("principal", event.target.value)} /></label>
            <label><span>Issue Date</span><input type="date" value={settings.issueDate} onChange={(event) => update("issueDate", event.target.value)} /></label>
            <label><span>Valid Until</span><input type="date" value={settings.validUntil} onChange={(event) => update("validUntil", event.target.value)} /></label>
          </div>
        </article>

        <article className="records-table-card no-print">
          <div className="promotion-table-head">
            <div>
              <h2>Select Students</h2>
              <p>Select students to create ID cards. Leave empty to preview all students.</p>
            </div>
            <button className="btn secondary" type="button" onClick={toggleAll}>{allSelected ? "Clear All" : "Select All"}</button>
          </div>
          <div className="records-table">
            <div className="records-row promotion-row records-row-head">
              <span>#</span><span>Student</span><span>Class</span><span>GR No.</span><span>Status</span><span>Select</span>
            </div>
            {records.map((row, index) => (
              <div className="records-row promotion-row" key={row.id}>
                <span>{index + 1}</span>
                <span className="record-student"><StudentAvatar photo={row.profilePhoto} /><span><strong>{row.name}</strong><small>{row.id}</small></span></span>
                <span>{row.grade} - {row.section}</span>
                <span><b className="gr-chip">GR-{row.id.replace(/\D/g, "").slice(-5)}</b></span>
                <span><b className={`status ${statusClass(row.status)}`}>{row.status}</b></span>
                <span className="id-row-actions">
                  <input checked={selected.includes(row.id)} type="checkbox" aria-label={`Select ${row.name}`} onChange={() => toggleStudent(row.id)} />
                  <Link aria-label={`Print ID card for ${row.name}`} className="row-print" href={`/students/${encodeURIComponent(row.id)}/id-card`}><Printer size={14} /></Link>
                </span>
              </div>
            ))}
          </div>
        </article>

        <article className="id-card-sheet">
          <div className="promotion-table-head no-print">
            <div>
              <h2>ID Card Preview</h2>
              <p>{cards.length} card(s), {settings.design} design.</p>
            </div>
            <PrintButton label="Print Cards" />
          </div>
          <div className="id-card-grid">
            {cards.map((student) => <IdCard key={student.id} settings={settings} student={student} />)}
          </div>
        </article>
      </section>
    </section>
  );
}

function IdCard({ settings, student }: { settings: { design: string; school: string; session: string; issueDate: string; validUntil: string; principal: string }; student: StudentRecord }) {
  const cardStudent: IdCardStudent = {
    name: student.name,
    id: student.id,
    grade: student.grade,
    section: student.section,
    status: student.status,
    father: student.father,
    photoUrl: student.profilePhoto,
  };

  return <SchoolIdCard settings={settings} student={cardStudent} />;
}

function StudentProfileView({ page }: { page: PageSpec }) {
  const [activeTab, setActiveTab] = useState(page.tabs?.[0] ?? "Personal Info");
  const panels = profilePanels(activeTab, page.panels);

  return (
    <>
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <button className="btn secondary"><Download size={15} />Export</button>
          <Link className="btn primary" href="/admissions/new?edit=EF2026001"><ShieldCheck size={15} />Edit Profile</Link>
        </div>
      </section>

      <div className="tabs" role="tablist" aria-label={`${page.title} sections`}>
        {page.tabs?.map((tab) => (
          <button aria-selected={activeTab === tab} className={activeTab === tab ? "active" : ""} key={tab} role="tab" type="button" onClick={() => setActiveTab(tab)}>
            {tab}
          </button>
        ))}
      </div>

      <section className="metric-grid" aria-label="Summary metrics">
        {page.metrics.map((metric) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon"><CalendarDays size={18} /></div>
            <span>{metric.label}</span>
            <strong>{metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      <section className="content-grid">
        {panels.map((panel) => <PanelView panel={panel} key={panel.title} />)}
      </section>
    </>
  );
}

function profilePanels(tab: string, personalPanels: Panel[]): Panel[] {
  const panels: Record<string, Panel[]> = {
    "Personal Info": personalPanels,
    Guardians: [
      { title: "Guardian Information", kind: "table", rows: [{ name: "Rajesh Sharma", relationship: "Father", phone: "+91 98765 43210", email: "rajesh@example.com", occupation: "Engineer" }, { name: "Neha Sharma", relationship: "Mother", phone: "+91 91234 56789", email: "neha@example.com", occupation: "Teacher" }] },
      { title: "Emergency Contact", kind: "table", rows: [{ name: "Neha Sharma", relationship: "Mother", phone: "+91 98765 43210", alternatePhone: "+91 91234 56789" }] },
    ],
    Documents: [
      { title: "Student Documents", kind: "table", rows: [{ document: "Birth Certificate", uploadedOn: "01 Apr 2023", status: "Verified" }, { document: "Previous Result", uploadedOn: "01 Apr 2023", status: "Verified" }, { document: "Photo ID", uploadedOn: "03 Apr 2023", status: "Pending" }] },
      { title: "Required Uploads", kind: "cards", items: ["Birth Certificate", "Transfer Certificate", "Previous Result", "Guardian CNIC"] },
    ],
    Attendance: [
      { title: "Attendance Summary", kind: "table", rows: [{ month: "August", present: "22", absent: "2", leave: "1", percentage: "92%" }, { month: "July", present: "24", absent: "1", leave: "0", percentage: "96%" }] },
      { title: "Recent Attendance", kind: "table", rows: [{ date: "12 Aug 2026", status: "Present", remarks: "-" }, { date: "11 Aug 2026", status: "Present", remarks: "-" }, { date: "10 Aug 2026", status: "Absent", remarks: "Fever" }] },
    ],
    Fees: [
      { title: "Fee Ledger", kind: "table", rows: [{ item: "Term 1 Tuition Fee", amount: "Rs 25,000", paid: "Rs 25,000", balance: "Rs 0", status: "Paid" }, { item: "Term 2 Tuition Fee", amount: "Rs 25,000", paid: "Rs 2,000", balance: "Rs 23,000", status: "Overdue" }] },
      { title: "Payment History", kind: "table", rows: [{ receipt: "RCPT-1021", date: "01 Aug 2026", amount: "Rs 25,000", mode: "Online" }, { receipt: "RCPT-0988", date: "10 Apr 2026", amount: "Rs 20,000", mode: "Cash" }] },
    ],
    "Academic History": [
      { title: "Academic Performance", kind: "table", rows: [{ term: "Term 1", grade: "A", percentage: "88%", rank: "4" }, { term: "Term 2", grade: "A", percentage: "91%", rank: "3" }] },
      { title: "Subject Marks", kind: "table", rows: [{ subject: "Mathematics", marks: "92", grade: "A" }, { subject: "Science", marks: "89", grade: "A" }, { subject: "English", marks: "85", grade: "B+" }] },
    ],
  };

  return panels[tab] ?? personalPanels;
}

function StudentTransferTcView({ page }: { page: PageSpec }) {
  const fallbackRecords = useMemo(() => buildStudentRecords([{ name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" }, { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" }, { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" }]), []);
  const [records, setRecords] = useState<StudentRecord[]>(fallbackRecords);
  const [recent, setRecent] = useState<TransferTcRecord[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [form, setForm] = useState({ actionType: "Transfer", actionDate: "2026-09-18", destinationSchool: "", reason: "" });
  const [message, setMessage] = useState<{ status: "saved" | "error" | "saving"; text: string } | null>(null);
  const activeRows = records.filter((row) => row.status === "Active");
  const selectedRows = activeRows.filter((row) => selected.includes(row.id));
  const allSelected = activeRows.length > 0 && selectedRows.length === activeRows.length;

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setRecords(rows.length ? rows : fallbackRecords))
      .catch(() => setRecords(fallbackRecords));
    fetch("/api/transfer-tc")
      .then((response) => response.ok ? response.json() : [])
      .then((rows: TransferTcRecord[]) => setRecent(rows))
      .catch(() => setRecent([]));
  }, [fallbackRecords]);

  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const toggleStudent = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected(allSelected ? [] : activeRows.map((row) => row.id));
  const submitAction = async () => {
    if (!selected.length) {
      setMessage({ status: "error", text: "Select at least one student." });
      return;
    }
    setMessage({ status: "saving", text: "Saving Transfer / TC..." });
    const response = await fetch("/api/transfer-tc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, studentIds: selected }),
    });
    const result = await response.json();
    if (!response.ok) {
      setMessage({ status: "error", text: result.error ?? "Transfer / TC could not be saved." });
      return;
    }
    setRecords((current) => current.map((row) => selected.includes(row.id) ? { ...row, status: "Transferred" } : row));
    setSelected([]);
    setMessage({ status: "saved", text: `${result.updated} student record(s) updated.` });
    fetch("/api/transfer-tc")
      .then((reload) => reload.ok ? reload.json() : [])
      .then((rows: TransferTcRecord[]) => setRecent(rows))
      .catch(() => undefined);
  };

  return (
    <section className="promotion-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <Link className="btn secondary" href="/students"><ChevronDown size={15} />Back to Students</Link>
          <button className="btn primary" disabled={!selected.length || message?.status === "saving"} type="button" onClick={submitAction}><ShieldCheck size={15} />Submit</button>
        </div>
      </section>

      <section className="metric-grid" aria-label="Transfer and TC summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon"><Users size={18} /></div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? activeRows.length : index === 1 ? recent.filter((row) => row.actionType === "Transfer").length : index === 2 ? recent.filter((row) => row.actionType === "TC").length : metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      <section className="promotion-workspace">
        <article className="advanced-search promotion-controls">
          <div className="advanced-search-head">
            <h2><ShieldCheck size={23} />Transfer / TC Setup</h2>
            <span className="records-total"><Users size={15} />Selected: {selectedRows.length}</span>
          </div>
          {message ? <div className={`form-message ${message.status}`}>{message.text}</div> : null}
          <div className="records-filter-grid">
            <label><span>Action</span><select value={form.actionType} onChange={(event) => update("actionType", event.target.value)}><option>Transfer</option><option>TC</option></select></label>
            <label><span>Action Date</span><input type="date" value={form.actionDate} onChange={(event) => update("actionDate", event.target.value)} /></label>
            <label><span>New School / Destination</span><input value={form.destinationSchool} onChange={(event) => update("destinationSchool", event.target.value)} placeholder="Destination school" /></label>
            <label><span>Reason</span><input value={form.reason} onChange={(event) => update("reason", event.target.value)} placeholder="Parent request, relocation..." /></label>
          </div>
        </article>

        <article className="records-table-card">
          <div className="promotion-table-head">
            <div>
              <h2>Student List</h2>
              <p>Select students, choose Transfer or TC, then submit.</p>
            </div>
            <button className="btn secondary" type="button" onClick={toggleAll}>{allSelected ? "Clear All" : "Select All"}</button>
          </div>
          <div className="records-table">
            <div className="records-row promotion-row records-row-head">
              <span>#</span><span>Student</span><span>Class</span><span>Status</span><span>Action</span><span>Select</span>
            </div>
            {activeRows.map((row, index) => (
              <div className="records-row promotion-row" key={row.id}>
                <span>{index + 1}</span>
                <span className="record-student"><StudentAvatar photo={row.profilePhoto} /><span><strong>{row.name}</strong><small>{row.id}</small></span></span>
                <span>{row.grade} - {row.section}</span>
                <span><b className="status ok">{row.status}</b></span>
                <span><b className="class-chip">{form.actionType}</b></span>
                <span><input checked={selected.includes(row.id)} type="checkbox" aria-label={`Select ${row.name}`} onChange={() => toggleStudent(row.id)} /></span>
              </div>
            ))}
          </div>
        </article>

        <article className="records-table-card">
          <div className="promotion-table-head">
            <div>
              <h2>Recent Transfer / TC</h2>
              <p>Latest submitted transfer and certificate records.</p>
            </div>
          </div>
          <DataTable rows={recent.map((row) => ({ student: row.studentName, admissionNo: row.admissionNo, class: `${row.grade} - ${row.section}`, action: row.actionType, date: row.actionDate, destination: row.destinationSchool ?? "-", reason: row.reason ?? "-" }))} />
        </article>
      </section>
    </section>
  );
}

function StudentPromotionView({ page }: { page: PageSpec }) {
  const fallbackRecords = useMemo(() => buildStudentRecords([{ name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" }, { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" }, { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" }]), []);
  const [records, setRecords] = useState<StudentRecord[]>(fallbackRecords);
  const [filters, setFilters] = useState({ year: "2026 - 2027", fromGrade: "", section: "", toGrade: "Next Class", targetYear: "2027 - 2028" });
  const [selected, setSelected] = useState<string[]>([]);
  const [promoted, setPromoted] = useState<string[]>([]);
  const visibleRows = records.filter((row) => (!filters.fromGrade || row.grade === filters.fromGrade) && (!filters.section || row.section === filters.section) && row.status === "Active");
  const selectedRows = visibleRows.filter((row) => selected.includes(row.id));
  const allVisibleSelected = visibleRows.length > 0 && selectedRows.length === visibleRows.length;

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setRecords(rows.length ? rows : fallbackRecords))
      .catch(() => setRecords(fallbackRecords));
  }, [fallbackRecords]);

  const update = (key: keyof typeof filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const toggleStudent = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected(allVisibleSelected ? [] : visibleRows.filter((row) => !promoted.includes(row.id)).map((row) => row.id));
  const promoteSelected = () => {
    setPromoted((current) => Array.from(new Set([...current, ...selected])));
    setSelected([]);
  };

  return (
    <section className="promotion-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <Link className="btn secondary" href="/students"><ChevronDown size={15} />Back to Students</Link>
          <button className="btn primary" disabled={!selected.length} type="button" onClick={promoteSelected}><RefreshCw size={15} />Promote Selected</button>
        </div>
      </section>

      <section className="metric-grid" aria-label="Promotion summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon"><GraduationCap size={18} /></div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? visibleRows.length : index === 2 ? promoted.length : metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      <section className="promotion-workspace">
        <article className="advanced-search promotion-controls">
          <div className="advanced-search-head">
            <h2><RefreshCw size={23} />Promotion Setup</h2>
            <span className="records-total"><Users size={15} />Selected: {selectedRows.length}</span>
          </div>
          <div className="records-filter-grid">
            <label><span>Current Year</span><select value={filters.year} onChange={(event) => update("year", event.target.value)}><option>2026 - 2027</option><option>2025 - 2026</option></select></label>
            <label><span>From Class</span><select value={filters.fromGrade} onChange={(event) => update("fromGrade", event.target.value)}><option value="">All Classes</option>{Array.from(new Set(records.map((row) => row.grade))).map((grade) => <option key={grade}>{grade}</option>)}</select></label>
            <label><span>Section</span><select value={filters.section} onChange={(event) => update("section", event.target.value)}><option value="">All Sections</option>{Array.from(new Set(records.map((row) => row.section))).map((section) => <option key={section}>{section}</option>)}</select></label>
            <label><span>Promote To</span><select value={filters.toGrade} onChange={(event) => update("toGrade", event.target.value)}><option>Next Class</option><option>Same Class</option><option>Alumni</option></select></label>
          </div>
        </article>

        <article className="records-table-card">
          <div className="promotion-table-head">
            <div>
              <h2>Promotion Sheet</h2>
              <p>Review students, select eligible records, then promote to {filters.targetYear}.</p>
            </div>
            <button className="btn secondary" type="button" onClick={toggleAll}>{allVisibleSelected ? "Clear All" : "Select All"}</button>
          </div>
          <div className="records-table">
            <div className="records-row promotion-row records-row-head">
              <span>#</span><span>Student</span><span>Current</span><span>Next</span><span>Eligibility</span><span>Action</span>
            </div>
            {visibleRows.map((row, index) => {
              const isPromoted = promoted.includes(row.id);
              return (
                <div className="records-row promotion-row" key={row.id}>
                  <span>{index + 1}</span>
                  <span className="record-student"><StudentAvatar photo={row.profilePhoto} /><span><strong>{row.name}</strong><small>{row.id}</small></span></span>
                  <span>{row.grade} - {row.section}</span>
                  <span><b className="class-chip">{filters.toGrade === "Next Class" ? nextGrade(row.grade) : filters.toGrade}</b></span>
                  <span><b className={`status ${isPromoted ? "ok" : "info"}`}>{isPromoted ? "Promoted" : "Eligible"}</b></span>
                  <span><input checked={selected.includes(row.id)} disabled={isPromoted} type="checkbox" aria-label={`Select ${row.name}`} onChange={() => toggleStudent(row.id)} /></span>
                </div>
              );
            })}
          </div>
        </article>
      </section>
    </section>
  );
}

function StudentRecordsView({ page }: { page: PageSpec }) {
  const rows = (page.panels.find((panel) => panel.kind === "table")?.rows ?? []);
  const records = buildStudentRecords(rows);
  const [totalStudents, setTotalStudents] = useState(records.length);

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setTotalStudents(rows.length))
      .catch(() => setTotalStudents(records.length));
  }, [records.length]);

  return (
    <section className="records-page">
      <header className="records-head">
        <div>
          <h1><Users size={30} />Student Records</h1>
          <p>View, search, and manage all student records.</p>
        </div>
        <div className="records-total"><Users size={15} />Total Students: {totalStudents}</div>
      </header>
      <StudentRecordsWorkspace records={records} />
    </section>
  );
}

function StudentRecordsWorkspace({ records, compact = false }: { records: StudentRecord[]; compact?: boolean }) {
  const [dbRecords, setDbRecords] = useState<StudentRecord[]>(records);
  const [draftFilters, setDraftFilters] = useState({ gr: "", grade: "", name: "", father: "", status: "Active", year: "This Year" });
  const [filters, setFilters] = useState(draftFilters);
  const sourceRecords = compact ? records : dbRecords;
  const filteredRows = sourceRecords.filter((row) => {
    const matchesGr = !filters.gr || row.id.toLowerCase().includes(filters.gr.toLowerCase());
    const matchesGrade = !filters.grade || row.grade === filters.grade;
    const matchesName = !filters.name || row.name.toLowerCase().includes(filters.name.toLowerCase());
    const matchesFather = !filters.father || row.father.toLowerCase().includes(filters.father.toLowerCase());
    const matchesStatus = !filters.status || row.status === filters.status;
    return matchesGr && matchesGrade && matchesName && matchesFather && matchesStatus;
  });

  const update = (key: keyof typeof draftFilters, value: string) => setDraftFilters((current) => ({ ...current, [key]: value }));
  const applySearch = () => setFilters(draftFilters);
  const reset = () => {
    const clean = { gr: "", grade: "", name: "", father: "", status: "Active", year: "This Year" };
    setDraftFilters(clean);
    setFilters(clean);
  };

  const exportRows = (format: "excel" | "pdf") => {
    const rows = filteredRows.map((row, index) => [index + 1, row.id, row.name, row.grade, row.section, row.father, row.status]);
    const headers = ["#", "G.R No.", "Student Name", "Class", "Section", "Father's Name", "Status"];
    const table = `<table><thead><tr>${headers.map((item) => `<th>${escapeHtml(item)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    if (format === "excel") {
      downloadFile("student-records.xls", "application/vnd.ms-excel", table);
      return;
    }
    const popup = window.open("", "_blank");
    popup?.document.write(`<title>Student Records</title><style>body{font-family:Arial,sans-serif;padding:24px}table{border-collapse:collapse;width:100%}th{background:#0f766e;color:white}td,th{border:1px solid #ddd;padding:8px;text-align:left}</style><h1>Student Records</h1>${table}`);
    popup?.document.close();
    popup?.print();
  };

  useEffect(() => {
    if (compact) return;
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setDbRecords(rows))
      .catch(() => setDbRecords(records));
  }, [compact, records]);

  return (
    <div className={compact ? "records-workspace compact" : "records-workspace"}>
      <section className="advanced-search">
        <div className="advanced-search-head">
          <h2><Search size={23} />Advanced Search</h2>
          <button className="filter-pill" type="button"><Filter size={15} />Toggle Filters</button>
        </div>

        <div className="records-filter-grid">
          <label>
            <span>G.R Number</span>
            <div><Hash size={15} /><input value={draftFilters.gr} onChange={(event) => update("gr", event.target.value)} placeholder="Enter GR No." /></div>
          </label>
          <label>
            <span>Class</span>
            <select value={draftFilters.grade} onChange={(event) => update("grade", event.target.value)}>
              <option value="">All Classes</option>
              {Array.from(new Set(sourceRecords.map((row) => row.grade))).map((grade) => <option key={grade}>{grade}</option>)}
            </select>
          </label>
          <label>
            <span>Student Name</span>
            <div><User size={15} /><input value={draftFilters.name} onChange={(event) => update("name", event.target.value)} placeholder="Search name..." /></div>
          </label>
          <label>
            <span>Father&apos;s Name</span>
            <div><Users size={15} /><input value={draftFilters.father} onChange={(event) => update("father", event.target.value)} placeholder="Search father..." /></div>
          </label>
        </div>

        <div className="records-filter-actions">
          {["Active", "Passed Out", "Left", "This Year"].map((item) => (
            <button
              className={(draftFilters.status === item || draftFilters.year === item) ? "active" : ""}
              key={item}
              type="button"
              onClick={() => item === "This Year" ? update("year", item) : update("status", item)}
            >
              <CheckCircle2 size={14} />{item}
            </button>
          ))}
          <span />
          <button className="btn secondary" type="button" onClick={reset}>Reset</button>
          <button className="btn primary" type="button" onClick={applySearch}><Search size={15} />Search Records</button>
          <button className="btn primary export" type="button" onClick={() => exportRows("excel")}><Download size={15} />Excel</button>
          <button className="btn primary export" type="button" onClick={() => exportRows("pdf")}><Download size={15} />PDF</button>
        </div>
      </section>

      <section className="records-table-card">
        <div className="records-table">
          <div className="records-row records-row-head">
            <span>#</span>
            <span>G.R No.</span>
            <span>Student Details</span>
            <span>Class Info</span>
            <span>Father&apos;s Name</span>
            <span>Actions</span>
          </div>
          {filteredRows.map((row, index) => (
            <div className="records-row" key={row.id}>
              <span>{index + 1}</span>
              <span><b className="gr-chip">GR-{row.id.replace(/\D/g, "").slice(-5)}</b></span>
              <span className="record-student">
                <StudentAvatar photo={row.profilePhoto} />
                <span><strong>{row.name}</strong><small>ID: {row.id.replace(/\D/g, "")}</small></span>
              </span>
              <span><b className="class-chip">{row.grade.replace("Grade ", "")}</b></span>
              <span>{row.father}</span>
              <span className="record-actions">
                <button aria-label={`View ${row.name}`}><Eye size={15} /></button>
                <Link aria-label={`Edit ${row.name}`} href={`/admissions/new?edit=${encodeURIComponent(row.id)}`}><Pencil size={15} /></Link>
                <Link aria-label={`Print ID card for ${row.name}`} href={`/students/${encodeURIComponent(row.id)}/id-card`}><Printer size={15} /></Link>
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function StudentAvatar({ photo }: { photo?: string }) {
  const [failed, setFailed] = useState(false);
  const src = normalizePhotoSrc(photo);

  return (
    <span className="student-avatar">
      {src && !failed ? <Image alt="" className="avatar-photo" height={36} onError={() => setFailed(true)} src={src} unoptimized width={36} /> : <GraduationCap size={18} />}
    </span>
  );
}

function normalizePhotoSrc(photo?: string) {
  const src = photo?.trim();
  if (!src) return "";
  if (src.startsWith("data:image/") || src.startsWith("http") || src.startsWith("/")) return src;
  return `/${src}`;
}

function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`logo ${compact ? "compact" : ""}`} aria-hidden="true">
      <BookOpen size={compact ? 18 : 30} />
    </div>
  );
}

function Topbar({ query, setQuery, onMenu }: { query: string; setQuery: (query: string) => void; onMenu: () => void }) {
  return (
    <header className="topbar">
      <button className="icon-btn mobile-only" aria-label="Open navigation" onClick={onMenu}><Menu size={19} /></button>
      <label className="search-field">
        <Search size={16} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search students, classes, fees, etc... (Ctrl+K)" />
      </label>
      <div className="topbar-select desktop-only">Main Campus <ChevronDown size={14} /></div>
      <div className="topbar-select desktop-only">2026 - 2027 <ChevronDown size={14} /></div>
      <button className="icon-btn" aria-label="Notifications"><Bell size={18} /></button>
      <div className="top-user">
        <div className="avatar">AU</div>
        <div className="desktop-only">
          <strong>Admin User</strong>
          <span>Administrator</span>
        </div>
      </div>
    </header>
  );
}

function PanelView({ panel }: { panel: Panel }) {
  return (
    <article className={`panel ${panel.kind}`}>
      <div className="panel-head">
        <h2>{panel.title}</h2>
        <button className="ghost-btn"><Filter size={14} />View All</button>
      </div>
      {panel.title === "Students List" ? <StudentRecordsWorkspace records={buildStudentRecords(panel.rows ?? [])} compact /> : null}
      {panel.kind === "table" && panel.title !== "Students List" ? <DataTable rows={panel.rows ?? []} /> : null}
      {panel.kind === "cards" ? <CardGrid items={panel.items ?? []} /> : null}
      {panel.kind === "line" ? <LinePanel /> : null}
      {panel.kind === "bars" ? <BarsPanel items={panel.items ?? []} /> : null}
      {panel.kind === "timeline" ? <Timeline items={panel.items ?? []} /> : null}
      {panel.kind === "form" ? <FormPanel /> : null}
      {panel.kind === "schedule" ? <SchedulePanel /> : null}
    </article>
  );
}

function DataTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="empty">No matching records found.</div>;
  const columns = Object.keys(rows[0]);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th><input type="checkbox" aria-label="Select all rows" /></th>
            {columns.map((column) => <th key={column}>{label(column)}</th>)}
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${Object.values(row).join("-")}-${index}`}>
              <td><input type="checkbox" aria-label={`Select row ${index + 1}`} /></td>
              {columns.map((column) => (
                <td key={column}>
                  {column.toLowerCase().includes("status") || column.toLowerCase().includes("grade") ? <span className={`status ${statusClass(row[column])}`}>{row[column]}</span> : row[column]}
                </td>
              ))}
              <td><button className="icon-btn" aria-label="More row actions"><MoreHorizontal size={16} /></button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CardGrid({ items }: { items: string[] }) {
  return (
    <div className="card-grid">
      {items.map((item, index) => {
        const href = getCardHref(item);
        const content = (
          <>
            <span className={`mini-icon ${tones[index % 6]}`}><BookOpen size={17} /></span>
            <strong>{item}</strong>
            <small>{item.includes("-") ? "Track details" : "Open workspace"}</small>
          </>
        );
        return href ? (
          <Link className="action-card" href={href} key={item}>{content}</Link>
        ) : (
          <button className="action-card" key={item} type="button">{content}</button>
        );
      })}
    </div>
  );
}

function LinePanel() {
  return (
    <div className="chart" aria-label="Monthly trend chart">
      <ResponsiveContainer width="100%" height={230}>
        <AreaChart data={chartData}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} />
          <YAxis tickLine={false} axisLine={false} />
          <Tooltip />
          <Area type="monotone" dataKey="students" stroke="#06a6a9" fill="#ccfbf1" strokeWidth={3} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function BarsPanel({ items }: { items: string[] }) {
  const data = items.map((item) => {
    const match = item.match(/(.+)\s(\d+)$/);
    return { name: match?.[1] ?? item, value: Number(match?.[2] ?? 0) };
  });
  return (
    <div>
      <ResponsiveContainer width="100%" height={210}>
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} />
          <YAxis tickLine={false} axisLine={false} />
          <Tooltip />
          <Bar dataKey="value" fill="#0f766e" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <div className="bar-list">
        {data.map((row) => (
          <div key={row.name}>
            <span>{row.name}</span>
            <progress value={row.value} max={Math.max(...data.map((item) => item.value), 100)} />
            <strong>{row.value}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

function Timeline({ items }: { items: string[] }) {
  return (
    <ol className="timeline-list">
      {items.map((item) => (
        <li key={item}>
          <span />
          <p>{item}</p>
        </li>
      ))}
    </ol>
  );
}

function FormPanel() {
  const searchParams = useSearchParams();
  const editAdmissionNo = searchParams.get("edit") ?? "";
  const [step, setStep] = useState<"student" | "guardian">("student");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [submitState, setSubmitState] = useState<{ status: "idle" | "saving" | "saved" | "error"; message: string }>({ status: "idle", message: "" });

  const values = { ...admissionDefaults, ...draft };
  const updateDraft = (event: ChangeEvent<HTMLFormElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) || !target.name) return;
    const value = target instanceof HTMLInputElement && target.type === "file" ? target.files?.[0]?.name ?? "" : target.value;
    setDraft((current) => ({ ...current, [target.name]: value }));
  };
  const submitAdmission = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitState({ status: "saving", message: "Saving admission..." });
    const response = await fetch("/api/admissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const result = await response.json();
    setSubmitState(response.ok ? { status: "saved", message: `${editAdmissionNo ? "Admission updated" : "Admission saved"}: ${result.admissionNo}` } : { status: "error", message: result.error ?? "Admission could not be saved." });
  };

  useEffect(() => {
    if (!editAdmissionNo) return;
    fetch(`/api/admissions?admissionNo=${encodeURIComponent(editAdmissionNo)}`)
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data: Record<string, string>) => {
        setDraft(data);
        setSubmitState({ status: "idle", message: "" });
      })
      .catch(() => setSubmitState({ status: "error", message: "Could not load this admission for editing." }));
  }, [editAdmissionNo]);

  return (
    <form className="student-form" id="admission-form" onChange={updateDraft} onSubmit={submitAdmission}>
      <div className="admission-switch" role="tablist" aria-label="Admission form sections">
        <button className={step === "student" ? "active" : ""} type="button" onClick={() => setStep("student")}><User size={16} />Student Information</button>
        <button className={step === "guardian" ? "active" : ""} type="button" onClick={() => setStep("guardian")}><Users size={17} />Guardian Details</button>
      </div>

      {submitState.message ? <div className={`form-message ${submitState.status}`}>{submitState.message}</div> : null}
      {step === "student" ? <StudentDetailsStep key={`student-${values.admissionNo}`} values={values} onPhotoCaptured={(photo) => setDraft((current) => ({ ...current, profilePhoto: photo }))} onNext={() => setStep("guardian")} /> : <GuardianDetailsStep key={`guardian-${values.admissionNo}`} saving={submitState.status === "saving"} values={values} onPrevious={() => setStep("student")} />}
    </form>
  );
}

function StudentDetailsStep({ values, onPhotoCaptured, onNext }: { values: typeof admissionDefaults; onPhotoCaptured: (name: string) => void; onNext: () => void }) {
  const [photoPreview, setPhotoPreview] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewPhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      setPhotoPreview("");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const image = String(reader.result ?? "");
      setPhotoPreview(image);
      onPhotoCaptured(image);
    };
    reader.readAsDataURL(file);
  };
  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOpen(false);
  };
  const openCamera = async () => {
    setCameraError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 0);
    } catch {
      setCameraError("Camera could not open. Check browser camera permission or connected webcam.");
    }
  };
  const capturePhoto = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL("image/png");
    setPhotoPreview(image);
    onPhotoCaptured(image);
    stopCamera();
  };

  useEffect(() => () => stopCamera(), []);

  return (
    <div className="student-step">
      <aside className="student-photo">
        <h3>Profile Photo</h3>
        <div className="student-photo-box">
          {photoPreview ? <span aria-label="Selected student profile" className="photo-preview" style={{ backgroundImage: `url(${photoPreview})` }} /> : <User size={78} />}
        </div>
        {values.profilePhoto ? <small>{values.profilePhoto}</small> : null}
        <input className="sr-only" id="profile-photo-upload" name="profilePhoto" accept="image/*" type="file" onChange={previewPhoto} />
        <label htmlFor="profile-photo-upload"><Upload size={15} />Upload</label>
        <button className="muted" type="button" onClick={openCamera}><Camera size={15} />Take Photo</button>
        {cameraError ? <small className="camera-error">{cameraError}</small> : null}
        {cameraOpen ? (
          <div className="camera-panel">
            <video ref={videoRef} autoPlay playsInline />
            <div>
              <button type="button" onClick={capturePhoto}>Capture</button>
              <button className="muted" type="button" onClick={stopCamera}>Cancel</button>
            </div>
          </div>
        ) : null}
      </aside>

      <div className="student-form-main">
        <section className="student-form-section">
          <h3>Basic Details</h3>
          <div className="student-field-grid">
            <label><span>First Name<b>*</b></span><input name="firstName" required defaultValue={values.firstName} /></label>
            <label><span>Middle Name</span><input name="middleName" defaultValue={values.middleName} placeholder="Middle Name" /></label>
            <label><span>Last Name<b>*</b></span><input name="lastName" required defaultValue={values.lastName} /></label>
            <label><span>Date of Birth<b>*</b></span><input name="dateOfBirth" required type="date" defaultValue={values.dateOfBirth} /></label>
            <label><span>Gender</span><select name="gender" defaultValue={values.gender}><option>Male</option><option>Female</option><option>Other</option></select></label>
            <label><span>Blood Group</span><select name="bloodGroup" defaultValue={values.bloodGroup}>{["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"].map((group) => <option key={group}>{group}</option>)}</select></label>
          </div>

          <button className="details-toggle" type="button"><ChevronDown size={16} />Show Additional Details</button>

          <div className="student-more-grid">
            <label><span>GR Number</span><input name="grNumber" defaultValue={values.grNumber} placeholder="Auto-generated" /></label>
            <label><span>Nationality<b>*</b></span><input name="nationality" required defaultValue={values.nationality} /></label>
            <label><span>Place of Birth</span><input name="placeOfBirth" defaultValue={values.placeOfBirth} /></label>
            <label><span>Religion</span><input name="religion" defaultValue={values.religion} /></label>
            <label><span>Marital Status</span><select name="maritalStatus" defaultValue={values.maritalStatus}><option>Single</option><option>Married</option></select></label>
            <label><span>Status</span><select name="status" defaultValue={values.status}><option>Active</option><option>Inactive</option><option>Transferred</option></select></label>
            <label><span>Medium</span><select name="medium" defaultValue={values.medium}><option>English</option><option>Urdu</option></select></label>
            <label><span>Shift</span><select name="shift" defaultValue={values.shift}><option>First</option><option>Second</option></select></label>
            <label><span>Start Date</span><input name="startDate" type="date" defaultValue={values.startDate} /></label>
          </div>
        </section>

        <section className="student-form-section">
          <h3>Academic Info</h3>
          <div className="student-field-grid">
            <label><span>Class<b>*</b></span><select name="className" required defaultValue={values.className}><option value="">Select Class</option>{["Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5", "Grade 6", "Grade 7", "Grade 8", "Grade 9", "Grade 10", "Grade 11", "Grade 12"].map((grade) => <option key={grade}>{grade}</option>)}</select></label>
            <label><span>Section<b>*</b></span><select name="section" required defaultValue={values.section}>{["A", "B", "C", "D"].map((section) => <option key={section}>{section}</option>)}</select></label>
            <label><span>Admission Date<b>*</b></span><input name="admissionDate" required type="date" defaultValue={values.admissionDate} /></label>
            <label><span>Admission Type</span><select name="admissionType" defaultValue={values.admissionType}><option>Regular</option><option>Transfer</option><option>Scholarship</option></select></label>
            <label><span>Previous School</span><input name="previousSchool" defaultValue={values.previousSchool} placeholder="Previous school name" /></label>
            <label><span>Roll Number</span><input name="rollNumber" defaultValue={values.rollNumber} placeholder="Auto-generated" /></label>
          </div>
        </section>

        <section className="student-form-section">
          <h3>Address & Documents</h3>
          <div className="student-field-grid">
            <label className="wide-field"><span>Address<b>*</b></span><input name="address" required defaultValue={values.address} placeholder="House no, street, city" /></label>
            <label><span>Birth Certificate</span><input name="birthCertificate" type="file" /></label>
            <label><span>Previous Result</span><input name="previousResult" type="file" /></label>
          </div>
        </section>

        <div className="student-form-actions">
          <Link className="btn secondary" href="/students">Cancel</Link>
          <button className="btn primary" type="button" onClick={onNext}>Next: Guardian Details</button>
        </div>
      </div>
    </div>
  );
}

function GuardianDetailsStep({ values, saving, onPrevious }: { values: typeof admissionDefaults; saving: boolean; onPrevious: () => void }) {
  return (
    <div className="guardian-step">
      <section className="student-form-section">
        <h3>Father&apos;s Information</h3>
        <div className="student-field-grid">
          <label><span>Father&apos;s First Name<b>*</b></span><input name="fatherFirstName" required defaultValue={values.fatherFirstName} /></label>
          <label><span>Father&apos;s Middle Name</span><input name="fatherMiddleName" defaultValue={values.fatherMiddleName} /></label>
          <label><span>Father&apos;s Last Name<b>*</b></span><input name="fatherLastName" required defaultValue={values.fatherLastName} /></label>
          <label><span>CNIC Number</span><input name="cnicNumber" defaultValue={values.cnicNumber} placeholder="42101-..." /></label>
          <label><span>Mobile Number</span><input name="mobileNumber" defaultValue={values.mobileNumber} placeholder="0300-..." /></label>
          <label><span>Email</span><input name="parentEmail" type="email" defaultValue={values.parentEmail} placeholder="parent@example.com" /></label>
        </div>
      </section>

      <section className="student-form-section">
        <h3>Mother&apos;s Information</h3>
        <div className="student-field-grid">
          <label><span>Mother&apos;s First Name</span><input name="motherFirstName" defaultValue={values.motherFirstName} /></label>
          <label><span>Mother&apos;s Mobile Number</span><input name="motherMobileNumber" defaultValue={values.motherMobileNumber} placeholder="0300-..." /></label>
          <label><span>Occupation</span><input name="motherOccupation" defaultValue={values.motherOccupation} placeholder="Occupation" /></label>
        </div>
      </section>

      <section className="student-form-section">
        <h3>Contact Details</h3>
        <div className="student-field-grid">
          <label className="full-field"><span>Residential Address<b>*</b></span><textarea name="residentialAddress" required defaultValue={values.residentialAddress} placeholder="Complete residential address" rows={4} /></label>
          <label><span>Emergency Contact</span><input name="emergencyContact" defaultValue={values.emergencyContact} placeholder="+92 321 7654321" /></label>
          <label><span>Relationship</span><select name="relationship" defaultValue={values.relationship}><option>Father</option><option>Mother</option><option>Guardian</option></select></label>
        </div>
      </section>

      <div className="student-form-actions split">
        <button className="btn secondary" type="button" onClick={onPrevious}>Previous</button>
        <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : "Submit Admission"}</button>
      </div>
    </div>
  );
}

function SchedulePanel() {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  const slots = ["8:00", "9:00", "10:00", "11:00", "12:00", "1:00", "2:00"];
  const subjects = ["Mathematics", "Science", "English", "Social Studies", "Arts", "Physical Ed"];
  return (
    <div className="schedule-grid">
      <div className="schedule-cell head">Time</div>
      {days.map((day) => <div className="schedule-cell head" key={day}>{day}</div>)}
      {slots.flatMap((slot, row) => [
        <div className="schedule-cell time" key={slot}>{slot}</div>,
        ...days.map((day, col) => <div className="schedule-cell lesson" key={`${slot}-${day}`}>{subjects[(row + col) % subjects.length]}<small>Room {101 + col}</small></div>),
      ])}
    </div>
  );
}

function filterPage(page: PageSpec, query: string): PageSpec {
  const clean = query.trim().toLowerCase();
  if (!clean) return page;
  return {
    ...page,
    panels: page.panels.map((panel) => {
      if (!panel.rows) return panel;
      return {
        ...panel,
        rows: panel.rows.filter((row) => Object.values(row).some((value) => value.toLowerCase().includes(clean))),
      };
    }),
  };
}

function getActionHref(page: PageSpec) {
  if (page.path.startsWith("/students") && page.action === "+ Add Student") return "/admissions/new";
  if (page.path === "/dashboard" && page.action === "Refresh") return "";
  return "";
}

function getCardHref(item: string) {
  const routes: Record<string, string> = {
    "All Students": "/students/all",
    "New Admission": "/admissions/new",
    "Student Promotion": "/students/promotion",
    "Transfer / TC": "/students/transfer-tc",
    "Student Profiles": "/students/aarav-sharma",
    "ID Cards": "/students/id-cards",
    "Fee Collection": "/finance",
    LMS: "/lms",
    Reports: "/reports",
    Admissions: "/admissions/new",
    "Classes & Sections": "/academics",
    Examinations: "/lms/gradebook",
  };
  return routes[item] ?? "";
}

function nextGrade(grade: string) {
  const number = Number(grade.match(/\d+/)?.[0] ?? 0);
  if (!number) return grade;
  return number >= 12 ? "Alumni" : `Grade ${number + 1}`;
}

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function escapeHtml(value: unknown) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function buildStudentRecords(rows: Row[]): StudentRecord[] {
  const fathers = ["Moti Lal", "Abdul Sattar", "Farhan", "Kanjee", "Nazeer Ahmed", "Saleem Khan"];
  return [
    ...rows.map((row, index): StudentRecord => ({
      name: row.name ?? "",
      id: row.id ?? "",
      grade: row.grade ?? "",
      section: row.section ?? "",
      status: row.status ?? "",
      father: fathers[index] ?? "Guardian",
      profilePhoto: row.profilePhoto,
    })),
    { name: "Bisham Kumar", id: "GR-29711", grade: "Grade 3", section: "A", status: "Passed Out", father: "Moti Lal" },
    { name: "Ali Asgher", id: "GR-20101", grade: "Grade 10", section: "B", status: "Left", father: "Nazeer Ahmed" },
  ];
}

function label(value: string) {
  return value.replace(/([A-Z])/g, " $1").replace(/^./, (char) => char.toUpperCase());
}

function statusClass(value: string) {
  const clean = value.toLowerCase();
  if (clean.includes("active") || clean.includes("paid") || clean.includes("present") || clean === "a") return "ok";
  if (clean.includes("pending") || clean.includes("low") || clean.includes("draft")) return "warn";
  if (clean.includes("overdue") || clean.includes("absent") || clean.includes("leave")) return "bad";
  return "info";
}
