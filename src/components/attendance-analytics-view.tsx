"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  RefreshCw,
  Send,
  ShieldAlert,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./attendance-analytics-view.module.css";

/**
 * Attendance & Analytics.
 * Parent/student: child + date range > records, calendar, analytics,
 * trends, day detail, correction/leave requests. Teacher: assigned
 * classes only. Manage Attendance stays the single record source — this
 * screen only consumes it, and percentages follow the shared policy
 * rules, so the numbers match the Attendance Reports module exactly.
 */

type Child = { studentId: number; admissionNo: string; fullName: string; className: string; sectionName: string; campus: string };
type CalendarDay = { date: string; weekday: string; scheduled: number; workingDay: boolean; counts: Record<string, number>; dayStatus: string; holiday: string; percentage: number | null };
type Stats = { scheduled: number; eligible: number; counted: number; percent: number | null; counts: Record<string, number> };
type TrendPoint = { label: string; date: string; percentage: number | null; present: number; absent: number; late: number; leave: number };
type Period = { unitNo: number; unitLabel: string; startTime: string; endTime: string; status: string; source: string; lateMinutes: number; workedMinutes: number; remark: string; finalizedBy: string; finalizedAt: string; punchIn: string; punchOut: string; leaveType: string; leaveReference: string };
type Correction = { id: number; admissionNo: string; studentName: string; className: string; sectionName: string; requestDate: string; unitLabel: string; currentStatus: string; requestedStatus: string; reason: string; status: string; requestedBy: string; requestedAt: string; decidedBy: string; decidedAt: string; decisionNote: string };
type LeaveRequest = { id: number; personName: string; leaveType: string; fromDate: string; toDate: string; totalDays: number; status: string; reason: string; approvedBy: string; decisionNote: string; requestedAt: string };
type Assignment = { className: string; sectionName: string; subjectName: string; campus: string };
type StudentRow = { admissionNo: string; fullName: string; className: string; sectionName: string; scheduled: number; eligible: number; present: number; absent: number; late: number; leave: number; unmarked: number; percentage: number | null };

type Payload = {
  role: string;
  mode: "child" | "teacher";
  children: Child[];
  activeChild: Child | null;
  calendar: CalendarDay[];
  events: { title: string; startsOn: string; endsOn: string }[];
  stats: Stats | null;
  trends: { daily: TrendPoint[]; weekly: TrendPoint[]; monthly: TrendPoint[] };
  dayDetail: { date: string; weekday: string; className: string; sectionName: string; workingDay: boolean; dayStatus: string; holiday: string; periods: Period[] } | null;
  corrections: Correction[];
  leaves: LeaveRequest[];
  pending: { corrections: Correction[]; leaves: LeaveRequest[] } | null;
  policy: { name: string } | null;
  policyStatements: string[];
  requests: { allowed: boolean; reason: string };
  month: string;
  range: { from: string; to: string };
  assignments?: Assignment[];
  activeAssignment?: Assignment | null;
  classStats?: Stats | null;
  students?: StudentRow[];
};

const STATUS_FLAGS: Record<string, string> = {
  Present: "present",
  Absent: "absent",
  Late: "late",
  "Approved Leave": "leave",
  "Half Day": "halfday",
  "Field Duty": "fieldduty",
  Unmarked: "unmarked",
  Holiday: "holiday",
};

const LEAVE_TYPES = ["Medical", "Sick", "Family Event", "Travel", "Other"];
const REQUESTABLE_STATUSES = ["Present", "Late", "Absent", "Approved Leave", "Half Day", "Field Duty"];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayIso = () => iso(new Date());
const monthBounds = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return { start: `${month}-01`, end: `${month}-${pad(new Date(y, m, 0).getDate())}` };
};
const monthLabel = (month: string) => {
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
};
const shiftMonth = (month: string, delta: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
const shortDate = (value: string) => (value ? `${value.slice(8, 10)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(value.slice(5, 7)) - 1]}` : "");

const CHART = {
  line: "#0f7a5c",
  grid: "#eef0f3",
  tick: "#98a2b3",
  present: "#12b76a",
  absent: "#f04438",
  late: "#f79009",
  leave: "#8b6be8",
} as const;

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className={local.chartTip}>
      <b>{label}</b>
      {payload.map((entry) => (
        <span key={entry.name}>
          <i style={{ background: entry.color }} />
          {entry.name}: {entry.name === "Attendance %" ? `${entry.value}%` : entry.value}
        </span>
      ))}
    </div>
  );
}

const flagClass = (key: string) => local[key ? `flag${key[0].toUpperCase()}${key.slice(1)}` : "flagUnmarked"];

export default function AttendanceAnalyticsView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const notify = (text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  };

  /* filters */
  const [child, setChild] = useState("");
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [preset, setPreset] = useState<"today" | "week" | "month" | "term" | "custom">("month");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [assignmentKey, setAssignmentKey] = useState("");
  const [bucket, setBucket] = useState<"daily" | "weekly" | "monthly">("daily");

  /* request forms */
  const [correction, setCorrection] = useState({ date: "", unitLabel: "", requestedStatus: "Present", reason: "", attachment: "" });
  const [leave, setLeave] = useState({ leaveType: LEAVE_TYPES[0], fromDate: "", toDate: "", reason: "" });

  const range = useMemo(() => {
    const today = todayIso();
    if (preset === "today") return { from: today, to: today };
    if (preset === "week") {
      const now = new Date();
      const monday = new Date(now);
      monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      return { from: iso(monday), to: iso(sunday) };
    }
    if (preset === "term") {
      const back = new Date();
      back.setDate(back.getDate() - 89);
      return { from: iso(back), to: today };
    }
    if (preset === "custom" && customFrom && customTo) return { from: customFrom <= customTo ? customFrom : customTo, to: customTo };
    const bounds = monthBounds(month);
    return { from: bounds.start, to: bounds.end };
  }, [preset, customFrom, customTo, month]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (data?.mode === "teacher") {
        params.set("mode", "teacher");
        if (assignmentKey) {
          const [cls, sec] = assignmentKey.split("||");
          params.set("class", cls);
          params.set("section", sec);
        }
      } else if (data !== null) {
        params.set("mode", "child");
        if (child) params.set("child", child);
        params.set("month", month);
        params.set("from", range.from);
        params.set("to", range.to);
        if (selectedDate) params.set("date", selectedDate);
      } else {
        // first load: let the server pick the mode from the session role
        if (child) params.set("child", child);
        params.set("month", month);
        params.set("from", range.from);
        params.set("to", range.to);
        if (selectedDate) params.set("date", selectedDate);
      }
      const response = await fetch(`/api/attendance-analytics?${params.toString()}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Attendance could not be loaded.");
      const d = payload as Payload;
      setData(d);
      if (data?.mode !== "teacher") {
        if (!child && d.activeChild) setChild(d.activeChild.admissionNo);
        if (correction.date && correction.date === selectedDate) {
          /* keep the form synced with the inspected day */
        }
        setCorrection((prev) => ({ ...prev, date: prev.date || selectedDate }));
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Attendance could not be loaded.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [child, month, range.from, range.to, selectedDate, assignmentKey, data?.mode]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [child, month, range.from, range.to, selectedDate, assignmentKey, data?.mode]);

  const act = async (body: Record<string, unknown>) => {
    setToast(null);
    try {
      const response = await fetch("/api/attendance-analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error((payload as { error?: string }).error || "Action failed.");
      notify((payload as { message?: string }).message || "Done.");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Action failed.", "bad");
    }
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return setCorrection((prev) => ({ ...prev, attachment: "" }));
    if (file.size > 2_500_000) return notify("Attachment must be under 2.5 MB.", "bad");
    const reader = new FileReader();
    reader.onload = () => setCorrection((prev) => ({ ...prev, attachment: String(reader.result) }));
    reader.readAsDataURL(file);
  };

  const decideCorrection = async (row: Correction, decision: "Approved" | "Rejected") => {
    const note = window.prompt(`${decision === "Approved" ? "Approve" : "Reject"} correction for ${row.studentName} (${row.requestDate})? Decision note (optional):`) ?? null;
    if (note === null) return;
    await act({ kind: "decide-correction", requestId: row.id, decision, note: note.trim() });
  };

  const decideLeave = async (row: LeaveRequest, decision: "Approved" | "Rejected") => {
    const note = window.prompt(`${decision === "Approved" ? "Approve" : "Reject"} ${row.leaveType} leave for ${row.personName} (${row.fromDate} → ${row.toDate})? Decision note (optional):`) ?? null;
    if (note === null) return;
    await act({ kind: "decide-leave", leaveId: row.id, decision, note: note.trim() });
  };

  /* calendar grid for the selected month */
  const calendarCells = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const offset = new Date(y, m - 1, 1).getDay();
    const days = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${month}-${pad(i + 1)}`);
    return [...Array.from({ length: offset }, () => null), ...days];
  }, [month]);

  const trend = data?.trends?.[bucket] ?? [];
  const isTeacher = data?.mode === "teacher";
  const isAdmin = data?.role === "admin";

  const statusLabel = (day: CalendarDay) => (day.dayStatus ? day.dayStatus : "No data");

  const stats = isTeacher ? data?.classStats : data?.stats;

  const ringPercent = stats?.percent ?? null;
  const ringCircumference = 2 * Math.PI * 52;
  const ringOffset = ringPercent === null ? ringCircumference : ringCircumference * (1 - Math.min(100, Math.max(0, ringPercent)) / 100);

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><CalendarCheck size={16} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        </div>
        <div className={local.ringWrap} aria-hidden="true">
          {ringPercent !== null ? (
            <div className={local.ring}>
              <svg width="132" height="132" viewBox="0 0 132 132">
                <circle className={local.ringTrack} cx="66" cy="66" r="52" />
                <circle className={local.ringValue} cx="66" cy="66" r="52" strokeDasharray={ringCircumference} strokeDashoffset={ringOffset} />
              </svg>
              <div className={local.ringCenter}><b>{ringPercent}%</b><span>Attendance</span></div>
            </div>
          ) : (
            <div className={tabulation.art} aria-hidden="true"><div><CalendarCheck size={44} /></div><span><CircleHelp size={25} /></span></div>
          )}
          <span className={local.ringCaption}>{ringPercent !== null ? "Overall · policy-counted" : "No scheduled units in this window"}</span>
        </div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={local.docNote}>
        <CheckCircle2 size={15} />
        <span>One attendance source. Everything on this screen is read from the Manage Attendance records (scheduled units, finalized records, punches, approved leaves) — never a second register. The percentage = policy-counted attended units ÷ scheduled eligible units; holidays and non-school days are excluded through the units&apos; working-day flag, and unmarked units are not absences unless the school policy says so.</span>
      </div>

      {data?.policyStatements?.length ? (
        <div>
          <ul className={local.policy}>
            {data.policyStatements.map((s, i) => <li key={s}><b>{i + 1}</b><span>{s}</span></li>)}
          </ul>
        </div>
      ) : null}

      {/* ================= filters ================= */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>{isTeacher ? "My assigned class" : "Child & date range"}</h2>
              <p>
                {isTeacher
                  ? (data?.activeAssignment ? `${data.activeAssignment.className} ${data.activeAssignment.sectionName ? `- ${data.activeAssignment.sectionName}` : ""}${data.activeAssignment.subjectName ? ` · ${data.activeAssignment.subjectName}` : ""}` : "Your assigned classes only.")
                  : (data?.activeChild ? `${data.activeChild.fullName} · ${data.activeChild.className} ${data.activeChild.sectionName ? `- ${data.activeChild.sectionName}` : ""} · ${data.activeChild.admissionNo}` : "Choose the child and the window.")}
              </p>
            </div>
          </div>
        </div>
        {!isTeacher ? (
          <div className={local.filterGrid}>
            <label className={local.field}>
              <span>{isAdmin ? "Student" : "Child"}</span>
              <select onChange={(e) => { setChild(e.target.value); setSelectedDate(""); }} value={child}>
                {(data?.children ?? []).map((c) => <option key={c.admissionNo} value={c.admissionNo}>{c.fullName} — {c.className} {c.sectionName ? `(${c.sectionName})` : ""}</option>)}
              </select>
            </label>
            <label className={local.field}>
              <span>Range</span>
              <select onChange={(e) => setPreset(e.target.value as typeof preset)} value={preset}>
                <option value="today">Today</option>
                <option value="week">This Week</option>
                <option value="month">This Month</option>
                <option value="term">This Term (90 days)</option>
                <option value="custom">Custom Range</option>
              </select>
            </label>
            {preset === "custom" ? (
              <>
                <label className={local.field}>
                  <span>From</span>
                  <input max={customTo || undefined} min="2020-01-01" onChange={(e) => setCustomFrom(e.target.value)} type="date" value={customFrom} />
                </label>
                <label className={local.field}>
                  <span>To</span>
                  <input min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} type="date" value={customTo} />
                </label>
              </>
            ) : (
              <label className={`${local.field} ${local.span2}`}>
                <span>Active window</span>
                <input readOnly value={`${shortDate(range.from)} – ${shortDate(range.to)}`} />
              </label>
            )}
          </div>
        ) : (
          <div className={local.filterGrid}>
            <label className={local.field}>
              <span>Class &amp; section (assigned only)</span>
              <select onChange={(e) => setAssignmentKey(e.target.value)} value={assignmentKey}>
                {(data?.assignments ?? []).map((a) => (
                  <option key={`${a.className}||${a.sectionName}`} value={`${a.className}||${a.sectionName}`}>
                    {a.className} {a.sectionName ? `- ${a.sectionName}` : ""}{a.subjectName ? ` · ${a.subjectName}` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className={local.field}>
              <span>From</span>
              <input onChange={(e) => { setPreset("custom"); setCustomFrom(e.target.value); }} type="date" value={range.from} />
            </label>
            <label className={local.field}>
              <span>To</span>
              <input onChange={(e) => { setPreset("custom"); setCustomTo(e.target.value); }} type="date" value={range.to} />
            </label>
          </div>
        )}
      </section>

      {/* ================= stat tiles ================= */}
      {stats && stats.scheduled ? (
        <div className={tabulation.metrics} aria-label="Attendance summary">
          <div><span><CalendarCheck size={17} aria-hidden="true" /></span><div><small>Scheduled units</small><strong>{stats.scheduled}</strong></div></div>
          <div><span><CheckCircle2 size={17} aria-hidden="true" /></span><div><small>Eligible days</small><strong>{stats.eligible}</strong><span className={local.metricDetail}>Policy denominator</span></div></div>
          <div><span><CircleHelp size={17} aria-hidden="true" /></span><div><small>Overall attendance</small><strong>{stats.percent === null ? "—" : `${stats.percent}%`}</strong><span className={local.metricDetail}>{stats.counted} counted of {stats.eligible}</span></div></div>
          <div><span><CalendarCheck size={17} aria-hidden="true" /></span><div><small>Present</small><strong>{(stats.counts["Present"] ?? 0) + (stats.counts["Late"] ?? 0)}</strong><span className={local.metricDetail}>{stats.counts["Late"] ?? 0} of them late</span></div></div>
          <div><span><AlertTriangle size={17} aria-hidden="true" /></span><div><small>Absent</small><strong>{stats.counts["Absent"] ?? 0}</strong><span className={local.metricDetail}>Counted as absence</span></div></div>
          <div><span><CalendarCheck size={17} aria-hidden="true" /></span><div><small>Approved leave</small><strong>{stats.counts["Approved Leave"] ?? 0}</strong><span className={local.metricDetail}>{data?.policy?.name ?? "Per policy"}</span></div></div>
          <div><span><CircleHelp size={17} aria-hidden="true" /></span><div><small>Half day</small><strong>{stats.counts["Half Day"] ?? 0}</strong></div></div>
          <div><span><CircleHelp size={17} aria-hidden="true" /></span><div><small>Unmarked</small><strong>{stats.counts["Unmarked"] ?? 0}</strong></div></div>
        </div>
      ) : (
        <div className={styles.panel}>
          <p className={styles.empty}>{loading ? "Loading attendance…" : "No scheduled attendance units in this window yet."} {isTeacher ? "Units appear once the timetable attendance schedule covers your class." : "Records appear once Manage Attendance schedules units for this student."}</p>
        </div>
      )}

      {/* ================= calendar ================= */}
      {!isTeacher ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>02</span>
              <div>
                <h2>Attendance calendar — {monthLabel(month)}</h2>
                <p>Select a date to open its detailed attendance below.</p>
              </div>
            </div>
            <div className={local.monthNav}>
              <button className={base.secondary} onClick={() => setMonth(shiftMonth(month, -1))} type="button"><ChevronLeft size={13} />Prev</button>
              <button className={base.secondary} onClick={() => setMonth(todayIso().slice(0, 7))} type="button">This month</button>
              <button className={base.secondary} onClick={() => setMonth(shiftMonth(month, 1))} type="button">Next<ChevronRight size={13} /></button>
            </div>
          </div>
          <div className={local.cal}>
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div className={local.dow} key={d}>{d}</div>)}
            {calendarCells.map((date, i) => {
              if (!date) return <div className={`${local.day} ${local.blank}`} key={`b${i}`} />;
              const day = data?.calendar.find((c) => c.date === date);
              const flag = day ? STATUS_FLAGS[day.dayStatus] ?? (day.scheduled ? "unmarked" : day.holiday ? "holiday" : "") : "";
              const future = date > todayIso();
              return (
                <button
                  className={`${local.day} ${selectedDate === date ? local.selected : ""} ${flag ? (local as Record<string, string>)[`day${flag[0].toUpperCase()}${flag.slice(1)}`] ?? "" : ""}`}
                  key={date}
                  onClick={() => setSelectedDate(selectedDate === date ? "" : date)}
                  title={day ? `${statusLabel(day)}${day.holiday ? ` — ${day.holiday}` : ""}${day.percentage !== null ? ` · ${day.percentage}%` : ""}` : date}
                  type="button"
                >
                  <b>{Number(date.slice(8, 10))}{future ? "·" : ""}</b>
                  {day?.scheduled ? (
                    <span className={`${local.flag} ${flagClass(flag || "unmarked")}`}>{day.dayStatus || "No data"}</span>
                  ) : day?.holiday ? (
                    <span className={`${local.flag} ${local.flagHoliday}`}>Holiday</span>
                  ) : null}
                  {day?.percentage !== null && day?.percentage !== undefined ? <small>{day.percentage}%</small> : null}
                </button>
              );
            })}
          </div>
          <div className={local.legend}>
            <span className={`${local.flag} ${local.flagPresent}`}>Present</span>
            <span className={`${local.flag} ${local.flagAbsent}`}>Absent</span>
            <span className={`${local.flag} ${local.flagLate}`}>Late</span>
            <span className={`${local.flag} ${local.flagLeave}`}>Approved leave</span>
            <span className={`${local.flag} ${local.flagHalfday}`}>Half day</span>
            <span className={`${local.flag} ${local.flagFieldduty}`}>Field duty</span>
            <span className={`${local.flag} ${local.flagUnmarked}`}>Unmarked</span>
            <span className={`${local.flag} ${local.flagHoliday}`}>Holiday / non-school day</span>
          </div>
        </section>
      ) : null}

      {/* ================= day detail ================= */}
      {!isTeacher && data?.dayDetail ? (
        <section className={styles.panel} id="aa-day-detail">
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>03</span>
              <div>
                <h2>{data.dayDetail.weekday}, {shortDate(data.dayDetail.date)} — daily detail</h2>
                <p>{data.dayDetail.className} {data.dayDetail.sectionName ? `- ${data.dayDetail.sectionName}` : ""}{data.dayDetail.holiday ? ` · ${data.dayDetail.holiday}` : data.dayDetail.workingDay ? "" : " · non-working day"}</p>
              </div>
            </div>
          </div>
          {data.dayDetail.periods.length ? (
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead>
                  <tr><th>Period</th><th>Time</th><th>Status</th><th>Source</th><th>Check-in / out</th><th>Recorded by</th><th>Remarks</th></tr>
                </thead>
                <tbody>
                  {data.dayDetail.periods.map((p) => (
                    <tr key={p.unitNo} className={`${local.periodRow} ${(local as Record<string, string>)[`period${(STATUS_FLAGS[p.status] ?? "unmarked")[0].toUpperCase()}${(STATUS_FLAGS[p.status] ?? "unmarked").slice(1)}`] ?? ""}`}>
                      <td><b>{p.unitLabel}</b></td>
                      <td><small>{p.startTime}–{p.endTime}</small></td>
                      <td>
                        <span className={`${local.flag} ${flagClass(STATUS_FLAGS[p.status] ?? "")}`}>{p.status}</span>
                        {p.lateMinutes ? <small>late {p.lateMinutes}m</small> : null}
                        {p.leaveType ? <small>leave: {p.leaveType}</small> : null}
                      </td>
                      <td><small>{p.source || "—"}</small></td>
                      <td><small>{p.punchIn || "—"}{p.punchOut ? ` → ${p.punchOut}` : ""}</small></td>
                      <td><small>{p.finalizedBy || "—"}</small></td>
                      <td><small>{p.remark || "—"}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={local.hint}>No scheduled periods recorded for this date in Manage Attendance.</p>
          )}
        </section>
      ) : null}

      {/* ================= trends ================= */}
      {stats ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>04</span>
              <div>
                <h2>Attendance trends</h2>
                <p>{bucket === "daily" ? "Each point is one scheduled school day." : bucket === "weekly" ? "Buckets are Monday-start weeks." : "Buckets are calendar months."} Charts update automatically with the selected child, class and date range.</p>
              </div>
            </div>
            <div className={styles.segmented} role="radiogroup" aria-label="Trend bucket">
              {(["daily", "weekly", "monthly"] as const).map((b) => (
                <button key={b} type="button" role="radio" aria-checked={bucket === b} onClick={() => setBucket(b)}>{b[0].toUpperCase() + b.slice(1)}</button>
              ))}
            </div>
          </div>
          {trend.length ? (
            <>
              <div className={local.chartCard}>
                <div className={local.chartHead}><b>Attendance %</b><span>per {bucket === "daily" ? "school day" : bucket === "weekly" ? "week" : "month"} · 100% is a perfect window</span></div>
                <div style={{ width: "100%", height: 232 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={trend} margin={{ top: 14, right: 14, left: 0, bottom: 4 }}>
                      <CartesianGrid stroke={CHART.grid} strokeDasharray="0" vertical={false} />
                      <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={{ stroke: CHART.grid }} tick={{ fill: CHART.tick }} interval="preserveStartEnd" />
                      <YAxis domain={[0, 100]} fontSize={11} tickLine={false} axisLine={false} unit="%" width={40} tick={{ fill: CHART.tick }} />
                      <Tooltip content={<ChartTooltip />} cursor={{ stroke: CHART.line, strokeOpacity: 0.25, strokeDasharray: "3 4" }} />
                      <Area
                        dataKey="percentage"
                        fill={CHART.line}
                        fillOpacity={0.07}
                        name="Attendance %"
                        stroke={CHART.line}
                        strokeWidth={2}
                        type="monotone"
                        dot={{ r: 3.5, fill: "#fff", stroke: CHART.line, strokeWidth: 2 }}
                        activeDot={{ r: 5, fill: CHART.line, stroke: "#fff", strokeWidth: 2 }}
                        connectNulls={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className={local.chartCard}>
                <div className={local.chartHead}><b>Marked units</b><span>Present / Absent / Late / Leave per {bucket}</span></div>
                <div style={{ width: "100%", height: 218 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={trend} margin={{ top: 14, right: 14, left: 0, bottom: 4 }} barGap={3} barCategoryGap="26%">
                      <CartesianGrid stroke={CHART.grid} strokeDasharray="0" vertical={false} />
                      <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={{ stroke: CHART.grid }} tick={{ fill: CHART.tick }} interval="preserveStartEnd" />
                      <YAxis allowDecimals={false} fontSize={11} tickLine={false} axisLine={false} width={28} tick={{ fill: CHART.tick }} />
                      <Tooltip content={<ChartTooltip />} cursor={{ fill: "#f9fafb" }} />
                      <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" />
                      <Bar dataKey="present" fill={CHART.present} name="Present" radius={[4, 4, 0, 0]} barSize={10} />
                      <Bar dataKey="absent" fill={CHART.absent} name="Absent" radius={[4, 4, 0, 0]} barSize={10} />
                      <Bar dataKey="late" fill={CHART.late} name="Late" radius={[4, 4, 0, 0]} barSize={10} />
                      <Bar dataKey="leave" fill={CHART.leave} name="Leave" radius={[4, 4, 0, 0]} barSize={10} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          ) : (
            <p className={local.hint}>No marked attendance in this window yet — trends appear as Manage Attendance records settle.</p>
          )}
        </section>
      ) : null}

      {/* ================= teacher roster ================= */}
      {isTeacher && data?.students?.length ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>05</span>
              <div>
                <h2>Students — {data.activeAssignment?.className} {data.activeAssignment?.sectionName ? `- ${data.activeAssignment?.sectionName}` : ""}</h2>
                <p>{data.students.length} student(s) with scheduled units in the window.</p>
              </div>
            </div>
          </div>
          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead>
                <tr><th>Student</th><th>Eligible</th><th>Present</th><th>Absent</th><th>Late</th><th>Leave</th><th>Unmarked</th><th>Percentage</th></tr>
              </thead>
              <tbody>
                {data.students.map((s) => (
                  <tr key={s.admissionNo}>
                    <td><b>{s.fullName}</b><small>{s.admissionNo}</small></td>
                    <td><small>{s.eligible}</small></td>
                    <td><small>{s.present}</small></td>
                    <td className={s.absent ? local.red : ""}><small>{s.absent}</small></td>
                    <td><small>{s.late}</small></td>
                    <td><small>{s.leave}</small></td>
                    <td><small>{s.unmarked}</small></td>
                    <td><b className={s.percentage !== null && s.percentage < 85 ? local.red : ""}>{s.percentage === null ? "-" : `${s.percentage}%`}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ================= requests (child mode) ================= */}
      {!isTeacher ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>06</span>
              <div>
                <h2>Correction &amp; leave requests</h2>
                <p>Requests go to the school for approval — official records are only changed by an administrator through the approved workflow.</p>
              </div>
            </div>
          </div>

          {/* server decides "if allowed" — same rule the POST enforces */}
          {data?.requests?.allowed ? (
            <>
              <div className={local.filterGrid}>
                <label className={local.field}>
                  <span>Correction — date</span>
                  <input onChange={(e) => setCorrection((prev) => ({ ...prev, date: e.target.value }))} type="date" value={correction.date} />
                </label>
                <label className={local.field}>
                  <span>Period (optional)</span>
                  <input onChange={(e) => setCorrection((prev) => ({ ...prev, unitLabel: e.target.value }))} placeholder="e.g. Period 2" value={correction.unitLabel} />
                </label>
                <label className={local.field}>
                  <span>Requested status</span>
                  <select onChange={(e) => setCorrection((prev) => ({ ...prev, requestedStatus: e.target.value }))} value={correction.requestedStatus}>
                    {REQUESTABLE_STATUSES.map((s) => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label className={local.field}>
                  <span>Supporting document (optional)</span>
                  <input accept="image/*,.pdf" onChange={(e) => void pickFile(e.target.files?.[0])} type="file" />
                </label>
                <label className={`${local.field} ${local.span2}`}>
                  <span>Why should this record be corrected?</span>
                  <textarea onChange={(e) => setCorrection((prev) => ({ ...prev, reason: e.target.value }))} rows={2} value={correction.reason} />
                </label>
              </div>
              <div className={local.rowActions} style={{ marginTop: 10 }}>
                <button className={base.primary} disabled={loading} onClick={() => {
                  if (!correction.date || !correction.reason.trim()) return notify("Pick the date and write the reason.", "bad");
                  void act({
                    kind: "request-correction",
                    admissionNo: data?.activeChild?.admissionNo,
                    date: correction.date,
                    unitLabel: correction.unitLabel.trim(),
                    requestedStatus: correction.requestedStatus,
                    reason: correction.reason.trim(),
                    attachment: correction.attachment || undefined,
                  }).then(() => setCorrection({ date: "", unitLabel: "", requestedStatus: "Present", reason: "", attachment: "" }));
                }} type="button">
                  <ShieldAlert size={14} /> Submit correction request
                </button>
              </div>

              <div className={local.filterGrid} style={{ marginTop: 14 }}>
                <label className={local.field}>
                  <span>Leave — type</span>
                  <select onChange={(e) => setLeave((prev) => ({ ...prev, leaveType: e.target.value }))} value={leave.leaveType}>
                    {LEAVE_TYPES.map((t) => <option key={t}>{t}</option>)}
                  </select>
                </label>
                <label className={local.field}>
                  <span>From</span>
                  <input onChange={(e) => setLeave((prev) => ({ ...prev, fromDate: e.target.value }))} type="date" value={leave.fromDate} />
                </label>
                <label className={local.field}>
                  <span>To</span>
                  <input min={leave.fromDate || undefined} onChange={(e) => setLeave((prev) => ({ ...prev, toDate: e.target.value }))} type="date" value={leave.toDate} />
                </label>
                <label className={`${local.field} ${local.span2}`}>
                  <span>Reason</span>
                  <textarea onChange={(e) => setLeave((prev) => ({ ...prev, reason: e.target.value }))} rows={2} value={leave.reason} />
                </label>
              </div>
              <div className={local.rowActions} style={{ marginTop: 10 }}>
                <button className={base.primary} disabled={loading} onClick={() => {
                  if (!leave.fromDate || !leave.toDate || !leave.reason.trim()) return notify("Pick from/to dates and write the reason.", "bad");
                  void act({
                    kind: "request-leave",
                    admissionNo: data?.activeChild?.admissionNo,
                    leaveType: leave.leaveType,
                    fromDate: leave.fromDate,
                    toDate: leave.toDate,
                    reason: leave.reason.trim(),
                  }).then(() => setLeave({ leaveType: LEAVE_TYPES[0], fromDate: "", toDate: "", reason: "" }));
                }} type="button">
                  <Send size={14} /> Submit leave request
                </button>
              </div>
            </>
          ) : data ? (
            <p className={local.hint} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
              <ShieldAlert size={14} /> {data.requests?.reason || "Requests are not available for this view."}
            </p>
          ) : null}

          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead>
                <tr><th>Type</th><th>Detail</th><th>Status</th><th>Decision</th></tr>
              </thead>
              <tbody>
                {[...(data?.corrections ?? []).map((c) => ({
                  key: `c${c.id}`, type: "Correction", detail: `${shortDate(c.requestDate)}${c.unitLabel ? ` · ${c.unitLabel}` : ""} → ${c.requestedStatus}`, status: c.status, decided: c.decidedBy ? `${c.decidedBy}${c.decidedAt ? ` · ${c.decidedAt}` : ""}${c.decisionNote ? ` — ${c.decisionNote}` : ""}` : "",
                })), ...(data?.leaves ?? []).map((l) => ({
                  key: `l${l.id}`, type: `Leave · ${l.leaveType}`, detail: `${shortDate(l.fromDate)} → ${shortDate(l.toDate)} (${l.totalDays}d)`, status: l.status, decided: l.approvedBy ? `${l.approvedBy}${l.decisionNote ? ` — ${l.decisionNote}` : ""}` : "",
                }))].length ? (
                  [...(data?.corrections ?? []).map((c) => ({
                    key: `c${c.id}`, type: "Correction", detail: `${shortDate(c.requestDate)}${c.unitLabel ? ` · ${c.unitLabel}` : ""} → ${c.requestedStatus}`, status: c.status, decided: c.decidedBy ? `${c.decidedBy}${c.decidedAt ? ` · ${c.decidedAt}` : ""}${c.decisionNote ? ` — ${c.decisionNote}` : ""}` : "",
                  })), ...(data?.leaves ?? []).map((l) => ({
                    key: `l${l.id}`, type: `Leave · ${l.leaveType}`, detail: `${shortDate(l.fromDate)} → ${shortDate(l.toDate)} (${l.totalDays}d)`, status: l.status, decided: l.approvedBy ? `${l.approvedBy}${l.decisionNote ? ` — ${l.decisionNote}` : ""}` : "",
                  }))].map((r) => (
                    <tr key={r.key}>
                      <td><b>{r.type}</b></td>
                      <td><small>{r.detail}</small></td>
                      <td>
                        <span className={`${local.flag} ${r.status === "Approved" ? local.flagPresent : r.status === "Rejected" ? local.flagAbsent : local.flagUnmarked}`}>{r.status}</span>
                      </td>
                      <td><small>{r.decided || "Awaiting decision"}</small></td>
                    </tr>
                  ))
                ) : (
                  <tr><td colSpan={4}><p className={styles.empty}>No correction or leave requests yet.</p></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ================= admin decision queue ================= */}
      {isAdmin && data?.pending ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>07</span>
              <div>
                <h2>Administrator decisions</h2>
                <p>Approving a correction writes it to the official record through the existing Correction channel; approving a leave lets the existing workflow treat it per policy.</p>
              </div>
            </div>
          </div>
          <div className={local.tableWrap}>
            <table className={local.table}>
              <thead>
                <tr><th>Student</th><th>Request</th><th>Reason</th><th /></tr>
              </thead>
              <tbody>
                {data.pending.corrections.length || data.pending.leaves.length ? (
                  <>
                    {data.pending.corrections.map((c) => (
                      <tr key={`pc${c.id}`}>
                        <td><b>{c.studentName}</b><small>{c.admissionNo} · {c.className}</small></td>
                        <td><small>{shortDate(c.requestDate)}{c.unitLabel ? ` · ${c.unitLabel}` : ""} : {c.currentStatus || "—"} → <b>{c.requestedStatus}</b></small></td>
                        <td><small>{c.reason || "—"}</small></td>
                        <td>
                          <div className={local.rowActions}>
                            <button className={styles.miniBtn} disabled={loading} onClick={() => void decideCorrection(c, "Approved")} type="button">Approve</button>
                            <button className={styles.miniBtn} disabled={loading} onClick={() => void decideCorrection(c, "Rejected")} type="button">Reject</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {data.pending.leaves.map((l) => (
                      <tr key={`pl${l.id}`}>
                        <td><b>{l.personName}</b></td>
                        <td><small>{l.leaveType} · {shortDate(l.fromDate)} → {shortDate(l.toDate)} ({l.totalDays}d)</small></td>
                        <td><small>{l.reason || "—"}</small></td>
                        <td>
                          <div className={local.rowActions}>
                            <button className={styles.miniBtn} disabled={loading} onClick={() => void decideLeave(l, "Approved")} type="button">Approve</button>
                            <button className={styles.miniBtn} disabled={loading} onClick={() => void decideLeave(l, "Rejected")} type="button">Reject</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </>
                ) : (
                  <tr><td colSpan={4}><p className={styles.empty}>No pending correction or leave requests.</p></td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </section>
  );
}
