"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Download,
  FileText,
  GraduationCap,
  IndianRupee,
  LayoutDashboard,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./dashboard-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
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

export default function DashboardView({ page }: { page: PageSpec }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [classFilter, setClassFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [range, setRange] = useState<"day" | "week" | "month">("day");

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
    setNotice(`Scorecard exported — ${filteredStudents.length} student row(s).`);
  };

  const m = data?.metrics;
const restricted = Boolean(data?.restricted);
const report = data?.attendanceReport ?? null;

  return (
    <section className={`${shared.page} ${base.workspace} ${tabulation.workspace} ${shared.workspaceFocus} ${styles.page}`}>
      {/* ------------------------------------------------------------ hero */}
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}>
            <LayoutDashboard size={17} /> {page.module}
          </p>
          <h1>{data ? `Welcome back, ${data.user.name.split(" ")[0]}!` : "School dashboard"}</h1>
          <p>
            {m
              ? data.restricted
                ? `Your children's live record — ${m.totalStudents} student(s), ${money(m.feeOutstanding)} pending fees and ${m.pendingAdmissions} admission(s) waiting — all live from the database.`
                : `${m.activeStudents} active student(s), ${money(m.feeOutstanding)} pending fees and ${m.pendingAdmissions} admission(s) waiting for review — all live from the database.`
              : "Loading the live school snapshot…"}
          </p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={loading} onClick={() => void load(true)} type="button">
              <RefreshCw size={15} className={loading ? shared.spin : undefined} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button className={`${base.secondary} ${tabulation.heroLink}`} disabled={!data} onClick={exportScorecard} type="button">
              <Download size={15} /> Export scorecard
            </button>
            <Link className={`${base.secondary} ${tabulation.heroLink}`} href="/admissions/requests">
              <FileText size={15} /> Admission requests
            </Link>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div>
            <GraduationCap size={44} />
          </div>
          <span>
            <Users size={25} />
          </span>
        </div>
      </header>

      {/* --------------------------------------------------------- metrics */}
      <div className={tabulation.metrics} aria-label="School summary">
        <div>
          <span><Users size={17} aria-hidden="true" /></span>
          <div>
            <small>{data?.restricted ? "Children" : "Active students"}</small>
            <strong>{m ? (data?.restricted ? m.totalStudents : m.activeStudents) : "—"}</strong>
          </div>
        </div>
        <div>
          <span><CheckCircle2 size={17} aria-hidden="true" /></span>
          <div>
            <small>Attendance today</small>
            <strong>{m ? pct(m.attendancePercent) : "—"}</strong>
          </div>
        </div>
        <div>
          <span><IndianRupee size={17} aria-hidden="true" /></span>
          <div>
            <small>Pending fees</small>
            <strong>{m ? money(m.feeOutstanding) : "—"}</strong>
          </div>
        </div>
        <div>
          <span><FileText size={17} aria-hidden="true" /></span>
          <div>
            <small>Open tasks</small>
            <strong>{m ? m.openTasks : "—"}</strong>
          </div>
        </div>
      </div>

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

      {loading && !data ? (
        <div className={shared.skeleton} aria-hidden="true"><i /><i /><i /></div>
      ) : null}

      {data && m ? (
        <>
        <div className={styles.split}>
          {/* ============================== LEFT: student scorecard + fees */}
          <div className={styles.stack}>
            {/* ------------------------------------------ 01 scorecard */}
            <section className={shared.panel} id="dash-students">
              <div className={shared.panelHead}>
                <div className={shared.panelTitle}>
                  <span className={shared.step}>01</span>
                  <div>
                    <h2>Student scorecard — every student</h2>
                    <p>Live scores, attendance and fee balance per student. A dash means nothing is recorded yet — never a fake zero.</p>
                  </div>
                </div>
                <span className={shared.count}>{filteredStudents.length} of {data.students.length} student(s)</span>
              </div>

              <div className={shared.controls}>
                <label className={`${shared.field} ${shared.search}`}>
                  <Search size={15} aria-hidden="true" />
                  <input
                    aria-label="Search students"
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search name, admission no, class…"
                    value={query}
                  />
                </label>
                <label className={shared.field}>
                  <span>Class</span>
                  <select className={shared.select} onChange={(e) => setClassFilter(e.target.value)} value={classFilter}>
                    <option value="">All Classes</option>
                    {classes.map((name) => <option key={name}>{name}</option>)}
                  </select>
                </label>
                <label className={shared.field}>
                  <span>Status</span>
                  <select className={shared.select} onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
                    <option value="">All Statuses</option>
                    {Array.from(new Set(data.students.map((s) => s.status).filter(Boolean))).map((status) => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                </label>
                {query || classFilter || statusFilter ? (
                  <button className={shared.btn} onClick={() => { setQuery(""); setClassFilter(""); setStatusFilter(""); }} type="button">
                    Clear filters
                  </button>
                ) : null}
              </div>

              <div className={styles.chipRow} style={{ marginTop: 10 }}>
                <span className={styles.chip}>Scored <b>{m.scoredStudents}</b></span>
                <span className={styles.chip}>Average score <b>{m.averageScore === null ? "Not recorded" : `${m.averageScore}%`}</b></span>
                <span className={styles.chip}>Exams <b>{m.exams}</b></span>
                <span className={styles.chip}>Published <b>{m.publishedExams}</b></span>
              </div>

              {filteredStudents.length ? (
                <div className={`${shared.tableWrap} ${styles.tableWrap}`} style={{ marginTop: 11 }}>
                  <table className={shared.table}>
                    <thead>
                      <tr>
                        <th scope="col">Student</th>
                        <th scope="col">Class</th>
                        <th scope="col">Score</th>
                        <th scope="col">Attendance</th>
                        <th scope="col">Fees</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredStudents.map((student) => (
                        <tr key={student.id}>
                          <td>
                            <div className={shared.who}>
                              <span className={shared.avatar}>{initials(student.name)}</span>
                              <span>
                                <strong>{student.name}</strong>
                                <small><span className={shared.mono}>{student.admissionNo}</span>{student.guardianMobile ? ` · ${student.guardianMobile}` : ""}</small>
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className={shared.cellStack}>
                              <strong>{student.className || "—"}</strong>
                              <small>{student.section ? `Section ${student.section}` : "No section"}</small>
                            </div>
                          </td>
                          <td>
                            {student.scorePercent === null ? (
                              <span className={shared.tagWarn}>No marks yet</span>
                            ) : (
                              <div className={styles.scoreCell}>
                                <div className={styles.scoreTop}>
                                  <strong>{student.score} / {student.maxScore}</strong>
                                  <small>{student.scorePercent}%</small>
                                </div>
                                <div className={styles.scoreTrack}>
                                  <span className={`${styles.scoreFill} ${scoreTone(student.scorePercent)}`} style={{ width: `${Math.min(100, Math.max(2, student.scorePercent))}%` }} />
                                </div>
                                <small style={{ color: "var(--muted)", fontSize: 11 }}>
                                  {student.grade ? <span className={styles.gradeChip}>{student.grade}</span> : null} {student.scoreLabel}
                                </small>
                              </div>
                            )}
                          </td>
                          <td>
                            {student.attendancePercent === null ? (
                              <span className={shared.tagSlate}>Not marked</span>
                            ) : (
                              <div className={shared.cellStack}>
                                <strong>{student.attendancePercent}%</strong>
                                <small>{student.attendanceMarked} record(s){student.absent ? ` · ${student.absent} absent` : ""}</small>
                              </div>
                            )}
                          </td>
                          <td>
                            <div className={shared.cellStack}>
                              <strong>{money(student.feeBalance)}</strong>
                              <small>of {money(student.feeBilled)} billed</small>
                            </div>
                          </td>
                          <td>
                            <div className={styles.chipRow}>
                              <span className={`${shared.tag} ${admissionTone(student.status)}`}>{student.status}</span>
                              {student.feeBalance > 0 ? (
                                <span className={`${shared.tag} ${feeTone(student.feeBalance, student.feeOverdue)}`}>
                                  {student.feeOverdue ? "Overdue" : "Due"}
                                </span>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className={shared.state}>
                  <span className={shared.stateIcon}><Search size={22} /></span>
                  <h3>No student matches this filter</h3>
                  <p>Clear the search or pick another class to see the rest of the roll.</p>
                </div>
              )}
            </section>

            {/* --------------------------------------------- 02 fee dues */}
            <section className={shared.panel} id="dash-fees">
              <div className={shared.panelHead}>
                <div className={shared.panelTitle}>
                  <span className={shared.step}>02</span>
                  <div>
                    <h2>Fee collection &amp; dues</h2>
                    <p>Billed against collected, open invoices and the students carrying a balance right now.</p>
                  </div>
                </div>
                <span className={shared.count}>{data.fees.openCount} open invoice(s)</span>
              </div>

              <div className={shared.metrics5}>
                <div>
                  <span><IndianRupee size={17} aria-hidden="true" /></span>
                  <div><small>Billed</small><strong>{money(data.fees.billed)}</strong></div>
                </div>
                <div>
                  <span><CheckCircle2 size={17} aria-hidden="true" /></span>
                  <div><small>Collected</small><strong>{money(data.fees.collected)}</strong></div>
                </div>
                <div>
                  <span><FileText size={17} aria-hidden="true" /></span>
                  <div><small>Outstanding</small><strong>{money(data.fees.outstanding)}</strong></div>
                </div>
                <div>
                  <span><Users size={17} aria-hidden="true" /></span>
                  <div><small>Overdue</small><strong>{data.fees.overdueCount}</strong></div>
                </div>
                <div>
                  <span><IndianRupee size={17} aria-hidden="true" /></span>
                  <div><small>Collection</small><strong>{data.fees.collectionRate}%</strong></div>
                </div>
              </div>

              <div className={styles.split} style={{ marginTop: 12 }}>
                <div>
                  <h3 style={{ margin: "0 0 8px", fontSize: 13.5 }}>Top dues</h3>
                  {data.fees.defaulters.length ? (
                    <div className={styles.miniWrap}>
                      <table className={styles.mini}>
                        <thead>
                          <tr><th>Student</th><th className={styles.num}>Balance</th></tr>
                        </thead>
                        <tbody>
                          {data.fees.defaulters.slice(0, 8).map((row) => (
                            <tr key={row.invoiceNo}>
                              <td>
                                <strong>{row.name || "—"}</strong>
                                <br />
                                <small style={{ color: "var(--muted)" }}>
                                  {row.className || "No class"} · <span className={shared.mono}>{row.invoiceNo}</span>
                                </small>
                              </td>
                              <td className={styles.num}><strong>{money(row.balance)}</strong></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className={shared.note}>
                      Every issued invoice is fully paid — there is no outstanding balance right now.
                    </div>
                  )}
                </div>
                <div>
                  <h3 style={{ margin: "0 0 8px", fontSize: 13.5 }}>Recent payments</h3>
                  {data.fees.recentPayments.length ? (
                    <div className={styles.miniWrap}>
                      <table className={styles.mini}>
                        <thead>
                          <tr><th>Payment</th><th>Student</th></tr>
                        </thead>
                        <tbody>
                          {data.fees.recentPayments.slice(0, 8).map((row) => (
                            <tr key={row.id}>
                              <td>
                                <strong>{money(row.amount)}</strong>
                                <br />
                                <small style={{ color: "var(--muted)" }}>{stamp(row.receivedAt)} · {row.method}</small>
                              </td>
                              <td>
                                {row.studentName || row.invoiceNo || "—"}
                                <br />
                                <span className={`${shared.tag} ${row.status === "Posted" ? shared.tagOk : shared.tagWarn}`}>{row.status}</span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className={shared.note}>No payment has been received yet.</div>
                  )}
                </div>
              </div>

              {data.fees.monthly.length ? (
                <>
                  <h3 style={{ margin: "14px 0 8px", fontSize: 13.5 }}>Collection by month</h3>
                  <div className={styles.bars}>
                    {data.fees.monthly.map((row) => {
                      const max = Math.max(...data.fees.monthly.map((m2) => m2.collected), 1);
                      return (
                        <div className={styles.barRow} key={row.month}>
                          <span>{row.month}</span>
                          <div className={styles.barTrack}>
                            <div className={styles.barFill} style={{ width: `${Math.round((row.collected / max) * 100)}%` }} />
                          </div>
                          <b>{money(row.collected)}</b>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </section>
          </div>

          {/* ============================= RIGHT: admissions, operations */}
          <div className={styles.stack}>
            {/* ----------------------------------------- 03 admissions */}
            {data.restricted ? null : (
              <section className={shared.panel} id="dash-admissions">
                <div className={shared.panelHead}>
                  <div className={shared.panelTitle}>
                    <span className={shared.step}>03</span>
                    <div>
                      <h2>Admission pipeline</h2>
                      <p>Applications, requests and where every file currently sits.</p>
                    </div>
                  </div>
                  <span className={shared.count}>{m.pendingAdmissions + m.pendingRequests} pending</span>
                </div>

                <div className={styles.chipRow}>
                  {data.admissions.counts.map((row) => (
                    <span className={styles.chip} key={row.status}>
                      {row.status} <b>{row.count}</b>
                    </span>
                  ))}
                  {data.admissions.requests.map((row) => (
                    <span className={styles.chip} key={`req-${row.status}`}>
                      Requests · {row.status} <b>{row.count}</b>
                    </span>
                  ))}
                </div>

                {data.admissions.recent.length ? (
                  <div className={styles.miniWrap} style={{ marginTop: 10 }}>
                    <table className={styles.mini}>
                      <thead>
                        <tr><th>Application</th><th>Status</th></tr>
                      </thead>
                      <tbody>
                        {data.admissions.recent.map((row) => (
                          <tr key={row.id}>
                            <td>
                              <strong>{row.name || "Unnamed application"}</strong>
                              <br />
                              <small style={{ color: "var(--muted)" }}>
                                {row.className || "—"} · <span className={shared.mono}>{row.applicationNo}</span>
                              </small>
                            </td>
                            <td><span className={`${shared.tag} ${admissionTone(row.status)}`}>{row.status}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className={shared.note}>No admission applications have been created yet.</div>
                )}
              </section>
            )}

            {/* ----------------------------------------- 05 school ops */}
            {data.restricted ? null : (
              <section className={shared.panel} id="dash-ops">
                <div className={shared.panelHead}>
                  <div className={shared.panelTitle}>
                    <span className={shared.step}>04</span>
                    <div>
                      <h2>School operations</h2>
                      <p>Inventory, workload and the people behind the numbers.</p>
                    </div>
                  </div>
                  <span className={shared.count}>{m.openTasks} open task(s)</span>
                </div>

                <div className={styles.statList}>
                  <div className={styles.statRow}>
                    <span><strong>Classes &amp; sections</strong><small>Active classes with sections</small></span>
                    <b>{m.classes} / {m.sections}</b>
                  </div>
                  <div className={styles.statRow}>
                    <span><strong>Subjects</strong><small>Active subject catalog</small></span>
                    <b>{m.subjects}</b>
                  </div>
                  <div className={styles.statRow}>
                    <span><strong>Staff</strong><small>{m.staffOnLeave} on leave</small></span>
                    <b>{m.staffActive}</b>
                  </div>
                  <div className={styles.statRow}>
                    <span><strong>Pending leaves</strong><small>Awaiting approval</small></span>
                    <b>{m.pendingLeaves}</b>
                  </div>
                  <div className={styles.statRow}>
                    <span><strong>Open complaints</strong><small>Parent complaints unresolved</small></span>
                    <b>{m.openComplaints}</b>
                  </div>
                  <div className={styles.statRow}>
                    <span><strong>Overdue tasks</strong><small>Past the due date</small></span>
                    <b>{m.overdueTasks}</b>
                  </div>
                </div>

                {data.tasks.length ? (
                  <>
                    <h3 style={{ margin: "13px 0 8px", fontSize: 13.5 }}>Open tasks</h3>
                    <div className={styles.miniWrap}>
                      <table className={styles.mini}>
                        <thead>
                          <tr><th>Task</th><th>Due</th><th>Priority</th></tr>
                        </thead>
                        <tbody>
                          {data.tasks.map((task) => (
                            <tr key={task.id}>
                              <td>
                                <strong>{task.title}</strong>
                                <br />
                                <small style={{ color: "var(--muted)" }}><span className={shared.mono}>{task.taskNo}</span> · {task.status}</small>
                              </td>
                              <td>{stamp(task.dueAt)}</td>
                              <td>
                                <span className={`${shared.tag} ${task.priority === "Urgent" || task.priority === "High" ? shared.tagBad : task.priority === "Medium" ? shared.tagWarn : shared.tagSlate}`}>
                                  {task.priority}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : null}

                {data.staff.recent.length ? (
                  <>
                    <h3 style={{ margin: "13px 0 8px", fontSize: 13.5 }}>Staff on record</h3>
                    <div className={styles.chipRow}>
                      {data.staff.recent.map((person) => (
                        <span className={styles.chip} key={person.id}>
                          {person.name || "Unnamed"} <b>{person.designation || person.employeeId || "—"}</b>
                        </span>
                      ))}
                    </div>
                  </>
                ) : null}
              </section>
            )}
          </div>
        </div>

          {/* ---------------------------------------- 05 attendance report */}
          {report ? (
            <section className={shared.panel} id="dash-attendance">
              <div className={shared.panelHead}>
                <div className={shared.panelTitle}>
                  <span className={shared.step}>05</span>
                  <div>
                    <h2>Attendance — today, day, week and month</h2>
                    <p>
                      Today&apos;s register for students and staff, plus the full attendance report across every range.
                      {report.lastMarked ? ` Last register marked on ${report.lastMarked}.` : " No register has been marked yet."}
                    </p>
                  </div>
                </div>
                <Link className={`${shared.btn} ${shared.btnSmall} ${styles.attReportBtn}`} href="/manage-attendance/attendance-reports">
                  All attendance report <ArrowRight size={14} />
                </Link>
              </div>

              <div className={styles.attToday}>
                <div>
                  <span>Students today</span>
                  <strong>{report.today.student.marked} marked</strong>
                  <small>
                    {report.today.student.present} present · {report.today.student.absent} absent
                    {report.today.student.leave ? ` · ${report.today.student.leave} on leave` : ""}
                  </small>
                </div>
                {restricted ? null : (
                <div>
                  <span>Staff today</span>
                  <strong>{report.today.staff.marked} marked</strong>
                  <small>
                    {report.today.staff.present} present · {report.today.staff.absent} absent
                    {report.today.staff.duty ? ` · ${report.today.staff.duty} on duty` : ""}
                  </small>
                </div>
                )}
                <div>
                  <span>Attendance rate today</span>
                  <strong>{report.today.student.marked ? `${report.today.student.rate}%` : "Not marked"}</strong>
                  <small>
                    {report.today.student.marked
                      ? `Students · ${report.today.staff.marked ? `${report.today.staff.rate}% staff` : "no staff register"}`
                      : "Mark the register to see live numbers"}
                  </small>
                </div>
              </div>

              <div className={styles.attHead}>
                <div className={styles.seg} role="tablist" aria-label="Attendance range">
                  {(["day", "week", "month"] as const).map((key) => (
                    <button
                      aria-selected={range === key}
                      className={range === key ? `${styles.segBtn} ${styles.segActive}` : styles.segBtn}
                      key={key}
                      onClick={() => setRange(key)}
                      role="tab"
                      type="button"
                    >
                      {key === "day" ? "Day" : key === "week" ? "Week" : "Month"}
                    </button>
                  ))}
                </div>
                <span className={styles.attMeta}>
                  {report.ranges[range].label} · {report.ranges[range].totals.total.marked} record(s) · {report.ranges[range].totals.total.rate}% attendance
                </span>
              </div>

              <div className={styles.attGrid}>
                <div>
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

                <div className={styles.attCards}>
                  <article className={styles.attCard}>
                    <h3>Student attendance</h3>
                    <p>{report.ranges[range].totals.student.marked} record(s) in {report.ranges[range].label.toLowerCase()}</p>
                    <dl className={styles.attCounts}>
                      <div><dt>Present</dt><dd>{report.ranges[range].totals.student.present}</dd></div>
                      <div><dt>Absent</dt><dd>{report.ranges[range].totals.student.absent}</dd></div>
                      <div><dt>Leave</dt><dd>{report.ranges[range].totals.student.leave}</dd></div>
                      <div><dt>Rate</dt><dd>{report.ranges[range].totals.student.rate}%</dd></div>
                    </dl>
                    {report.today.student.records.length ? (
                      <div className={styles.attRecords}>
                        {report.today.student.records.slice(0, 5).map((record, index) => (
                          <div className={styles.attRecord} key={`${record.code}-${index}`}>
                            <strong>{record.name || "Unnamed"}</strong>
                            <span>{record.className || "—"}</span>
                            <span className={`${shared.tag} ${record.status === "Present" ? shared.tagOk : record.status === "Absent" ? shared.tagBad : shared.tagWarn}`}>
                              {record.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className={styles.attNote}>No student register marked today</div>
                    )}
                    <Link href="/attendance">
                      Open student attendance <ArrowRight size={13} />
                    </Link>
                  </article>

                  {restricted ? null : (
                  <article className={styles.attCard}>
                    <h3>Staff attendance</h3>
                    <p>{report.ranges[range].totals.staff.marked} record(s) in {report.ranges[range].label.toLowerCase()}</p>
                    <dl className={styles.attCounts}>
                      <div><dt>Present</dt><dd>{report.ranges[range].totals.staff.present}</dd></div>
                      <div><dt>Late</dt><dd>{report.ranges[range].totals.staff.late}</dd></div>
                      <div><dt>Absent</dt><dd>{report.ranges[range].totals.staff.absent}</dd></div>
                      <div><dt>Rate</dt><dd>{report.ranges[range].totals.staff.rate}%</dd></div>
                    </dl>
                    {report.today.staff.records.length ? (
                      <div className={styles.attRecords}>
                        {report.today.staff.records.slice(0, 5).map((record, index) => (
                          <div className={styles.attRecord} key={`${record.code}-${index}`}>
                            <strong>{record.name || "Unnamed"}</strong>
                            <span>{record.departmentName || "—"}</span>
                            <span className={`${shared.tag} ${record.status === "Present" ? shared.tagOk : record.status === "Absent" ? shared.tagBad : shared.tagWarn}`}>
                              {record.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className={styles.attNote}>No staff register marked today</div>
                    )}
                    <Link href="/manage-attendance/staff-attendance">
                      Open staff attendance <ArrowRight size={13} />
                    </Link>
                  </article>
                  )}
                </div>
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
