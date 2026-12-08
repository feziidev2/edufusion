"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BriefcaseBusiness, CheckCircle2, Clock3, FileCheck2, LockKeyhole, Search, ShieldCheck, TimerReset, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";

type ExceptionType = "Normal" | "Missing punch — pending" | "Approved missing punch" | "Field duty" | "Approved leave";
type ManualStatus = "Present" | "Absent" | "Late" | "Half Day" | "Approved Leave" | "Field Duty";
type StaffRow = { id: string; name: string; department: string; role: string; checkIn: string; checkOut: string; breakMinutes: number; exception: ExceptionType; note: string; scanCount: number; scanSource?: string; manualStatus: ManualStatus | null; manualReason: string | null; canMark: boolean };
type Calculated = { status: string; worked: string; workedMinutes: number; lateMinutes: number; overtimeMinutes: number; needsReview: boolean; tone: string };

const schoolToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());

const toMinutes = (time: string) => { if (!time) return 0; const [hours, minutes, seconds = 0] = time.split(":").map(Number); return hours * 60 + minutes + seconds / 60; };
const formatMinutes = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;

function calculate(row: StaffRow, shift: string, date: string): Calculated {
  const policy = shift === "Afternoon (12:00 - 20:00)" ? { start: 720, end: 1200 } : { start: 480, end: 960 };
  if (row.manualStatus) {
    const workedMinutes = row.checkIn && row.checkOut ? Math.max(0, Math.floor(toMinutes(row.checkOut) - toMinutes(row.checkIn) - row.breakMinutes)) : 0;
    const lateMinutes = row.checkIn ? Math.max(0, Math.floor(toMinutes(row.checkIn) - (policy.start + 10))) : 0;
    return { status: row.manualStatus, worked: row.checkIn ? row.checkOut ? formatMinutes(workedMinutes) : "Pending" : "—",
      workedMinutes, lateMinutes, overtimeMinutes: Math.max(0, workedMinutes - 510), needsReview: false,
      tone: row.manualStatus === "Approved Leave" ? "leave" : row.manualStatus === "Absent" ? "review" : row.manualStatus === "Half Day" ? "half-day" : row.manualStatus === "Late" ? "late" : "present" };
  }
  if (row.exception === "Approved leave") return { status: "Approved Leave", worked: "—", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0, needsReview: false, tone: "leave" };
  if (!row.checkIn) return { status: "Unmarked", worked: "—", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0, needsReview: true, tone: "unmarked" };
  if (!row.checkOut) {
    if (row.exception === "Approved missing punch") return { status: "Present · Punch Approved", worked: "Pending", workedMinutes: 0, lateMinutes: Math.max(0, toMinutes(row.checkIn) - (policy.start + 10)), overtimeMinutes: 0, needsReview: false, tone: "present" };
    if (date === schoolToday()) return { status: "Checked In · Checkout Pending", worked: "Pending", workedMinutes: 0, lateMinutes: Math.max(0, Math.floor(toMinutes(row.checkIn) - (policy.start + 10))), overtimeMinutes: 0, needsReview: false, tone: "present" };
    return { status: "Missing Checkout", worked: "Not calculated", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0, needsReview: true, tone: "review" };
  }
  const workedMinutes = Math.max(0, Math.floor(toMinutes(row.checkOut) - toMinutes(row.checkIn) - row.breakMinutes));
  const lateMinutes = Math.max(0, Math.floor(toMinutes(row.checkIn) - (policy.start + 10)));
  const overtimeMinutes = Math.max(0, workedMinutes - 510);
  if (row.exception === "Field duty") return { status: "Field Duty", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes, needsReview: false, tone: "field" };
  if (workedMinutes < 240) return { status: "Half Day", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes: 0, needsReview: false, tone: "half-day" };
  if (lateMinutes > 0) return { status: "Late", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes, needsReview: false, tone: "late" };
  return { status: "Present", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes, needsReview: false, tone: "present" };
}

export default function StaffAttendanceView({ page }: { page: PageSpec }) {
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [date, setDate] = useState(schoolToday);
  const [department, setDepartment] = useState("All Departments");
  const [shift, setShift] = useState("Morning (08:00 - 16:00)");
  const [query, setQuery] = useState("");
  const [locked, setLocked] = useState(false);
  const [payrollApproved, setPayrollApproved] = useState(false);
  const [tab, setTab] = useState<"Review" | "Approval">("Review");
  const [notice, setNotice] = useState("");
  const [finalizedAt, setFinalizedAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [manualFor, setManualFor] = useState<StaffRow | null>(null);
  const [manualStatus, setManualStatus] = useState<ManualStatus>("Present");
  const [manualIn, setManualIn] = useState("");
  const [manualOut, setManualOut] = useState("");
  const [manualBreak, setManualBreak] = useState(0);
  const [manualReason, setManualReason] = useState("");

  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3400); };
  const loadAttendance = useCallback(async (day: string) => {
    setBusy(true);
    try {
      const response = await fetch(`/api/staff-attendance?date=${encodeURIComponent(day)}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Staff attendance could not be loaded.");
      setRows(data.rows);
      setLoaded(true);
    } catch (error) { flash(error instanceof Error ? error.message : "Staff attendance could not be loaded."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void loadAttendance(schoolToday()); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAttendance]);
  useEffect(() => {
    if (!loaded || busy || manualFor) return;
    const timer = window.setInterval(() => { if (!document.hidden) void loadAttendance(date); }, 5000);
    const onFocus = () => { if (!document.hidden) void loadAttendance(date); };
    window.addEventListener("focus", onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [date, loaded, busy, manualFor, loadAttendance]);
  const calculated = useMemo(() => rows.map((row) => ({ row, result: calculate(row, shift, date) })), [rows, shift, date]);
  const visible = calculated.filter(({ row }) => (department === "All Departments" || row.department === department) && `${row.name} ${row.id} ${row.department} ${row.role}`.toLowerCase().includes(query.toLowerCase()));
  const reviewCount = calculated.filter(({ result }) => result.needsReview).length;
  const lateCount = calculated.filter(({ result }) => result.lateMinutes > 0).length;
  const halfDayCount = calculated.filter(({ result }) => result.status === "Half Day").length;
  const overtimeMinutes = calculated.reduce((total, { result }) => total + result.overtimeMinutes, 0);
  const presentCount = calculated.filter(({ result }) => ["Present", "Present · Punch Approved", "Checked In · Checkout Pending", "Late", "Field Duty"].includes(result.status)).length;
  const openManual = (row: StaffRow) => {
    setManualFor(row);
    setManualStatus(row.manualStatus || "Present");
    setManualIn(row.checkIn.slice(0, 5));
    setManualOut(row.checkOut.slice(0, 5));
    setManualBreak(row.breakMinutes);
    setManualReason("");
  };
  const saveManual = async () => {
    if (!manualFor || !manualReason.trim()) return;
    setBusy(true);
    try {
      const response = await fetch("/api/staff-attendance", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId: manualFor.id, date, status: manualStatus, checkIn: manualIn, checkOut: manualOut, breakMinutes: manualBreak, reason: manualReason }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Manual attendance could not be saved.");
      setManualFor(null);
      setLocked(false); setPayrollApproved(false); setFinalizedAt("");
      await loadAttendance(date);
      flash("Manual attendance saved to the staff sheet.");
    } catch (error) { flash(error instanceof Error ? error.message : "Manual attendance could not be saved."); }
    finally { setBusy(false); }
  };
  const finalize = () => {
    if (reviewCount) { flash(`${reviewCount} attendance exception(s) still need review. Resolve them before finalizing.`); return; }
    setLocked(true); setFinalizedAt("17 Oct 2026, 6:15 PM"); setTab("Approval"); flash("Attendance finalized and sent to HR approval. Payroll remains blocked.");
  };
  const approvePayroll = () => { if (!locked) return; setPayrollApproved(true); flash("HR approved attendance for payroll processing. Audit history updated."); };

  return <div className="staff-attendance-page">
    <section className="page-head"><div><p className="eyebrow">{page.module}</p><h1>Staff Attendance</h1><p>Review staff punches, breaks and policy exceptions before HR approval and payroll processing.</p></div><div className="head-actions"><button className="btn primary" disabled={!rows.some((row) => row.canMark)} onClick={() => { const row = visible.find((item) => item.row.canMark)?.row || rows.find((item) => item.canMark); if (row) openManual(row); }}>Manual Attendance</button><button className="btn secondary" onClick={() => flash("Staff attendance report exported.")}>Export</button>{locked ? <span className="attendance-locked"><LockKeyhole size={14}/>{payrollApproved ? "HR approved" : "Finalized · HR approval pending"}</span> : <button className="btn primary" onClick={finalize}><ShieldCheck size={15}/>Finalize Attendance</button>}</div></section>
    {notice && <div className="notice success"><CheckCircle2 size={16}/>{notice}</div>}
    <section className="attendance-selector staff-selector"><div><h2>HR attendance review</h2><p>Select date, department and shift. Calculations follow the selected shift policy.</p></div><div className="staff-selector-grid"><label>Date<input type="date" value={date} onChange={(e) => { setDate(e.target.value); setLoaded(false); void loadAttendance(e.target.value); }}/></label><label>Department<select value={department} onChange={(e) => setDepartment(e.target.value)}><option>All Departments</option>{[...new Set(rows.map((row) => row.department))].sort().map((name) => <option key={name}>{name}</option>)}</select></label><label>Shift policy<select value={shift} onChange={(e) => setShift(e.target.value)}><option>Morning (08:00 - 16:00)</option><option>Afternoon (12:00 - 20:00)</option></select></label><button className="btn primary" disabled={busy} onClick={() => void loadAttendance(date)}><Users size={15}/>{busy ? "Loading..." : "Load Attendance"}</button></div><div className="shift-policy"><Clock3 size={16}/><span><strong>Policy:</strong> 10-minute grace · half day below 4 worked hours · overtime after 8h 30m net · breaks deducted from worked time.</span></div></section>
    <section className="metric-grid staff-attendance-metrics"><article className="metric tone-blue"><div className="metric-icon"><Users size={18}/></div><span>Total Staff</span><strong>{rows.length}</strong><small>{department}</small></article><article className="metric tone-green"><div className="metric-icon"><CheckCircle2 size={18}/></div><span>Present / Duty</span><strong>{presentCount}</strong><small>Including field duty</small></article><article className="metric tone-orange"><div className="metric-icon"><Clock3 size={18}/></div><span>Late / Half Day</span><strong>{lateCount + halfDayCount}</strong><small>{lateCount} late · {halfDayCount} half day</small></article><article className="metric tone-red"><div className="metric-icon"><AlertTriangle size={18}/></div><span>Needs Review</span><strong>{reviewCount}</strong><small>Missing punch is not absent</small></article><article className="metric tone-purple"><div className="metric-icon"><TimerReset size={18}/></div><span>Overtime</span><strong>{formatMinutes(overtimeMinutes)}</strong><small>Subject to HR approval</small></article></section>
    <div className="tabs" role="tablist" aria-label="Staff attendance workflow"><button className={tab === "Review" ? "active" : ""} onClick={() => setTab("Review")}>Punch & Exception Review</button><button className={tab === "Approval" ? "active" : ""} onClick={() => setTab("Approval")}>HR Approval & Payroll</button></div>
    {tab === "Review" ? <section className="records-table-card staff-attendance-card"><div className="attendance-toolbar"><label><Search size={16}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search staff, ID, role or department"/></label><div className="staff-review-legend"><span><i className="review-dot"/>Needs review {reviewCount}</span><span><i className="late-dot"/>Late {lateCount}</span><span><i className="overtime-dot"/>Overtime {calculated.filter(({result}) => result.overtimeMinutes > 0).length}</span></div><button className="btn secondary" disabled={locked} onClick={() => flash(reviewCount ? `${reviewCount} exception(s) require HR action.` : "All exceptions are resolved.")}><FileCheck2 size={14}/>Review Exceptions</button></div><div className="table-wrap"><table><thead><tr><th>Staff member</th><th>Check-in / out</th><th>Break</th><th>Calculated attendance</th><th>Policy result</th><th>Exception review</th></tr></thead><tbody>{visible.map(({ row, result }) => <tr className={result.needsReview ? "staff-row-review" : ""} key={row.id}><td><div className="attendance-student staff-person"><i>{row.name.split(" ").map((part) => part[0]).join("")}</i><div><strong>{row.name}</strong><small>{row.id} · {row.department} · {row.role}{row.scanCount ? ` · ${row.scanSource || "Barcode"}` : ""}</small></div></div></td><td><div className="punch-fields"><label>IN<input type="time" step={1} disabled={locked} value={row.checkIn} readOnly/></label><label>OUT<input type="time" step={1} disabled={locked} value={row.checkOut} readOnly/></label></div></td><td><label className="break-field"><input type="number" min="0" max="180" disabled={locked} value={row.breakMinutes} readOnly/><span>min</span></label></td><td><div className="staff-calculation"><strong>{result.worked}</strong><small>{result.lateMinutes ? `${result.lateMinutes}m late` : "On-time policy"}{result.overtimeMinutes ? ` · ${result.overtimeMinutes}m OT` : ""}</small></div></td><td><span className={`staff-result ${result.tone}`}>{result.status}</span>{result.status === "Missing Checkout" && <small className="missing-note">Not marked absent</small>}</td><td><div className="manual-attendance-action"><span className="muted">{row.manualStatus ? `Manual · ${row.manualStatus}` : row.scanCount ? `${row.scanSource || "Barcode"} scan` : "No mark yet"}</span><button className="btn secondary" disabled={busy || !row.canMark} onClick={() => openManual(row)}>{row.manualStatus ? "Edit manual mark" : "Mark manually"}</button></div></td></tr>)}</tbody></table></div><div className="attendance-submit-bar"><div><strong>{reviewCount ? `${reviewCount} exception(s) unresolved` : "All records ready to finalize"}</strong><span>Late, half-day and overtime are calculated from shift policy; HR approval is required before payroll.</span></div><button className="btn primary" disabled={locked} onClick={finalize}><ShieldCheck size={14}/>Finalize Review</button></div></section> : <section className="staff-approval-grid"><article className="payroll-approval-card"><div className={`approval-icon ${payrollApproved ? "approved" : ""}`}>{payrollApproved ? <CheckCircle2 size={26}/> : <LockKeyhole size={26}/>}</div><div><p className="eyebrow">Payroll control</p><h2>{!locked ? "Attendance not finalized" : payrollApproved ? "Approved for payroll" : "HR approval required"}</h2><p>{!locked ? "Resolve exceptions and finalize attendance first." : payrollApproved ? "The approved attendance snapshot is available to payroll. Further changes require a new controlled review." : "Review the finalized summary before releasing attendance calculations to payroll."}</p></div><dl><div><dt>Date</dt><dd>{date}</dd></div><div><dt>Shift</dt><dd>{shift}</dd></div><div><dt>Present / duty</dt><dd>{presentCount}</dd></div><div><dt>Late / half day</dt><dd>{lateCount} / {halfDayCount}</dd></div><div><dt>Overtime</dt><dd>{formatMinutes(overtimeMinutes)}</dd></div><div><dt>Finalized</dt><dd>{finalizedAt || "Not yet"}</dd></div></dl><button className="btn primary" disabled={!locked || payrollApproved} onClick={approvePayroll}><BriefcaseBusiness size={15}/>{payrollApproved ? "Approved for Payroll" : "HR Approve for Payroll"}</button></article><article className="attendance-audit-card"><h2>Approval history</h2><div className="audit-event"><i/><div><strong>Roster loaded</strong><span>{date} · {department} · {shift}</span></div></div>{locked && <div className="audit-event"><i/><div><strong>Attendance finalized</strong><span>{finalizedAt} · exceptions resolved</span></div></div>}{payrollApproved && <div className="audit-event approved"><i/><div><strong>HR payroll approval</strong><span>17 Oct 2026, 6:22 PM · Admin User</span></div></div>}<div className="payroll-rule"><ShieldCheck size={16}/>Payroll cannot consume unapproved attendance calculations.</div></article></section>}
    {manualFor && <div className="modal-backdrop" onMouseDown={() => setManualFor(null)}>
      <div className="modal-card staff-manual-modal" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading"><div><p className="eyebrow">Biometric fallback</p><h2>Manual staff attendance</h2><span>{date} · Recorded with your name and reason</span></div><button className="icon-btn" onClick={() => setManualFor(null)} aria-label="Close"><X size={18}/></button></div>
        <div className="form-grid">
          <label>Staff / teacher<select value={manualFor.id} onChange={(event) => { const next = rows.find((row) => row.id === event.target.value); if (next) openManual(next); }}>{rows.filter((row) => row.canMark).map((row) => <option key={row.id} value={row.id}>{row.name} · {row.id}</option>)}</select></label>
          <label>Status<select value={manualStatus} onChange={(event) => { const next = event.target.value as ManualStatus; setManualStatus(next); if (next === "Absent" || next === "Approved Leave") { setManualIn(""); setManualOut(""); } }}><option>Present</option><option>Absent</option><option>Late</option><option>Half Day</option><option>Approved Leave</option><option>Field Duty</option></select></label>
          <label>Check-in<input type="time" value={manualIn} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => setManualIn(event.target.value)}/></label>
          <label>Check-out<input type="time" value={manualOut} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => setManualOut(event.target.value)}/></label>
          <label>Break (minutes)<input type="number" min="0" max="180" value={manualBreak} onChange={(event) => setManualBreak(Number(event.target.value))}/></label>
          <label className="manual-reason">Reason for manual entry *<textarea rows={3} value={manualReason} onChange={(event) => setManualReason(event.target.value)} placeholder="e.g. biometric device unavailable"/></label>
        </div>
        <div className="permission-note"><ShieldCheck size={16}/>Manual marks are saved to attendance and retained in the audit history. Barcode scans remain unchanged.</div>
        <div className="head-actions"><button className="btn secondary" onClick={() => setManualFor(null)}>Cancel</button><button className="btn primary" disabled={busy || !manualReason.trim() || (["Present", "Late", "Half Day"].includes(manualStatus) && !manualIn)} onClick={() => void saveManual()}>{busy ? "Saving..." : "Save manual attendance"}</button></div>
      </div>
    </div>}
  </div>;
}
