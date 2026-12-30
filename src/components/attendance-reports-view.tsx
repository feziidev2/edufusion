"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  AlertTriangle,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  Filter,
  Fingerprint,
  Gauge,
  GitCompareArrows,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Timer,
  Users,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  REPORT_TYPES,
  SOURCE_TONE,
  STATUS_TONE,
  api,
  formatHours,
  formatMinutes,
  formatPercentage,
  type ReportKey,
} from "@/lib/attendance-reports";
import styles from "./attendance-reports.module.css";

type Row = Record<string, unknown>;

type Summary = Record<string, unknown>;

type PolicyBlock = {
  id: number;
  name: string;
  personType: string;
  scopeKind: string;
  scopeValue: string;
  lateGraceMinutes: number;
  fullDayMinutes: number;
  breakMinutes: number;
  leaveTreatment: string;
  halfDayTreatment: string;
  unmarkedTreatment: string;
  fieldDutyTreatment: string;
  statements: string[];
  window: string;
};

type Options = {
  campuses: string[];
  classes: string[];
  departments: string[];
  people: { name: string; code: string; personType: string }[];
  statuses: string[];
  sources: string[];
};

type Filters = {
  from: string;
  to: string;
  campus: string;
  personType: string;
  className: string;
  department: string;
  person: string;
  status: string;
  source: string;
};

type Payload = {
  report: string;
  filters: Filters & { date: string };
  options: Options;
  summary: Summary;
  rows: Row[];
  policy: PolicyBlock;
  policies?: PolicyBlock[];
  note?: string;
  generatedAt: string;
  actor: string;
};

const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const daysAgoIso = (days: number) => {
  const now = new Date();
  now.setDate(now.getDate() - days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function prettyDate(iso: string): string {
  if (!iso) return "\u2014";
  const [year, month, day] = iso.split("-").map(Number);
  if (!year || !month || !day || month < 1 || month > 12) return iso;
  return `${day} ${MONTHS_SHORT[month - 1]} ${year}`;
}

function rangeLabel(from: string, to: string): string {
  if (!from && !to) return "All dates";
  if (from && to && from === to) return prettyDate(from);
  return `${prettyDate(from)} \u2013 ${prettyDate(to)}`;
}

function humanize(value: string): string {
  const words = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

function share(part: number, total: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

type Tone = "teal" | "green" | "orange" | "red" | "purple" | "blue" | "gray";

type Tile = {
  label: string;
  value: string;
  detail: string;
  icon: ReactNode;
  tone: Tone;
  bar?: number | null;
};

function percentTone(value: number | null): Tone {
  if (value === null) return "gray";
  if (value >= 90) return "green";
  if (value >= 75) return "teal";
  if (value >= 60) return "orange";
  return "red";
}

const emptyFilters = (): Filters => ({
  from: daysAgoIso(30),
  to: todayIso(),
  campus: "",
  personType: "",
  className: "",
  department: "",
  person: "",
  status: "",
  source: "",
});

const str = (row: Row, key: string): string => {
  const value = row[key];
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

const num = (row: Row, key: string): number => {
  const value = Number(row[key]);
  return Number.isFinite(value) ? value : 0;
};

/** Month breakdown, printed inline for the percentage report. */
function monthSummary(row: Row): string {
  const months = row.months;
  if (!Array.isArray(months)) return "";
  return months
    .map((entry) => {
      const item = entry as { label?: string; eligible?: number; counted?: number; percentage?: number | null };
      return `${item.label ?? ""}: ${formatPercentage(item.percentage ?? null)} (${item.counted ?? 0}/${item.eligible ?? 0})`;
    })
    .join("  |  ");
}

type Column = { key: string; label: string; align?: "right"; text?: (row: Row) => string };

const COLUMNS: Record<ReportKey, Column[]> = {
  register: [
    { key: "date", label: "Date" },
    { key: "person", label: "Person" },
    { key: "code", label: "ID" },
    { key: "scope", label: "Class / Department" },
    { key: "unit", label: "Unit" },
    { key: "scheduled", label: "Scheduled" },
    { key: "status", label: "Status" },
    { key: "source", label: "Source" },
    { key: "punchIn", label: "Punch in" },
    { key: "punchOut", label: "Punch out" },
    { key: "lateMinutes", label: "Late", align: "right" },
    { key: "leaveType", label: "Leave" },
    { key: "remark", label: "Remark" },
  ],
  percentage: [
    { key: "person", label: "Person" },
    { key: "code", label: "ID" },
    { key: "personType", label: "Type" },
    { key: "scope", label: "Class / Department" },
    { key: "scheduled", label: "Scheduled units", align: "right" },
    { key: "eligible", label: "Eligible units", align: "right" },
    { key: "counted", label: "Counted attended", align: "right" },
    { key: "percentage", label: "Percentage" },
    { key: "months", label: "Monthly breakdown", text: monthSummary },
  ],
  late: [
    { key: "date", label: "Date" },
    { key: "person", label: "Person" },
    { key: "scope", label: "Class / Department" },
    { key: "unit", label: "Unit" },
    { key: "scheduledStart", label: "Scheduled start" },
    { key: "punchIn", label: "Punch in" },
    { key: "lateMinutes", label: "Late minutes", align: "right" },
    { key: "graceMinutes", label: "Grace", align: "right" },
    { key: "status", label: "Status" },
    { key: "source", label: "Source" },
    { key: "remark", label: "Remark" },
  ],
  missing: [
    { key: "date", label: "Date" },
    { key: "person", label: "Person" },
    { key: "code", label: "ID" },
    { key: "scope", label: "Class / Department" },
    { key: "missing", label: "Missing" },
    { key: "firstPunch", label: "First punch" },
    { key: "lastPunch", label: "Last punch" },
    { key: "source", label: "Source" },
    { key: "device", label: "Device" },
    { key: "note", label: "Note" },
  ],
  "staff-hours": [
    { key: "person", label: "Staff member" },
    { key: "code", label: "Employee ID" },
    { key: "department", label: "Department" },
    { key: "scheduledDays", label: "Scheduled days", align: "right" },
    { key: "presentDays", label: "Present days", align: "right" },
    { key: "worked", label: "Worked" },
    { key: "lateMinutes", label: "Late minutes", align: "right" },
    { key: "overtime", label: "Overtime" },
    { key: "missingPunches", label: "Missing punches", align: "right" },
    { key: "leaveDays", label: "Leave days", align: "right" },
    { key: "eligibleUnits", label: "Eligible units", align: "right" },
    { key: "percentage", label: "Percentage" },
  ],
  conflicts: [
    { key: "date", label: "Date" },
    { key: "person", label: "Person" },
    { key: "scope", label: "Class / Department" },
    { key: "unit", label: "Unit" },
    { key: "finalSource", label: "Final source" },
    { key: "finalStatus", label: "Final status" },
    { key: "conflictSource", label: "Conflicting source" },
    { key: "conflictStatus", label: "Conflicting status" },
    { key: "punchAt", label: "Punch at" },
    { key: "resolution", label: "Resolution" },
    { key: "resolvedBy", label: "Resolved by" },
  ],
  finalized: [
    { key: "date", label: "Date" },
    { key: "person", label: "Person" },
    { key: "scope", label: "Class / Department" },
    { key: "unit", label: "Unit" },
    { key: "status", label: "Status" },
    { key: "source", label: "Source" },
    { key: "counted", label: "Counted", align: "right" },
    { key: "inDenominator", label: "In denominator" },
    { key: "lateMinutes", label: "Late", align: "right" },
    { key: "workedMinutes", label: "Worked min", align: "right" },
    { key: "finalisedAt", label: "Finalised at" },
    { key: "finalisedBy", label: "Finalised by" },
  ],
  punches: [
    { key: "punchAt", label: "Punched at" },
    { key: "person", label: "Person" },
    { key: "scope", label: "Class / Department" },
    { key: "direction", label: "Direction" },
    { key: "source", label: "Source" },
    { key: "device", label: "Device" },
    { key: "account", label: "Account" },
    { key: "quality", label: "Quality" },
    { key: "matchedUnit", label: "Matched unit" },
    { key: "rawPayload", label: "Raw payload" },
  ],
};

const REPORT_META: Record<ReportKey, { icon: ReactNode; tone: Tone }> = {
  register: { icon: <CalendarDays size={16} />, tone: "teal" },
  percentage: { icon: <Gauge size={16} />, tone: "green" },
  late: { icon: <Clock3 size={16} />, tone: "orange" },
  missing: { icon: <ShieldAlert size={16} />, tone: "red" },
  "staff-hours": { icon: <Timer size={16} />, tone: "blue" },
  conflicts: { icon: <GitCompareArrows size={16} />, tone: "purple" },
  finalized: { icon: <CheckCircle2 size={16} />, tone: "green" },
  punches: { icon: <Fingerprint size={16} />, tone: "gray" },
};

const TONE_CLASS: Record<Tone, string> = {
  teal: styles.toneTeal,
  green: styles.toneGreen,
  orange: styles.toneOrange,
  red: styles.toneRed,
  purple: styles.tonePurple,
  blue: styles.toneBlue,
  gray: styles.toneGray,
};

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function AttendanceReportsView({ page, staffOnly = false }: { page: PageSpec; staffOnly?: boolean }) {
  const [report, setReport] = useState<ReportKey>("register");
  const [filters, setFilters] = useState<Filters>(() => ({ ...emptyFilters(), personType: staffOnly ? "Staff" : "" }));
  const [applied, setApplied] = useState<Filters>(() => ({ ...emptyFilters(), personType: staffOnly ? "Staff" : "" }));
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState<Row | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const query = useCallback(() => {
    const params = new URLSearchParams();
    params.set("report", report);
    params.set("from", applied.from);
    params.set("to", applied.to);
    if (applied.campus) params.set("campus", applied.campus);
    if (staffOnly || applied.personType) params.set("personType", staffOnly ? "Staff" : applied.personType);
    if (applied.className) params.set("className", applied.className);
    if (applied.department) params.set("department", applied.department);
    if (applied.person) params.set("person", applied.person);
    if (applied.status) params.set("status", applied.status);
    if (applied.source) params.set("source", applied.source);
    if (report === "register") params.set("date", applied.from);
    return params.toString();
  }, [applied, report, staffOnly]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const payload = (await api(`/api/attendance-reports?${query()}`)) as Payload;
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Attendance reports could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [query]);

  // First load runs inside the promise chain rather than through `load`, so no
  // state is written while the effect body is still executing.
  useEffect(() => {
    let active = true;
    api(`/api/attendance-reports?${query()}`)
      .then((payload) => {
        if (!active) return;
        setData(payload as Payload);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Attendance reports could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [query]);

  const rows = data?.rows ?? [];
  const summary = useMemo(() => data?.summary ?? {}, [data]);
  const policies = data?.policies?.length ? data.policies : data?.policy ? [data.policy] : [];
  const options = data?.options;

  const setFilter = (key: keyof Filters, value: string) =>
    setFilters((current) => ({ ...current, [key]: value }));

  const applyFilters = () => {
    setError("");
    setApplied({ ...filters });
  };

  const resetFilters = () => {
    const fresh = { ...emptyFilters(), personType: staffOnly ? "Staff" : "" };
    setFilters(fresh);
    setApplied(fresh);
  };

  const people = useMemo(() => {
    const list = options?.people ?? [];
    if (!filters.personType) return list;
    return list.filter((person) => person.personType === filters.personType);
  }, [options, filters.personType]);

  const exportCsv = async () => {
    const columns = COLUMNS[report];
    const header = columns.map((column) => column.label);
    const body = rows.map((row) =>
      columns.map((column) => (column.text ? column.text(row) : str(row, column.key))),
    );
    const csv = [header, ...body].map((line) => line.map(csvCell).join(",")).join("\r\n");
    downloadFile(`attendance-${report}-${applied.from}-to-${applied.to}.csv`, csv);
    setMessage(`Exported ${rows.length} row(s) of the ${report} report.`);
    try {
      await api("/api/attendance-reports", {
        method: "POST",
        body: JSON.stringify({
          action: "log-report",
          report,
          from: applied.from,
          to: applied.to,
          filters: `campus=${applied.campus || "all"}; type=${applied.personType || "all"}; class=${applied.className || "all"}; dept=${applied.department || "all"}; status=${applied.status || "all"}; source=${applied.source || "all"}`,
          rowCount: rows.length,
        }),
      });
    } catch {
      // A failed audit write must not lose the export the user already has.
    }
  };

  const resolveConflict = async () => {
    if (!conflict) return;
    if (!note.trim()) {
      setError("A note is required so the resolution can be explained later.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payload = (await api("/api/attendance-reports", {
        method: "POST",
        body: JSON.stringify({
          action: "resolve-conflict",
          unitId: num(conflict, "unitId"),
          conflictSource: str(conflict, "conflictSource"),
          conflictStatus: str(conflict, "conflictStatus"),
          detail: str(conflict, "detail"),
          note: note.trim(),
        }),
      })) as { message?: string };
      setMessage(payload.message ?? "Conflict resolved.");
      setConflict(null);
      setNote("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The conflict could not be resolved.");
    } finally {
      setSaving(false);
    }
  };

  const tiles = useMemo<Tile[]>(() => {
    const t = (key: string) => Number(summary[key] ?? 0);
    const overall = numOrNull(summary.overall);
    switch (report) {
      case "percentage": {
        const eligible = t("eligibleUnits");
        const counted = t("countedUnits");
        const people = t("people");
        return [
          { label: "People", value: String(people), detail: "In the filtered window", icon: <Users size={18} />, tone: "teal" },
          { label: "Eligible units", value: String(eligible), detail: "After policy treatment", icon: <CalendarDays size={18} />, tone: "blue" },
          { label: "Counted attended", value: String(counted), detail: "Policy counted units", icon: <CheckCircle2 size={18} />, tone: "green", bar: share(counted, eligible) },
          { label: "Overall", value: formatPercentage(overall), detail: "Counted over eligible", icon: <Gauge size={18} />, tone: percentTone(overall), bar: overall },
          { label: "Below 75%", value: String(t("belowThreshold")), detail: "Needs attention", icon: <AlertTriangle size={18} />, tone: "orange", bar: share(t("belowThreshold"), people) },
          { label: "Perfect", value: String(t("perfect")), detail: "100% in the window", icon: <CheckCircle2 size={18} />, tone: "green", bar: share(t("perfect"), people) },
        ];
      }
      case "late": {
        const lateArrivals = t("lateArrivals");
        return [
          { label: "Late arrivals", value: String(lateArrivals), detail: "After the grace window", icon: <Clock3 size={18} />, tone: "orange" },
          { label: "Total late time", value: formatMinutes(t("totalLateMinutes")), detail: "Sum of late minutes", icon: <AlertTriangle size={18} />, tone: "red" },
          { label: "Average late", value: `${t("averageLateMinutes")}m`, detail: "Per late arrival", icon: <Clock3 size={18} />, tone: "orange" },
          { label: "People", value: String(t("people")), detail: "With a late arrival", icon: <Users size={18} />, tone: "teal" },
        ];
      }
      case "missing": {
        const total = t("missingPunches");
        return [
          { label: "Missing punches", value: String(total), detail: "Punch gaps", icon: <ShieldAlert size={18} />, tone: "orange" },
          { label: "Missing checkout", value: String(t("checkouts")), detail: "Arrived, never left", icon: <Clock3 size={18} />, tone: "red", bar: share(t("checkouts"), total) },
          { label: "Missing check-in", value: String(t("checkins")), detail: "Left, never arrived", icon: <Clock3 size={18} />, tone: "orange", bar: share(t("checkins"), total) },
          { label: "People", value: String(t("people")), detail: "With a punch gap", icon: <Users size={18} />, tone: "teal" },
        ];
      }
      case "staff-hours":
        return [
          { label: "Staff", value: String(t("staff")), detail: "In the filtered window", icon: <Users size={18} />, tone: "teal" },
          { label: "Worked", value: formatHours(t("totalWorkedMinutes")), detail: "Net of break", icon: <Clock3 size={18} />, tone: "green" },
          { label: "Overtime", value: formatHours(t("totalOvertimeMinutes")), detail: "Over the full day", icon: <AlertTriangle size={18} />, tone: "orange" },
          { label: "Late minutes", value: String(t("totalLateMinutes")), detail: "Across all staff", icon: <Clock3 size={18} />, tone: "orange" },
          { label: "Missing punches", value: String(t("missingPunches")), detail: "Not absences", icon: <ShieldAlert size={18} />, tone: "red" },
          { label: "Overall", value: formatPercentage(overall), detail: "Counted over eligible", icon: <Gauge size={18} />, tone: percentTone(overall), bar: overall },
        ];
      case "conflicts": {
        const conflicts = t("conflicts");
        return [
          { label: "Conflicts", value: String(conflicts), detail: "Two sources disagree", icon: <ShieldAlert size={18} />, tone: "purple" },
          { label: "Open", value: String(t("open")), detail: "Not resolved yet", icon: <AlertTriangle size={18} />, tone: "orange", bar: share(t("open"), conflicts) },
          { label: "Resolved", value: String(t("resolved")), detail: "With a note", icon: <CheckCircle2 size={18} />, tone: "green", bar: share(t("resolved"), conflicts) },
          { label: "People", value: String(t("people")), detail: "Affected", icon: <Users size={18} />, tone: "teal" },
        ];
      }
      case "punches": {
        const punches = t("punches");
        return [
          { label: "Raw punches", value: String(punches), detail: "Device events", icon: <Clock3 size={18} />, tone: "teal" },
          { label: "Unmatched", value: String(t("unmatched")), detail: "No unit to attach to", icon: <ShieldAlert size={18} />, tone: "orange", bar: share(t("unmatched"), punches) },
          { label: "Scheduled units", value: String(t("scheduledUnits")), detail: "In the window", icon: <CalendarDays size={18} />, tone: "blue" },
          { label: "People", value: String(t("people")), detail: "In the window", icon: <Users size={18} />, tone: "teal" },
        ];
      }
      case "finalized": {
        const scheduled = t("scheduledUnits");
        return [
          { label: "Finalized records", value: String(t("finalised")), detail: "Settled attendance", icon: <CheckCircle2 size={18} />, tone: "green", bar: share(t("finalised"), scheduled) },
          { label: "Scheduled units", value: String(scheduled), detail: "The denominator", icon: <CalendarDays size={18} />, tone: "blue" },
          { label: "People", value: String(t("people")), detail: "In the window", icon: <Users size={18} />, tone: "teal" },
          { label: "Raw punches", value: String(t("punches")), detail: "Kept apart", icon: <Clock3 size={18} />, tone: "gray" },
        ];
      }
      default: {
        const units = t("dayUnits") || t("scheduledUnits");
        return [
          { label: "Units in the day", value: String(units), detail: "Scheduled for the register date", icon: <CalendarDays size={18} />, tone: "blue" },
          { label: "Present", value: String(t("present")), detail: "Counted as attended", icon: <CheckCircle2 size={18} />, tone: "green", bar: share(t("present"), units) },
          { label: "Absent", value: String(t("absent")), detail: "Counted as absent", icon: <AlertTriangle size={18} />, tone: "red", bar: share(t("absent"), units) },
          { label: "Late", value: String(t("late")), detail: "After the grace window", icon: <Clock3 size={18} />, tone: "orange", bar: share(t("late"), units) },
          { label: "Leave", value: String(t("leave")), detail: "Approved leave", icon: <CalendarDays size={18} />, tone: "purple", bar: share(t("leave"), units) },
          { label: "Unmarked", value: String(t("unmarked")), detail: "Not an absence", icon: <ShieldAlert size={18} />, tone: "gray", bar: share(t("unmarked"), units) },
        ];
      }
    }
  }, [report, summary]);

  const columns = COLUMNS[report];
  const reportIndex = Math.max(0, REPORT_TYPES.findIndex((entry) => entry.key === report));
  const currentReport = REPORT_TYPES[reportIndex];
  const currentMeta = REPORT_META[report];

  return (
    <section className={`${styles.page} ${styles.reportsPage} attendance-reports-page`}>
      {/* ---------------- masthead ---------------- */}
      <header className={styles.masthead}>
        <span className={styles.mastArt} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <div className={styles.mastCopy}>
          <p className={styles.mastEyebrow}>
            <Filter size={14} /> {page.module}
          </p>
          <h1>
            {staffOnly ? "Staff Attendance" : "Attendance"} <span className={styles.mastAccent}>Reports</span>
          </h1>
          <p className={styles.mastSub}>
            Six reports over the same filtered window. Every percentage states the policy that produced it, and raw
            punches stay apart from finalized attendance.
          </p>
          <div className={styles.mastChips}>
            <span className={styles.mastChip}>
              <CalendarRange size={13} /> {rangeLabel(applied.from, applied.to)}
            </span>
            <span className={styles.mastChip}>
              <Search size={13} /> {REPORT_TYPES.length} report views
            </span>
            <span className={styles.mastChip}>
              <CheckCircle2 size={13} />{" "}
              {policies.length > 1 ? `${policies.length} policies in force` : "Policy-driven figures"}
            </span>
          </div>
        </div>
        <div className={styles.mastActions}>
          <button
            className={`${styles.mastBtn} ${styles.mastBtnGhost}`}
            onClick={() => void load()}
            type="button"
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <button
            className={`${styles.mastBtn} ${styles.mastBtnGhost}`}
            disabled={!rows.length}
            onClick={exportCsv}
            type="button"
          >
            <Download size={14} /> Export CSV
          </button>
          <button
            className={`${styles.mastBtn} ${styles.mastBtnAccent}`}
            onClick={() => window.print()}
            type="button"
          >
            <Printer size={14} /> Print
          </button>
        </div>
      </header>

      {data?.note ? (
        <div className={`${styles.notice} ${styles.noticeInfo}`} role="status"><ShieldAlert size={16} /> {data.note}</div>
      ) : null}

      {error ? (
        <div className={`${styles.notice} ${styles.noticeBad}`} role="alert"><AlertTriangle size={16} /> {error} <button className={styles.noticeX} onClick={() => setError("")} type="button">×</button></div>
      ) : null}
      {message ? (
        <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={16} /> {message} <button className={styles.noticeX} onClick={() => setMessage("")} type="button">×</button></div>
      ) : null}

      {/* ---------------- metrics ---------------- */}
      <div className={`${styles.metricGrid} ${tiles.length === 6 ? styles.metricGridSix : ""}`}>
        {tiles.map((tile, index) => (
          <article
            className={`${styles.metric} ${TONE_CLASS[tile.tone]}`}
            key={tile.label}
            style={{ "--i": index } as CSSProperties}
          >
            <div className={styles.metricTop}>
              <span className={styles.metricIcon}>{tile.icon}</span>
              <span className={styles.metricLabel}>{tile.label}</span>
            </div>
            <div className={styles.metricBody}>
              <strong className={styles.metricValue}>{tile.value}</strong>
              <span className={styles.metricDetail}>{tile.detail}</span>
            </div>
            {tile.bar !== undefined && tile.bar !== null ? (
              <span className={styles.metricBar} aria-hidden="true">
                <i style={{ width: `${tile.bar}%` }} />
              </span>
            ) : null}
          </article>
        ))}
      </div>

      {/* ---------------- report library ---------------- */}
      <div className={styles.deckWrap}>
        <div className={styles.deckHead}>
          <div>
            <span className={styles.kicker}>Report library</span>
            <h2>Choose a report</h2>
          </div>
          <span className={styles.deckCounter}>
            <strong>{String(reportIndex + 1).padStart(2, "0")}</strong> / {String(REPORT_TYPES.length).padStart(2, "0")}
          </span>
        </div>
        <nav aria-label="Attendance report">
          <ol className={styles.deck}>
            {REPORT_TYPES.map((entry, index) => {
              const meta = REPORT_META[entry.key];
              const active = index === reportIndex;
              return (
                <li key={entry.key}>
                  <button
                    aria-current={active ? "true" : undefined}
                    className={`${styles.deckBtn} ${active ? styles.deckActive : ""} ${TONE_CLASS[meta.tone]}`}
                    onClick={() => setReport(entry.key)}
                    style={{ "--i": index } as CSSProperties}
                    type="button"
                  >
                    <span className={styles.deckTop}>
                      <span className={styles.deckIcon}>{meta.icon}</span>
                      <span className={styles.deckNum}>{String(index + 1).padStart(2, "0")}</span>
                    </span>
                    <span className={styles.deckLabel}>{entry.label}</span>
                    <span className={styles.deckHint}>{entry.hint}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </div>

      {/* ---------------- filters ---------------- */}
      <section className={`${styles.panel} ${styles.filterPanel}`}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <h2>
              <span className={styles.titleIcon}><SlidersHorizontal size={15} /></span>
              Report filters
            </h2>
            <p>Date range, campus, class or department, person, status and source. Filters apply to every tab.</p>
          </div>
          <div className={styles.panelControls}>
            <button className={`${styles.btn} ${styles.btnGhost}`} onClick={resetFilters} type="button">
              Reset
            </button>
            <button className={`${styles.btn} ${styles.btnAccent}`} onClick={applyFilters} type="button">
              <Search size={14} /> Apply filters
            </button>
          </div>
        </div>
        <div className={styles.filterGrid}>
          <label>
            From
            <input type="date" value={filters.from} onChange={(e) => setFilter("from", e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={filters.to} onChange={(e) => setFilter("to", e.target.value)} />
          </label>
          <label>
            Campus
            <select value={filters.campus} onChange={(e) => setFilter("campus", e.target.value)}>
              <option value="">All campuses</option>
              {(options?.campuses ?? []).map((campus) => (
                <option key={campus} value={campus}>{campus}</option>
              ))}
            </select>
          </label>
          <label>
            Person type
            <select
              value={filters.personType}
              disabled={staffOnly}
              onChange={(e) => {
                setFilter("personType", e.target.value);
                setFilter("className", "");
                setFilter("department", "");
              }}
            >
              <option value="">All people</option>
              <option value="Student">Students</option>
              <option value="Staff">Staff</option>
            </select>
          </label>
          <label className={filters.personType === "Staff" ? "ar-disabled" : ""}>
            Class
            <select
              value={filters.className}
              disabled={filters.personType === "Staff"}
              onChange={(e) => setFilter("className", e.target.value)}
            >
              <option value="">All classes</option>
              {(options?.classes ?? []).map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
          <label className={filters.personType === "Student" ? "ar-disabled" : ""}>
            Department
            <select
              value={filters.department}
              disabled={filters.personType === "Student"}
              onChange={(e) => setFilter("department", e.target.value)}
            >
              <option value="">All departments</option>
              {(options?.departments ?? []).map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Person
            <select value={filters.person} onChange={(e) => setFilter("person", e.target.value)}>
              <option value="">All people</option>
              {people.map((person) => (
                <option key={`${person.personType}-${person.code}`} value={person.name}>
                  {person.name} {person.code ? `(${person.code})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select value={filters.status} onChange={(e) => setFilter("status", e.target.value)}>
              <option value="">All statuses</option>
              {(options?.statuses ?? []).map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </label>
          <label>
            Source
            <select value={filters.source} onChange={(e) => setFilter("source", e.target.value)}>
              <option value="">All sources</option>
              {(options?.sources ?? []).map((source) => (
                <option key={source} value={source}>{source}</option>
              ))}
            </select>
          </label>
        </div>
        {filters.personType === "Staff" ? (
          <p className={styles.hint}>Staff are grouped by department. Class is not applied to staff.</p>
        ) : filters.personType === "Student" ? (
          <p className={styles.hint}>Students are grouped by class. Department is not applied to students.</p>
        ) : null}
      </section>

      {/* ---------------- report table ---------------- */}
      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <h2>
              <span className={styles.titleIcon}>{currentMeta.icon}</span>
              {currentReport?.label ?? "Report"}
            </h2>
            <p>
              {currentReport?.hint}
              {report === "register" ? (
                <>
                  {" "}
                  Register date: <strong>{data?.filters?.date ?? applied.from}</strong> (the first day of the range).
                </>
              ) : null}
            </p>
          </div>
          <div className={styles.panelMeta}>
            {loading ? <span>Loading…</span> : <span>{rows.length} row(s)</span>}
            {data?.generatedAt ? <span>Generated {data.generatedAt}</span> : null}
            {data?.actor ? <span>By {data.actor}</span> : null}
          </div>
        </div>

        {rows.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.arTable}>
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th key={column.key} className={column.align === "right" ? styles.arRight : ""}>
                      {column.label}
                    </th>
                  ))}
                  {report === "conflicts" ? <th>Action</th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${str(row, "unitId")}-${str(row, "date")}-${str(row, "person")}-${index}`}>
                    {columns.map((column) => {
                      const value = column.text ? column.text(row) : str(row, column.key);
                      const chipClass =
                        column.key === "status" || column.key === "finalStatus"
                          ? `ar-chip ar-${STATUS_TONE[value] ?? "gray"}`
                          : column.key === "source" || column.key === "finalSource" || column.key === "conflictSource"
                            ? `ar-chip ar-${SOURCE_TONE[value] ?? "gray"}`
                            : column.key === "resolution"
                              ? `ar-chip ar-${value === "Resolved" ? "green" : "orange"}`
                              : column.key === "quality"
                                ? `ar-chip ar-${value === "Accepted" ? "green" : "orange"}`
                                : "";
                      return (
                        <td
                          key={column.key}
                          className={column.align === "right" ? styles.arRight : undefined}
                        >
                          {!value ? "-" : chipClass ? <span className={chipClass}>{value}</span> : value}
                        </td>
                      );
                    })}
                    {report === "conflicts" ? (
                      <td>
                        {str(row, "resolution") === "Open" ? (
                          <button
                            className={`${styles.btn} ${styles.btnGhost} ${styles.btnSm}`}
                            onClick={() => {
                              setConflict(row);
                              setNote("");
                            }}
                            type="button"
                          >
                            Resolve
                          </button>
                        ) : (
                          <span style={{ fontSize: 11, color: "#0b5c31", fontWeight: 800 }}>{str(row, "resolutionNote") || "Resolved"}</span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.emptyState}>
            <span className={styles.emptyIcon}>
              {loading ? <RefreshCw size={20} /> : <Search size={20} />}
            </span>
            <strong>{loading ? "Loading the report…" : "No rows in this window"}</strong>
            {!loading ? (
              <span className={styles.emptyHint}>Widen the date range or clear a filter to bring records back.</span>
            ) : null}
          </div>
        )}
      </section>

      {/* ---------------- policy board ---------------- */}
      {policies.length ? (
        <details className={`${styles.panel} ${styles.policyPanel}`} open>
          <summary className={styles.policySummary}>
            <div className={styles.policySummaryText}>
              <span className={styles.sectionBadge}>Policy</span>
              <h2>How these numbers are produced</h2>
              <p>
                {policies.length > 1
                  ? `${policies.length} policies are in force in this window. Each one is printed below.`
                  : "The rule that produced every figure in this report."}
              </p>
            </div>
            <span className={styles.policyChevron} aria-hidden="true"><ChevronDown size={18} /></span>
          </summary>
          <div className={styles.policyBody}>
            {policies.map((entry) => (
              <div className={styles.policyGroup} key={`${entry.personType}-${entry.id}`}>
                <h3>
                  {entry.name}
                  <span>
                    {entry.personType} &middot; {entry.scopeKind === "Global" ? "all campuses" : `${entry.scopeKind}: ${entry.scopeValue}`}
                  </span>
                </h3>
                <dl className={styles.policyFacts}>
                  <div><dt>Late grace</dt><dd>{entry.lateGraceMinutes} min</dd></div>
                  <div><dt>Full day</dt><dd>{formatMinutes(entry.fullDayMinutes)}</dd></div>
                  <div><dt>Break</dt><dd>{formatMinutes(entry.breakMinutes)}</dd></div>
                  <div><dt>Leave</dt><dd>{humanize(entry.leaveTreatment)}</dd></div>
                  <div><dt>Half day</dt><dd>{humanize(entry.halfDayTreatment)}</dd></div>
                  <div><dt>Field duty</dt><dd>{humanize(entry.fieldDutyTreatment)}</dd></div>
                  <div><dt>Unmarked</dt><dd>{humanize(entry.unmarkedTreatment)}</dd></div>
                </dl>
                <ul className={styles.policyStatements}>
                  {entry.statements.map((statement) => (
                    <li key={statement}>{statement}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      ) : null}

      {/* ---------------- resolve conflict modal ---------------- */}
      {conflict ? (
        <div className={styles.modalBackdrop} role="presentation">
          <div className={styles.modal} role="dialog" aria-modal="true" aria-label="Resolve source conflict">
            <h2>Resolve source conflict</h2>
            <p className={styles.conflictLine}>
              {str(conflict, "date")} &middot; {str(conflict, "person")} &middot; {str(conflict, "unit")} &mdash;{" "}
              {str(conflict, "finalSource")} says <strong>{str(conflict, "finalStatus")}</strong>,{" "}
              {str(conflict, "conflictSource")} says <strong>{str(conflict, "conflictStatus")}</strong>.
            </p>
            <label>
              Resolution note
              <textarea
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Why the finalized record is correct. Kept in the audit trail."
              />
            </label>
            <div className={styles.modalActions}>
              <button className={`${styles.btn} ${styles.btnGhost}`} onClick={() => setConflict(null)} type="button">
                Cancel
              </button>
              <button className={`${styles.btn} ${styles.btnAccent}`} disabled={saving} onClick={resolveConflict} type="button">
                {saving ? "Saving…" : "Mark as resolved"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
