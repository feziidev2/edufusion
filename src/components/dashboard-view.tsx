"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CalendarCheck,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  GraduationCap,
  IndianRupee,
  LayoutDashboard,
  ListChecks,
  MoreHorizontal,
  RefreshCw,
  Rocket,
  Search,
  Users,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { PageSpec } from "@/lib/data";
import styles from "./dashboard-view.module.css";
import shared from "./admission-workspace.module.css";

type StudentRow = {
  id: number;
  admissionNo: string;
  name: string;
  className: string;
  section: string;
  campus: string;
  status: string;
  guardianMobile: string;
  rollNumber: string;
  admissionDate: string;
  score: number | null;
  maxScore: number | null;
  scorePercent: number | null;
  grade: string;
  scoreLabel: string;
  attendancePercent: number | null;
  attendanceMarked: number;
  absent: number;
  feeBilled: number;
  feePaid: number;
  feeBalance: number;
  feeOverdue: number;
};

type AttendanceCounts = {
  marked: number;
  present: number;
  late: number;
  absent: number;
  leave: number;
  halfDay: number;
  duty: number;
  unmarked: number;
  rate: number;
};

type AttendancePoint = AttendanceCounts & {
  key: string;
  label: string;
  presentShare: number;
  absentShare: number;
  otherShare: number;
  student: AttendanceCounts;
  staff: AttendanceCounts;
};

type AttendanceTotals = {
  total: AttendanceCounts;
  student: AttendanceCounts;
  staff: AttendanceCounts;
};

type AttendanceReport = {
  today: {
    date: string;
    student: AttendanceCounts & {
      records: {
        name: string;
        code: string;
        className: string;
        sectionName: string;
        status: string;
        source: string;
      }[];
    };
    staff: AttendanceCounts & {
      records: {
        name: string;
        code: string;
        departmentName: string;
        status: string;
        source: string;
        workedMinutes: number;
      }[];
    };
  };
  ranges: {
    day: { label: string; points: AttendancePoint[]; totals: AttendanceTotals };
    week: { label: string; points: AttendancePoint[]; totals: AttendanceTotals };
    month: { label: string; points: AttendancePoint[]; totals: AttendanceTotals };
  };
  lastMarked: string | null;
};

type DashboardData = {
  generatedAt: string;
  user: { name: string; role: string };
  campusScoped: boolean;
  restricted: boolean;
  metrics: {
    activeStudents: number;
    totalStudents: number;
    newThisMonth: number;
    attendancePercent: number | null;
    attendanceMarked: number;
    lastMarkedDate: string | null;
    feeBilled: number;
    feeCollected: number;
    feeOutstanding: number;
    collectionRate: number;
    overdueInvoices: number;
    openInvoices: number;
    invoiceCount: number;
    pendingAdmissions: number;
    draftAdmissions: number;
    activeAdmissions: number;
    pendingRequests: number;
    openTasks: number;
    overdueTasks: number;
    staffActive: number;
    staffOnLeave: number;
    classes: number;
    sections: number;
    subjects: number;
    exams: number;
    publishedExams: number;
    publishedTests: number;
    pendingLeaves: number;
    openComplaints: number;
    scoredStudents: number;
    averageScore: number | null;
  };
  students: StudentRow[];
  attendance: {
    date: string;
    counts: Record<string, number>;
    present: number;
    marked: number;
    percent: number | null;
    byClass: {
      className: string;
      marked: number;
      present: number;
      absent: number;
      leave: number;
      unmarked: number;
      percent: number;
    }[];
  };
  fees: {
    billed: number;
    collected: number;
    outstanding: number;
    collectionRate: number;
    overdueCount: number;
    openCount: number;
    defaulters: {
      admissionNo: string;
      name: string;
      className: string;
      invoiceNo: string;
      dueDate: string;
      balance: number;
    }[];
    recentPayments: {
      id: number;
      receivedAt: string;
      amount: number;
      method: string;
      status: string;
      receivedBy: string;
      studentName: string;
      invoiceNo: string;
    }[];
    monthly: { month: string; collected: number; payments: number }[];
  };
  admissions: {
    counts: { status: string; count: number }[];
    requests: { status: string; count: number }[];
    recent: {
      id: number;
      applicationNo: string;
      name: string;
      className: string;
      status: string;
      source: string;
      createdAt: string;
    }[];
  };
  tasks: { id: number; taskNo: string; title: string; priority: string; status: string; dueAt: string; createdBy: string }[];
  attendanceReport: AttendanceReport;
  staff: {
    recent: { id: number; employeeId: string; name: string; designation: string; departmentId: string; status: string }[];
    departments: { departmentId: string; department: string; count: number }[];
  };
};

const money = (value: number) => `Rs ${value.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const moneyShort = (value: number) =>
  value >= 100000 ? `Rs ${(value / 100000).toFixed(1)}L` : `Rs ${Math.round(value / 1000)}k`;
const pct = (value: number | null) => (value === null ? "—" : `${value}%`);
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "—";

const stamp = (value: string) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

const admissionTone = (status: string) => {
  if (status === "Active") return shared.tagOk;
  if (["Rejected", "Withdrawn"].includes(status)) return shared.tagBad;
  if (["Approved Awaiting Payment", "Approved"].includes(status)) return shared.tagInfo;
  if (status === "Draft") return shared.tagSlate;
  return shared.tagWarn;
};

const feeTone = (balance: number, overdue: number) => {
  if (balance <= 0) return shared.tagOk;
  if (overdue > 0) return shared.tagBad;
  return shared.tagWarn;
};

const scoreTone = (percent: number | null) => {
  if (percent === null) return "";
  if (percent >= 75) return "";
  if (percent >= 50) return styles.scoreFillMid;
  return styles.scoreFillLow;
};

/** Tiny inline line chart — no chart library weight for a 3-point trend. */
function Sparkline({
  values,
  tone = "up",
}: {
  values: number[];
  tone?: "up" | "down" | "flat";
}) {
  const points = values.filter((value) => Number.isFinite(value));
  if (points.length < 2 || new Set(points).size < 2) return null;

  const width = 132;
  const height = 34;
  const pad = 3;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const step = width / (points.length - 1);

  const coords = points.map((value, index) => {
    const x = pad + index * step;
    const y = height - pad - ((value - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const line = `M ${coords.join(" L ")}`;
  const area = `${line} L ${width - pad},${height - pad} L ${pad},${height - pad} Z`;
  const stroke = tone === "down" ? "#B03A2E" : tone === "flat" ? "#7C8C89" : "#0E6F63";

  return (
    <svg aria-hidden="true" className={styles.sparkline} viewBox={`0 0 ${width} ${height}`}>
      <path d={area} fill={stroke} fillOpacity={0.1} />
      <path d={line} fill="none" stroke={stroke} strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75" />
    </svg>
  );
}

/** Recharts tooltip styled like the rest of the surface system. */
function TrendTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { value?: number; payload?: { payments?: number } }[];
  label?: string | number;
}) {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0];
  return (
    <div className={styles.tooltip}>
      <span>{label}</span>
      <strong>{money(Number(row.value ?? 0))}</strong>
      <small>{row.payload?.payments ?? 0} payments posted</small>
    </div>
  );
}

export default function DashboardView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [classFilter, setClassFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [range, setRange] = useState<"day" | "week" | "month">("day");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (announce = false) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/dashboard", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "The dashboard data could not be loaded.");
      setData(payload as DashboardData);
      if (announce) setNotice(`Dashboard refreshed at ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The dashboard data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    void load();
  }, [load]);

  // Any menu closes on an outside click or on Escape.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const classes = useMemo(
    () => Array.from(new Set((data?.students ?? []).map((s) => s.className).filter(Boolean))).sort(),
    [data],
  );

  const filteredStudents = useMemo(() => {
    const list = data?.students ?? [];
    const needle = query.trim().toLowerCase();
    return list.filter((student) => {
      if (classFilter && student.className !== classFilter) return false;
      if (statusFilter && student.status !== statusFilter) return false;
      if (!needle) return true;
      return [student.name, student.admissionNo, student.className, student.section, student.guardianMobile]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [data, query, classFilter, statusFilter]);

  const hasFilters = Boolean(query || classFilter || statusFilter);

  const clearFilters = () => {
    setQuery("");
    setClassFilter("");
    setStatusFilter("");
  };

  const exportScorecard = () => {
    if (!data) return;
    const header = ["Admission No", "Student", "Class", "Section", "Campus", "Status", "Score", "Max", "Grade", "Score %", "Attendance %", "Fee Billed", "Fee Paid", "Fee Balance"];
    const csv = filteredStudents
      .map((s) =>
        [
          s.admissionNo, s.name, s.className, s.section, s.campus, s.status,
          s.score ?? "", s.maxScore ?? "", s.grade, s.scorePercent ?? "",
          s.attendancePercent ?? "", s.feeBilled, s.feePaid, s.feeBalance,
        ]
          .map((cell) => `"${String(cell ?? "").replaceAll('"', '""')}"`)
          .join(","),
      )
      .join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([`${header.join(",")}\n${csv}`], { type: "text/csv" }));
    link.download = `student-scorecard-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    setNotice(`Scorecard exported — ${filteredStudents.length} student rows.`);
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copied — ${value}`);
    } catch {
      setNotice(value);
    }
  };

  const m = data?.metrics;
  const restricted = Boolean(data?.restricted);
  const report = data?.attendanceReport ?? null;

  // The snapshot timestamp drives the greeting and the date line, so the
  // notice band always states the school day the numbers belong to.
  const snapshot = data ? new Date(data.generatedAt) : null;
  const firstName = data?.user.name.split(" ")[0] ?? "Admin";
  const greeting = snapshot
    ? snapshot.getHours() < 12
      ? "Good morning"
      : snapshot.getHours() < 17
        ? "Good afternoon"
        : "Good evening"
    : "Welcome";
  const dayLine = snapshot
    ? snapshot.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })
    : "Loading today's snapshot…";

  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const headline = m
    ? restricted
      ? `Your children's live record: ${plural(m.totalStudents, "student", "students")}, ${money(m.feeOutstanding)} pending fees, straight from the attendance and fee records.`
      : `${plural(m.activeStudents, "active student", "active students")}, ${money(m.feeOutstanding)} in pending fees and ${plural(m.pendingAdmissions, "admission", "admissions")} waiting for review — live from the school records.`
    : "Loading the live school snapshot…";

  // The API returns newest month first; the chart needs oldest → newest.
  const monthly = useMemo(() => [...(data?.fees.monthly ?? [])].reverse(), [data]);
  const collectionSeries = monthly.map((row) => row.collected);
  const attendanceSeries = (report?.ranges.month.points ?? [])
    .map((point) => point.rate)
    .filter((rate) => rate > 0);
  const monthlyTotal = monthly.reduce((sum, row) => sum + row.collected, 0);

  // Small roll-up used by the students KPI card.
  const classBreakdown = useMemo(() => {
    const counts = new Map<string, number>();
    for (const student of data?.students ?? []) {
      const key = student.className || "Unassigned";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
  }, [data]);

  // The nearest task deadline powers the tasks KPI card.
  const nextTask = useMemo(() => {
    const dated = (data?.tasks ?? [])
      .map((task) => ({ task, due: new Date(task.dueAt).getTime() }))
      .filter((row) => Number.isFinite(row.due))
      .sort((a, b) => a.due - b.due);
    return dated[0]?.task ?? null;
  }, [data]);

  return (
    <section className={`${shared.page} ${styles.page}`}>
      {/* ------------------------------------------------------- page head */}
      <header className={styles.masthead}>
        <div className={styles.headCopy}>
          <p className={styles.eyebrow}>
            <LayoutDashboard size={14} aria-hidden="true" /> {page.module}
          </p>
          <h1>{data ? `${greeting}, ${firstName}` : "School dashboard"}</h1>
          <p className={styles.headSub}>{headline}</p>
          <div className={styles.headActions}>
            <button className={styles.btnOnBand} disabled={loading} onClick={() => void load(true)} type="button">
              <RefreshCw size={15} className={loading ? shared.spin : undefined} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button className={styles.btnOnBand} disabled={!data} onClick={exportScorecard} type="button">
              <Download size={15} /> Export scorecard
            </button>
            <Link className={styles.btnAccentOnBand} href="/admissions/requests">
              <FileText size={15} /> Admission requests
            </Link>
          </div>
        </div>
        <div className={styles.mastArt} aria-hidden="true">
          <div>
            <GraduationCap size={44} />
          </div>
          <span>
            <Rocket size={25} />
          </span>
        </div>
        <div className={styles.bandFacts}>
          <span>{dayLine}</span>
          <span>
            Register {" "}
            {m && m.attendanceMarked > 0 ? (
              <>
                marked for <em>{plural(m.attendanceMarked, "student", "students")}</em>
              </>
            ) : (
              <em>not marked yet</em>
            )}
          </span>
          {m ? (
            <span>
              Fees collected <em>{m.collectionRate}%</em>
            </span>
          ) : null}
          {m && !restricted ? (
            <span>
              Admissions waiting <em>{m.pendingAdmissions + m.pendingRequests}</em>
            </span>
          ) : null}
          {m && m.overdueTasks > 0 ? (
            <span>
              Overdue tasks <em>{m.overdueTasks}</em>
            </span>
          ) : null}
        </div>
      </header>

      {/* --------------------------------------------------------- notices */}
      {error ? (
        <div className={`${shared.toast} ${shared.toastBad}`} role="alert">
          <span>{error}</span>
          <button className={shared.toastX} onClick={() => setError("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {notice ? (
        <div className={shared.toast} role="status">
          <span>{notice}</span>
          <button className={shared.toastX} onClick={() => setNotice("")} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      {/* ----------------------------------------------------- loading state */}
      {loading && !data ? (
        <div aria-busy="true" aria-label="Loading dashboard" className={styles.skeletonWrap}>
          <div className={styles.summary}>
            {[0, 1, 2, 3].map((column) => (
              <div className={styles.summaryCol} key={column}>
                <span className={styles.skeletonLine} style={{ width: "46%" }} />
                <span className={styles.skeletonLine} style={{ height: 30, width: "62%" }} />
                <span className={styles.skeletonLine} style={{ width: "78%" }} />
              </div>
            ))}
          </div>
          <div className={styles.bento}>
            {[7, 5, 12].map((span, index) => (
              <div className={`${styles.card} ${styles.skeletonCard} ${styles[`c${span}`]}`} key={`${span}-${index}`}>
                <span className={styles.skeletonLine} style={{ width: "34%" }} />
                <span className={styles.skeletonLine} style={{ height: 220 }} />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {data && m ? (
        <>
        {/* ================================== 01 the day's four figures */}
        <section className={styles.summary} aria-label="School summary">
          <div className={styles.summaryCol}>
            <p className={styles.summaryLabel}><span className={styles.summaryIcon}><IndianRupee size={14} /></span> Fees outstanding</p>
            <p className={styles.summaryValue}>{money(m.feeOutstanding)}</p>
            <p className={styles.summaryMeta}>
              <b>{m.collectionRate}%</b> of {money(m.feeBilled)} collected
            </p>
            <div className={styles.meter} aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, m.collectionRate))}%` }} /></div>
            <p className={styles.summaryNote}>
              {m.overdueInvoices > 0
                ? `${plural(m.overdueInvoices, "invoice", "invoices")} past the due date`
                : "No invoice is past its due date"}
            </p>
            <Sparkline values={collectionSeries} tone={m.collectionRate >= 80 ? "up" : "down"} />
            <div className={styles.summaryFoot}>
              <Link className={styles.textLink} href={restricted ? "/portal" : "/finance"}>
                {restricted ? "View fees" : "Open fee ledger"}
              </Link>
            </div>
          </div>

          <div className={styles.summaryCol}>
            <p className={styles.summaryLabel}><span className={styles.summaryIcon}><Users size={14} /></span> {restricted ? "Children" : "Active students"}</p>
            <p className={styles.summaryValue}>{restricted ? m.totalStudents : m.activeStudents}</p>
            <p className={styles.summaryMeta}>
              <b>{m.totalStudents}</b> on the roll
              {m.newThisMonth > 0 ? `, ${m.newThisMonth} joined this month` : ""}
            </p>
            {classBreakdown.length ? (
              <ul className={styles.breakdown}>
                {classBreakdown.map(([name, count]) => (
                  <li key={name}>
                    <span>{name}</span>
                    <b>{count}</b>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className={styles.summaryFoot}>
              <Link className={styles.textLink} href={restricted ? "/portal" : "/students"}>
                {restricted ? "Open portal" : "See every student"}
              </Link>
            </div>
          </div>

          <div className={styles.summaryCol}>
            <p className={styles.summaryLabel}><span className={styles.summaryIcon}><CalendarCheck size={14} /></span> Attendance today</p>
            <p className={styles.summaryValue}>{pct(m.attendancePercent)}</p>
            <p className={styles.summaryMeta}>
              <b>{m.attendanceMarked}</b> records marked
            </p>
            <div className={styles.meter} aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, m.attendancePercent ?? 0))}%` }} /></div>
            <p className={styles.summaryNote}>
              {m.lastMarkedDate ? `Last marked ${m.lastMarkedDate}` : "No register marked yet"}
            </p>
            <Sparkline values={attendanceSeries} tone="up" />
            <div className={styles.summaryFoot}>
              <Link className={styles.textLink} href={restricted ? "/portal" : "/attendance"}>
                {restricted ? "See attendance" : "Open the register"}
              </Link>
            </div>
          </div>

          <div className={styles.summaryCol}>
            <p className={styles.summaryLabel}><span className={styles.summaryIcon}><ListChecks size={14} /></span> Open tasks</p>
            <p className={styles.summaryValue}>{m.openTasks}</p>
            <p className={styles.summaryMeta}>
              {m.overdueTasks > 0 ? (
                <b>{plural(m.overdueTasks, "task", "tasks")} overdue</b>
              ) : (
                "Everything is on schedule"
              )}
            </p>
            {data.tasks.length ? (
              <ul className={styles.breakdown}>
                {data.tasks.slice(0, 3).map((task) => (
                  <li key={task.id}>
                    <span>{task.title}</span>
                    <b>{stamp(task.dueAt).slice(0, 6)}</b>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.summaryNote}>{nextTask ? `Next due ${stamp(nextTask.dueAt)}` : "Nothing scheduled"}</p>
            )}
            <div className={styles.summaryFoot}>
              <Link className={styles.textLink} href={restricted ? "/portal" : "/task-management"}>
                {restricted ? "Open portal" : "Open the task board"}
              </Link>
            </div>
          </div>
        </section>

        <div className={styles.bento}>

          {/* ============================================ 05 collection trend */}
          <section className={`${styles.card} ${styles.cChart}`}>
            <div className={styles.cardHead}>
              <div>
                <p className={styles.cardLabel}>Cash flow</p>
                <h2 className={styles.cardTitle}>Collection trend</h2>
              </div>
              <div className={styles.headStat}>
                <span>Collected in total</span>
                <strong>{money(monthlyTotal)}</strong>
              </div>
            </div>

            {monthly.length > 1 ? (
              <div className={styles.chartBox}>
                <ResponsiveContainer height={216} width="100%">
                  <AreaChart data={monthly} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
                    <defs>
                      <linearGradient id="dashCollection" x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0%" stopColor="#0e6f63" stopOpacity={0.32} />
                        <stop offset="100%" stopColor="#0e6f63" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="#EDF2F1" vertical={false} />
                    <XAxis
                      axisLine={false}
                      dataKey="month"
                      dy={8}
                      tick={{ fill: "#7C8C89", fontSize: 11 }}
                      tickLine={false}
                    />
                    <YAxis
                      axisLine={false}
                      tick={{ fill: "#7C8C89", fontSize: 11 }}
                      tickFormatter={(value: number) => moneyShort(Number(value))}
                      tickLine={false}
                      width={58}
                    />
                    <Tooltip content={<TrendTooltip />} cursor={{ stroke: "#CBD5E1", strokeDasharray: "4 4" }} />
                    <Area
                      activeDot={{ r: 4, stroke: "#fff", strokeWidth: 2 }}
                      dataKey="collected"
                      dot={monthly.length < 2 ? { r: 5, fill: "#0E6F63", stroke: "#fff", strokeWidth: 2 } : false}
                      fill="url(#dashCollection)"
                      fillOpacity={1}
                      stroke="#0E6F63"
                      strokeWidth={2}
                      type="monotone"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className={styles.chartNote}>
                <strong>{money(monthlyTotal)}</strong>
                <div className={styles.meter} aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, m.collectionRate))}%` }} /></div>
                <p>
                  {monthly.length
                    ? "collected so far. The monthly curve draws itself once a second month of payments closes."
                    : "collected so far. The monthly curve appears as soon as the first payment is posted."}
                </p>
              </div>
            )}
          </section>

          {/* ============================================ 06 admission pipeline */}
          {restricted ? null : (
            <section className={`${styles.card} ${styles.cPipeline}`}>
              <div className={styles.cardHead}>
                <div>
                  <p className={styles.cardLabel}>Admissions</p>
                  <h2 className={styles.cardTitle}>Pipeline</h2>
                </div>
                <span className={styles.pillCounter}>{m.pendingAdmissions + m.pendingRequests} pending</span>
              </div>

              <div className={styles.pillRow}>
                {data.admissions.counts.map((row) => (
                  <span className={styles.pill} key={row.status}>
                    {row.status} <b>{row.count}</b>
                  </span>
                ))}
                {data.admissions.requests.map((row) => (
                  <span className={styles.pill} key={`req-${row.status}`}>
                    {row.status} <b>{row.count}</b>
                  </span>
                ))}
              </div>

              {data.admissions.recent.length ? (
                <>
                  <ul className={styles.list}>
                    {data.admissions.recent.slice(0, 4).map((row) => (
                      <li key={row.id}>
                        <span className={styles.listAvatar}>{initials(row.name || "?")}</span>
                        <span className={styles.listMain}>
                          <strong>{row.name || "Unnamed application"}</strong>
                          <small>
                            <span>{row.className || "—"}</span>
                            <span className={shared.mono}>{row.applicationNo}</span>
                          </small>
                        </span>
                        <span className={`${shared.tag} ${admissionTone(row.status)}`}>{row.status}</span>
                      </li>
                    ))}
                  </ul>
                  <div className={styles.cardFoot}>
                    <Link href="/admissions/requests">All admission requests</Link>
                  </div>
                </>
              ) : (
                <div className={styles.empty}>
                  <span className={styles.emptyIcon}><FileText size={20} /></span>
                  <h3>No applications yet</h3>
                  <p>New admission files land here the moment they are submitted.</p>
                </div>
              )}
            </section>
          )}

          {/* ================================================= 07 fee ledger */}
          <section className={`${styles.card} ${styles.cLedger}`}>
            <div className={styles.cardHead}>
              <div>
                <p className={styles.cardLabel}>Ledger</p>
                <h2 className={styles.cardTitle}>Dues and recent payments</h2>
              </div>
              <span className={styles.pillCounter}>{data.fees.openCount} open invoices</span>
            </div>

            <div className={styles.splitGrid}>
              <div>
                <h3 className={styles.subHead}>Top dues</h3>
                {data.fees.defaulters.length ? (
                  <ul className={styles.list}>
                    {data.fees.defaulters.slice(0, 6).map((row) => (
                      <li key={row.invoiceNo}>
                        <span className={styles.listMain}>
                          <strong>{row.name || "—"}</strong>
                          <small>
                            <span>{row.className || "No class"}</span>
                            <span className={shared.mono}>{row.invoiceNo}</span>
                          </small>
                        </span>
                        <span className={styles.amount}>{money(row.balance)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className={styles.empty}>
                    <span className={styles.emptyIcon}><CheckCircle2 size={20} /></span>
                    <h3>Everything is collected</h3>
                    <p>Every issued invoice is fully paid — no balance is outstanding.</p>
                  </div>
                )}
              </div>

              <div>
                <h3 className={styles.subHead}>Recent payments</h3>
                {data.fees.recentPayments.length ? (
                  <ul className={styles.list}>
                    {data.fees.recentPayments.slice(0, 6).map((row) => (
                      <li key={row.id}>
                        <span className={styles.listMain}>
                          <strong>{money(row.amount)}</strong>
                          <small className={styles.nowrap}>
                            <span>{stamp(row.receivedAt)}</span>
                            <span>{row.method}</span>
                          </small>
                        </span>
                        <span className={styles.listMain}>
                          <strong>{row.studentName || row.invoiceNo || "—"}</strong>
                          <small>
                            <span className={`${shared.tag} ${row.status === "Posted" ? shared.tagOk : shared.tagWarn}`}>{row.status}</span>
                          </small>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className={styles.empty}>
                    <span className={styles.emptyIcon}><IndianRupee size={20} /></span>
                    <h3>No payment received</h3>
                    <p>Posted payments show up here with the method and student.</p>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* ============================================ 08 school operations */}
          {restricted ? null : (
            <section className={`${styles.card} ${styles.cOps}`}>
              <div className={styles.cardHead}>
                <div>
                  <p className={styles.cardLabel}>Operations</p>
                  <h2 className={styles.cardTitle}>School pulse</h2>
                </div>
                <span className={styles.pillCounter}>{m.openTasks} open tasks</span>
              </div>

              <dl className={styles.statGrid}>
                <div>
                  <dt>Classes</dt>
                  <dd>{m.classes}</dd>
                </div>
                <div>
                  <dt>Sections</dt>
                  <dd>{m.sections}</dd>
                </div>
                <div>
                  <dt>Subjects</dt>
                  <dd>{m.subjects}</dd>
                </div>
                <div>
                  <dt>Staff</dt>
                  <dd>{m.staffActive}</dd>
                </div>
                <div>
                  <dt>Pending leaves</dt>
                  <dd>{m.pendingLeaves}</dd>
                </div>
                <div>
                  <dt>Complaints</dt>
                  <dd>{m.openComplaints}</dd>
                </div>
                <div>
                  <dt>Overdue tasks</dt>
                  <dd>{m.overdueTasks}</dd>
                </div>
                <div>
                  <dt>Exams</dt>
                  <dd>{m.exams}</dd>
                </div>
              </dl>

              {data.staff.recent.length ? (
                <>
                  <h3 className={styles.subHead}>Staff on record</h3>
                  <div className={styles.pillRow}>
                    {data.staff.recent.map((person) => (
                      <span className={styles.pill} key={person.id}>
                        {person.name || "Unnamed"} <b>{person.designation || person.employeeId || "—"}</b>
                      </span>
                    ))}
                  </div>
                </>
              ) : null}
            </section>
          )}

          {/* ============================================= 09 student scorecard */}
          <section className={`${styles.card} ${styles.cWide}`} id="dash-students">
            <div className={styles.cardHead}>
              <div>
                <p className={styles.cardLabel}>Students</p>
                <h2 className={styles.cardTitle}>Scorecard — every student</h2>
                <p className={styles.cardSub}>
                  Live scores, attendance and fee balance per student. A dash means nothing is recorded yet — never a fake zero.
                </p>
              </div>
              <div className={styles.headActions} ref={menuRef}>
                <span className={styles.pillCounter}>{filteredStudents.length} of {data.students.length}</span>
                <button
                  aria-expanded={openMenu === "table"}
                  aria-haspopup="menu"
                  aria-label="Scorecard actions"
                  className={styles.iconButton}
                  onClick={() => setOpenMenu(openMenu === "table" ? null : "table")}
                  type="button"
                >
                  <MoreHorizontal size={16} />
                </button>
                {openMenu === "table" ? (
                  <div className={styles.menu} role="menu">
                    <button className={styles.menuItem} onClick={() => { setOpenMenu(null); exportScorecard(); }} role="menuitem" type="button">
                      <Download size={14} /> Export scorecard (CSV)
                    </button>
                    <button className={styles.menuItem} onClick={() => { setOpenMenu(null); window.print(); }} role="menuitem" type="button">
                      <FileText size={14} /> Print this view
                    </button>
                    <button className={styles.menuItem} disabled={!hasFilters} onClick={() => { setOpenMenu(null); clearFilters(); }} role="menuitem" type="button">
                      <X size={14} /> Clear filters
                    </button>
                  </div>
                ) : null}
              </div>
            </div>

            <div className={styles.toolbar}>
              <label className={styles.searchField}>
                <Search size={15} aria-hidden="true" />
                <input
                  aria-label="Search students"
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name, admission no, class…"
                  value={query}
                />
              </label>

              <label className={styles.selectField}>
                <span>Class</span>
                <select onChange={(e) => setClassFilter(e.target.value)} value={classFilter}>
                  <option value="">All classes</option>
                  {classes.map((name) => <option key={name}>{name}</option>)}
                </select>
              </label>

              <label className={styles.selectField}>
                <span>Status</span>
                <select onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
                  <option value="">All statuses</option>
                  {Array.from(new Set(data.students.map((s) => s.status).filter(Boolean))).map((status) => (
                    <option key={status}>{status}</option>
                  ))}
                </select>
              </label>

              {hasFilters ? (
                <button className={styles.btnGhost} onClick={clearFilters} type="button">
                  Clear filters
                </button>
              ) : null}

              <div className={styles.pillRow}>
                <span className={styles.pill}>Scored <b>{m.scoredStudents}</b></span>
                <span className={styles.pill}>Avg score <b>{m.averageScore === null ? "—" : `${m.averageScore}%`}</b></span>
                <span className={styles.pill}>Exams <b>{m.exams}</b></span>
                <span className={styles.pill}>Published <b>{m.publishedExams}</b></span>
              </div>
            </div>

            {filteredStudents.length ? (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th scope="col">Student</th>
                      <th scope="col">Class</th>
                      <th scope="col">Score</th>
                      <th scope="col">Attendance</th>
                      <th scope="col">Fees</th>
                      <th scope="col">Status</th>
                      <th scope="col"><span className={styles.srOnly}>Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStudents.map((student) => (
                      <tr key={student.id}>
                        <td>
                          <div className={styles.person}>
                            <span className={styles.avatar}>{initials(student.name)}</span>
                            <span className={styles.personText}>
                              <strong>{student.name}</strong>
                              <small>
                                <span className={shared.mono}>{student.admissionNo}</span>
                                {student.guardianMobile ? <span>{student.guardianMobile}</span> : null}
                              </small>
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className={styles.stackText}>
                            <strong>{student.className || "—"}</strong>
                            <small>{student.section ? `Section ${student.section}` : "No section"}</small>
                          </div>
                        </td>
                        <td>
                          {student.scorePercent === null ? (
                            <span className={`${shared.tag} ${shared.tagWarn}`}>No marks yet</span>
                          ) : (
                            <div className={styles.scoreCell}>
                              <div className={styles.scoreTop}>
                                <strong>{student.score} / {student.maxScore}</strong>
                                <small>{student.scorePercent}%</small>
                              </div>
                              <div className={styles.scoreTrack}>
                                <span className={`${styles.scoreFill} ${scoreTone(student.scorePercent)}`} style={{ width: `${Math.min(100, Math.max(2, student.scorePercent))}%` }} />
                              </div>
                              <small className={styles.scoreNote}>
                                {student.grade ? <span className={styles.gradeChip}>{student.grade}</span> : null} {student.scoreLabel}
                              </small>
                            </div>
                          )}
                        </td>
                        <td>
                          {student.attendancePercent === null ? (
                            <span className={`${shared.tag} ${shared.tagSlate}`}>Not marked</span>
                          ) : (
                            <div className={styles.stackText}>
                              <strong>{student.attendancePercent}%</strong>
                              <small>
                                <span>{student.attendanceMarked} marked</span>
                                {student.absent ? <span>{student.absent} absent</span> : null}
                              </small>
                            </div>
                          )}
                        </td>
                        <td>
                          <div className={styles.stackText}>
                            <strong>{money(student.feeBalance)}</strong>
                            <small>of {money(student.feeBilled)} billed</small>
                          </div>
                        </td>
                        <td>
                          <div className={styles.pillRow}>
                            <span className={`${shared.tag} ${admissionTone(student.status)}`}>{student.status}</span>
                            {student.feeBalance > 0 ? (
                              <span className={`${shared.tag} ${feeTone(student.feeBalance, student.feeOverdue)}`}>
                                {student.feeOverdue ? "Overdue" : "Due"}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className={styles.rowActions}>
                          <button
                            aria-expanded={openMenu === `row-${student.id}`}
                            aria-haspopup="menu"
                            aria-label={`Actions for ${student.name}`}
                            className={styles.iconButton}
                            onClick={() => setOpenMenu(openMenu === `row-${student.id}` ? null : `row-${student.id}`)}
                            type="button"
                          >
                            <MoreHorizontal size={16} />
                          </button>
                          {openMenu === `row-${student.id}` ? (
                            <div className={styles.menu} role="menu">
                              <button className={styles.menuItem} onClick={() => { setOpenMenu(null); void copyText(student.admissionNo, "Admission number"); }} role="menuitem" type="button">
                                <Copy size={14} /> Copy admission no
                              </button>
                              <button className={styles.menuItem} disabled={!student.className} onClick={() => { setOpenMenu(null); setClassFilter(student.className); }} role="menuitem" type="button">
                                <Users size={14} /> Filter by {student.className || "class"}
                              </button>
                              <Link className={styles.menuItem} href={restricted ? "/portal" : "/students/all"} onClick={() => setOpenMenu(null)} role="menuitem">
                                <ArrowRight size={14} /> Open student list
                              </Link>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={styles.empty}>
                <span className={styles.emptyIcon}><Search size={20} /></span>
                <h3>No students match these filters</h3>
                <p>Try a different name, class or status — or clear the filters to see the whole roll.</p>
                {hasFilters ? (
                  <button className={styles.btnGhost} onClick={clearFilters} type="button">Clear filters</button>
                ) : null}
              </div>
            )}
          </section>

          {/* ================================================ 10 attendance */}
          {report ? (
            <section className={`${styles.card} ${styles.cWide}`} id="dash-attendance">
              <div className={styles.cardHead}>
                <div>
                  <p className={styles.cardLabel}>Attendance</p>
                  <h2 className={styles.cardTitle}>Today, day, week and month</h2>
                  <p className={styles.cardSub}>
                    Today&apos;s register for students and staff, plus the full report across every range.
                    {report.lastMarked ? ` Last register marked on ${report.lastMarked}.` : " No register has been marked yet."}
                  </p>
                </div>
                <div className={styles.headActions}>
                  <div className={styles.segmented} role="tablist" aria-label="Attendance range">
                    {(["day", "week", "month"] as const).map((key) => (
                      <button
                        aria-selected={range === key}
                        className={range === key ? styles.segmentActive : undefined}
                        key={key}
                        onClick={() => setRange(key)}
                        role="tab"
                        type="button"
                      >
                        {key === "day" ? "Day" : key === "week" ? "Week" : "Month"}
                      </button>
                    ))}
                  </div>
                  {restricted ? null : (
                    <Link className={styles.btnGhost} href="/manage-attendance/attendance-reports">
                      Full report
                    </Link>
                  )}
                </div>
              </div>

              <div className={styles.attStats}>
                <div>
                  <span>Students today</span>
                  <strong>{report.today.student.marked} marked</strong>
                  <small>
                    {report.today.student.present} present, {report.today.student.absent} absent
                    {report.today.student.leave ? `, ${report.today.student.leave} on leave` : ""}
                  </small>
                </div>
                {restricted ? null : (
                  <div>
                    <span>Staff today</span>
                    <strong>{report.today.staff.marked} marked</strong>
                    <small>
                      {report.today.staff.present} present, {report.today.staff.absent} absent
                      {report.today.staff.duty ? `, ${report.today.staff.duty} on duty` : ""}
                    </small>
                  </div>
                )}
                <div>
                  <span>Attendance rate today</span>
                  <strong>{report.today.student.marked ? `${report.today.student.rate}%` : "Not marked"}</strong>
                  <small>
                    {report.today.student.marked
                      ? `Students marked${report.today.staff.marked ? `, staff ${report.today.staff.rate}%` : ", no staff register"}`
                      : "Mark the register to see live numbers"}
                  </small>
                </div>
                <div>
                  <span>Range</span>
                  <strong>{report.ranges[range].label}</strong>
                  <small>
                    {report.ranges[range].totals.total.marked} records, {report.ranges[range].totals.total.rate}% attendance
                  </small>
                </div>
              </div>

              <div className={styles.splitGrid}>
                <div>
                  <h3 className={styles.subHead}>Daily breakdown</h3>
                  <div className={styles.attRows}>
                    {report.ranges[range].points.map((point) => (
                      <div className={styles.attRow} key={point.key}>
                        <span title={point.key}>{point.label}</span>
                        <span className={styles.attTrack}>
                          <i className={styles.attPresent} style={{ width: `${point.presentShare}%` }} />
                          <i className={styles.attAbsent} style={{ width: `${point.absentShare}%` }} />
                          <i className={styles.attOther} style={{ width: `${point.otherShare}%` }} />
                        </span>
                        <b>{point.marked ? `${point.rate}%` : "—"}</b>
                      </div>
                    ))}
                  </div>
                  <div className={styles.attLegend}>
                    <span><i className={styles.attPresent} /> Present, late and duty</span>
                    <span><i className={styles.attAbsent} /> Absent</span>
                    <span><i className={styles.attOther} /> Leave and unmarked</span>
                  </div>
                </div>

                <div className={styles.splitGrid}>
                  <article className={styles.subCard}>
                    <h3>Student attendance</h3>
                    <p>{report.ranges[range].totals.student.marked} records in {report.ranges[range].label.toLowerCase()}</p>
                    <dl className={styles.miniStats}>
                      <div>
                        <dt>Present</dt>
                        <dd>{report.ranges[range].totals.student.present}</dd>
                      </div>
                      <div>
                        <dt>Absent</dt>
                        <dd>{report.ranges[range].totals.student.absent}</dd>
                      </div>
                      <div>
                        <dt>Leave</dt>
                        <dd>{report.ranges[range].totals.student.leave}</dd>
                      </div>
                      <div>
                        <dt>Rate</dt>
                        <dd>{report.ranges[range].totals.student.rate}%</dd>
                      </div>
                    </dl>
                    {report.today.student.records.length ? (
                      <ul className={styles.list}>
                        {report.today.student.records.slice(0, 4).map((record, index) => (
                          <li key={`${record.code}-${index}`}>
                            <span className={styles.listMain}>
                              <strong>{record.name || "Unnamed"}</strong>
                              <small>{record.className || "—"}</small>
                            </span>
                            <span className={`${shared.tag} ${record.status === "Present" ? shared.tagOk : record.status === "Absent" ? shared.tagBad : shared.tagWarn}`}>
                              {record.status}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className={styles.mutedText}>No student register marked today.</p>
                    )}
                    <Link className={styles.textLink} href={restricted ? "/portal" : "/attendance"}>
                      Open student attendance
                    </Link>
                  </article>

                  {restricted ? null : (
                    <article className={styles.subCard}>
                      <h3>Staff attendance</h3>
                      <p>{report.ranges[range].totals.staff.marked} records in {report.ranges[range].label.toLowerCase()}</p>
                      <dl className={styles.miniStats}>
                        <div>
                          <dt>Present</dt>
                          <dd>{report.ranges[range].totals.staff.present}</dd>
                        </div>
                        <div>
                          <dt>Late</dt>
                          <dd>{report.ranges[range].totals.staff.late}</dd>
                        </div>
                        <div>
                          <dt>Absent</dt>
                          <dd>{report.ranges[range].totals.staff.absent}</dd>
                        </div>
                        <div>
                          <dt>Rate</dt>
                          <dd>{report.ranges[range].totals.staff.rate}%</dd>
                        </div>
                      </dl>
                      {report.today.staff.records.length ? (
                        <ul className={styles.list}>
                          {report.today.staff.records.slice(0, 4).map((record, index) => (
                            <li key={`${record.code}-${index}`}>
                              <span className={styles.listMain}>
                                <strong>{record.name || "Unnamed"}</strong>
                                <small>{record.departmentName || "—"}</small>
                              </span>
                              <span className={`${shared.tag} ${record.status === "Present" ? shared.tagOk : record.status === "Absent" ? shared.tagBad : shared.tagWarn}`}>
                                {record.status}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className={styles.mutedText}>No staff register marked today.</p>
                      )}
                      <Link className={styles.textLink} href="/manage-attendance/staff-attendance">
                        Open staff attendance
                      </Link>
                    </article>
                  )}
                </div>
              </div>
            </section>
          ) : null}
        </div>
        </>
      ) : null}
    </section>
  );
}
