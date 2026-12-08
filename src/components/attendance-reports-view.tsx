"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Download,
  Filter,
  Gauge,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  Users,
  X,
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

/**
 * Attendance Reports (PRD module 13, reporting half).
 *
 * The screen answers six questions, each one a tab:
 *
 *   Daily Register      who was in, for which unit, with which status
 *   Monthly Percentage  counted units over eligible units, per person
 *   Late Arrivals       who came after the grace window
 *   Missing Punches     where a punch is missing - which is NOT an absence
 *   Staff Hours         worked hours, late minutes, overtime
 *   Source Conflicts    where two sources disagree about the same unit
 *
 * plus the two views the instruction keeps apart:
 *
 *   Finalized Attendance  settled records, which is what a percentage uses
 *   Raw Punches           device events, which is evidence and nothing more
 *
 * The policy banner is not decoration. A percentage without its treatment is
 * a number nobody can defend, so the rules that produced it are printed on
 * every report.
 */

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

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function AttendanceReportsView({ page }: { page: PageSpec }) {
  const [report, setReport] = useState<ReportKey>("register");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [applied, setApplied] = useState<Filters>(emptyFilters());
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
    if (applied.personType) params.set("personType", applied.personType);
    if (applied.className) params.set("className", applied.className);
    if (applied.department) params.set("department", applied.department);
    if (applied.person) params.set("person", applied.person);
    if (applied.status) params.set("status", applied.status);
    if (applied.source) params.set("source", applied.source);
    if (report === "register") params.set("date", applied.from);
    return params.toString();
  }, [applied, report]);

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
    const fresh = emptyFilters();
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

  const tiles = useMemo(() => {
    const t = (key: string) => Number(summary[key] ?? 0);
    switch (report) {
      case "percentage":
        return [
          { label: "People", value: String(t("people")), detail: "In the filtered window", tone: "blue", icon: Users },
          { label: "Eligible units", value: String(t("eligibleUnits")), detail: "After policy treatment", tone: "purple", icon: CalendarDays },
          { label: "Counted attended", value: String(t("countedUnits")), detail: "Policy counted units", tone: "green", icon: CheckCircle2 },
          { label: "Overall", value: formatPercentage(Number(summary.overall ?? NaN)) === "-" ? "-" : formatPercentage(Number(summary.overall)), detail: "Counted over eligible", tone: "teal", icon: Gauge },
          { label: "Below 75%", value: String(t("belowThreshold")), detail: "Needs attention", tone: "orange", icon: AlertTriangle },
          { label: "Perfect", value: String(t("perfect")), detail: "100% in the window", tone: "green", icon: CheckCircle2 },
        ];
      case "late":
        return [
          { label: "Late arrivals", value: String(t("lateArrivals")), detail: "After the grace window", tone: "orange", icon: Clock3 },
          { label: "Total late time", value: formatMinutes(t("totalLateMinutes")), detail: "Sum of late minutes", tone: "red", icon: AlertTriangle },
          { label: "Average late", value: `${t("averageLateMinutes")}m`, detail: "Per late arrival", tone: "blue", icon: Clock3 },
          { label: "People", value: String(t("people")), detail: "With a late arrival", tone: "purple", icon: Users },
        ];
      case "missing":
        return [
          { label: "Missing punches", value: String(t("missingPunches")), detail: "Punch gaps", tone: "red", icon: ShieldAlert },
          { label: "Missing checkout", value: String(t("checkouts")), detail: "Arrived, never left", tone: "orange", icon: Clock3 },
          { label: "Missing check-in", value: String(t("checkins")), detail: "Left, never arrived", tone: "blue", icon: Clock3 },
          { label: "People", value: String(t("people")), detail: "With a punch gap", tone: "purple", icon: Users },
        ];
      case "staff-hours":
        return [
          { label: "Staff", value: String(t("staff")), detail: "In the filtered window", tone: "blue", icon: Users },
          { label: "Worked", value: formatHours(t("totalWorkedMinutes")), detail: "Net of break", tone: "green", icon: Clock3 },
          { label: "Overtime", value: formatHours(t("totalOvertimeMinutes")), detail: "Over the full day", tone: "orange", icon: AlertTriangle },
          { label: "Late minutes", value: String(t("totalLateMinutes")), detail: "Across all staff", tone: "red", icon: Clock3 },
          { label: "Missing punches", value: String(t("missingPunches")), detail: "Not absences", tone: "purple", icon: ShieldAlert },
          { label: "Overall", value: formatPercentage(Number(summary.overall ?? NaN)), detail: "Counted over eligible", tone: "teal", icon: Gauge },
        ];
      case "conflicts":
        return [
          { label: "Conflicts", value: String(t("conflicts")), detail: "Two sources disagree", tone: "red", icon: ShieldAlert },
          { label: "Open", value: String(t("open")), detail: "Not resolved yet", tone: "orange", icon: AlertTriangle },
          { label: "Resolved", value: String(t("resolved")), detail: "With a note", tone: "green", icon: CheckCircle2 },
          { label: "People", value: String(t("people")), detail: "Affected", tone: "blue", icon: Users },
        ];
      case "punches":
        return [
          { label: "Raw punches", value: String(t("punches")), detail: "Device events", tone: "blue", icon: Clock3 },
          { label: "Unmatched", value: String(t("unmatched")), detail: "No unit to attach to", tone: "red", icon: ShieldAlert },
          { label: "Scheduled units", value: String(t("scheduledUnits")), detail: "In the window", tone: "purple", icon: CalendarDays },
          { label: "People", value: String(t("people")), detail: "In the window", tone: "green", icon: Users },
        ];
      case "finalized":
        return [
          { label: "Finalized records", value: String(t("finalised")), detail: "Settled attendance", tone: "green", icon: CheckCircle2 },
          { label: "Scheduled units", value: String(t("scheduledUnits")), detail: "The denominator", tone: "blue", icon: CalendarDays },
          { label: "People", value: String(t("people")), detail: "In the window", tone: "purple", icon: Users },
          { label: "Raw punches", value: String(t("punches")), detail: "Kept apart", tone: "orange", icon: Clock3 },
        ];
      default:
        return [
          { label: "Units in the day", value: String(t("dayUnits") || t("scheduledUnits")), detail: "Scheduled for the register date", tone: "blue", icon: CalendarDays },
          { label: "Present", value: String(t("present")), detail: "Counted as attended", tone: "green", icon: CheckCircle2 },
          { label: "Absent", value: String(t("absent")), detail: "Counted as absent", tone: "red", icon: AlertTriangle },
          { label: "Late", value: String(t("late")), detail: "After the grace window", tone: "orange", icon: Clock3 },
          { label: "Leave", value: String(t("leave")), detail: "Approved leave", tone: "purple", icon: CalendarDays },
          { label: "Unmarked", value: String(t("unmarked")), detail: "Not an absence", tone: "teal", icon: ShieldAlert },
        ];
    }
  }, [report, summary]);

  const columns = COLUMNS[report];

  return (
    <div className="ar-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Attendance Reports</h1>
          <p>
            Six reports over the same filtered window. Every percentage states the policy that produced it, and raw
            punches stay apart from finalized attendance.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => load()} type="button">
            <RefreshCw size={15} />Refresh
          </button>
          <button className="btn secondary" disabled={!rows.length} onClick={exportCsv} type="button">
            <Download size={15} />Export CSV
          </button>
          <button className="btn secondary" onClick={() => window.print()} type="button">
            <Printer size={15} />Print
          </button>
        </div>
      </section>

      {error ? (
        <div className="notice ar-notice-error">
          <AlertTriangle size={16} />
          {error}
          <button className="ar-dismiss" onClick={() => setError("")} type="button">
            <X size={14} />
          </button>
        </div>
      ) : null}
      {message ? (
        <div className="notice success">
          <CheckCircle2 size={16} />
          {message}
        </div>
      ) : null}

      {/* ---------------- filters ---------------- */}
      <section className="ar-filters">
        <div className="ar-filters-head">
          <div>
            <h2>
              <Filter size={16} />Report filters
            </h2>
            <p>Date range, campus, class or department, person, status and source. Filters apply to every tab.</p>
          </div>
          <div className="ar-filter-actions">
            <button className="btn secondary" onClick={resetFilters} type="button">
              Reset
            </button>
            <button className="btn primary" onClick={applyFilters} type="button">
              <Search size={15} />Apply filters
            </button>
          </div>
        </div>

        <div className="ar-filter-grid">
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
                <option key={campus} value={campus}>
                  {campus}
                </option>
              ))}
            </select>
          </label>
          <label>
            Person type
            <select
              value={filters.personType}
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
                <option key={name} value={name}>
                  {name}
                </option>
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
                <option key={name} value={name}>
                  {name}
                </option>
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
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </label>
          <label>
            Source
            <select value={filters.source} onChange={(e) => setFilter("source", e.target.value)}>
              <option value="">All sources</option>
              {(options?.sources ?? []).map((source) => (
                <option key={source} value={source}>
                  {source}
                </option>
              ))}
            </select>
          </label>
        </div>
        {filters.personType === "Staff" ? (
          <p className="ar-hint">Staff are grouped by department. Class is not applied to staff.</p>
        ) : filters.personType === "Student" ? (
          <p className="ar-hint">Students are grouped by class. Department is not applied to students.</p>
        ) : null}
      </section>

      {/* ---------------- policy ---------------- */}
      {policies.length ? (
        <section className="ar-policy">
          <div className="ar-policy-head">
            <div>
              <h2>How these numbers are produced</h2>
              <p>
                {policies.length > 1
                  ? `${policies.length} policies are in force in this window. Each one is printed below.`
                  : "The rule that produced every figure in this report."}
              </p>
            </div>
            <span className="ar-policy-badge">Policy</span>
          </div>
          {policies.map((entry) => (
            <div className="ar-policy-group" key={`${entry.personType}-${entry.id}`}>
              <h3>
                {entry.name}
                <span>
                  {entry.personType} &middot; {entry.scopeKind === "Global" ? "all campuses" : `${entry.scopeKind}: ${entry.scopeValue}`}
                </span>
              </h3>
              <ul>
                {entry.statements.map((statement) => (
                  <li key={statement}>{statement}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}

      {/* ---------------- metrics ---------------- */}
      <section className="metric-grid ar-metrics">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <article className={`metric tone-${tile.tone}`} key={tile.label}>
              <div className="metric-icon">
                <Icon size={18} />
              </div>
              <span>{tile.label}</span>
              <strong>{tile.value}</strong>
              <small>{tile.detail}</small>
            </article>
          );
        })}
      </section>

      {/* ---------------- tabs ---------------- */}
      <div className="tabs ar-tabs" role="tablist" aria-label="Attendance report">
        {REPORT_TYPES.map((entry) => (
          <button
            className={report === entry.key ? "active" : ""}
            key={entry.key}
            onClick={() => setReport(entry.key)}
            title={entry.hint}
            type="button"
          >
            {entry.label}
          </button>
        ))}
      </div>

      {data?.note ? (
        <div className="notice ar-notice-info">
          <ShieldAlert size={16} />
          {data.note}
        </div>
      ) : null}

      <section className="records-table-card">
        <div className="ar-table-head">
          <div>
            <h2>{REPORT_TYPES.find((entry) => entry.key === report)?.label}</h2>
            <p>
              {REPORT_TYPES.find((entry) => entry.key === report)?.hint}
              {report === "register" ? (
                <>
                  {" "}
                  Register date: <strong>{data?.filters?.date ?? applied.from}</strong> (the first day of the range).
                </>
              ) : null}
            </p>
          </div>
          <div className="ar-table-meta">
            {loading ? <span>Loading…</span> : <span>{rows.length} row(s)</span>}
            {data?.generatedAt ? <span>Generated {data.generatedAt}</span> : null}
          </div>
        </div>

        {rows.length ? (
          <div className="table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th key={column.key} className={column.align === "right" ? "ar-right" : ""}>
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
                      const toneClass =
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
                          className={`${column.align === "right" ? "ar-right" : ""} ${toneClass}`.trim()}
                        >
                          {value || "-"}
                        </td>
                      );
                    })}
                    {report === "conflicts" ? (
                      <td>
                        {str(row, "resolution") === "Open" ? (
                          <button
                            className="btn secondary ar-resolve"
                            onClick={() => {
                              setConflict(row);
                              setNote("");
                            }}
                            type="button"
                          >
                            Resolve
                          </button>
                        ) : (
                          <span className="ar-resolved-note">{str(row, "resolutionNote") || "Resolved"}</span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state">
            {loading ? "Loading the report…" : "No rows for these filters. Widen the date range or clear a filter."}
          </div>
        )}
      </section>

      {/* ---------------- resolve conflict ---------------- */}
      {conflict ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Resolve source conflict">
            <h2>Resolve source conflict</h2>
            <p className="ar-conflict-line">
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
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setConflict(null)} type="button">
                Cancel
              </button>
              <button className="btn primary" disabled={saving} onClick={resolveConflict} type="button">
                {saving ? "Saving…" : "Mark as resolved"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
