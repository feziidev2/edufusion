"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3, Check, Download, EyeOff, Lock, Printer, RefreshCw, Search, ShieldAlert, Users, X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  SplitBar,
  studentStyles,
} from "@/components/student-management-ui";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import {
  DEFAULT_COLUMNS,
  REPORT_LABELS,
  REPORT_TYPES,
  SENSITIVE_COLUMNS,
  api,
  type Column,
  type MaskLevel,
  type ReportType,
} from "@/lib/student-info-reports";

type Options = {
  campuses: string[];
  sessions: string[];
  classes: string[];
  genders: string[];
  columns: Record<ReportType, Column[]>;
  defaultColumns: Record<ReportType, string[]>;
  canExport: boolean;
  exportRole: string;
  maskLevel: MaskLevel;
  isAdmin: boolean;
};

type Filters = {
  campus: string;
  session: string;
  className: string;
  status: string;
  gender: string;
  admissionFrom: string;
  admissionTo: string;
  missingDocuments: boolean;
};

const emptyFilters: Filters = {
  campus: "", session: "", className: "", status: "", gender: "",
  admissionFrom: "", admissionTo: "", missingDocuments: false,
};

type Result = {
  report: ReportType;
  columns: string[];
  rows: Record<string, string>[];
  total: number;
  maskLevel: MaskLevel;
  mode: string;
  canExport: boolean;
};

const csvCell = (value: unknown) => {
  const raw = String(value ?? "");
  const safe = /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
};

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const MASK_LABEL: Record<MaskLevel, string> = {
  full: "Fully masked (hidden)",
  partial: "Partially masked",
  none: "Not masked",
};

export default function StudentInfoReportsView({ page }: { page: PageSpec }) {
  const [options, setOptions] = useState<Options | null>(null);
  const [report, setReport] = useState<ReportType>("class-roster");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [columns, setColumns] = useState<string[]>(DEFAULT_COLUMNS["class-roster"]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [searchRows, setSearchRows] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [generatedAt, setGeneratedAt] = useState("");
  const [schoolName, setSchoolName] = useState("EduFusion School");

  useEffect(() => {
    let active = true;
    api("/api/student-info-reports")
      .then((data) => {
        if (!active) return;
        setOptions(data as Options);
        setColumns((data as Options).defaultColumns["class-roster"]);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Report options could not be loaded.");
      });
    api("/api/general-settings")
      .then((data) => {
        if (!active) return;
        const version = (data as { versions?: { isActive: boolean; schoolName: string }[] }).versions?.find((item) => item.isActive);
        if (version?.schoolName) setSchoolName(version.schoolName);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const availableColumns = useMemo(() => options?.columns?.[report] ?? [], [options, report]);
  const maskedCount = columns.filter((key) => SENSITIVE_COLUMNS.has(key)).length;

  const run = useCallback(async (mode: "view" | "export") => {
    setError("");
    setMessage("");
    if (filters.admissionFrom && filters.admissionTo && filters.admissionFrom > filters.admissionTo) {
      setError("Admission Date From must be on or before Admission Date To.");
      return;
    }
    setLoading(true);
    try {
      const payload = (await api("/api/student-info-reports", {
        method: "POST",
        body: JSON.stringify({ report, filters, columns, mode }),
      })) as Result & { rows: Record<string, string>[] };

      if (mode === "export") {
        // Export needs its own permission; the API refuses when it is missing.
        const header = payload.columns.map((key) =>
          availableColumns.find((c) => c.key === key)?.label ?? key);
        const lines = payload.rows.map((row) => payload.columns.map((key) => csvCell(row[key])).join(","));
        downloadFile(`student-${payload.report}-${new Date().toISOString().slice(0, 10)}.csv`, [header.map(csvCell).join(","), ...lines].join("\r\n"));
        setMessage(`Exported ${payload.rows.length} row(s) in clear text.`);
        return;
      }

      setResult(payload);
      setGeneratedAt(new Date().toLocaleString());
      setSearchRows("");
      setPageNumber(1);
      setMessage(`${payload.total} row(s) generated.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The report could not be generated.");
    } finally {
      setLoading(false);
    }
  }, [report, filters, columns, availableColumns]);

  const setFilter = (key: keyof Filters, value: string | boolean) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setResult(null);
  };

  const switchReport = (next: ReportType) => {
    setReport(next);
    setColumns(options?.defaultColumns?.[next] ?? DEFAULT_COLUMNS[next]);
    setResult(null);
  };

  const toggleColumn = (key: string) => {
    setColumns((current) => current.includes(key) ? current.filter((k) => k !== key) : [...current, key]);
    setResult(null);
  };

  const resetFilters = () => {
    setFilters(emptyFilters);
    setResult(null);
    setSearchRows("");
    setPageNumber(1);
    setMessage("");
    setError("");
  };

  const displayColumns = result?.columns ?? columns;
  const visibleRows = useMemo(() => {
    if (!result) return [];
    const needle = searchRows.trim().toLocaleLowerCase();
    return needle ? result.rows.filter((row) => result.columns.some((key) => String(row[key] ?? "").toLocaleLowerCase().includes(needle))) : result.rows;
  }, [result, searchRows]);
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const currentPage = Math.min(pageNumber, pageCount);
  const pageRows = visibleRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const activeFilters = [filters.campus, filters.session, filters.className, filters.status, filters.gender,
    filters.admissionFrom && `From ${filters.admissionFrom}`, filters.admissionTo && `To ${filters.admissionTo}`,
    filters.missingDocuments && "Missing documents only"].filter(Boolean);

  const groupedColumns = useMemo(() => {
    const groups: Record<string, Column[]> = {};
    for (const column of availableColumns) {
      (groups[column.group] ??= []).push(column);
    }
    return groups;
  }, [availableColumns]);

  /** Head-count breakdowns computed from the generated rows (real data). */
  const insights = useMemo(() => {
    if (!result) return [];
    const count = (key: string) => {
      const map = new Map<string, number>();
      for (const row of result.rows) {
        const label = String(row[key] ?? "").trim() || "Not recorded";
        map.set(label, (map.get(label) ?? 0) + 1);
      }
      return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    };
    return [
      { label: "Class spread", rows: count("className") },
      { label: "Status mix", rows: count("status") },
      { label: "Gender split", rows: count("gender") },
      { label: "Campus split", rows: count("campus") },
    ].filter((entry) => entry.rows.length > 1);
  }, [result]);

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={staffStyles.btn} disabled={loading} onClick={resetFilters} type="button"><RefreshCw size={15} />Reset filters</button>
          <button className={staffStyles.btn} disabled={loading || !result?.total} onClick={() => window.print()} type="button"><Printer size={15} />Print report</button>
          <button
            className={staffStyles.heroLink}
            disabled={loading || !options?.canExport || !result?.total}
            onClick={() => void run("export")}
            style={{ border: 0, cursor: loading || !options?.canExport || !result?.total ? "not-allowed" : "pointer", opacity: loading || !options?.canExport || !result?.total ? 0.55 : 1 }}
            type="button"
          >
            <Download size={15} />Export CSV
          </button>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<BarChart3 size={17} />}
        tag={options?.canExport ? "Export Enabled" : "View Only"}
        tagOn={Boolean(options?.canExport)}
        title="Report privacy policy"
      >
        {result
          ? `${result.total} rows generated in ${REPORT_LABELS[result.report]} · Sensitive fields: ${MASK_LABEL[result.maskLevel]}.`
          : "Pick a report, narrow the school scope, and press Generate report. Sensitive identifiers stay masked by default."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Rows", value: result?.total ?? 0, icon: <Users size={18} /> },
        { label: "Columns", value: columns.length, icon: <BarChart3 size={18} /> },
        { label: "Sensitive Columns", value: maskedCount, icon: <EyeOff size={18} /> },
        { label: "Export Permission", value: options?.canExport ? "Yes" : "No", icon: <ShieldAlert size={18} /> },
      ]} />

      <StaffRail active={result ? 2 : 1} steps={["Filters", "Columns", "Report"]} />

      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{filters.campus || "All campuses"}</span>}
        step="01"
        subtitle="Pick the report, narrow the school scope, then generate it. Sensitive identifiers stay masked by default."
        title="Report filters"
      >
        {error ? <div className="form-message error">{error}</div> : null}
        {message ? <div className="form-message saved">{message}</div> : null}
        <div className={studentStyles.fieldGrid}>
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
          <label><span>Session</span>
            <select onChange={(e) => setFilter("session", e.target.value)} value={filters.session}>
              <option value="">All Sessions</option>
              {options?.sessions.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label><span>Class</span>
            <select onChange={(e) => setFilter("className", e.target.value)} value={filters.className}>
              <option value="">All Classes</option>
              {options?.classes.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label><span>Status</span>
            <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All Statuses</option>
              {["Active", "Inactive", "Left", "On Leave", "Alumni"].map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label><span>Gender</span>
            <select onChange={(e) => setFilter("gender", e.target.value)} value={filters.gender}>
              <option value="">All Genders</option>
              {options?.genders.map((g) => <option key={g}>{g}</option>)}
            </select>
          </label>
          <label><span>Admission Date From</span><input onChange={(e) => setFilter("admissionFrom", e.target.value)} type="date" value={filters.admissionFrom} /></label>
          <label><span>Admission Date To</span><input onChange={(e) => setFilter("admissionTo", e.target.value)} type="date" value={filters.admissionTo} /></label>
          <label className={studentStyles.checkField}>
            <input checked={filters.missingDocuments} onChange={(e) => setFilter("missingDocuments", e.target.checked)} type="checkbox" />
            <span>Missing documents only</span>
          </label>
          <div className={studentStyles.controls}>
            <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={loading || !columns.length} onClick={() => void run("view")} type="button">
              <Search size={15} />{loading ? "Generating…" : "Generate report"}
            </button>
          </div>
        </div>
        {options && !options.canExport ? (
          <p className={studentStyles.fieldHint}><Lock size={12} /> Export is restricted to <strong>{options.exportRole}</strong>. You can view reports but not save them to a file.</p>
        ) : null}
      </StaffPanel>

        {insights.length ? (
          <StaffPanel
            controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{insights.length} Breakdowns</span>}
            step="02"
            subtitle="Head-count breakdowns calculated from the generated rows."
            title="Report insights"
          >
            <div className={studentStyles.insightGrid}>
              {insights.map((entry) => (
                <div className={studentStyles.insightCard} key={entry.label}>
                  <SplitBar label={entry.label} rows={entry.rows} />
                </div>
              ))}
            </div>
          </StaffPanel>
        ) : null}

        <StaffPanel
          controls={<>
            <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{result?.total ?? 0} Rows</span>
            <button className={staffStyles.btn} onClick={() => setPickerOpen(true)} type="button">
              <Check size={15} />Columns ({columns.length})
            </button>
          </>}
          step={insights.length ? "03" : "02"}
          subtitle={result
            ? `${result.total} row(s) · sensitive columns are ${MASK_LABEL[result.maskLevel].toLowerCase()}`
            : "Set your filters, choose the columns, then press Generate Report."}
          title={result ? REPORT_LABELS[result.report] : "No report generated"}
        >
          {result ? <div className="sir-report-output">
            <div className="sir-toolbar"><label className="sir-search"><Search size={15} /><input aria-label="Search generated rows" placeholder="Search this report" value={searchRows} onChange={(event) => { setSearchRows(event.target.value); setPageNumber(1); }} /></label><label className="sir-page-size">Rows per page <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPageNumber(1); }}><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></label><span>{visibleRows.length} of {result.total} rows{displayColumns.length > 8 ? " · Scroll horizontally for more columns" : ""}</span></div>
            <div className="sir-print-heading"><h2>{schoolName}</h2><h3>{REPORT_LABELS[result.report]}</h3><p>Generated {generatedAt} · {result.total} record(s)</p><p>{activeFilters.length ? activeFilters.join(" · ") : "All records"}</p><p>Sensitive fields: {MASK_LABEL[result.maskLevel]}</p></div>
            <div className="sir-table-scroll"><table className="sir-table"><thead><tr><th scope="col">#</th>{displayColumns.map((key) => { const column = availableColumns.find((item) => item.key === key); return <th scope="col" key={key}>{column?.label ?? key}{SENSITIVE_COLUMNS.has(key) ? " 🔒" : ""}</th>; })}</tr></thead><tbody>{pageRows.map((row, index) => <tr key={`${row.admissionNo ?? index}-${index}`}><td>{(currentPage - 1) * pageSize + index + 1}</td>{displayColumns.map((key) => <td key={key}>{row[key] || "—"}</td>)}</tr>)}{!pageRows.length ? <tr><td colSpan={displayColumns.length + 1} className="sir-empty">No records match this search.</td></tr> : null}</tbody></table></div>
            <div className="sir-pagination"><span>Page {currentPage} of {pageCount}</span><div><button className="btn secondary" disabled={currentPage === 1} onClick={() => setPageNumber(currentPage - 1)} type="button">Previous</button><button className="btn secondary" disabled={currentPage === pageCount} onClick={() => setPageNumber(currentPage + 1)} type="button">Next</button></div></div>
            <div className="sir-print-all"><table className="sir-table"><thead><tr><th scope="col">#</th>{displayColumns.map((key) => <th scope="col" key={key}>{availableColumns.find((item) => item.key === key)?.label ?? key}</th>)}</tr></thead><tbody>{result.rows.map((row, index) => <tr key={`${row.admissionNo ?? index}-${index}`}><td>{index + 1}</td>{displayColumns.map((key) => <td key={key}>{row[key] || "—"}</td>)}</tr>)}</tbody></table></div>
          </div> : <div className="sir-empty-state"><BarChart3 size={24} /><strong>Ready to build a report</strong><span>Select the filters and columns, then generate the report.</span></div>}
        </StaffPanel>

      {pickerOpen ? (
        <div className="xml-modal-backdrop" onClick={() => setPickerOpen(false)}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Select columns">
            <div className="xml-modal-head">
              <div>
                <h2>Column Selector</h2>
                <p>{REPORT_LABELS[report]} — {columns.length} of {availableColumns.length} selected</p>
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
              <button className="btn secondary" onClick={() => { setColumns(availableColumns.map((c) => c.key)); setResult(null); }} type="button">Select All</button>
              <button className="btn secondary" onClick={() => { setColumns(options?.defaultColumns?.[report] ?? []); setResult(null); }} type="button">Reset to Default</button>
              <button className="btn primary" onClick={() => setPickerOpen(false)} type="button">Done</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
