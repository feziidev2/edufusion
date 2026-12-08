"use client";

import { useCallback, useEffect, useState } from "react";
import { Award, CalendarDays, CheckCircle2, FileCheck2, Medal, RefreshCw, ShieldCheck, Sparkles, Users } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { useCampusValue } from "@/lib/campus-context";

type Session = { name: string; startDate: string | null; endDate: string | null; status: string };
type Certificate = { id: number; certificateNo: string; personType: string; name: string; code: string; campus: string; scope: string; month: string; percentage: number; issuedAt: string };
type ScopeOption = { name: string; campus: string };
type Options = { sessions: Session[]; classes: (ScopeOption & { session: string })[]; departments: ScopeOption[]; campuses: string[]; certificates: Certificate[] };
type Result = { id: number; code: string; name: string; roll: string; scheduled: number; present: number; late: number; approvedLeave: number; absent: number; halfDay: number; unmarked: number; percentage: number | null; eligible: boolean; duplicate: boolean };
type Preview = { workingDays: number; results: Result[]; fingerprint: string };
const schoolMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
const labelMonth = (month: string) => month ? new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) : "";

export default function AttendanceAwardsView({ page }: { page: PageSpec }) {
  const selectedCampus = useCampusValue();
  return <AttendanceAwardsWorkflow key={selectedCampus} page={page} selectedCampus={selectedCampus} />;
}

function AttendanceAwardsWorkflow({ page, selectedCampus }: { page: PageSpec; selectedCampus: string }) {
  const [options, setOptions] = useState<Options | null>(null);
  const [campus, setCampus] = useState("");
  const [session, setSession] = useState("");
  const [personType, setPersonType] = useState<"Student" | "Staff">("Student");
  const [selectedScope, setScope] = useState("");
  const [month, setMonth] = useState(schoolMonth);
  const [thresholdInput, setThreshold] = useState("95");
  const [late, setLate] = useState<"Present" | "Absent">("Present");
  const [leave, setLeave] = useState<"Exclude" | "Absent">("Exclude");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [runId, setRunId] = useState<number | null>(null);
  const [approvedBy, setApprovedBy] = useState("");
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [issueSummary, setIssueSummary] = useState<{ issued: number; skipped: number } | null>(null);
  const issuedCount = issueSummary?.issued ?? null;
  const scopes = personType === "Student"
    ? (options?.classes || []).filter((item) => item.campus === campus && item.session === session).map((item) => item.name)
    : (options?.departments || []).filter((item) => item.campus === campus).map((item) => item.name);
  const scope = scopes.includes(selectedScope) ? selectedScope : scopes[0] || "";
  const threshold = Number(thresholdInput);
  const selectedSession = options?.sessions.find((item) => item.name === session);
  const firstMonth = selectedSession?.startDate?.slice(0, 7);
  const lastMonth = selectedSession?.endDate?.slice(0, 7);
  const canCalculate = !!(options && campus && session && scope && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) &&
    (!firstMonth || month >= firstMonth) && (!lastMonth || month <= lastMonth) &&
    threshold >= 1 && threshold <= 100 && Number(threshold.toFixed(2)) === threshold);
  const rules = { personType, campus, session, scope, month, threshold, late, leave };
  const reset = () => {
    setPreview(null); setRunId(null); setApprovedBy(""); setIssueSummary(null); setNote(""); setNotice(""); setError("");
  };
  const chooseSession = (next: Session | undefined) => {
    setSession(next?.name || "");
    setMonth((current) => {
      const min = next?.startDate?.slice(0, 7);
      const max = next?.endDate?.slice(0, 7);
      if (min && current < min) return min;
      if (max && current > max) return max;
      return current || schoolMonth();
    });
  };

  const load = useCallback(() => {
    return fetch("/api/attendance-awards", { cache: "no-store" }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Awards could not be loaded.");
      return data as Options;
    }).then((data) => {
      setOptions(data);
      setCampus((current) => selectedCampus || (current && data.campuses.includes(current) ? current : data.campuses[0] || ""));
      if (!session) chooseSession(data.sessions[0]);
    }).catch((cause) => { setError(cause instanceof Error ? cause.message : "Awards could not be loaded."); });
  }, [selectedCampus, session]);
  useEffect(() => { if (!options) void load(); }, [load, options]);

  const action = async (name: "calculate" | "approve" | "issue") => {
    if (busy || (name === "calculate" && !canCalculate)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/attendance-awards", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(name === "issue" ? { action: name, runId } : { action: name, rules, fingerprint: preview?.fingerprint, note }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Award action failed.");
      if (name === "calculate") {
        reset();
        setPreview(data);
        if (!data.results.length) setNotice("No people are enrolled or assigned in this scope.");
        else if (!data.workingDays) setNotice("No attendance days are recorded for this month and scope. Record and finalize attendance before calculating awards.");
        else {
          const qualifiers = (data.results as Result[]).filter((row) => row.eligible).length;
          setNotice(`${qualifiers} of ${data.results.length} qualify from finalized attendance.`);
        }
      }
      if (name === "approve") { setRunId(data.runId); setApprovedBy(data.approvedBy); setNotice("Award run approved and saved."); }
      if (name === "issue") {
        setPreview(data.preview);
        setIssueSummary({ issued: data.issued, skipped: data.skipped });
        setNotice(`${data.issued} issued · ${data.skipped} already issued.`);
        await load();
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Award action failed."); }
    finally { setBusy(false); }
  };
  const results = preview?.results || [];
  const eligible = results.filter((row) => row.eligible);
  const newAwards = eligible.filter((row) => !row.duplicate).length;
  const duplicates = eligible.length - newAwards;
  const certificates = options?.certificates.filter((item) => item.campus === campus) || [];

  return <div className="awards-page">
    <section className="page-head">
      <div><p className="eyebrow">{page.module}</p><h1>Attendance Awards</h1><p>Calculate attendance eligibility from finalized records, approve a run and issue certificates.</p></div>
      <div className="head-actions">
        <button className="btn secondary" disabled={busy || (!!options && !canCalculate)} onClick={() => {
          if (options) void action("calculate");
          else { setError(""); void load(); }
        }}><RefreshCw size={15}/>{options ? "Re-run" : "Reload options"}</button>
        <button className="btn primary" disabled={busy || !runId || !newAwards} onClick={() => void action("issue")}><Award size={15}/>Issue Certificates</button>
      </div>
    </section>
    {error && <div className="notice" role="alert">{error}</div>}{notice && <div className="notice success"><CheckCircle2 size={16}/>{notice}</div>}
    <section className="award-steps"><span className="done"><i>1</i>Configure rules</span><b/><span className={preview ? "done" : "active"}><i>2</i>Calculate qualifiers</span><b/><span className={runId ? "done" : preview ? "active" : ""}><i>3</i>Reviewer approval</span><b/><span className={issuedCount !== null ? "done" : runId ? "active" : ""}><i>4</i>{issuedCount === null ? "Issue certificates" : "Certificates issued"}</span></section>
    <section className="award-config-card"><div className="award-config-grid">
      <label>Campus<select value={campus} disabled={busy || !!selectedCampus} onChange={(event) => { setCampus(event.target.value); reset(); }}><option value="">Choose campus</option>{options?.campuses.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>Academic session<select value={session} disabled={busy} onChange={(event) => { chooseSession(options?.sessions.find((item) => item.name === event.target.value)); reset(); }}><option value="">Choose session</option>{options?.sessions.map((item) => <option key={item.name}>{item.name}</option>)}</select></label>
      <label>Person type<select value={personType} disabled={busy} onChange={(event) => { setPersonType(event.target.value as "Student" | "Staff"); setScope(""); reset(); }}><option>Student</option><option>Staff</option></select></label>
      <label>{personType === "Student" ? "Class / section" : "Department"}<select value={scope} disabled={busy || !scopes.length} onChange={(event) => { setScope(event.target.value); reset(); }}><option value="">Choose {personType === "Student" ? "class / section" : "department"}</option>{scopes.map((item) => <option key={item}>{item}</option>)}</select></label>
      <label>Award month<input type="month" value={month} min={firstMonth} max={lastMonth} disabled={busy} onChange={(event) => { setMonth(event.target.value); reset(); }}/></label>
      <label>Eligibility threshold<div className="threshold-field"><input type="number" min="1" max="100" step="0.01" value={thresholdInput} disabled={busy} onChange={(event) => { setThreshold(event.target.value); reset(); }}/><span>%</span></div></label>
      <button className="btn primary" disabled={busy || !canCalculate} onClick={() => void action("calculate")}><Sparkles size={15}/>Calculate Qualifiers</button>
    </div><div className="rule-preview"><div><CalendarDays size={18}/><span><strong>Recorded working days</strong><em>{preview ? preview.workingDays : "Calculate to load"}</em></span></div><label>Late treatment<select value={late} disabled={busy} onChange={(event) => { setLate(event.target.value as "Present" | "Absent"); reset(); }}><option value="Present">Count late as present</option><option value="Absent">Do not count late</option></select></label><label>Approved leave<select value={leave} disabled={busy} onChange={(event) => { setLeave(event.target.value as "Exclude" | "Absent"); reset(); }}><option value="Exclude">Exclude from working days</option><option value="Absent">Count against attendance</option></select></label><div className="formula-preview"><ShieldCheck size={16}/><span><strong>Preview formula</strong><small>Credited days ÷ eligible days × 100; half day = 0.5; unmarked blocks award</small></span></div></div></section>
    <section className="metric-grid award-metrics"><article className="metric tone-blue"><div className="metric-icon"><CalendarDays size={18}/></div><span>Recorded Working Days</span><strong>{preview?.workingDays ?? "—"}</strong><small>{labelMonth(month)}</small></article><article className="metric tone-green"><div className="metric-icon"><Users size={18}/></div><span>Qualifying</span><strong>{preview ? eligible.length : "—"}</strong><small>{thresholdInput ? `${thresholdInput}% or higher` : "Enter a threshold"}</small></article><article className="metric tone-orange"><div className="metric-icon"><ShieldCheck size={18}/></div><span>Duplicate Skips</span><strong>{preview ? (issueSummary?.skipped ?? duplicates) : "—"}</strong><small>Same person and period</small></article><article className="metric tone-purple"><div className="metric-icon"><FileCheck2 size={18}/></div><span>{issuedCount === null ? "New Certificates" : "Certificates Issued"}</span><strong>{issuedCount ?? (preview ? newAwards : "—")}</strong><small>{issuedCount === null ? "Pending this run" : "This run"}</small></article></section>
    <section className="award-results-card"><div className="award-results-head"><div><h2>Eligibility preview</h2><p>{preview ? `${scope} · ${labelMonth(month)} · ${personType.toLowerCase()} attendance` : "Configure rules and calculate to preview real attendance."}</p></div><span className={preview ? "calculated" : "draft"}>{preview ? <><CheckCircle2 size={14}/>Calculated</> : "Draft run"}</span></div><div className="table-wrap"><table><thead><tr><th>{personType}</th><th>Scheduled</th><th>Present</th><th>Late</th><th>Approved leave</th><th>Half day</th><th>Absent</th><th>Unmarked</th><th>Percentage</th><th>Decision</th></tr></thead><tbody>{results.map((row) => <tr key={row.id}><td><div className="award-student"><i>{row.name.split(" ").map((part) => part[0]).join("").slice(0, 2)}</i><div><strong>{row.name}</strong><small>{row.code}{row.roll ? ` · Roll ${row.roll}` : ""}</small></div></div></td><td>{row.scheduled}</td><td>{row.present}</td><td>{row.late}</td><td>{row.approvedLeave}</td><td>{row.halfDay}</td><td>{row.absent}</td><td>{row.unmarked}</td><td><strong>{row.percentage === null ? "N/A" : `${row.percentage.toFixed(2)}%`}</strong></td><td>{row.duplicate ? <span className="award-status duplicate">Already issued · skip</span> : row.unmarked ? <span className="award-status na">Incomplete attendance</span> : row.percentage === null ? <span className="award-status na">No eligible days</span> : row.eligible ? <span className="award-status eligible"><Medal size={13}/>Qualifies</span> : <span className="award-status below">Below threshold</span>}</td></tr>)}</tbody></table>{preview && !results.length && <p style={{ padding: 16 }}>No {personType.toLowerCase()} records in this scope and session.</p>}</div></section>
    <section className="award-approval-grid"><article className={`review-approval-card ${runId ? "approved" : ""}`}><div className="approval-medal">{runId ? <CheckCircle2 size={28}/> : <ShieldCheck size={28}/>}</div><div><p className="eyebrow">Reviewer checkpoint</p><h2>{runId ? "Award run approved" : "Review calculated qualifiers"}</h2><p>{issuedCount !== null ? "This run has issued its certificates." : runId ? `${approvedBy} approved this saved result. The result is ready to issue.` : "Review incomplete marks, attendance treatment and qualifying people before approval."}</p></div><label>Reviewer note *<textarea rows={3} value={note} maxLength={1000} disabled={busy || !!runId} onChange={(event) => setNote(event.target.value)} placeholder="Checks performed and any exceptions reviewed"/></label><button className="btn primary" disabled={busy || !newAwards || !note.trim() || !!runId} onClick={() => void action("approve")}>{runId ? "Approved" : "Approve Award Run"}</button></article><article className="duplicate-guard-card"><div className="duplicate-guard-head"><ShieldCheck size={22}/><div><h2>Duplicate protection</h2><p>Unique by person, award type and month.</p></div></div><dl><div><dt>Existing matching awards</dt><dd>{duplicates}</dd></div><div><dt>New awards after approval</dt><dd>{newAwards}</dd></div></dl><p>Issuing a saved run checks the database uniqueness rule, including simultaneous requests.</p></article></section>
    <section className="issued-certificates"><div className="issued-head"><div><h2>Issued attendance certificates</h2><p>Database records linked to approved runs.</p></div><Award size={22}/></div><div className="certificate-list">{certificates.length ? certificates.map((item) => <article key={item.id}><div className="certificate-ribbon"><Award size={20}/></div><div><strong>{item.name}</strong><span>{item.code} · {item.scope} · {item.campus}</span><small>{labelMonth(item.month.slice(0, 7))} · {item.certificateNo}</small></div><div><em>{Number(item.percentage).toFixed(2)}% · Issued</em><small>{item.issuedAt}</small></div><a className="btn secondary" href={`/attendance-awards/${item.id}`} target="_blank" rel="noopener noreferrer">Open certificate</a></article>) : <p style={{ padding: 16 }}>No certificates issued yet.</p>}</div></section>
  </div>;
}
