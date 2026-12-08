"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  Link2,
  Lock,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  Unlink,
  UserRound,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  Chip,
  MetricStrip,
  Panel,
  RosterRibbon,
  StepRail,
  StudentHero,
  studentStyles,
} from "@/components/student-management-ui";
import {
  COLUMNS,
  DEFAULT_COLUMNS,
  REPORT_HINTS,
  REPORT_LABELS,
  REPORT_TYPES,
  SENSITIVE_COLUMNS,
  api,
  type Column,
  type MaskLevel,
  type ReportType,
} from "@/lib/parent-info-reports";

type Options = {
  campuses: string[];
  classes: string[];
  accountStatuses: string[];
  inviteStatuses: string[];
  columns: Record<ReportType, Column[]>;
  defaultColumns: Record<ReportType, string[]>;
  canExport: boolean;
  exportRole: string;
  maskLevel: MaskLevel;
  isAdmin: boolean;
};

type Filters = {
  campus: string;
  className: string;
  accountStatus: string;
  inviteStatus: string;
  contactGap: boolean;
};

type Totals = {
  accountCount: number;
  studentCount: number;
  linkCount: number;
  familyCount: number;
  unlinkedCount: number;
  contactGapCount: number;
  siblingFamilyCount: number;
};

type Result = {
  report: ReportType;
  label: string;
  columns: string[];
  rows: Record<string, unknown>[];
  totals: Totals;
  maskLevel: MaskLevel;
  mode: string;
  canExport: boolean;
  notice?: string;
};

type GuardianDetail = {
  fullName: string;
  relationship: string;
  accountStatus: string;
  inviteStatus: string;
  childCount: number;
};

type LinkDetail = {
  admissionNo: string;
  studentName: string;
  className: string;
  section: string;
  campus: string;
  relation?: string;
  isPrimary?: boolean;
  studentStatus?: string;
};

const emptyFilters: Filters = { campus: "", className: "", accountStatus: "", inviteStatus: "", contactGap: false };

const MASK_LABEL: Record<MaskLevel, string> = {
  full: "Fully masked (hidden)",
  partial: "Partially masked",
  none: "Not masked",
};

/** Status → chip tone. One map so the same status reads the same everywhere. */
const STATUS_TONE: Record<string, string> = {
  Active: "ok",
  Verified: "info",
  Pending: "warn",
  Inactive: "muted",
  Suspended: "bad",
  Accepted: "ok",
  "Not Invited": "muted",
};

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

const csvCell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function ParentInfoReportsView({ page }: { page: PageSpec }) {
  const [options, setOptions] = useState<Options | null>(null);
  const [report, setReport] = useState<ReportType>("parent-directory");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [result, setResult] = useState<Result | null>(null);
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS["parent-directory"]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  useEffect(() => {
    let active = true;
    api("/api/parent-info-reports")
      .then((data) => {
        if (!active) return;
        setOptions(data as Options);
        setColumns((data as Options).defaultColumns["parent-directory"]);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Report options could not be loaded.");
      });
    return () => { active = false; };
  }, []);

  const columnCatalog = useMemo(() => COLUMNS[report], [report]);
  const groupedColumns = useMemo(() => {
    const groups: Record<string, Column[]> = {};
    for (const column of columnCatalog) (groups[column.group] ??= []).push(column);
    return groups;
  }, [columnCatalog]);

  const run = useCallback(async (mode: "view" | "export") => {
    setError("");
    setMessage("");
    setLoading(true);
    try {
      const payload = (await api("/api/parent-info-reports", {
        method: "POST",
        body: JSON.stringify({ report, filters, columns, mode }),
      })) as Result;

      if (mode === "export") {
        // Export needs its own permission; the API refuses when it is missing.
        const header = payload.columns.map(
          (key) => columnCatalog.find((column) => column.key === key)?.label ?? key,
        );
        const lines = payload.rows.map((row) =>
          payload.columns.map((key) => csvCell(row[key])).join(","),
        );
        downloadFile(`parent-${payload.report}.csv`, [header.join(","), ...lines].join("\n"));
        setMessage(`Exported ${payload.rows.length} row(s) in clear text.`);
        return;
      }

      setResult(payload);
      setExpanded(new Set());
      setMessage(`${payload.rows.length} row(s) generated.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      setLoading(false);
    }
  }, [report, filters, columns, columnCatalog]);

  const setFilter = (key: keyof Filters, value: string | boolean) => {
    setFilters((current) => ({ ...current, [key]: value }));
    // A stale result next to changed filters reads as if it matched them.
    setResult(null);
  };

  const switchReport = (next: ReportType) => {
    setReport(next);
    setColumns(DEFAULT_COLUMNS[next]);
    setResult(null);
    setExpanded(new Set());
  };

  const toggleColumn = (key: string) =>
    setColumns((current) => current.includes(key) ? current.filter((k) => k !== key) : [...current, key]);

  const toggleRow = (index: number) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const totals = result?.totals;
  const unlinkedMode = report === "unlinked-accounts";

  // The fourth tile describes what the current report is specifically about, so
  // the strip keeps answering the question the user is actually asking.
  const focusTile = unlinkedMode
    ? { label: "Unlinked", value: totals?.unlinkedCount ?? 0, detail: "Accounts with no child linked", tone: "orange" }
    : report === "sibling-families"
      ? { label: "Sibling Families", value: totals?.siblingFamilyCount ?? 0, detail: "Families with more than one child", tone: "green" }
      : { label: "Contact Gaps", value: totals?.contactGapCount ?? 0, detail: "Missing or invalid contact", tone: "orange" };

  return (
    <section className={`${studentStyles.page} pinfo-print-report`}>
      <style media="print">{`
        body:has(.pinfo-print-report) .app-shell,
        body:has(.pinfo-print-report) .main-area,
        body:has(.pinfo-print-report) .pinfo-print-report,
        body:has(.pinfo-print-report) .pinfo-print-report * {
          visibility: visible !important;
        }
        .pinfo-print-report > :not(style):not(.pinfo-card) {
          display: none !important;
        }
        .pinfo-print-report .pinfo-card {
          border: 0 !important;
          box-shadow: none !important;
          margin: 0 !important;
          padding: 0 !important;
        }
        .pinfo-print-report .pinfo-card .promotion-table-head,
        .pinfo-print-report .pinfo-card .pinfo-empty {
          display: none !important;
        }
        .pinfo-print-report .pinfo-scroll {
          max-width: none !important;
          overflow: visible !important;
        }
        .pinfo-print-report .pinfo-table {
          font-size: 10px;
          min-width: 0;
          width: 100%;
        }
        .pinfo-print-report .pinfo-table th,
        .pinfo-print-report .pinfo-table td {
          padding: 6px;
        }
        .pinfo-print-report .pinfo-table thead {
          display: table-header-group;
        }
        .pinfo-print-report .pinfo-table tr {
          break-inside: avoid;
        }
      `}</style>
      <StudentHero
        actions={<>
          <button className={studentStyles.heroBtn} disabled={loading} onClick={() => { setResult(null); setExpanded(new Set()); }} type="button">
            <RefreshCw size={15} />Clear
          </button>
          <button
            className={studentStyles.heroBtn}
            disabled={!options?.canExport || !result?.rows.length}
            onClick={() => void run("export")}
            title={options?.canExport ? "Export the current report as CSV" : `Export is restricted to ${options?.exportRole ?? "an admin"}`}
            type="button"
          >
            <Download size={15} />Export CSV
          </button>
          <button className={`${studentStyles.heroBtn} ${studentStyles.heroBtnAccent}`} disabled={!result?.rows.length} onClick={() => window.print()} type="button">
            <Printer size={15} />Print
          </button>
        </>}
        eyebrow={page.module}
        footer={<RosterRibbon
          caption={result ? `${result.rows.length} rows in ${REPORT_LABELS[result.report]}` : "No report generated yet"}
          people={(result?.rows ?? []).slice(0, 7).map((row) => ({ name: String(row.parentName ?? row.fullName ?? row.familyId ?? "") }))}
        />}
        lead={page.subtitle}
        title={page.title}
      />

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}

      <MetricStrip metrics={[
        { label: "Accounts", value: totals?.accountCount ?? 0, detail: "Guardian logins in this report", tone: "teal", icon: <Users size={18} /> },
        { label: "Students", value: totals?.studentCount ?? 0, detail: "Distinct children — shared logins count once", tone: "blue", icon: <UserRound size={18} /> },
        { label: "Families", value: totals?.familyCount ?? 0, detail: "Family groups represented", tone: "violet", icon: <Link2 size={18} /> },
        { label: focusTile.label, value: focusTile.value, detail: focusTile.detail, tone: focusTile.tone === "green" ? "green" : "amber", icon: <ShieldAlert size={18} /> },
      ]} />

      <StepRail active={result ? 2 : 1} steps={["Filters", "Report", "Detail"]} />

      {/* The rule the whole screen rests on, stated once, in words. */}
      <p className="pinfo-rule">
        <ShieldAlert size={14} />
        <span>
          Accounts and students are counted separately and never added together. A child whose father and
          mother both hold a login is <b>one student</b> and <b>two accounts</b> — that is why Students is a
          distinct count and Links sits beside it. Contact fields are {options ? MASK_LABEL[options.maskLevel].toLowerCase() : "masked"}.
        </span>
      </p>

      <Panel
        aside={<Chip label="Scope" value={filters.campus || "All campuses"} tone="teal" />}
        step="01"
        subtitle="Pick a report and narrow the school scope. Contact fields stay masked unless you have the right permission."
        title="Report filters"
      >
        <div className="records-filter-grid">
          <label><span>Report</span>
            <select onChange={(e) => switchReport(e.target.value as ReportType)} value={report}>
              {REPORT_TYPES.map((type) => <option key={type} value={type}>{REPORT_LABELS[type]}</option>)}
            </select>
          </label>
          <label><span>Campus</span>
            <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All Campuses</option>
              {options?.campuses.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label><span>Linked-Child Class</span>
            <select onChange={(e) => setFilter("className", e.target.value)} value={filters.className}>
              <option value="">All Classes</option>
              {options?.classes.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label><span>Account Status</span>
            <select onChange={(e) => setFilter("accountStatus", e.target.value)} value={filters.accountStatus}>
              <option value="">All Statuses</option>
              {options?.accountStatuses.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label><span>Invite Status</span>
            <select onChange={(e) => setFilter("inviteStatus", e.target.value)} value={filters.inviteStatus}>
              <option value="">All Invites</option>
              {options?.inviteStatuses.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className="checkbox-field">
            <input checked={filters.contactGap} onChange={(e) => setFilter("contactGap", e.target.checked)} type="checkbox" />
            <span>Missing / invalid contact only</span>
          </label>
          <button className="btn primary" disabled={loading} onClick={() => void run("view")} type="button">
            <Search size={15} />{loading ? "Generating…" : "Generate Report"}
          </button>
        </div>
        <p className="form-hint">{REPORT_HINTS[report]}</p>
        {unlinkedMode ? (
          <p className="form-hint">
            <Lock size={12} /> Campus and class are read through the family on this report — an unlinked login has no child of its own, so the filter uses the children linked to its family.
          </p>
        ) : null}
        {options && !options.canExport ? (
          <p className="form-hint">
            <Lock size={12} /> Export is restricted to <strong>{options.exportRole}</strong>. You can read the report but not save it to a file.
          </p>
        ) : null}
      </Panel>

      {result?.notice ? <p className="form-hint pinfo-notice"><AlertTriangle size={13} />{result.notice}</p> : null}

      <Panel
        aside={<>
          <Chip label="Rows" value={result?.rows.length ?? 0} tone="slate" />
          <button className={studentStyles.filterBtn} onClick={() => setPickerOpen(true)} type="button">
            <Check size={15} />Columns ({columns.length})
          </button>
        </>}
        className="pinfo-card"
        headClassName="no-print"
        flush
        step="02"
        subtitle={result
          ? `${result.totals.accountCount} account(s) · ${result.totals.studentCount} distinct student(s) · ${result.totals.linkCount} link(s) · ${result.totals.familyCount} family group(s) — accounts and students counted separately`
          : "Set the filters, then press Generate Report."}
        title={result ? result.label : REPORT_LABELS[report]}
      >
        <div className="pinfo-head-tools no-print">
          <span className="pinfo-expand-hint">
            {result
              ? (totals?.accountCount ?? 0) > 0
                ? "Select a row for the linked detail"
                : "No rows match"
              : "Columns are chosen before the report is generated"}
          </span>
        </div>

        {result && result.rows.length ? (
          <div className="pinfo-scroll">
            <table className="pinfo-table">
              <thead>
                <tr>
                  <th className="pinfo-caret-col" aria-label="Expand" />
                  {result.columns.map((key) => {
                    const column = columnCatalog.find((c) => c.key === key);
                    return (
                      <th key={key}>
                        {column?.label ?? key}
                        {SENSITIVE_COLUMNS.has(key) ? <span className="pinfo-lock" title="Masked"><Lock size={11} /></span> : null}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, index) => {
                  const links = row._links as LinkDetail[] | undefined;
                  const guardians = row._guardians as GuardianDetail[] | undefined;
                  const children = row._children as LinkDetail[] | undefined;
                  const hasDetail = Array.isArray(links) || Array.isArray(guardians);
                  const open = expanded.has(index);
                  return (
                    <Fragment key={`row-${index}`}>
                      <tr
                        className={`pinfo-row${hasDetail ? " clickable" : ""}${open ? " open" : ""}`}
                        onClick={hasDetail ? () => toggleRow(index) : undefined}
                      >
                        <td className="pinfo-caret-col">
                          {hasDetail ? <ChevronDown className={`pinfo-caret${open ? " open" : ""}`} size={16} /> : null}
                        </td>
                        {result.columns.map((key) => (
                          <td key={key}>{renderCell(key, row)}</td>
                        ))}
                      </tr>
                      {open && hasDetail ? (
                        <tr className="pinfo-detail-row">
                          <td colSpan={result.columns.length + 1}>
                            {Array.isArray(guardians) || Array.isArray(children) ? (
                              <div className="pinfo-detail-grid">
                                <section>
                                  <h4><Users size={14} />Guardian accounts ({guardians?.length ?? 0})</h4>
                                  <ul className="pinfo-people">
                                    {(guardians ?? []).map((person) => (
                                      <li key={person.fullName}>
                                        <span className="pinfo-avatar" aria-hidden="true">{initials(person.fullName)}</span>
                                        <span className="pinfo-person">
                                          <strong>{person.fullName}</strong>
                                          <small>{person.relationship} · {person.childCount} child{person.childCount === 1 ? "" : "ren"}</small>
                                        </span>
                                        <span className="pinfo-person-tags">
                                          <span className={`pinfo-chip ${STATUS_TONE[person.accountStatus] ?? "muted"}`}>{person.accountStatus}</span>
                                          <span className={`pinfo-chip ${STATUS_TONE[person.inviteStatus] ?? "muted"}`}>{person.inviteStatus}</span>
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                </section>
                                <section>
                                  <h4><Link2 size={14} />Children ({children?.length ?? 0})</h4>
                                  <ul className="pinfo-people">
                                    {(children ?? []).map((child) => (
                                      <li key={child.admissionNo}>
                                        <span className="pinfo-avatar alt" aria-hidden="true">{initials(child.studentName)}</span>
                                        <span className="pinfo-person">
                                          <strong>{child.studentName}</strong>
                                          <small>{child.className} {child.section} · {child.admissionNo}</small>
                                        </span>
                                        <span className="pinfo-person-tags">
                                          <span className="pinfo-chip muted">{child.campus || "—"}</span>
                                        </span>
                                      </li>
                                    ))}
                                    {!(children ?? []).length ? (
                                      <li className="pinfo-empty-line">No child is linked to this family yet.</li>
                                    ) : null}
                                  </ul>
                                </section>
                              </div>
                            ) : (
                              <>
                                {(links ?? []).length ? (
                                  <table className="pinfo-mini">
                                    <thead>
                                      <tr>{["Admission No", "Student", "Class", "Campus", "Relation", "Primary", "Status"].map((label) => (
                                        <th key={label} style={{ background: "#e9f7f5", color: "#164b53" }}>{label}</th>
                                      ))}</tr>
                                    </thead>
                                    <tbody>
                                      {(links ?? []).map((link) => (
                                        <tr key={link.admissionNo}>
                                          <td className="pinfo-mono">{link.admissionNo}</td>
                                          <td>{link.studentName}</td>
                                          <td>{link.className} {link.section}</td>
                                          <td>{link.campus || "—"}</td>
                                          <td>{link.relation || "—"}</td>
                                          <td>{link.isPrimary ? "Yes" : "No"}</td>
                                          <td>{link.studentStatus ? <span className={`pinfo-chip ${STATUS_TONE[link.studentStatus] ?? "muted"}`}>{link.studentStatus}</span> : "—"}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                ) : (
                                  <div className="pinfo-callout">
                                    <Unlink size={14} />
                                    No child is linked to this account yet — it cannot see any student until one is linked.
                                  </div>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="pinfo-empty">
            <Users size={26} />
            <h3>{result ? "No accounts match these filters" : "No report generated yet"}</h3>
            <p>
              {result
                ? "Try widening the campus, class, status or invite filter."
                : "Choose a report and filters above, then press Generate Report."}
            </p>
          </div>
        )}
      </Panel>

      {pickerOpen ? (
        <div className="xml-modal-backdrop" onClick={() => setPickerOpen(false)}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Select columns">
            <div className="xml-modal-head">
              <div>
                <h2>Column Selector</h2>
                <p>{REPORT_LABELS[report]} — {columns.length} of {columnCatalog.length} selected</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setPickerOpen(false)} type="button"><X size={18} /></button>
            </div>
            <div className="student-form form-modal-body">
              {Object.entries(groupedColumns).map(([group, list]) => (
                <section className="student-form-section" key={group}>
                  <h3>{group}</h3>
                  {list.map((column) => (
                    <label className="checkbox-field" key={column.key}>
                      <input checked={columns.includes(column.key)} onChange={() => toggleColumn(column.key)} type="checkbox" />
                      <span>
                        {column.label}
                        {column.sensitive ? " 🔒 sensitive" : ""}
                      </span>
                    </label>
                  ))}
                </section>
              ))}
            </div>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" onClick={() => setColumns(columnCatalog.map((c) => c.key))} type="button">Select All</button>
              <button className="btn secondary" onClick={() => setColumns(DEFAULT_COLUMNS[report])} type="button">Reset to Default</button>
              <button className="btn primary" onClick={() => setPickerOpen(false)} type="button">Done</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- cell rendering */

function renderCell(key: string, row: Record<string, unknown>) {
  const value = row[key] === null || row[key] === undefined ? "" : String(row[key]);
  if (!value) return <span className="pinfo-muted">—</span>;

  if (key === "accountStatus" || key === "inviteStatus" || key === "studentStatus") {
    return <span className={`pinfo-chip ${STATUS_TONE[value] ?? "muted"}`}>{value}</span>;
  }

  if (key === "identityVerified") {
    return <span className={`pinfo-chip ${value === "Yes" ? "ok" : "muted"}`}>{value}</span>;
  }

  if (key === "contactIssue") {
    if (value === "—") return <span className="pinfo-chip ok">OK</span>;
    return <span className="pinfo-chip bad"><AlertTriangle size={11} />{value}</span>;
  }

  if (key === "fullName") {
    return (
      <span className="pinfo-ident">
        <span className="pinfo-avatar" aria-hidden="true">{initials(value)}</span>
        <span className="pinfo-person"><strong>{value}</strong><small>{String(row.relationship ?? "")}</small></span>
      </span>
    );
  }

  if (key === "familyId") return <span className="pinfo-mono">{value}</span>;

  if (key === "studentCount" || key === "guardianCount") {
    return <span className="pinfo-count">{value}</span>;
  }

  if (key === "guardians" || key === "children") {
    const names = value.split(", ").filter(Boolean);
    // Only collapse when something is actually hidden — a two-name list reading
    // "a, b +0" is just noise.
    if (names.length <= 2) return <span>{value}</span>;
    return (
      <span className="pinfo-multi" title={value}>
        {names.slice(0, 2).join(", ")}
        <span className="pinfo-more">+{names.length - 2}</span>
      </span>
    );
  }

  if (key === "hasSiblings") {
    return <span className={`pinfo-chip ${value === "No" ? "muted" : "info"}`}>{value}</span>;
  }

  if (key === "contactGaps") {
    return value === "—"
      ? <span className="pinfo-chip ok">None</span>
      : <span className="pinfo-chip bad"><AlertTriangle size={11} />{value}</span>;
  }

  // Row number fallback for anything unexpected, so a new column never renders
  // as a blank cell that reads like missing data.
  return <span title={value}>{value}</span>;
}
