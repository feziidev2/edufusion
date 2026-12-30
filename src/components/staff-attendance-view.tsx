"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BriefcaseBusiness, CheckCircle2, Clock3, FileCheck2, LockKeyhole, Search, ShieldCheck, TimerReset, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";

import { calculate, type StaffRow, type ManualStatus } from "@/lib/staff-attendance-review";

import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  StaffToast,
  staffStyles,
} from "@/components/staff-console-ui";

const schoolToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const formatMinutes = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;

export default function StaffAttendanceView({ page, initialTab = "Review" }: { page: PageSpec; initialTab?: "Review" | "Approval" }) {
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [date, setDate] = useState(schoolToday);
  const [department, setDepartment] = useState("All Departments");
  const [shift, setShift] = useState("Morning (08:00 - 16:00)");
  const [query, setQuery] = useState("");
  const [canApprove, setCanApprove] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [tab, setTab] = useState<"Review" | "Approval">(initialTab);
  const [notice, setNotice] = useState("");

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = loading || saving;
  const requestRef = useRef<AbortController | null>(null);
  const mutationRef = useRef(false);
  const manualOpenRef = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [manualFor, setManualFor] = useState<StaffRow | null>(null);
  const [manualStatus, setManualStatus] = useState<ManualStatus>("Present");
  const [manualIn, setManualIn] = useState("");
  const [manualOut, setManualOut] = useState("");
  const [manualBreak, setManualBreak] = useState(0);
  const [manualReason, setManualReason] = useState("");
  const [manualError, setManualError] = useState("");

  const flash = (text: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(text);
    noticeTimer.current = setTimeout(() => setNotice(""), 5000);
  };
  const loadAttendance = useCallback(async (day: string, silent = false) => {
    if (mutationRef.current || manualOpenRef.current) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    if (!silent) setLoading(true);
    try {
      const response = await fetch(`/api/staff-attendance?date=${encodeURIComponent(day)}&policy=${encodeURIComponent(shift)}`, { cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Staff attendance could not be loaded.");
      if (controller.signal.aborted || requestRef.current !== controller) return;
      setRows(data.rows);
      setCanApprove(Boolean(data.canApprove));
      setLoaded(true);
    } catch (error) {
      if (!controller.signal.aborted && !silent) setReviewError(error instanceof Error ? error.message : "Staff attendance could not be loaded.");
    } finally {
      if (requestRef.current === controller) setLoading(false);
    }
  }, [shift]);
  useEffect(() => {
    const timer = window.setTimeout(() => { setLoaded(false); setReviewError(""); void loadAttendance(date); }, 0);
    return () => { window.clearTimeout(timer); requestRef.current?.abort(); };
  }, [loadAttendance, date]);
  useEffect(() => {
    if (!loaded || busy || manualFor) return;
    const timer = window.setInterval(() => { if (!document.hidden) void loadAttendance(date, true); }, 5000);
    const onFocus = () => { if (!document.hidden) void loadAttendance(date, true); };
    window.addEventListener("focus", onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [date, loaded, busy, manualFor, loadAttendance]);
  useEffect(() => () => {
    requestRef.current?.abort();
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);
  const calculated = useMemo(() => rows.map((row) => ({ row, result: calculate(row, shift, date) })), [rows, shift, date]);
  const scoped = calculated.filter(({ row }) => department === "All Departments" || row.department === department);
  const visible = scoped.filter(({ row }) => (department === "All Departments" || row.department === department) && `${row.name} ${row.id} ${row.department} ${row.role}`.toLowerCase().includes(query.toLowerCase()));
  const reviewCount = scoped.filter(({ result }) => result.needsReview).length;
  const lateCount = scoped.filter(({ result }) => result.lateMinutes > 0).length;
  const halfDayCount = scoped.filter(({ result }) => result.status === "Half Day").length;
  const overtimeMinutes = scoped.reduce((total, { result }) => total + result.overtimeMinutes, 0);
  const presentCount = scoped.filter(({ result }) => ["Present", "Present · Punch Approved", "Checked In · Checkout Pending", "Late", "Field Duty"].includes(result.status)).length;
  const locked = loaded && scoped.length > 0 && scoped.every(({ row }) => Boolean(row.finalizedAt));
  const payrollApproved = locked && scoped.every(({ row }) => Boolean(row.approvedAt));
  const formatStamp = (value: string) => value ? new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Karachi", dateStyle: "medium", timeStyle: "short" }) : "";
  const latestStamp = (key: "finalizedAt" | "approvedAt") => scoped.map(({ row }) => row[key] || "").sort().at(-1) || "";
  const finalizedAt = locked ? formatStamp(latestStamp("finalizedAt")) : "";
  const approvedAt = payrollApproved ? formatStamp(latestStamp("approvedAt")) : "";
  const approvers = [...new Set(scoped.map(({ row }) => row.approvedBy).filter(Boolean))].join(", ");
  const openManual = (row: StaffRow) => {
    requestRef.current?.abort();
    manualOpenRef.current = true;
    setLoading(false);
    setManualError("");
    setManualFor(row);
    setManualStatus(row.manualStatus || "Present");
    setManualIn(row.checkIn.slice(0, 5));
    setManualOut(row.checkOut.slice(0, 5));
    setManualBreak(row.breakMinutes);
    setManualReason("");
  };
  const closeManual = () => {
    if (mutationRef.current) return;
    manualOpenRef.current = false;
    setManualFor(null);
    setManualError("");
  };
  const saveManual = async () => {
    if (!manualFor || mutationRef.current) return;
    if (!manualReason.trim()) { setManualError("Enter the reason for this manual attendance mark."); return; }
    if (["Present", "Late", "Half Day"].includes(manualStatus) && !manualIn) { setManualError("Enter a check-in time for this status."); return; }
    if (manualOut && (!manualIn || manualOut <= manualIn)) { setManualError("Check-out must be later than check-in."); return; }
    if (!Number.isInteger(manualBreak) || manualBreak < 0 || manualBreak > 180) { setManualError("Break must be between 0 and 180 minutes."); return; }
    requestRef.current?.abort();
    mutationRef.current = true;
    setManualError("");
    setSaving(true);
    try {
      const response = await fetch("/api/staff-attendance", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ employeeId: manualFor.id, date, status: manualStatus, checkIn: manualIn, checkOut: manualOut, breakMinutes: manualBreak, reason: manualReason }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Manual attendance could not be saved.");
      if (!data.row) throw new Error("Attendance was saved, but the updated record could not be loaded. Close this form and use Load Attendance.");
      setRows(current => current.map(row => row.id === data.row.id ? data.row : row));
      manualOpenRef.current = false;
      setManualFor(null);
      setReviewError("");
      flash(`Attendance saved for ${data.row.name}: ${data.row.manualStatus}.`);
    } catch (error) { setManualError(error instanceof Error ? error.message : "Manual attendance could not be saved."); }
    finally { mutationRef.current = false; setSaving(false); }
  };
  const saveReview = async (action: "finalize" | "approve") => {
    if (busy || mutationRef.current || manualOpenRef.current || !loaded || !canApprove) return;
    setReviewError("");
    if (!scoped.length) { setReviewError("No staff records are loaded for this selection."); return; }
    if (reviewCount) {
      setTab("Review");
      setQuery("");
      setReviewError("Attendance needs review for: " + scoped.filter(({ result }) => result.needsReview).map(({ row }) => row.name).join(", ") + ". Complete missing attendance or correct punches before finalizing.");
      return;
    }
    requestRef.current?.abort();
    mutationRef.current = true;
    setSaving(true);
    try {
      const response = await fetch("/api/staff-attendance", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, date, policy: shift, department }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error + (data.pending?.length ? " " + data.pending.join(", ") : ""));
      mutationRef.current = false;
      await loadAttendance(date);
      setTab("Approval");
      flash(action === "finalize" ? "Attendance finalized and saved. HR approval is pending." : "HR approval saved. Attendance is available to payroll.");
    } catch (error) { setReviewError(error instanceof Error ? error.message : "Attendance approval could not be saved."); }
    finally { mutationRef.current = false; setSaving(false); }
  };
  const finalize = () => { void saveReview("finalize"); };
  const approvePayroll = () => { void saveReview("approve"); };

  return (
    <section className={`${staffStyles.page} staff-attendance-page`}>
      <StaffHead
        actions={
          <div className="head-actions">
            <button type="button" className="btn primary" disabled={busy || !rows.some((row) => row.canMark)} onClick={() => { const row = visible.find((item) => item.row.canMark)?.row || rows.find((item) => item.canMark); if (row) openManual(row); }}>
              Manual Attendance
            </button>
            <button type="button" className="btn secondary" onClick={() => flash("Staff attendance report exported.")}>
              Export
            </button>
            {locked ? (
              <span className="attendance-locked"><LockKeyhole size={14} /> {payrollApproved ? "HR approved" : "Finalized · HR approval pending"}</span>
            ) : (
              <button type="button" className="btn primary" disabled={busy || !loaded || !canApprove} onClick={finalize}>
                <ShieldCheck size={15} /> Finalize Attendance
              </button>
            )}
          </div>
        }
        art={
          <>
            <div className={staffStyles.artSheet}><Users size={30} strokeWidth={1.5} /><span /><span /><span /></div>
            <div className={staffStyles.artBadge}><ShieldCheck size={24} strokeWidth={1.8} /></div>
            <i className={staffStyles.artDot} />
          </>
        }
        eyebrow={page.module}
        lead={page.subtitle}
        title={initialTab === "Approval" ? "Attendance HR Approval" : "Staff Attendance"}
      />

      <StaffChannel icon={<Clock3 size={18} />} tag="Shift Policy" title="Attendance calculation policy">
        10-minute grace · half day below 4 worked hours · overtime after 8h 30m net · breaks deducted from worked time.
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Total Staff", value: scoped.length, icon: <Users size={19} /> },
        { label: "Present / Duty", value: presentCount, icon: <CheckCircle2 size={19} /> },
        { label: "Late / Half Day", value: lateCount + halfDayCount, icon: <Clock3 size={19} /> },
        { label: "Needs Review", value: reviewCount, icon: <AlertTriangle size={19} /> },
        { label: "Overtime", value: formatMinutes(overtimeMinutes), icon: <TimerReset size={19} /> },
      ]} />

      <StaffRail
        active={tab === "Approval" ? 1 : 0}
        onSelect={(index) => setTab(index === 0 ? "Review" : "Approval")}
        steps={["Punch & Exception Review", "HR Approval & Payroll"]}
      />

      {reviewError && <StaffToast onDismiss={() => setReviewError("")} tone="bad">{reviewError}</StaffToast>}
      {notice && <StaffToast onDismiss={() => setNotice("")} tone="ok">{notice}</StaffToast>}

      {tab === "Review" ? (
        <>
          <StaffPanel
            step="01"
            title="HR attendance review"
            subtitle="Select date, department and shift. Calculations follow the selected shift policy."
            controls={
              <div className="staff-selector-grid">
                <label>Date<input type="date" disabled={busy} value={date} onChange={(e) => { setDate(e.target.value); setLoaded(false); }} /></label>
                <label>
                  Department
                  <select disabled={busy} value={department} onChange={(e) => { setDepartment(e.target.value); setReviewError(""); }}>
                    <option>All Departments</option>
                    {[...new Set(rows.map((row) => row.department))].sort().map((name) => <option key={name}>{name}</option>)}
                  </select>
                </label>
                <label>
                  Shift policy
                  <select disabled={busy} value={shift} onChange={(e) => { setLoaded(false); setShift(e.target.value); }}>
                    <option>Morning (08:00 - 16:00)</option>
                    <option>Afternoon (12:00 - 20:00)</option>
                  </select>
                </label>
                <button type="button" className="btn primary" disabled={busy} onClick={() => void loadAttendance(date)}>
                  <Users size={15} /> {busy ? "Loading..." : "Load Attendance"}
                </button>
              </div>
            }
          >
            <div className="shift-policy"><Clock3 size={16} /><span><strong>Policy:</strong> 10-minute grace · half day below 4 worked hours · overtime after 8h 30m net · breaks deducted from worked time.</span></div>
          </StaffPanel>

          <StaffPanel
            step="02"
            title="Staff attendance records"
            subtitle={`${scoped.length} staff record(s)`}
            controls={
              <div className="attendance-toolbar">
                <label><Search size={16} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search staff, ID, role or department" /></label>
                <div className="staff-review-legend">
                  <span><i className="review-dot" /> Needs review {reviewCount}</span>
                  <span><i className="late-dot" /> Late {lateCount}</span>
                  <span><i className="overtime-dot" /> Overtime {calculated.filter(({ result }) => result.overtimeMinutes > 0).length}</span>
                </div>
                <button type="button" className="btn secondary" disabled={locked} onClick={() => {
                  setQuery("");
                  setReviewError(reviewCount ? "Needs review: " + scoped.filter(({ result }) => result.needsReview).map(({ row }) => row.name).join(", ") : "");
                  flash(reviewCount ? `${reviewCount} exception(s) require HR action.` : "All exceptions are resolved.");
                }}>
                  <FileCheck2 size={14} /> Review Exceptions
                </button>
              </div>
            }
          >
            <div className="table-wrap">
              <div className="records-table staff-attendance-table">
                <div className="records-row fee-head">
                  <span />
                  <span>Staff member</span>
                  <span>Check-in / out</span>
                  <span>Break</span>
                  <span>Calculated attendance</span>
                  <span>Policy result</span>
                  <span>Exception review</span>
                </div>
                {visible.map(({ row, result }) => (
                  <div className={`records-row fee-row ${result.needsReview ? "staff-row-review" : ""}`} key={row.id}>
                    <span>
                      <div className="attendance-student staff-person">
                        <i>{row.name.split(" ").map((part) => part[0]).join("")}</i>
                        <div>
                          <strong>{row.name}</strong>
                          <small>{row.id} · {row.department} · {row.role}{row.scanCount ? ` · ${row.scanSource || "Barcode"}` : ""}</small>
                        </div>
                      </div>
                    </span>
                    <span>
                      <div className="punch-fields">
                        <label>IN<input type="time" step={1} disabled={locked} value={row.checkIn} readOnly /></label>
                        <label>OUT<input type="time" step={1} disabled={locked} value={row.checkOut} readOnly /></label>
                      </div>
                    </span>
                    <span>
                      <label className="break-field"><input type="number" min="0" max="180" disabled={locked} value={row.breakMinutes} readOnly /><span>min</span></label>
                    </span>
                    <span>
                      <div className="staff-calculation">
                        <strong>{result.worked}</strong>
                        <small>{result.lateMinutes ? `${result.lateMinutes}m late` : "On-time policy"}{result.overtimeMinutes ? ` · ${result.overtimeMinutes}m OT` : ""}</small>
                      </div>
                    </span>
                    <span>
                      <span className={`staff-result ${result.tone}`}>{result.status}</span>
                      {result.status === "Missing Checkout" && <small className="missing-note">Not marked absent</small>}
                    </span>
                    <span>
                      <div className="manual-attendance-action">
                        <span className="muted">{row.manualStatus ? `Manual · ${row.manualStatus}` : row.scanCount ? `${row.scanSource || "Barcode"} scan` : "No mark yet"}</span>
                        <button type="button" className="btn secondary" disabled={busy || !row.canMark} onClick={() => openManual(row)}>
                          {row.manualStatus ? "Edit manual mark" : "Mark manually"}
                        </button>
                      </div>
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="attendance-submit-bar">
              <div>
                <strong>{reviewCount ? `${reviewCount} exception(s) unresolved` : "All records ready to finalize"}</strong>
                <span>Late, half-day and overtime are calculated from shift policy; HR approval is required before payroll.</span>
              </div>
              <button type="button" className="btn primary" disabled={busy || !loaded || locked || !canApprove} onClick={finalize}>
                <ShieldCheck size={14} /> Finalize Review
              </button>
            </div>
          </StaffPanel>
        </>
      ) : (
        <StaffPanel
          step="03"
          title="HR Approval & Payroll"
          subtitle="Review the finalized summary before releasing attendance calculations to payroll."
          controls={
            <button type="button" className="btn primary" disabled={busy || !canApprove || !locked || payrollApproved} onClick={approvePayroll}>
              <BriefcaseBusiness size={15} /> {payrollApproved ? "Approved for Payroll" : "HR Approve for Payroll"}
            </button>
          }
        >
          <div className="staff-approval-grid">
            <article className="payroll-approval-card">
              <div className={`approval-icon ${payrollApproved ? "approved" : ""}`}>{payrollApproved ? <CheckCircle2 size={26} /> : <LockKeyhole size={26} />}</div>
              <div>
                <p className="eyebrow">Payroll control</p>
                <h2>{!locked ? "Attendance not finalized" : payrollApproved ? "Approved for payroll" : "HR approval required"}</h2>
                <p>{!locked ? "Resolve exceptions and finalize attendance first." : payrollApproved ? "The approved attendance snapshot is available to payroll. Further changes require a new controlled review." : "Review the finalized summary before releasing attendance calculations to payroll."}</p>
              </div>
              <dl>
                <div><dt>Date</dt><dd>{date}</dd></div>
                <div><dt>Shift</dt><dd>{shift}</dd></div>
                <div><dt>Present / duty</dt><dd>{presentCount}</dd></div>
                <div><dt>Late / half day</dt><dd>{lateCount} / {halfDayCount}</dd></div>
                <div><dt>Overtime</dt><dd>{formatMinutes(overtimeMinutes)}</dd></div>
                <div><dt>Finalized</dt><dd>{finalizedAt || "Not yet"}</dd></div>
              </dl>
            </article>
            <article className="attendance-audit-card">
              <h2>Approval history</h2>
              <div className="audit-event"><i /><div><strong>Roster loaded</strong><span>{date} · {department} · {shift}</span></div></div>
              {locked && <div className="audit-event"><i /><div><strong>Attendance finalized</strong><span>{finalizedAt} · exceptions resolved</span></div></div>}
              {payrollApproved && <div className="audit-event approved"><i /><div><strong>HR payroll approval</strong><span>{approvedAt} · {approvers}</span></div></div>}
              <div className="payroll-rule"><ShieldCheck size={16} /> Payroll cannot consume unapproved attendance calculations.</div>
            </article>
          </div>
        </StaffPanel>
      )}

      {manualFor && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeManual(); }}>
          <form role="dialog" aria-modal="true" aria-labelledby="staff-manual-title" className="modal-card staff-manual-modal" onMouseDown={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); void saveManual(); }}>
            <div className="modal-heading">
              <div>
                <p className="eyebrow">Biometric fallback</p>
                <h2 id="staff-manual-title">Manual staff attendance</h2>
                <span>{date} · Recorded with your name and reason</span>
              </div>
              <button type="button" className="icon-btn" disabled={saving} onClick={closeManual} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            {manualError && <div className="notice error" role="alert"><AlertTriangle size={16} /> {manualError}</div>}
            <fieldset className="form-grid" disabled={saving} style={{ border: 0, padding: 0 }}>
              <label>
                Staff / teacher
                <select value={manualFor.id} onChange={(event) => { const next = rows.find((row) => row.id === event.target.value); if (next) openManual(next); }}>
                  {rows.filter((row) => row.canMark).map((row) => <option key={row.id} value={row.id}>{row.name} · {row.id}</option>)}
                </select>
              </label>
              <label>
                Status
                <select value={manualStatus} onChange={(event) => { const next = event.target.value as ManualStatus; setManualStatus(next); if (next === "Absent" || next === "Approved Leave") { setManualIn(""); setManualOut(""); } }}>
                  <option>Present</option>
                  <option>Absent</option>
                  <option>Late</option>
                  <option>Half Day</option>
                  <option>Approved Leave</option>
                  <option>Field Duty</option>
                </select>
              </label>
              <label>Check-in<input type="time" value={manualIn} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => setManualIn(event.target.value)} /></label>
              <label>Check-out<input type="time" value={manualOut} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => setManualOut(event.target.value)} /></label>
              <label>Break (minutes)<input type="number" min="0" max="180" value={manualBreak} onChange={(event) => setManualBreak(Number(event.target.value))} /></label>
              <label className="manual-reason">Reason for manual entry *<textarea rows={3} value={manualReason} onChange={(event) => setManualReason(event.target.value)} placeholder="e.g. biometric device unavailable" /></label>
            </fieldset>
            {["Present", "Late", "Half Day"].includes(manualStatus) && !manualOut && <p className="permission-note">You can save a check-in now. Add check-out before finalizing this attendance for payroll.</p>}
            <div className="permission-note"><ShieldCheck size={16} /> Manual marks are saved to attendance and retained in the audit history. Barcode scans remain unchanged.</div>
            <div className="head-actions">
              <button type="button" className="btn secondary" disabled={saving} onClick={closeManual}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? "Saving..." : "Save manual attendance"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
