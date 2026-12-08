"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  BadgeCheck,
  CalendarRange,
  Check,
  CircleAlert,
  CirclePlus,
  Layers,
  Receipt,
  Search,
  Trash2,
  UserCog,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Fee Structure, versioned (PRD: finance > fee structure).
 *
 *   "Campus/session/class*, applicable dates*, fee head lines*, amounts*,
 *    frequency*, due-day rule aur optional services define > version
 *    preview > approve/publish. Student admission par applicable version
 *    assign ho. Nayi rate future effective period par apply; past issued
 *    invoices unchanged. Individual override reason/approval ke saath."
 *
 * The screen keeps the four flows apart:
 *
 *   Versions    a slab per campus/session/class, each version a draft
 *               that is previewed, then approved and published
 *   Assign      students under the published version that covers them
 *   Overrides   one head for one student, with a reason, until approved
 */

type Line = {
  id: number;
  headCode: string;
  headName: string;
  amount: number;
  frequency: string;
  dueDay: number;
  isOptional: boolean;
};

type Version = {
  id: number;
  campus: string;
  sessionName: string;
  className: string;
  versionNo: number;
  supersedesId: number | null;
  effectiveFrom: string;
  effectiveTo: string;
  defaultDueDay: number;
  status: string;
  notes: string;
  isDemo: boolean;
  createdBy: string;
  approvedAt: string;
  publishedAt: string;
  lines: Line[];
  monthlyTotal: number;
  oneTimeTotal: number;
  assignedCount: number;
};

type StudentRow = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  campus: string;
  status: string;
  versionId: number | null;
  versionNo: number | null;
  assignedClass: string | null;
  versionStatus: string | null;
  effectiveFrom: string | null;
};

type Override = {
  id: number;
  admissionNo: string;
  studentName: string;
  headCode: string;
  headName: string;
  amount: number;
  reason: string;
  status: string;
  isDemo: boolean;
  requestedBy: string;
  approvedAt: string;
};

type HeadOption = {
  code: string;
  name: string;
  category: string;
  recurring: string;
  status: string;
};

type DraftLine = {
  headCode: string;
  headName: string;
  amount: string;
  frequency: string;
  dueDay: string;
  isOptional: boolean;
};

type Draft = {
  id: number | null;
  supersedesId: number | null;
  campus: string;
  sessionName: string;
  className: string;
  effectiveFrom: string;
  effectiveTo: string;
  defaultDueDay: string;
  notes: string;
  lines: DraftLine[];
};

type ClassOption = { id: number; name: string };
type StructureData = { versions: Version[]; students: StudentRow[]; overrides: Override[]; classes: ClassOption[]; today: string };

/** The names/classes the school actually runs, from the data the tables hold. */
const CAMPUS_OPTIONS = ["Main Campus"];
const SESSION_OPTIONS = ["2026 - 2027"];

const FREQUENCIES = ["Monthly", "One-Time", "Annual", "Term"];
const STATUS_TONE: Record<string, string> = {
  Draft: "tone-amber",
  "Pending Approval": "tone-amber",
  Published: "tone-green",
  Retired: "tone-dark",
};

function money(value: number) {
  return value.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

const emptyLine = (): DraftLine => ({
  headCode: "",
  headName: "",
  amount: "",
  frequency: "Monthly",
  dueDay: "",
  isOptional: false,
});

const emptyDraft = (): Draft => ({
  id: null,
  supersedesId: null,
  campus: CAMPUS_OPTIONS[0],
  sessionName: SESSION_OPTIONS[0],
  className: "",
  effectiveFrom: "",
  effectiveTo: "",
  defaultDueDay: "5",
  notes: "",
  lines: [emptyLine()],
});

export default function FeeStructureView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"versions" | "assign" | "overrides">("versions");
  const [versions, setVersions] = useState<Version[]>([]);
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [heads, setHeads] = useState<HeadOption[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);

  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [showBuilder, setShowBuilder] = useState(false);
  const [saving, setSaving] = useState(false);
  const [today, setToday] = useState("");
  const builderRef = useRef<HTMLFormElement>(null);
  const [previewVersion, setPreviewVersion] = useState<Version | null>(null);
  const [assignVersionId, setAssignVersionId] = useState<number | null>(null);
  const [studentQuery, setStudentQuery] = useState("");
  const [classFilter, setClassFilter] = useState("All");
  const [selectedStudents, setSelectedStudents] = useState<string[]>([]);
  const [overrideDraft, setOverrideDraft] = useState({ admissionNo: "", headCode: "", amount: "", reason: "" });

  const notify = useCallback((text: string, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4200);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [structureData, headData] = (await Promise.all([
        api("/api/fee-structures"),
        fetch("/api/fee-types").then((response) => response.json()),
      ])) as unknown[];
      const structure = structureData as StructureData;
      setVersions(structure.versions);
      setStudents(structure.students);
      setOverrides(structure.overrides);
      setClasses(structure.classes);
      setToday(structure.today);
      setHeads(
        (headData as { heads: HeadOption[] }).heads
          .filter((head) => head.status === "Active")
          .map((head) => ({ code: head.code, name: head.name, category: head.category, recurring: head.recurring, status: head.status })),
      );
      setError("");
      return structure;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Fee structure could not be loaded.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const run = () => {
      api("/api/fee-structures")
        .then((data) => {
          if (!active) return;
          const structure = data as StructureData;
          setVersions(structure.versions);
          setStudents(structure.students);
          setOverrides(structure.overrides);
          setClasses(structure.classes);
          setToday(structure.today);
        })
        .catch((err: unknown) => {
          if (active) setError(err instanceof Error ? err.message : "Fee structure could not be loaded.");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      fetch("/api/fee-types")
        .then((response) => response.json())
        .then((data) => {
          if (!active) return;
          setHeads(
            (data as { heads: HeadOption[] }).heads
              .filter((head) => head.status === "Active")
              .map((head) => ({ code: head.code, name: head.name, category: head.category, recurring: head.recurring, status: head.status })),
          );
        })
        .catch(() => undefined);
    };
    run();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (showBuilder && tab === "versions") builderRef.current?.scrollIntoView({ block: "nearest" });
  }, [showBuilder, tab]);

  /* ---------------------------------------------------------------- */
  /* Version drafts                                                    */
  /* ---------------------------------------------------------------- */

  const openCreate = () => {
    setDraft(emptyDraft());
    setShowBuilder(true);
    setPreviewVersion(null);
  };

  const openEdit = (version: Version) => {
    const revision = version.status === "Published";
    const effectiveFrom = revision && today > version.effectiveFrom ? today : version.effectiveFrom;
    setDraft({
      id: revision ? null : version.id,
      supersedesId: revision ? version.id : version.supersedesId,
      campus: version.campus,
      sessionName: version.sessionName,
      className: version.className,
      effectiveFrom,
      effectiveTo: version.effectiveTo >= effectiveFrom ? version.effectiveTo : "",
      defaultDueDay: String(version.defaultDueDay),
      notes: version.notes,
      lines: version.lines.length
        ? version.lines.map((line) => ({
            headCode: line.headCode,
            headName: line.headName,
            amount: String(line.amount),
            frequency: line.frequency,
            dueDay: line.dueDay ? String(line.dueDay) : "",
            isOptional: line.isOptional,
          }))
        : [emptyLine()],
    });
    setPreviewVersion(null);
    setShowBuilder(true);
  };

  const updateDraft = (key: keyof Draft, value: string | boolean | DraftLine[]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const updateLine = (index: number, key: keyof DraftLine, value: string | boolean) => {
    setDraft((current) => {
      const lines = current.lines.map((line, at) => {
        if (at !== index) return line;
        if (key === "headCode") {
          const head = heads.find((option) => option.code === value);
          return { ...line, headCode: String(value), headName: head?.name ?? line.headName };
        }
        return { ...line, [key]: value };
      });
      return { ...current, lines };
    });
  };

  const buildPayloadLines = () =>
    draft.lines
      .map((line) => ({
        headCode: line.headCode,
        amount: Number(line.amount),
        frequency: line.frequency,
        dueDay: Number(line.dueDay) || 0,
        isOptional: line.isOptional,
      }));

  const submitDraft = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        campus: draft.campus,
        sessionName: draft.sessionName,
        className: draft.className,
        effectiveFrom: draft.effectiveFrom,
        effectiveTo: draft.effectiveTo,
        defaultDueDay: Number(draft.defaultDueDay),
        notes: draft.notes,
        supersedesId: draft.supersedesId,
        lines: buildPayloadLines(),
      };
      let message = "";
      if (draft.id !== null) {
        const result = (await api("/api/fee-structures", {
          method: "PUT",
          body: JSON.stringify({ kind: "version", id: draft.id, ...payload }),
        })) as { message: string };
        message = result.message;
      } else {
        const result = (await api("/api/fee-structures", {
          method: "POST",
          body: JSON.stringify({ kind: "version", ...payload }),
        })) as { message: string };
        message = result.message;
      }
      notify(message);
      setShowBuilder(false);
      await refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The draft could not be saved.", "error");
    } finally {
      setSaving(false);
    }
  };

  const publish = async (version: Version) => {
    if (!window.confirm(`Approve and publish ${version.className} v${version.versionNo}? Its rates start billing ${version.effectiveFrom} onward.`)) return;
    try {
      const result = (await api("/api/fee-structures", {
        method: "PUT",
        body: JSON.stringify({ kind: "publish", id: version.id }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The version could not be published.", "error");
    }
  };

  const retire = async (version: Version) => {
    if (!window.confirm(`Retire ${version.className} v${version.versionNo}? Its rates leave billing.`)) return;
    try {
      const result = (await api("/api/fee-structures", {
        method: "PUT",
        body: JSON.stringify({ kind: "retire", id: version.id }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The version could not be retired.", "error");
    }
  };

  const deleteDraft = async (version: Version) => {
    if (!window.confirm(`Delete the draft ${version.className} v${version.versionNo}?`)) return;
    try {
      const result = (await api(`/api/fee-structures?id=${version.id}`, { method: "DELETE" })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The draft could not be deleted.", "error");
    }
  };

  /* ---------------------------------------------------------------- */
  /* Assignment                                                        */
  /* ---------------------------------------------------------------- */

  const successorById = new Map(versions.filter((version) => version.supersedesId !== null)
    .map((version) => [version.supersedesId, version]));
  const assignableVersions = versions.filter((version) => version.status === "Published" && successorById.get(version.id)?.status !== "Published");
  const revisionSource = draft.supersedesId === null ? undefined : versions.find((version) => version.id === draft.supersedesId);
  const lockedScope = draft.id !== null || draft.supersedesId !== null;
  const revisionStart = revisionSource && revisionSource.effectiveFrom > today ? revisionSource.effectiveFrom : today;

  const assignSelected = async () => {
    if (assignVersionId === null) {
      notify("Choose the version the selected students bill under.", "error");
      return;
    }
    if (!selectedStudents.length) {
      notify("Select at least one student.", "error");
      return;
    }
    try {
      const result = (await api("/api/fee-structures", {
        method: "POST",
        body: JSON.stringify({ kind: "assign", versionId: assignVersionId, admissionNos: selectedStudents }),
      })) as { message: string; unmatched?: string[] };
      notify(result.message, result.unmatched ? "error" : "success");
      setSelectedStudents([]);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The assignment could not be saved.", "error");
    }
  };

  const autoAssignMissing = async (version: Version) => {
    const unassigned = students.filter((student) => !student.versionId && student.className === version.className);
    if (!unassigned.length) {
      notify(`Every student of ${version.className} is already assigned.`);
      return;
    }
    try {
      const result = (await api("/api/fee-structures", {
        method: "POST",
        body: JSON.stringify({ kind: "assign", versionId: version.id, admissionNos: unassigned.map((student) => student.admissionNo) }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Nothing to assign.", "error");
    }
  };

  /* ---------------------------------------------------------------- */
  /* Overrides                                                         */
  /* ---------------------------------------------------------------- */

  const submitOverride = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      const result = (await api("/api/fee-structures", {
        method: "POST",
        body: JSON.stringify({ kind: "override", ...overrideDraft }),
      })) as { message: string };
      notify(result.message);
      setOverrideDraft({ admissionNo: "", headCode: "", amount: "", reason: "" });
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The override could not be requested.", "error");
    }
  };

  const decideOverride = async (overrideId: number, kind: "override-approve" | "override-reject") => {
    try {
      const result = (await api("/api/fee-structures", {
        method: "PUT",
        body: JSON.stringify({ kind, id: overrideId }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The decision could not be saved.", "error");
    }
  };

  /* ---------------------------------------------------------------- */
  /* derived                                                            */
  /* ---------------------------------------------------------------- */

  const classNamesForFilter = useMemo(
    () => ["All", ...Array.from(new Set(students.map((student) => student.className)))],
    [students],
  );

  const filteredStudents = students.filter((student) => {
    if (classFilter !== "All" && student.className !== classFilter) return false;
    const term = studentQuery.trim().toLowerCase();
    if (!term) return true;
    return `${student.admissionNo} ${student.studentName} ${student.className} ${student.sectionName}`.toLowerCase().includes(term);
  });

  const pendingOverrides = overrides.filter((override) => override.status === "Pending Approval");

  return (
    <section className="fs-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <button className="btn primary" disabled={saving} onClick={openCreate} type="button">
            <CirclePlus size={15} />New Version
          </button>
        </div>
      </section>

      <section className="metric-grid" aria-label="Fee structure summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon">
              {index === 0 ? <Layers size={18} /> : index === 1 ? <BadgeCheck size={18} /> : index === 2 ? <UserCog size={18} /> : <Receipt size={18} />}
            </div>
            <span>{metric.label}</span>
            <strong>
              {index === 0
                ? versions.length
                : index === 1
                  ? versions.filter((version) => version.status === "Published").length
                  : index === 2
                    ? students.filter((student) => student.versionId).length
                    : overrides.length}
            </strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error && !loading ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Fee structure sections">
        <button className={tab === "versions" ? "active" : ""} onClick={() => setTab("versions")} type="button">
          <Layers size={14} /> Versions
        </button>
        <button className={tab === "assign" ? "active" : ""} onClick={() => setTab("assign")} type="button">
          <UserCog size={14} /> Student Assignment
        </button>
        <button className={tab === "overrides" ? "active" : ""} onClick={() => setTab("overrides")} type="button">
          <Receipt size={14} /> Overrides {pendingOverrides.length ? `(${pendingOverrides.length})` : ""}
        </button>
      </div>

      {/* ---------------- version builder / preview ---------------- */}
      {tab === "versions" ? (
        showBuilder ? (
          <form
            className="advanced-search fs-builder"
            ref={builderRef}
            onSubmit={(event) => {
              event.preventDefault();
              submitDraft();
            }}
          >
            <div className="advanced-search-head">
              <h2>{revisionSource
                ? `Revise ${revisionSource.className} v${revisionSource.versionNo}`
                : draft.id !== null ? `Edit draft - ${draft.className}` : "Build a fee structure version"}</h2>
              <button
                className="btn secondary"
                disabled={saving}
                onClick={() => {
                  setShowBuilder(false);
                  setDraft(emptyDraft());
                }}
                type="button"
              >
                <X size={15} />Cancel
              </button>
            </div>
            {revisionSource && <p className="fs-hint">Approve and publish this revision to replace the current rates from its effective date.</p>}

            <div className="fs-grid">
              <label>
                <span>Campus <b>*</b></span>
                <select disabled={lockedScope} onChange={(event) => updateDraft("campus", event.target.value)} value={draft.campus}>
                  {!CAMPUS_OPTIONS.includes(draft.campus) && <option value={draft.campus}>{draft.campus}</option>}
                  {CAMPUS_OPTIONS.map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Session <b>*</b></span>
                <select disabled={lockedScope} onChange={(event) => updateDraft("sessionName", event.target.value)} value={draft.sessionName}>
                  {!SESSION_OPTIONS.includes(draft.sessionName) && <option value={draft.sessionName}>{draft.sessionName}</option>}
                  {SESSION_OPTIONS.map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Class <b>*</b></span>
                <select required disabled={lockedScope || loading || classes.length === 0}
                  value={draft.className} onChange={(event) => updateDraft("className", event.target.value)}>
                  <option value="">{loading ? "Loading classes…" : classes.length ? "Select a class" : "No active classes available"}</option>
                  {draft.className && !classes.some((item) => item.name === draft.className) &&
                    <option value={draft.className} disabled>{draft.className}</option>}
                  {classes.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
                </select>
              </label>
              <label>
                <span>Effective from <b>*</b></span>
                <input min={revisionSource ? revisionStart : undefined} onChange={(event) => updateDraft("effectiveFrom", event.target.value)} required type="date" value={draft.effectiveFrom} />
              </label>
              <label>
                <span>Effective to</span>
                <input min={draft.effectiveFrom || undefined} onChange={(event) => updateDraft("effectiveTo", event.target.value)} type="date" value={draft.effectiveTo} />
              </label>
              <label>
                <span>Due-day rule</span>
                <select onChange={(event) => updateDraft("defaultDueDay", event.target.value)} value={draft.defaultDueDay}>
                  {Array.from({ length: 28 }, (_, at) => at + 1).map((day) => (
                    <option key={day} value={day}>{`Day ${day} of the month`}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="fs-lines">
              <div className="fs-lines-head">
                <h3>Fee head lines</h3>
                <button
                  className="btn secondary"
                  onClick={() => updateDraft("lines", [...draft.lines, emptyLine()])}
                  type="button"
                >
                  <CirclePlus size={13} />Add line
                </button>
              </div>
              {draft.lines.map((line, index) => (
                <div className="fs-line" key={index}>
                  <label>
                    <span>Fee head</span>
                    <select onChange={(event) => updateLine(index, "headCode", event.target.value)} required value={line.headCode}>
                      <option value="">Select a head</option>
                      {line.headCode && !heads.some((head) => head.code === line.headCode) &&
                        <option value={line.headCode}>{`${line.headName} (${line.headCode})`}</option>}
                      {heads.map((head) => (
                        <option key={head.code} value={head.code}>{`${head.name} (${head.code})`}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Amount</span>
                    <input min="0.01" max="9999999999.99" onChange={(event) => updateLine(index, "amount", event.target.value)} placeholder="0.00" required step="0.01" type="number" value={line.amount} />
                  </label>
                  <label>
                    <span>Frequency</span>
                    <select onChange={(event) => updateLine(index, "frequency", event.target.value)} value={line.frequency}>
                      {FREQUENCIES.map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Due day</span>
                    <select onChange={(event) => updateLine(index, "dueDay", event.target.value)} value={line.dueDay}>
                      <option value="">Slab default</option>
                      {Array.from({ length: 28 }, (_, at) => at + 1).map((day) => (
                        <option key={day} value={day}>{day}</option>
                      ))}
                    </select>
                  </label>
                  <label className="fs-line-optional">
                    <input onChange={(event) => updateLine(index, "isOptional", event.target.checked)} type="checkbox" checked={line.isOptional} />
                    <span>Optional service</span>
                  </label>
                  <button
                    className="btn secondary fs-line-remove"
                    disabled={draft.lines.length <= 1}
                    onClick={() => updateDraft("lines", draft.lines.filter((_, at) => at !== index))}
                    title="Remove this line"
                    type="button"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>

            <label className="fs-notes">
              <span>Notes</span>
              <input maxLength={255} onChange={(event) => updateDraft("notes", event.target.value)} placeholder="e.g. 2027-28 rate revision" value={draft.notes} />
            </label>

            <div className="student-form-actions">
              <button className="btn primary" disabled={saving} type="submit">
                {saving ? "Saving…" : draft.id !== null ? "Update Draft" : draft.supersedesId !== null ? "Save Draft Revision" : "Save as Draft"}
              </button>
            </div>
          </form>
        ) : (
          <article className="records-table-card">
            <div className="fs-version-list">
              {loading ? (
                <p className="fs-empty">Loading versions...</p>
              ) : versions.length ? (
                versions.map((version) => (
                  <div className={`fs-version ${version.status === "Retired" ? "retired" : ""}`} key={version.id}>
                    <div className="fs-version-head">
                      <div>
                        <b>{`${version.className} - v${version.versionNo}`}</b>
                        <small>
                          {`${version.campus} · ${version.sessionName}`}
                          {version.isDemo ? " · sample" : ""}
                        </small>
                      </div>
                      <div className="fs-version-meta">
                        <CalendarRange size={13} />
                        <span>
                          {`${version.effectiveFrom}${version.effectiveTo ? ` → ${version.effectiveTo}` : " → open"} · due day ${version.defaultDueDay}`}
                        </span>
                      </div>
                      <span className={`status-chip ${STATUS_TONE[version.status] ?? "tone-dark"}`}>{version.status}</span>
                    </div>

                    <table className="fs-line-table">
                      <thead>
                        <tr>
                          <th>Head</th>
                          <th>Amount</th>
                          <th>Frequency</th>
                          <th>Due day</th>
                          <th>Scope</th>
                        </tr>
                      </thead>
                      <tbody>
                        {version.lines.map((line) => (
                          <tr key={line.id}>
                            <td>{`${line.headName} (${line.headCode})`}</td>
                            <td>{money(line.amount)}</td>
                            <td>{line.frequency}</td>
                            <td>{line.dueDay ? line.dueDay : `slab ${version.defaultDueDay}`}</td>
                            <td>{line.isOptional ? "Optional" : "Mandatory"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    <div className="fs-version-foot">
                      <span className="fs-totals">
                        {`Monthly ${money(version.monthlyTotal)} · One-time ${money(version.oneTimeTotal)}`}
                        {version.assignedCount ? ` · ${version.assignedCount} student(s) assigned` : ""}
                      </span>
                      <span className="student-form-actions">
                        {version.status === "Draft" ? (
                          <>
                            <button className="btn secondary" onClick={() => setPreviewVersion(version)} type="button">Preview</button>
                            <button className="btn secondary" onClick={() => openEdit(version)} type="button">Edit</button>
                            <button className="btn primary" onClick={() => publish(version)} type="button">
                              <Check size={13} />Approve &amp; Publish
                            </button>
                            <button className="btn secondary" onClick={() => deleteDraft(version)} type="button"><Trash2 size={13} /></button>
                          </>
                        ) : version.status === "Published" ? (
                          <>
                            <button className="btn secondary" onClick={() => setPreviewVersion(version)} type="button">Preview</button>
                            {(!successorById.has(version.id) || successorById.get(version.id)?.status === "Draft") &&
                              <button className="btn secondary" onClick={() => openEdit(successorById.get(version.id) ?? version)} type="button">Edit</button>}
                            {successorById.get(version.id)?.status !== "Published" &&
                              <button className="btn secondary" onClick={() => autoAssignMissing(version)} type="button">Assign all {version.className}</button>}
                            <button className="btn secondary" onClick={() => retire(version)} type="button">Retire</button>
                          </>
                        ) : (
                          <button className="btn secondary" onClick={() => setPreviewVersion(version)} type="button">Preview</button>
                        )}
                      </span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="fs-empty">No versions yet. Build the first slab for a class.</p>
              )}
            </div>
          </article>
        )
      ) : null}

      {/* ---------------- student assignment ---------------- */}
      {tab === "assign" ? (
        <article className="records-table-card">
          <div className="fs-assign-bar">
            <label className="records-search-box">
              <Search size={14} />
              <input onChange={(event) => setStudentQuery(event.target.value)} placeholder="Search a student..." value={studentQuery} />
            </label>
            <select onChange={(event) => setClassFilter(event.target.value)} value={classFilter}>
              {classNamesForFilter.map((value) => (
                <option key={value} value={value}>{value === "All" ? "All classes" : value}</option>
              ))}
            </select>
            <select onChange={(event) => setAssignVersionId(Number(event.target.value) || null)} value={assignVersionId ?? ""}>
              <option value="">Assign selected to...</option>
              {assignableVersions.map((version) => (
                <option key={version.id} value={version.id}>{`${version.className} v${version.versionNo} (${version.effectiveFrom} →)`}</option>
              ))}
            </select>
            <button className="btn primary" onClick={assignSelected} type="button">Assign ({selectedStudents.length})</button>
          </div>

          <div className="fs-table-wrap">
            <table className="fs-table">
              <thead>
                <tr>
                  <th><input
                    checked={filteredStudents.length > 0 && selectedStudents.length === filteredStudents.length}
                    onChange={(event) => setSelectedStudents(event.target.checked ? filteredStudents.map((student) => student.admissionNo) : [])}
                    type="checkbox"
                  /></th>
                  <th>Student</th>
                  <th>Class / Section</th>
                  <th>Campus</th>
                  <th>Bills under</th>
                  <th>From</th>
                </tr>
              </thead>
              <tbody>
                {filteredStudents.length ? (
                  filteredStudents.map((student) => (
                    <tr key={student.admissionNo}>
                      <td>
                        <input
                          checked={selectedStudents.includes(student.admissionNo)}
                          onChange={(event) =>
                            setSelectedStudents((current) =>
                              event.target.checked ? [...current, student.admissionNo] : current.filter((value) => value !== student.admissionNo),
                            )
                          }
                          type="checkbox"
                        />
                      </td>
                      <td>
                        <b>{student.studentName}</b>
                        <small>{student.admissionNo}</small>
                      </td>
                      <td>{`${student.className} - ${student.sectionName}`}</td>
                      <td>{student.campus}</td>
                      <td>
                        {student.versionId && student.versionStatus ? (
                          <span className="fs-assign-tag">{`${student.assignedClass} v${student.versionNo} (${student.versionStatus})`}</span>
                        ) : (
                          <em className="fs-unassigned">not assigned</em>
                        )}
                      </td>
                      <td>{student.effectiveFrom ?? "-"}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6}>{loading ? "Loading students..." : "No students match."}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </article>
      ) : null}

      {/* ---------------- overrides ---------------- */}
      {tab === "overrides" ? (
        <section className="fs-overrides">
          <form className="advanced-search" onSubmit={submitOverride}>
            <div className="advanced-search-head">
              <h2>Request an individual override</h2>
              <p className="fs-hint">One head, one student, always with a reason - it reaches new bills only after it is approved.</p>
            </div>
            <div className="fs-grid">
              <label>
                <span>Student</span>
                <select onChange={(event) => setOverrideDraft((current) => ({ ...current, admissionNo: event.target.value }))} required value={overrideDraft.admissionNo}>
                  <option value="">Select a student</option>
                  {students.map((student) => (
                    <option key={student.admissionNo} value={student.admissionNo}>{`${student.studentName} (${student.admissionNo}, ${student.className})`}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Fee head</span>
                <select onChange={(event) => setOverrideDraft((current) => ({ ...current, headCode: event.target.value }))} required value={overrideDraft.headCode}>
                  <option value="">Select a head</option>
                  {heads.map((head) => (
                    <option key={head.code} value={head.code}>{`${head.name} (${head.code})`}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Override amount</span>
                <input
                  min="0"
                  onChange={(event) => setOverrideDraft((current) => ({ ...current, amount: event.target.value }))}
                  placeholder="0.00"
                  required
                  step="0.01"
                  type="number"
                  value={overrideDraft.amount}
                />
              </label>
              <label>
                <span>Reason</span>
                <input
                  onChange={(event) => setOverrideDraft((current) => ({ ...current, reason: event.target.value }))}
                  placeholder="e.g. sibling discount approved by principal"
                  required
                  value={overrideDraft.reason}
                />
              </label>
            </div>
            <div className="student-form-actions">
              <button className="btn primary" type="submit">Submit Request</button>
            </div>
          </form>

          <div className="fs-table-wrap records-table-card">
            <table className="fs-table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Head</th>
                  <th>Amount</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {overrides.length ? (
                  overrides.map((override) => (
                    <tr key={override.id}>
                      <td>
                        <b>{override.studentName || override.admissionNo}</b>
                        <small>{override.admissionNo}</small>
                      </td>
                      <td>{`${override.headName} (${override.headCode})`}</td>
                      <td>{money(override.amount)}</td>
                      <td className="fs-reason">{override.reason}</td>
                      <td>
                        <span className={`status-chip ${override.status === "Approved" ? "tone-green" : override.status === "Rejected" ? "tone-dark" : "tone-amber"}`}>
                          {override.status}
                        </span>
                      </td>
                      <td>
                        {override.status === "Pending Approval" ? (
                          <span className="student-form-actions">
                            <button className="btn primary" onClick={() => decideOverride(override.id, "override-approve")} type="button">Approve</button>
                            <button className="btn secondary" onClick={() => decideOverride(override.id, "override-reject")} type="button">Reject</button>
                          </span>
                        ) : (
                          <small>{override.approvedAt ? `decided ${override.approvedAt}` : "decided"}</small>
                        )}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6}>No overrides requested.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------------- the version preview ---------------- */}
      {previewVersion ? (
        <div className="fs-modal" onClick={(event) => event.target === event.currentTarget && setPreviewVersion(null)} role="presentation">
          <div className="fs-modal-card">
            <div className="fs-modal-head">
              <div>
                <h3>{`${previewVersion.className} v${previewVersion.versionNo} - version preview`}</h3>
                <small>
                  {`${previewVersion.campus} · ${previewVersion.sessionName} · ${previewVersion.effectiveFrom}${previewVersion.effectiveTo ? ` → ${previewVersion.effectiveTo}` : " → open"} · due day ${previewVersion.defaultDueDay}`}
                </small>
              </div>
              <button className="btn secondary" onClick={() => setPreviewVersion(null)} type="button">
                <X size={14} />Close
              </button>
            </div>
            <table className="fs-table">
              <thead>
                <tr>
                  <th>Head</th>
                  <th>Amount</th>
                  <th>Frequency</th>
                  <th>Due day</th>
                  <th>Scope</th>
                </tr>
              </thead>
              <tbody>
                {previewVersion.lines.map((line) => (
                  <tr key={line.id}>
                    <td>{`${line.headName} (${line.headCode})`}</td>
                    <td>{money(line.amount)}</td>
                    <td>{line.frequency}</td>
                    <td>{line.dueDay ? line.dueDay : previewVersion.defaultDueDay}</td>
                    <td>{line.isOptional ? "Optional" : "Mandatory"}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td><b>Monthly total</b></td>
                  <td><b>{money(previewVersion.monthlyTotal)}</b></td>
                  <td colSpan={3}><small>plus one-time lines totalling {money(previewVersion.oneTimeTotal)}</small></td>
                </tr>
              </tfoot>
            </table>
            <p className="fs-hint">
              {previewVersion.status === "Published"
                ? "This version is in billing. Its rates apply to the periods inside its window; already-issued invoices keep their amounts."
                : "Publishing installs these rates for the window above; months already billed are untouched."}
            </p>
          </div>
        </div>
      ) : null}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}

      <p className="fs-footnote">
        <CircleAlert size={13} />
        A published version never rewrites an issued invoice: its rates only bill for periods from its effective date
        onward. An override needs a reason and approval before any bill carries it.
      </p>
    </section>
  );
}
