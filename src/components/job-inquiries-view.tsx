"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { Archive, ArrowUpRight, BriefcaseBusiness, CalendarClock, FileText, Mail, Phone, Plus, RefreshCw, Settings, ShieldCheck, UserCheck, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffMiniBtn,
  StaffPanel,
  StaffRail,
  StaffSearch,
  StaffToast,
  staffStyles,
} from "@/components/staff-console-ui";

const STATUSES = ["New", "Shortlisted", "Interview", "Selected", "Rejected", "On Hold", "Staff Created"];
const SOURCES = ["Website", "Walk-In", "Referral", "LinkedIn", "Job Portal", "Email", "Other"];
type Application = {
  id: number; applicantNo: string; applicantName: string; phone: string; email: string; position: string;
  cvFilename: string; experience: string; qualification: string; source: string; campus: string;
  expectedSalary: string; availability: string; status: string; interviewer: string; interviewAt: string;
  interviewNotes: string; interviewScore: string; staffId: number; archivedAt: string; receivedAt: string;
};
type Payload = { applications: Application[]; summary: { total: number; newCount: number; shortlisted: number; interviews: number; selected: number; archived: number }; retentionMonths: number; canAccessCv: boolean };
type Draft = { applicantName: string; phone: string; email: string; position: string; cvFilename: string; cvDataUrl: string; experience: string; qualification: string; source: string; campus: string; expectedSalary: string; availability: string };
const emptyDraft: Draft = { applicantName: "", phone: "", email: "", position: "", cvFilename: "", cvDataUrl: "", experience: "", qualification: "", source: "Website", campus: "Main Campus", expectedSalary: "", availability: "" };

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}
const fileData = (file: File) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("CV could not be read.")); reader.readAsDataURL(file); });
const statusClass = (status: string) => status === "Selected" || status === "Staff Created" ? "present" : status === "Rejected" ? "absent" : status === "New" ? "draft" : "late";

export default function JobInquiriesView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [campuses, setCampuses] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("All");
  const [campus, setCampus] = useState("All");
  const [archived, setArchived] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [selected, setSelected] = useState<Application | null>(null);
  const [workflow, setWorkflow] = useState({ status: "New", interviewer: "", interviewAt: "", interviewNotes: "", interviewScore: "" });

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams();
      if (status !== "All") params.set("status", status);
      if (campus !== "All") params.set("campus", campus);
      if (archived) params.set("archived", "1");
      if (search.trim()) params.set("q", search.trim());
      const payload = await api(`/api/job-inquiries?${params}`) as Payload;
      setData(payload);
      setSelected((current) => current ? payload.applications.find((row) => row.id === current.id) ?? null : null);
    } catch (err) { setError(err instanceof Error ? err.message : "Job inquiries could not be loaded."); }
    finally { setLoading(false); }
  }, [archived, campus, search, status]);

  useEffect(() => {
    let active = true;
    Promise.all([api("/api/job-inquiries"), api("/api/campuses")]).then(([jobs, campusData]) => {
      if (!active) return;
      setData(jobs as Payload); setCampuses((campusData as { campuses?: string[] }).campuses ?? []); setLoading(false);
    }).catch((err: unknown) => { if (active) { setError(err instanceof Error ? err.message : "Job inquiries could not be loaded."); setLoading(false); } });
    return () => { active = false; };
  }, []);

  // Filters apply as soon as they change; the text box is debounced so typing stays smooth.
  const firstFilterRun = useRef(true);
  useEffect(() => {
    if (firstFilterRun.current) { firstFilterRun.current = false; return; }
    const timer = setTimeout(() => { void load(); }, search ? 280 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const rows = data?.applications ?? [];
  const summary = data?.summary;
  const openDetail = (row: Application) => {
    setSelected(row);
    setWorkflow({ status: row.status, interviewer: row.interviewer, interviewAt: row.interviewAt, interviewNotes: row.interviewNotes, interviewScore: row.interviewScore });
    setNotice(""); setError("");
    requestAnimationFrame(() => {
      const panel = document.getElementById("job-candidate-details");
      if (!panel) return;
      panel.scrollTop = 0;
      if (window.matchMedia("(max-width: 1100px)").matches) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  const updateDraft = (key: keyof Draft, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const onCv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; if (!file) return;
    if (file.size > 5_000_000) { setError("CV must be 5 MB or smaller."); return; }
    try { updateDraft("cvFilename", file.name); updateDraft("cvDataUrl", await fileData(file)); }
    catch (err) { setError(err instanceof Error ? err.message : "CV could not be read."); }
  };
  const create = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      await api("/api/job-inquiries", { method: "POST", body: JSON.stringify(draft) });
      setDraft(emptyDraft); setFormOpen(false); setNotice("Application added to the CV bank."); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Application could not be saved."); }
    finally { setSaving(false); }
  };
  const saveWorkflow = async () => {
    if (!selected) return; setSaving(true); setError("");
    try {
      await api("/api/job-inquiries", { method: "PATCH", body: JSON.stringify({ id: selected.id, ...workflow }) });
      setNotice(`Application moved to ${workflow.status}.`); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Workflow could not be updated."); }
    finally { setSaving(false); }
  };
  const toggleArchive = async () => {
    if (!selected || !window.confirm(`${selected.archivedAt ? "Restore" : "Archive"} ${selected.applicantName}'s application?`)) return;
    setSaving(true); setError("");
    try { await api("/api/job-inquiries", { method: "PATCH", body: JSON.stringify({ id: selected.id, action: "archive" }) }); setSelected(null); setNotice("Archive updated."); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : "Archive could not be updated."); } finally { setSaving(false); }
  };
  const changeRetention = async () => {
    const raw = window.prompt("Archive rejected and hired applications after how many months?", String(data?.retentionMonths ?? 24));
    if (!raw) return;
    try { const result = await api("/api/job-inquiries", { method: "PATCH", body: JSON.stringify({ action: "settings", retentionMonths: Number(raw) }) }) as { retentionMonths: number }; setData((current) => current ? { ...current, retentionMonths: result.retentionMonths } : current); setNotice(`CV retention set to ${result.retentionMonths} months.`); }
    catch (err) { setError(err instanceof Error ? err.message : "Retention setting could not be saved."); }
  };
  const metricValues = [summary?.total ?? 0, summary?.newCount ?? 0, summary?.shortlisted ?? 0, summary?.interviews ?? 0, summary?.selected ?? 0];

  return <section className={`${staffStyles.page} job-inquiries-page`}>
    <StaffHead
      actions={<>
        <button className={staffStyles.btn} onClick={() => void changeRetention()} type="button"><Settings size={15} />Retention: {data?.retentionMonths ?? 24} months</button>
        <button className={staffStyles.heroLink} onClick={() => setFormOpen(true)} type="button"><Plus size={15} />Add Application</button>
      </>}
      art={<>
        <div className={staffStyles.artSheet}><UserCheck size={30} strokeWidth={1.5} /><span /><span /><span /></div>
        <div className={staffStyles.artBadge}><BriefcaseBusiness size={24} strokeWidth={1.8} /></div>
        <i className={staffStyles.artDot} />
      </>}
      eyebrow={page.module}
      lead={page.subtitle}
      title={page.title}
    />

    <StaffChannel icon={<ShieldCheck size={18} />} tag="CV access: HR only" title="Applications are private to the hiring desk">
      Every application carries its own CV and screening trail. Applicant records are archived automatically after
      the retention window, so a CV is never kept longer than the hiring team needs it.
    </StaffChannel>

    <StaffMetrics metrics={[
      { label: "Applications", value: metricValues[0], icon: <Users size={19} /> },
      { label: "New", value: metricValues[1], icon: <FileText size={19} /> },
      { label: "Shortlisted", value: metricValues[2], icon: <UserCheck size={19} /> },
      { label: "Interviews", value: metricValues[3], icon: <CalendarClock size={19} /> },
    ]} />

    <StaffRail
      active={selected ? (selected.status === "Selected" || selected.status === "Staff Created" ? 2 : 1) : 0}
      steps={["Applications", "Screening", "Selected"]}
    />

    {error ? <StaffToast onDismiss={() => setError("")} tone="bad">{error}</StaffToast> : null}
    {notice ? <StaffToast onDismiss={() => setNotice("")} tone="ok">{notice}</StaffToast> : null}

    <StaffPanel
      controls={<>
        <StaffSearch
          label="Search applications"
          onChange={setSearch}
          placeholder="Applicant, position, phone..."
          value={search}
        />
        <select aria-label="Filter by status" onChange={(e) => setStatus(e.target.value)} value={status}><option>All</option>{STATUSES.map((item) => <option key={item}>{item}</option>)}</select>
        <select aria-label="Filter by campus" onChange={(e) => setCampus(e.target.value)} value={campus}><option>All</option>{campuses.map((item) => <option key={item}>{item}</option>)}</select>
        <label className="job-archive-toggle"><input checked={archived} onChange={(e) => setArchived(e.target.checked)} type="checkbox" /><span>Include archived</span></label>
        <StaffMiniBtn disabled={loading} onClick={() => void load()}><RefreshCw size={13} />{loading ? "Loading..." : "Refresh"}</StaffMiniBtn>
      </>}
      step="01"
      subtitle="Search the CV bank, then open a candidate to read their profile. Filters apply as you type."
      title="Application filters"
    />
    <div className="job-bank-layout">
      <article className="records-table-card job-pipeline-panel">
        <div className="promotion-table-head job-pipeline-head">
          <div>
            <span className="job-section-kicker">YOUR HIRING DESK</span>
            <h2>Candidate Pipeline</h2>
            <p>{rows.length} application(s) in this view</p>
          </div>
          <span className="job-privacy-pill"><FileText size={14} />CV access restricted to HR</span>
        </div>
        <div className="job-candidate-grid">
          {rows.length ? rows.map((row) => <article className={"job-candidate-card" + (selected?.id === row.id ? " is-selected" : "")} key={row.id}>
            <div className="job-candidate-top">
              <span className="job-candidate-avatar" aria-hidden="true">{row.applicantName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
              <div className="job-candidate-name"><h3>{row.applicantName}</h3><small>{row.applicantNo}</small></div>
              <b className={"status " + statusClass(row.status)}>{row.status}</b>
            </div>
            <div className="job-candidate-role">
              <span>APPLIED FOR</span>
              <strong>{row.position}</strong>
              <small>{row.qualification || "Qualification not recorded"}</small>
            </div>
            <dl className="job-candidate-facts">
              <div><dt>Experience</dt><dd>{row.experience || "—"}</dd></div>
              <div><dt>Campus</dt><dd>{row.campus}</dd></div>
            </dl>
            <footer className="job-candidate-footer">
              <span>Received {row.receivedAt}</span>
              <button aria-label={"View " + row.applicantName} className="btn secondary job-view-button" onClick={() => openDetail(row)} type="button">View details <ArrowUpRight size={15} /></button>
            </footer>
          </article>) : <div className="job-candidate-empty"><Users size={29} /><strong>No matching applications</strong><span>Try a different search or filter to find a candidate.</span></div>}
        </div>
      </article>
      <aside className="job-detail-panel" id="job-candidate-details">
        {selected ? <>
          <div className="job-detail-hero">
            <div className="job-detail-title-row">
              <span className="job-detail-avatar" aria-hidden="true">{selected.applicantName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
              <div><span className="job-section-kicker">CANDIDATE PROFILE</span><h3>{selected.applicantName}</h3></div>
              <button aria-label="Close details" className="icon-btn" onClick={() => setSelected(null)} type="button"><X size={17} /></button>
            </div>
            <div className="job-detail-subtitle"><span>{selected.applicantNo}</span><b className={"status " + statusClass(selected.status)}>{selected.status}</b></div>
            <p>{selected.position} · {selected.campus}</p>
          </div>
          <div className="job-detail-body">
            <div className="job-contact">
              {selected.phone ? <a href={"tel:" + selected.phone}><Phone size={14} />{selected.phone}</a> : <span><Phone size={14} />No phone recorded</span>}
              {selected.email ? <a href={"mailto:" + selected.email}><Mail size={14} />{selected.email}</a> : <span><Mail size={14} />No email recorded</span>}
            </div>
            <a className="btn secondary job-cv-button" href={"/api/job-inquiries/" + selected.id + "/cv"} rel="noreferrer" target="_blank" title={selected.cvFilename}><FileText size={16} /><span>Open CV <small>{selected.cvFilename}</small></span><ArrowUpRight size={14} /></a>
            <div className="job-detail-grid">
              <span><small>Expected salary</small><strong>{selected.expectedSalary ? "Rs " + Number(selected.expectedSalary).toLocaleString() : "—"}</strong></span>
              <span><small>Availability</small><strong>{selected.availability || "—"}</strong></span>
              <span><small>Source</small><strong>{selected.source || "—"}</strong></span>
              <span><small>Qualification</small><strong>{selected.qualification || "—"}</strong></span>
            </div>
            <div className="job-workflow-heading"><span className="job-section-kicker">HIRING WORKFLOW</span><p>Update the candidate&apos;s review and interview details.</p></div>
            <div className="job-workflow-fields">
              <label><span>Status</span><select onChange={(e) => setWorkflow({ ...workflow, status: e.target.value })} value={workflow.status}>{STATUSES.map((item) => <option key={item}>{item}</option>)}</select></label>
              <label><span>Interviewer</span><input onChange={(e) => setWorkflow({ ...workflow, interviewer: e.target.value })} placeholder="Interviewer name" value={workflow.interviewer} /></label>
              <label><span>Interview schedule</span><input onChange={(e) => setWorkflow({ ...workflow, interviewAt: e.target.value })} type="datetime-local" value={workflow.interviewAt} /></label>
              <label><span>Score (0–100)</span><input max="100" min="0" onChange={(e) => setWorkflow({ ...workflow, interviewScore: e.target.value })} type="number" value={workflow.interviewScore} /></label>
              <label><span>Interview notes</span><textarea onChange={(e) => setWorkflow({ ...workflow, interviewNotes: e.target.value })} rows={4} value={workflow.interviewNotes} /></label>
            </div>
            <div className="job-detail-actions">
              <button className="btn primary" disabled={saving} onClick={() => void saveWorkflow()} type="button">Save Workflow</button>
              {selected.status === "Selected" ? <Link className="btn selected-candidate-action" href={"/hr?candidateId=" + selected.id}><BriefcaseBusiness size={15} />Create Staff & Prefill</Link> : null}
              <button className="btn secondary" disabled={saving} onClick={() => void toggleArchive()} type="button"><Archive size={15} />{selected.archivedAt ? "Restore Application" : "Archive Application"}</button>
            </div>
          </div>
        </> : <div className="job-detail-empty"><BriefcaseBusiness size={32} /><strong>Select an applicant</strong><span>Review a CV, schedule an interview, and move a candidate through the pipeline.</span></div>}
      </aside>
    </div>
    {formOpen ? <div className="xml-modal-backdrop"><form className="xml-modal job-application-modal" onSubmit={create}><div className="xml-modal-head"><div><h2>Add Job Application</h2><p>Required fields are marked with *.</p></div><button aria-label="Close" className="icon-btn" onClick={() => setFormOpen(false)} type="button"><X size={18} /></button></div><div className="job-form-grid"><label><span>Applicant name *</span><input onChange={(e) => updateDraft("applicantName", e.target.value)} required value={draft.applicantName} /></label><label><span>Position *</span><input onChange={(e) => updateDraft("position", e.target.value)} required value={draft.position} /></label><label><span>Phone</span><input onChange={(e) => updateDraft("phone", e.target.value)} value={draft.phone} /></label><label><span>Email</span><input onChange={(e) => updateDraft("email", e.target.value)} type="email" value={draft.email} /></label><label><span>Qualification</span><input onChange={(e) => updateDraft("qualification", e.target.value)} value={draft.qualification} /></label><label><span>Experience</span><input onChange={(e) => updateDraft("experience", e.target.value)} placeholder="e.g. 5 years" value={draft.experience} /></label><label><span>Source</span><select onChange={(e) => updateDraft("source", e.target.value)} value={draft.source}>{SOURCES.map((item) => <option key={item}>{item}</option>)}</select></label><label><span>Campus</span><select onChange={(e) => updateDraft("campus", e.target.value)} value={draft.campus}>{campuses.length ? campuses.map((item) => <option key={item}>{item}</option>) : <option>Main Campus</option>}</select></label><label><span>Expected salary</span><input min="0" onChange={(e) => updateDraft("expectedSalary", e.target.value)} type="number" value={draft.expectedSalary} /></label><label><span>Availability</span><input onChange={(e) => updateDraft("availability", e.target.value)} placeholder="Immediate / 30 days" value={draft.availability} /></label><label className="job-cv-upload"><span>CV * (PDF, DOC, DOCX · max 5 MB)</span><input accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => void onCv(e)} required type="file" /><small>{draft.cvFilename || "No CV selected"}</small></label></div><div className="xml-modal-foot"><button className="btn secondary" onClick={() => setFormOpen(false)} type="button">Cancel</button><button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : "Save Application"}</button></div></form></div> : null}
  </section>;
}
