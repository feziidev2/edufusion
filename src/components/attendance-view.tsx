"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BellRing, CheckCircle2, Clock3, FileClock, LockKeyhole, Search, ShieldCheck, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { validateManualEntry } from "@/lib/student-manual-attendance";

type Status = "Present" | "Absent" | "Late" | "Approved Leave" | "Half Day" | "Unmarked";
type Student = { id: string; roll: string; name: string; status: Status; reason: string; locked: number; source?: string; sourceDetail?: string; checkInAt?: string; checkOutAt?: string; breakTime?: string; breakMinutes?: number; lateMinutes?: number; workedMinutes?: number };
type ManualStudent = Student & { sectionId: number; className: string; sectionName: string; campus: string; studentStatus?: string };
type AllClassStudent = ManualStudent & { recordRevision: string | null };
type Section = { id: number; className: string; sectionName: string; campus: string; sessionName: string; teacherId: number | null; teacherName: string | null; students: number };
type Teacher = { id: number; name: string; campus: string };
type Correction = { id: number; studentId: string; studentName: string; from: Status; to: Status; reason: string; requestedAt: string; state: "Pending" | "Approved"; approvedAt?: string };
type ManualFallback = { id: number; reason: string; actorName: string; studentCount: number; submittedAt: string };
type ManualEntry = { id: number; studentName: string; studentId: string; status: Status; previousStatus: Status | null; reason: string; actorName: string; createdAt: string; checkIn: string; checkOut: string; breakTime: string; breakMinutes: number };

const statuses: Status[] = ["Present", "Absent", "Late", "Approved Leave", "Half Day", "Unmarked"];
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const formatMinutes = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
const displayTime = (value?: string) => value ? value.replace("T", " ") : "—";
const calculatedMinutes = (student: Student) => student.checkInAt && student.checkOutAt
  ? Math.max(0, (Date.parse(`${student.checkOutAt}:00Z`) - Date.parse(`${student.checkInAt}:00Z`)) / 60000 - (student.breakMinutes || 0))
  : student.workedMinutes || 0;

export default function AttendanceView({ page }: { page: PageSpec }) {
  const sheetRef = useRef<HTMLElement>(null);
  const [roster, setRoster] = useState<Student[]>([]);
  const [allRoster, setAllRoster] = useState<AllClassStudent[]>([]);
  const [allLoading, setAllLoading] = useState(false);
  const [allError, setAllError] = useState("");
  const [canDeleteManual, setCanDeleteManual] = useState(false);
  const [deleteFor, setDeleteFor] = useState<(AllClassStudent & { date: string; session: string }) | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [sections, setSections] = useState<Section[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [sectionId, setSectionId] = useState(0);
  const [teacherId, setTeacherId] = useState(0);
  const [date, setDate] = useState(today);
  const [session, setSession] = useState("Morning");
  const [loaded, setLoaded] = useState(false);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<"Sheet" | "All" | "Corrections">("All");
  const [query, setQuery] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [correctionFor, setCorrectionFor] = useState<Student | null>(null);
  const [correctionStatus, setCorrectionStatus] = useState<Status>("Present");
  const [correctionReason, setCorrectionReason] = useState("");
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [manualMode, setManualMode] = useState(false);
  const [fallbackReason, setFallbackReason] = useState("");
  const [savedFallback, setSavedFallback] = useState<ManualFallback | null>(null);
  const [manualEntries, setManualEntries] = useState<ManualEntry[]>([]);
  const [manualFor, setManualFor] = useState<ManualStudent | null>(null);
  const [manualOptions, setManualOptions] = useState<ManualStudent[]>([]);
  const [manualLoading, setManualLoading] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualStatus, setManualStatus] = useState<Status>("Present");
  const [manualIn, setManualIn] = useState("");
  const [manualOut, setManualOut] = useState("");
  const [manualBreak, setManualBreak] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [manualError, setManualError] = useState("");
  const [manualSuccess, setManualSuccess] = useState("");

  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(""), 3200); };
  const selected = sections.find((section) => section.id === sectionId);
  const allClasses = tab === "All";
  const className = selected ? `${selected.className} - ${selected.sectionName}` : "Choose class / section";
  const campusTeachers = teachers.filter((item) => item.campus === selected?.campus);
  const rememberSheet = (nextSectionId: number, nextDate: string, nextSession: string, student = "", showAll = false) => {
    const url = new URL(window.location.href);
    url.searchParams.set("sectionId", String(nextSectionId));
    url.searchParams.set("date", nextDate);
    url.searchParams.set("session", nextSession);
    if (student) url.searchParams.set("student", student);
    else url.searchParams.delete("student");
    if (showAll) url.searchParams.set("scope", "all");
    else url.searchParams.delete("scope");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  };
  const resetSheet = () => { setTab("Sheet"); setLoaded(false); setRoster([]); setAllRoster([]); setCorrections([]); setManualEntries([]); setLocked(false); setDirty(false); setManualMode(false); setFallbackReason(""); setSavedFallback(null); setManualFor(null); setQuery(""); setReviewOnly(false); setFinalizeOpen(false); };
  const loadAllRoster = useCallback(async (day: string, attendanceSession: string) => {
    setAllLoading(true);
    setAllError("");
    try {
      const params = new URLSearchParams({ scope: "all", date: day, session: attendanceSession });
      const response = await fetch(`/api/student-attendance?${params}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Attendance sheet could not be loaded.");
      setAllRoster(data.roster);
      setCanDeleteManual(data.canDeleteManual === true);
    } catch (error) {
      setAllError(error instanceof Error ? error.message : "Attendance sheet could not be loaded.");
    } finally {
      setAllLoading(false);
    }
  }, []);
  const loadRoster = useCallback(async (id: number, day: string, attendanceSession: string, preserveDraft = false) => {
    if (!id) return false;
    setBusy(true);
    try {
      const response = await fetch(`/api/student-attendance?sectionId=${id}&date=${encodeURIComponent(day)}&session=${encodeURIComponent(attendanceSession)}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Roster could not be loaded.");
      setRoster((previous) => {
        if (!preserveDraft) return data.roster;
        const drafts = new Map(previous.filter((student) => !student.locked).map((student) => [student.id, student]));
        return (data.roster as Student[]).map((student) => {
          const draft = drafts.get(student.id);
          return draft && !student.locked ? { ...student, status: draft.status, reason: draft.reason } : student;
        });
      });
      setCorrections(data.corrections || []);
      setManualEntries(data.manualEntries || []);
      setSavedFallback(data.manualFallback || null);
      setLocked(data.locked);
      if (data.locked) setTeacherId(Number(data.savedTeacherId) || 0);
      if (!preserveDraft) setDirty(false);
      setLoaded(true);
      return true;
    } catch (error) { flash(error instanceof Error ? error.message : "Roster could not be loaded."); return false; }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    let active = true;
    fetch("/api/student-attendance", { cache: "no-store" }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Attendance setup could not be loaded.");
      if (!active) return;
      setSections(data.sections);
      setTeachers(data.teachers);
      const params = new URLSearchParams(window.location.search);
      const savedId = Number(params.get("sectionId"));
      const first = data.sections.find((section: Section) => section.id === savedId) ||
        data.sections.find((section: Section) => Number(section.students) > 0) || data.sections[0];
      const savedDate = params.get("date") || "";
      const initialDate = /^\d{4}-\d{2}-\d{2}$/.test(savedDate) ? savedDate : today();
      const savedSession = params.get("session") || "";
      const initialSession = ["Morning", "Period 1", "Period 2"].includes(savedSession) ? savedSession : "Morning";
      if (first) { setSectionId(first.id); setDate(initialDate); setSession(initialSession);
        setQuery((params.get("student") || "").slice(0, 100));
        setTeacherId(Number(data.teachers.find((teacher: Teacher) => teacher.id === first.teacherId)?.id || data.teachers.find((teacher: Teacher) => teacher.campus === first.campus)?.id) || 0);
        void loadRoster(first.id, initialDate, initialSession);
        void loadAllRoster(initialDate, initialSession);
      }
    }).catch((error) => { if (active) flash(error instanceof Error ? error.message : "Attendance setup could not be loaded."); });
    return () => { active = false; };
  }, [loadRoster, loadAllRoster]);
  useEffect(() => {
    if (!sectionId || !loaded || busy || dirty || manualFor || allClasses) return;
    const timer = window.setInterval(() => { if (!document.hidden) void loadRoster(sectionId, date, session); }, 30000);
    return () => window.clearInterval(timer);
  }, [sectionId, date, session, loaded, busy, dirty, manualFor, allClasses, loadRoster]);
  const counts = useMemo(() => Object.fromEntries(statuses.map((status) => [status, roster.filter((student) => student.status === status).length])) as Record<Status, number>, [roster]);
  const matchesSearch = (student: Student) => `${student.name} ${student.id} ${student.roll}`.toLowerCase().includes(query.trim().toLowerCase());
  const visible = roster.filter((student) => matchesSearch(student) &&
    (!reviewOnly || ["Unmarked", "Absent", "Late", "Approved Leave", "Half Day"].includes(student.status)));
  const exceptionCount = roster.filter((student) => ["Absent", "Late", "Approved Leave", "Half Day"].includes(student.status)).length;
  const finalizedCount = roster.filter((student) => student.locked).length;
  const showAllClasses = () => {
    setQuery("");
    setReviewOnly(false);
    setTab("All");
    rememberSheet(sectionId, date, session, "", true);
    void loadAllRoster(date, session);
  };
  const openClassRoster = () => {
    setQuery("");
    setReviewOnly(false);
    setTab("Sheet");
    rememberSheet(sectionId, date, session);
    void loadRoster(sectionId, date, session, dirty);
  };
  const changeAttendancePeriod = (day: string, attendanceSession: string) => {
    resetSheet();
    setTab(allClasses ? "All" : "Sheet");
    setDate(day);
    setSession(attendanceSession);
    rememberSheet(sectionId, day, attendanceSession, "", allClasses);
    void loadRoster(sectionId, day, attendanceSession);
    if (allClasses) void loadAllRoster(day, attendanceSession);
  };
  const updateStudent = (id: string, patch: Partial<Student>) => { setDirty(true); setRoster((all) => all.map((student) => student.id === id ? { ...student, ...patch } : student)); };
  const setStatus = (student: Student, status: Status) => { if (!student.locked) updateStudent(student.id, { status, reason: ["Absent", "Late", "Approved Leave", "Half Day"].includes(status) ? student.reason : "" }); };
  const markAllPresent = () => { if (locked) return; setDirty(true); setRoster((all) => all.map((student) => student.locked ? student : { ...student, status: "Present", reason: "" })); flash("Unmarked students marked present. Set exceptions before submitting."); };
  const selectManualStudent = (student: ManualStudent) => {
    setManualError("");
    setManualFor(student); setManualStatus(student.status === "Unmarked" ? "Present" : student.status);
    const needsTime = student.status !== "Absent" && student.status !== "Approved Leave";
    setManualIn(needsTime ? student.checkInAt || "" : ""); setManualOut(needsTime ? student.checkOutAt || "" : "");
    setManualBreak(needsTime ? student.breakTime || "" : "");
    setManualReason("");
  };
  const fetchManualOptions = async () => {
    const response = await fetch(`/api/student-attendance?manualOptions=1&date=${encodeURIComponent(date)}&session=${encodeURIComponent(session)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Student list could not be loaded.");
    const options = data.manualStudents as ManualStudent[];
    setManualOptions(options);
    return options;
  };
  const openManual = async (preferred?: Student, preferredSectionId = sectionId) => {
    setManualLoading(true);
    setManualSuccess("");
    try {
      const options = await fetchManualOptions();
      const first = options.find((student) => student.id === preferred?.id && student.sectionId === preferredSectionId) ||
        options.find((student) => student.sectionId === sectionId && !student.locked) ||
        options.find((student) => student.sectionId > 0) || options[0];
      if (first) selectManualStudent(first);
      else flash("No active students are enrolled in your available sections.");
    } catch (error) { flash(error instanceof Error ? error.message : "Student list could not be loaded."); }
    finally { setManualLoading(false); }
  };
  const saveManual = async (addAnother = false) => {
    if (manualSaving) return;
    if (!manualFor?.sectionId) { setManualError("This student is not eligible for attendance in the selected academic session."); return; }
    const checked = validateManualEntry({ date, session, status: manualStatus as Exclude<Status, "Unmarked">,
      reason: manualReason, checkInAt: manualIn, checkOutAt: manualOut, breakTime: manualBreak });
    if (checked.error) { setManualError(checked.error); return; }
    setManualError("");
    setManualSuccess("");
    setManualSaving(true);
    setBusy(true);
    try {
      const response = await fetch("/api/student-attendance", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "manual-mark", sectionId: manualFor.sectionId, teacherId: 0, date, session,
          studentId: manualFor.id, status: manualStatus, checkInAt: manualIn, checkOutAt: manualOut,
          breakTime: manualBreak, reason: manualReason.trim() }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Manual attendance could not be saved.");
      const savedStudent = {
        ...manualFor,
        status: manualStatus,
        locked: 1,
        checkInAt: manualIn,
        checkOutAt: manualOut,
        breakTime: manualBreak,
      };
      const options = manualOptions.map((student) =>
        student.id === savedStudent.id && student.sectionId === savedStudent.sectionId ? savedStudent : student);
      setManualOptions(options);
      showAllClasses();
      if (sectionId === savedStudent.sectionId) await loadRoster(sectionId, date, session, dirty);

      const unmarked = options.filter((student) => student.sectionId > 0 && !student.locked);
      const next = unmarked.find((student) => student.sectionId === savedStudent.sectionId) || unmarked[0];
      if (addAnother && next) {
        selectManualStudent(next);
        setManualSuccess(`Attendance saved for ${savedStudent.name}.`);
      } else if (addAnother) {
        selectManualStudent(savedStudent);
        setManualSuccess(`Attendance saved for ${savedStudent.name}. All eligible students have finalized marks.`);
      } else {
        setManualFor(null);
        window.requestAnimationFrame(() => sheetRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
        flash(`Attendance saved for ${savedStudent.name}.`);
      }
    } catch (error) { setManualError(error instanceof Error ? error.message : "Manual attendance could not be saved."); }
    finally { setBusy(false); setManualSaving(false); }
  };
  const submitAttendance = async () => {
    if (counts.Unmarked > 0) { flash(`${counts.Unmarked} student(s) are still unmarked. Complete the roster before submitting.`); return; }
    if (!roster.length) { flash("There are no enrolled students in this section."); return; }
    if (manualMode && (fallbackReason.trim().length < 10 || fallbackReason.trim().length > 500)) { flash("Explain the device or system outage in 10 to 500 characters."); return; }
    setBusy(true);
    try {
      const response = await fetch("/api/student-attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sectionId, teacherId, date, session, mode: manualMode ? "ManualFallback" : undefined, fallbackReason: manualMode ? fallbackReason.trim() : undefined, roster: roster.map(({ id, status, reason }) => ({ id, status, reason })) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Attendance could not be saved.");
      setFinalizeOpen(false);
      await loadRoster(sectionId, date, session);
      flash(manualMode ? "Manual fallback attendance finalized with an outage audit record." : "Student attendance finalized and saved.");
    } catch (error) { flash(error instanceof Error ? error.message : "Attendance could not be saved."); }
    finally { setBusy(false); }
  };
  const requestCorrection = async () => {
    if (!correctionFor || !correctionReason.trim() || correctionStatus === correctionFor.status) return;
    setBusy(true);
    try {
      const response = await fetch("/api/student-attendance", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "request", sectionId, date, session, studentId: correctionFor.id, status: correctionStatus, reason: correctionReason }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Correction could not be saved.");
      setCorrectionFor(null); setCorrectionReason(""); setTab("Corrections");
      await loadRoster(sectionId, date, session);
      flash("Correction request saved for approval.");
    } catch (error) { flash(error instanceof Error ? error.message : "Correction could not be saved."); }
    finally { setBusy(false); }
  };
  const approveCorrection = async (item: Correction) => {
    setBusy(true);
    try {
      const response = await fetch("/api/student-attendance", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "approve", sectionId, date, session, correctionId: item.id }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Correction could not be approved.");
      await loadRoster(sectionId, date, session);
      flash("Correction approved and attendance updated.");
    } catch (error) { flash(error instanceof Error ? error.message : "Correction could not be approved."); }
    finally { setBusy(false); }
  };

  const deleteManualMark = async () => {
    if (!deleteFor?.recordRevision || deleting || deleteReason.trim().length < 5) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const response = await fetch("/api/student-attendance", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sectionId: deleteFor.sectionId,
          studentId: deleteFor.id,
          date: deleteFor.date,
          session: deleteFor.session,
          revision: deleteFor.recordRevision,
          reason: deleteReason.trim(),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Manual attendance could not be deleted.");

      setAllRoster((rows) => rows.filter((row) => row.id !== deleteFor.id || row.sectionId !== deleteFor.sectionId));
      await loadAllRoster(date, session);
      if (sectionId === deleteFor.sectionId) await loadRoster(sectionId, date, session, dirty);
      setDeleteFor(null);
      flash(`Manual mark deleted for ${deleteFor.name}.`);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Manual attendance could not be deleted.");
    } finally {
      setDeleting(false);
    }
  };

  const exportRoster = () => {
    const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const headers = ["Admission No", "Roll", "Student", "Status", "Reason"];
    const fields = (row: Student) => [row.id, row.roll, row.name, row.status, row.reason];
    const lines = allClasses
      ? [[...headers, "Class", "Section", "Campus"], ...allRoster.map((row) => [...fields(row), row.className, row.sectionName, row.campus])]
      : [headers, ...roster.map(fields)];
    const blob = new Blob(["\uFEFF", lines.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const scope = allClasses ? "all-classes" : `${selected?.className || "class"}-${selected?.sectionName || "section"}`;
    link.download = `attendance-${scope}-${date}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const marked = roster.length - counts.Unmarked;
  return <div className="attendance-page">
    <section className="page-head"><div><p className="eyebrow">{page.module}</p><h1>Students Attendance</h1><p>Select a class, load its enrolled roster, mark exceptions, preview totals, and finalize attendance. Teachers assigned to the section or the principal can use manual fallback during an outage.</p></div><div className="head-actions"><button className="btn primary" disabled={busy || manualLoading || !sections.length} onClick={() => void openManual(visible.find((item) => !item.locked) || roster.find((item) => !item.locked) || visible[0] || roster[0])}>{manualLoading ? "Loading students..." : "Manual Attendance"}</button><button className="btn secondary" disabled={!loaded || allLoading || (allClasses && !!allError)} onClick={exportRoster}>Export</button>{!allClasses && (locked ? <span className="attendance-locked"><LockKeyhole size={14}/>Locked after submission</span> : <button className="btn primary" disabled={busy || !roster.length} onClick={() => setFinalizeOpen(true)}><ShieldCheck size={15}/>{manualMode ? "Finalize Manual Attendance" : "Finalize Attendance"}</button>)}</div></section>
    {notice && <div className="notice success"><CheckCircle2 size={16}/>{notice}</div>}
    <section className="attendance-selector"><div><h2>Attendance session</h2><p>Use Load Roster to review and finalize the selected class.</p></div><div className="attendance-selector-grid"><label>Teacher<select value={teacherId} disabled={locked || busy || !sectionId} onChange={(e) => setTeacherId(Number(e.target.value))}><option value={0}>Choose teacher</option>{selected?.teacherId && !campusTeachers.some((item) => item.id === selected.teacherId) ? <option value={selected.teacherId}>{selected.teacherName || "Assigned teacher"}</option> : null}{campusTeachers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Date<input type="date" disabled={busy || allLoading || manualLoading || manualSaving} value={date} onChange={(e) => { changeAttendancePeriod(e.target.value, session); }}/></label><label>Class / section<select value={sectionId} disabled={busy || allLoading || manualLoading || manualSaving} onChange={(e) => { resetSheet(); rememberSheet(Number(e.target.value), date, session); const nextSection = sections.find((item) => item.id === Number(e.target.value)); setSectionId(Number(e.target.value)); setTeacherId(Number(teachers.find((teacher) => teacher.id === nextSection?.teacherId)?.id || teachers.find((teacher) => teacher.campus === nextSection?.campus)?.id) || 0); void loadRoster(Number(e.target.value), date, session); }}>{sections.map((item) => <option key={item.id} value={item.id}>{item.className} - {item.sectionName} · {item.campus}</option>)}</select></label><label>Attendance session<select value={session} disabled={busy || allLoading || manualLoading || manualSaving} onChange={(e) => { changeAttendancePeriod(date, e.target.value); }}><option>Morning</option><option>Period 1</option><option>Period 2</option></select></label><button className="btn primary" disabled={busy || allLoading || manualLoading || !sectionId} onClick={openClassRoster}><Users size={15}/>{busy || allLoading ? "Loading..." : "Load Roster"}</button></div></section>
    {loaded && !allClasses && <section className="attendance-manual-fallback"><div><h2>Manual attendance fallback</h2><p>Use when barcode, biometric, or another attendance device is unavailable. Mark each student in the sheet below; the outage reason and operator are saved with the finalized register.</p></div>{savedFallback ? <div className="attendance-fallback-saved"><ShieldCheck size={17}/><span>Manual fallback #{savedFallback.id} submitted by {savedFallback.actorName} on {savedFallback.submittedAt}. Reason: {savedFallback.reason}</span></div> : !locked ? <><label className="attendance-fallback-toggle"><input type="checkbox" checked={manualMode} onChange={(event) => { setManualMode(event.target.checked); setFallbackReason(""); }}/><span>Use manual fallback for this register</span></label>{manualMode && <label className="attendance-fallback-reason">Device or system outage reason *<textarea rows={2} maxLength={500} value={fallbackReason} onChange={(event) => setFallbackReason(event.target.value)} placeholder="Which attendance device or service failed? Add a brief reason (at least 10 characters)."/></label>}</> : null}</section>}
    {loaded && <>
      {!allClasses && <section className="metric-grid attendance-metrics" aria-label="Live attendance preview"><article className="metric tone-blue"><div className="metric-icon"><Users size={18}/></div><span>Total Students</span><strong>{roster.length}</strong><small>{className}</small></article><article className="metric tone-green"><div className="metric-icon"><CheckCircle2 size={18}/></div><span>Present</span><strong>{counts.Present}</strong><small>{roster.length ? Math.round(counts.Present / roster.length * 100) : 0}% of roster</small></article><article className="metric tone-red"><div className="metric-icon"><AlertTriangle size={18}/></div><span>Absent</span><strong>{counts.Absent}</strong><small>{locked ? "Finalized" : "Final marking pending"}</small></article><article className="metric tone-orange"><div className="metric-icon"><Clock3 size={18}/></div><span>Late / Leave</span><strong>{counts.Late + counts["Approved Leave"]}</strong><small>{counts.Late} late · {counts["Approved Leave"]} leave</small></article><article className="metric tone-purple"><div className="metric-icon"><FileClock size={18}/></div><span>Marked</span><strong>{marked}/{roster.length}</strong><small>{counts.Unmarked ? `${counts.Unmarked} still unmarked` : "Ready to submit"}</small></article></section>}
      <div className="tabs" role="tablist" aria-label="Attendance workflow">
        <button className={allClasses ? "active" : ""} disabled={allLoading || manualLoading} onClick={showAllClasses}>All classes</button>
        <button className={tab === "Corrections" ? "active" : ""} onClick={() => { rememberSheet(sectionId, date, session); setTab("Corrections"); }}>Corrections & History <span className="subject-count">{corrections.length + manualEntries.length}</span></button>
      </div>
      {allClasses ? <section ref={sheetRef} className="records-table-card attendance-sheet attendance-review-card">
        <div className="attendance-review-heading">
          <div><h2>Attendance Sheet · All classes</h2><p>{date} · {session}</p></div>
          <button className="btn secondary" disabled={allLoading || manualLoading} onClick={() => void loadAllRoster(date, session)}>Refresh sheet</button>
        </div>
        <div className="attendance-toolbar">
          <label><Search size={16}/><input aria-label="Search all students" placeholder="Search student, ID or roll number" value={query} onChange={(event) => {
            setQuery(event.target.value);
            rememberSheet(sectionId, date, session, event.target.value, true);
          }}/></label>
        </div>
        {allError && <div className="empty-state" role="alert">{allError} Use Refresh sheet to try again.</div>}
        {allLoading && <p className="empty-state" role="status">Loading attendance…</p>}
        {allRoster.length > 0 && <div className="table-wrap"><table>
          <thead><tr><th>Student</th><th>Class / section</th><th>Status</th><th>Check-in / out</th><th>Break</th><th>Source</th><th>Action</th></tr></thead>
          <tbody>{allRoster.filter(matchesSearch).map((student) => <tr key={`${student.sectionId}:${student.id}`}>
            <td><strong>{student.name}</strong><br/><small>{student.id} · Roll {student.roll || "—"}</small></td>
            <td>{student.className} - {student.sectionName}</td>
            <td><span className={`attendance-review-status ${student.status.toLowerCase().replaceAll(" ", "-")}`}>{student.status}</span></td>
            <td><span className="attendance-review-times">In {displayTime(student.checkInAt)}<br/>Out {displayTime(student.checkOutAt)}</span></td>
            <td>{student.breakTime || (student.breakMinutes ? `${student.breakMinutes} min` : "—")}</td>
            <td>{student.source || "—"}</td>
            <td><div className="attendance-row-actions">
              <button className="btn secondary" disabled={busy || allLoading || manualLoading || manualSaving || deleting} onClick={() => void openManual(student, student.sectionId)}>{student.locked ? "Edit manual mark" : "Mark manually"}</button>
              {canDeleteManual && student.source === "Manual" && student.status !== "Unmarked" && student.recordRevision &&
                <button type="button" className="btn danger" aria-label={`Delete manual mark for ${student.name}`}
                  disabled={busy || allLoading || !!allError || manualLoading || manualSaving || deleting}
                  onClick={() => { setDeleteReason(""); setDeleteError(""); setDeleteFor({ ...student, date, session }); }}>
                  Delete
                </button>}
            </div></td>
          </tr>)}</tbody>
        </table></div>}
        {!allLoading && !allError && !allRoster.some(matchesSearch) && <div className="empty-state">No students match this sheet.</div>}
      </section> : <>
      {tab === "Sheet" && <section className="records-table-card attendance-review-card" aria-label="Student attendance review">
        <div className="attendance-review-heading"><div><h2>Attendance review</h2><p>{className} · {date} · {session}. Saved manual and device marks remain in this register.</p></div><div className="attendance-review-summary"><span>Needs review <strong>{counts.Unmarked}</strong></span><span>Exceptions <strong>{exceptionCount}</strong></span><span>Finalized <strong>{finalizedCount}</strong></span><button className="btn secondary" onClick={() => setReviewOnly(!reviewOnly)}>{reviewOnly ? "Show all students" : "Review exceptions"}</button></div></div>
        <div className="table-wrap"><table><thead><tr><th>Student</th><th>Check-in / out</th><th>Break</th><th>Calculated attendance</th><th>Policy result</th><th>Exception review</th></tr></thead><tbody>{visible.map((student) => <tr key={student.id}>
          <td><strong>{student.name}</strong><br/><small>{student.id} · Roll {student.roll || "—"}</small></td>
          <td><span className="attendance-review-times">In {displayTime(student.checkInAt)}<br/>Out {displayTime(student.checkOutAt)}</span></td>
          <td>{student.breakTime || (student.breakMinutes ? `${student.breakMinutes} min` : "—")}</td>
          <td>{student.checkInAt && student.checkOutAt ? formatMinutes(calculatedMinutes(student)) : "—"}{student.lateMinutes ? <small className="attendance-review-detail">{student.lateMinutes} min late</small> : null}</td>
          <td><span className={`attendance-review-status ${student.status.toLowerCase().replaceAll(" ", "-")}`}>{student.status}</span></td>
          <td><strong>{student.source || (student.status === "Unmarked" ? "No mark yet" : "Sheet mark")}</strong><br/><small>{student.reason || student.sourceDetail || (student.locked ? "Finalized" : "Review before finalizing")}</small><br/>
            {student.locked ? <button className="btn secondary attendance-review-action" onClick={() => { setCorrectionFor(student); setCorrectionStatus(student.status === "Present" ? "Absent" : "Present"); setCorrectionReason(""); }}>Request correction</button> : <button className="btn secondary attendance-review-action" disabled={busy || manualLoading} onClick={() => void openManual(student)}>Mark manually</button>}
          </td>
        </tr>)}</tbody></table></div>
        {!visible.length && <div className="empty-state">No students match this review filter.</div>}
        <div className="attendance-review-footer"><span>{counts.Unmarked} unmarked · {exceptionCount} exceptions. Unmarked students must be marked before finalization.</span><button className="btn primary" disabled={locked || busy || !roster.length} onClick={() => setFinalizeOpen(true)}><ShieldCheck size={14}/>Finalize Review</button></div>
      </section>}
      {tab === "Sheet" ? <section ref={sheetRef} className="records-table-card attendance-sheet"><div className="attendance-toolbar"><label><Search size={16}/><input value={query} onChange={(e) => { setQuery(e.target.value); rememberSheet(sectionId, date, session, e.target.value); }} placeholder="Search student, ID or roll number"/></label><div className="attendance-preview"><span><i className="present-dot"/>Present {counts.Present}</span><span><i className="absent-dot"/>Absent {counts.Absent}</span><span><i className="pending-dot"/>Unmarked {counts.Unmarked}</span></div><button className="btn secondary" disabled={locked} onClick={markAllPresent}><CheckCircle2 size={14}/>Mark All Present</button></div><div className="table-wrap"><table><thead><tr><th>Roll / student</th><th>Status</th><th>Exception detail</th><th>Reference / reason</th><th>Action</th></tr></thead><tbody>{visible.map((student) => <tr key={student.id}><td><div className="attendance-student"><i>{student.roll || "—"}</i><div><strong>{student.name}</strong><small>{student.id}</small></div></div></td><td><select className={`attendance-status ${student.status.toLowerCase().replaceAll(" ", "-")}`} disabled={!!student.locked} value={student.status} onChange={(e) => setStatus(student, e.target.value as Status)}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></td><td>{student.source ? <span className={`attendance-source ${student.source.toLowerCase()}`} title={student.sourceDetail || student.source}>{student.source}{student.sourceDetail ? ` · ${student.sourceDetail}` : ""}</span> : <span className="muted">{["Late", "Approved Leave"].includes(student.status) ? "Add detail in reason" : "—"}</span>}</td><td>{["Absent","Late","Approved Leave","Half Day"].includes(student.status) ? <input className="attendance-reason" disabled={!!student.locked} value={student.reason} onChange={(e) => updateStudent(student.id,{reason:e.target.value})} placeholder="Optional reason"/> : <span className="muted">—</span>}</td><td>{student.locked ? <button className="btn secondary" onClick={() => { setCorrectionFor(student); setCorrectionStatus(student.status === "Present" ? "Absent" : "Present"); setCorrectionReason(""); }}>Request correction</button> : <button className="btn secondary" disabled={busy || manualLoading} onClick={() => void openManual(student)}>Mark manually</button>}</td></tr>)}</tbody></table></div><div className="attendance-submit-bar"><div><strong>Preview: {marked} marked · {counts.Unmarked} unmarked</strong><span>{manualMode ? "Manual fallback reason and attendance are saved when you submit." : "Attendance is saved when you submit."}</span></div><button className="btn primary" disabled={locked || busy || !roster.length} onClick={() => setFinalizeOpen(true)}>{locked ? <><LockKeyhole size={14}/>Submitted</> : <><ShieldCheck size={14}/>{manualMode ? "Finalize Manual Attendance" : "Finalize Review"}</>}</button></div></section> : <section className="records-table-card corrections-panel"><div className="correction-head"><div><h2>Correction requests and edit history</h2><p>Finalized attendance edits are retained with their operator and reason.</p></div><span><LockKeyhole size={14}/>Original submission retained</span></div>{corrections.length ? <div className="correction-list">{corrections.map((item) => <article key={item.id}><div><strong>{item.studentName}</strong><small>{item.studentId} · requested {item.requestedAt}</small></div><div className="correction-change"><span>{item.from}</span><b>→</b><span>{item.to}</span></div><p>{item.reason}</p><div>{item.state === "Pending" ? <button className="btn primary" disabled={busy} onClick={() => void approveCorrection(item)}>Approve correction</button> : <span className="approved-history"><CheckCircle2 size={14}/>Approved {item.approvedAt}</span>}</div></article>)}</div> : <div className="empty-state">No correction requests yet. Individual manual marks appear in the history below.</div>}</section>}
      </>}
    </>}
    {loaded && tab === "Corrections" && manualEntries.length > 0 && <section className="records-table-card corrections-panel"><div className="correction-head"><div><h2>Individual manual attendance history</h2><p>Saved student marks, operator and reason for this register.</p></div></div><div className="correction-list">{manualEntries.map((entry) => <article key={entry.id}><div><strong>{entry.studentName}</strong><small>{entry.studentId} · {entry.createdAt}</small></div><div className="correction-change"><span>{entry.previousStatus ? `${entry.previousStatus} → ` : ""}{entry.status}{entry.checkIn ? ` · In ${entry.checkIn}` : ""}{entry.checkOut ? ` · Out ${entry.checkOut}` : ""}</span></div><p>{entry.reason}{entry.breakTime ? ` · Break at ${entry.breakTime}` : entry.breakMinutes ? ` · Break ${entry.breakMinutes} min` : ""}</p><div><span className="approved-history"><CheckCircle2 size={14}/>{entry.actorName}</span></div></article>)}</div></section>}
    {finalizeOpen && <div className="modal-backdrop" onMouseDown={() => setFinalizeOpen(false)}>
      <div className="modal-card attendance-finalize-modal" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading"><div><p className="eyebrow">Attendance review</p><h2>Finalize student attendance</h2><span>{className} · {date} · {session}</span></div><button className="icon-btn" onClick={() => setFinalizeOpen(false)} aria-label="Close"><X size={18}/></button></div>
        <div className="attendance-finalize-grid"><span>Total <strong>{roster.length}</strong></span><span>Present <strong>{counts.Present}</strong></span><span>Absent <strong>{counts.Absent}</strong></span><span>Late / leave <strong>{counts.Late + counts["Approved Leave"] + counts["Half Day"]}</strong></span><span>Unmarked <strong>{counts.Unmarked}</strong></span></div>
        <div className="permission-note"><ShieldCheck size={16}/>{finalizedCount ? `${finalizedCount} saved individual mark${finalizedCount === 1 ? " is" : "s are"} preserved. ` : ""}Finalizing saves the remaining marked students in this class register and locks their marks. Later changes require a correction request.</div>
        {counts.Unmarked > 0 && <div className="student-manual-error" role="alert"><AlertTriangle size={16}/>{counts.Unmarked} student{counts.Unmarked === 1 ? " is" : "s are"} unmarked. Review the sheet and mark them before finalizing.</div>}
        {manualMode && fallbackReason.trim().length < 10 && <div className="student-manual-error" role="alert"><AlertTriangle size={16}/>Add an outage reason of at least 10 characters for manual fallback.</div>}
        <div className="head-actions"><button className="btn secondary" onClick={() => { setFinalizeOpen(false); setTab("Sheet"); window.requestAnimationFrame(() => sheetRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })); }}>Return to sheet</button><button className="btn primary" disabled={busy || !roster.length || counts.Unmarked > 0 || (manualMode && (fallbackReason.trim().length < 10 || fallbackReason.trim().length > 500))} onClick={() => void submitAttendance()}>{busy ? "Finalizing..." : "Finalize attendance"}</button></div>
      </div>
    </div>}
    {deleteFor && <div className="modal-backdrop" onMouseDown={() => { if (!deleting) setDeleteFor(null); }}>
      <form className="modal-card correction-modal" role="dialog" aria-modal="true" aria-labelledby="delete-attendance-heading"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key === "Escape" && !deleting) setDeleteFor(null); }}
        onSubmit={(event) => { event.preventDefault(); void deleteManualMark(); }}>
        <div className="modal-heading"><div>
          <h2 id="delete-attendance-heading">Delete manual attendance?</h2>
          <span>{deleteFor.name} · {deleteFor.className} - {deleteFor.sectionName} · {deleteFor.date} · {deleteFor.session}</span>
        </div></div>
        <p>This removes the {deleteFor.status.toLowerCase()} mark from the All classes sheet. The previous mark and your reason stay in Corrections &amp; History.</p>
        <div className="correction-form">
          <label>Reason for deletion
            <textarea autoFocus required minLength={5} maxLength={500} rows={3} disabled={deleting}
              value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} />
          </label>
        </div>
        {deleteError && <div className="student-manual-error" role="alert">{deleteError}</div>}
        <div className="head-actions">
          <button type="button" className="btn secondary" disabled={deleting} onClick={() => setDeleteFor(null)}>Cancel</button>
          <button type="submit" className="btn danger" disabled={deleting || deleteReason.trim().length < 5}>
            {deleting ? "Deleting…" : "Delete mark"}
          </button>
        </div>
      </form>
    </div>}
    {manualFor && <div className="modal-backdrop" onMouseDown={() => { if (!manualSaving) setManualFor(null); }}>
      <div className="modal-card student-manual-modal" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading"><div><p className="eyebrow">Device fallback</p><h2>Manual student attendance</h2><span>{date} · {manualFor.className} - {manualFor.sectionName} · {session}</span></div><button className="icon-btn" onClick={() => setManualFor(null)} aria-label="Close"><X size={18}/></button></div>
        <div className="form-grid" inert={manualSaving}>
          <label>Student<select value={`${manualFor.sectionId}:${manualFor.id}`} onChange={(event) => { const next = manualOptions.find((student) => `${student.sectionId}:${student.id}` === event.target.value); if (next) selectManualStudent(next); }}>{manualOptions.map((student) => <option key={`${student.sectionId}:${student.id}`} value={`${student.sectionId}:${student.id}`}>{student.name} · {student.id} · {student.className} - {student.sectionName} · Roll {student.roll || "—"}{student.locked ? " · Finalized" : ""}{!student.sectionId ? ` · ${student.studentStatus || "Not enrolled"} (attendance unavailable)` : ""}</option>)}</select></label>
          <label>Status<select value={manualStatus} onChange={(event) => { const next = event.target.value as Status; setManualStatus(next); setManualError(""); if (next === "Absent" || next === "Approved Leave") { setManualIn(""); setManualOut(""); setManualBreak(""); } }}>{statuses.filter((status) => status !== "Unmarked").map((status) => <option key={status}>{status}</option>)}</select></label>
          <label>Check-in date and time {!["Absent", "Approved Leave"].includes(manualStatus) ? "*" : ""}<input type="datetime-local" value={manualIn} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => { setManualIn(event.target.value); setManualError(""); }}/></label>
          <label>Check-out date and time<input type="datetime-local" value={manualOut} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => { setManualOut(event.target.value); setManualError(""); }}/></label>
          <label>Break time (optional)<input type="time" value={manualBreak} disabled={manualStatus === "Absent" || manualStatus === "Approved Leave"} onChange={(event) => { setManualBreak(event.target.value); setManualError(""); }}/></label>
          <label className="student-manual-reason">Reason for manual entry *<textarea rows={3} maxLength={500} value={manualReason} onChange={(event) => { setManualReason(event.target.value); setManualError(""); }} placeholder="For example: biometric device unavailable; status verified by class teacher"/></label>
        </div>
        <div className="permission-note"><ShieldCheck size={16}/>{manualFor.sectionId ? "Saving updates this student’s attendance immediately. Your name, reason and previous mark remain in the audit history." : "This student is in Student Information but is not eligible for attendance in the selected academic session."}</div>
        {manualSuccess && <div className="notice success" role="status">{manualSuccess}</div>}
        {manualError && <div className="student-manual-error" role="alert"><AlertTriangle size={16}/>{manualError}</div>}
        <div className="head-actions"><button className="btn secondary" disabled={manualSaving} onClick={() => setManualFor(null)}>Done</button><button className="btn secondary" disabled={manualSaving || busy} onClick={() => void saveManual(false)}>Save & view sheet</button><button className="btn primary" disabled={manualSaving || busy} onClick={() => void saveManual(true)}>{manualSaving ? "Saving..." : "Save & add another"}</button></div>
      </div>
    </div>}
    {correctionFor && <div className="modal-backdrop" onMouseDown={() => setCorrectionFor(null)}><div className="modal-card correction-modal" onMouseDown={(e) => e.stopPropagation()}><div className="modal-heading"><div><p className="eyebrow">Locked attendance</p><h2>Request correction</h2><span>{correctionFor.name} · current status: {correctionFor.status}</span></div><button className="icon-btn" onClick={() => setCorrectionFor(null)}><X size={18}/></button></div><div className="correction-form"><label>Corrected status<select value={correctionStatus} onChange={(e) => setCorrectionStatus(e.target.value as Status)}>{statuses.filter((status) => status !== "Unmarked").map((status) => <option key={status}>{status}</option>)}</select></label><label>Reason for correction *<textarea rows={4} value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} placeholder="Explain why this locked record must change"/></label></div><div className="permission-note"><BellRing size={16}/>Approved corrections update the saved attendance record.</div><div className="head-actions"><button className="btn secondary" onClick={() => setCorrectionFor(null)}>Cancel</button><button className="btn primary" disabled={busy || !correctionReason.trim() || correctionStatus === correctionFor.status} onClick={() => void requestCorrection()}>Submit request</button></div></div></div>}
  </div>;
}
