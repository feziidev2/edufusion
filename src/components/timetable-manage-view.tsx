"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Archive,
  CalendarClock,
  CheckCircle2,
  CircleAlert,
  Copy,
  DoorOpen,
  Grid3x3,
  Layers,
  Loader2,
  Pencil,
  Printer,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  UserRound,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { api, weekdayShort, type Conflict, type Coverage, type Entry, type Period } from "@/lib/timetable";

/**
 * Manage Timetable (PRD module 15, the operating half).
 *
 * "Add Timetable" builds one. This screen runs them.
 *
 * The rules that shape it:
 *
 *   - A PUBLISHED timetable is never edited. Changing one means publishing
 *     a NEW version with its own effective dates, and the old version is
 *     archived with its dates intact. That is why "Clone" and "Substitute
 *     teacher" both produce a DRAFT: a new version to review and publish.
 *   - ATTENDANCE already recorded stays where it is. Attendance is kept by
 *     date, so a new timetable version does not rewrite it, and the screen
 *     says how many units already sit inside the window.
 *   - CURRENT and FUTURE are different things. A version that starts next
 *     month is not the live timetable yet, and the filter keeps them apart.
 *   - The same week can be read four ways: as the grid it is, or as the
 *     load on a class, a teacher or a room. Those are the three questions
 *     a timetable is actually asked.
 */

type Version = {
  id: number;
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  shift: string;
  versionNo: number;
  status: "Draft" | "Published" | "Archived";
  effectiveFrom: string;
  effectiveTo: string;
  notes: string;
  label: string;
  createdBy: string;
  publishedAt: string;
  publishedBy: string;
  teachingSlots: number;
  subjectCount: number;
  periodCount: number;
};

type Detail = {
  version: Version;
  periods: Period[];
  entries: Entry[];
  conflicts: Conflict[];
  coverage: Coverage[];
  attendance: { units: number; from: string; to: string; note: string };
  log: { action: string; detail: string; actor: string; at: string }[];
};

type Options = {
  campuses: string[];
  sessions: string[];
  classes: string[];
  sections: { className: string; sectionName: string; roomNumber: string }[];
  subjects: { id: number; name: string; code: string; weeklyPeriods: number; requirement: string }[];
  shifts: readonly string[];
  rooms: string[];
  teachers: string[];
  staff: { id: number; employeeId: string; name: string; campus: string; departmentId: number }[];
};

type Payload = { options: Options; versions: Version[]; canManage: boolean };

type ViewMode = "grid" | "class" | "teacher" | "room";

type ClassRow = {
  id: number;
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  shift: string;
  label: string;
  status: string;
  effectiveFrom: string;
  effectiveTo: string;
  startsOn: string;
  days: number;
  periods: number;
  subjects: string[];
  teachers: string[];
  rooms: string[];
};

type TeacherRow = { teacher: string; periods: number; classes: string[]; days: number; subjects: string[]; versions: number };
type RoomRow = { room: string; periods: number; classes: string[]; days: number };

const STATUS_FILTERS = [
  { key: "current", label: "Current", hint: "Live today" },
  { key: "future", label: "Future", hint: "Starts later" },
  { key: "draft", label: "Drafts", hint: "Work in progress" },
  { key: "archived", label: "Archived", hint: "Superseded" },
  { key: "all", label: "All", hint: "Everything" },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]["key"];

const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const emptyForm = { teacherFrom: "", teacherTo: "", fromDate: todayIso(), toDate: "", notes: "" };

export default function TimetableManageView({ page }: { page: PageSpec }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The calendar links here with the class it wants to see.
  const [data, setData] = useState<Payload | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [mode, setMode] = useState<ViewMode>("grid");
  const [status, setStatus] = useState<StatusFilter>("current");
  const [campus, setCampus] = useState("");
  const [session, setSession] = useState("");
  const [classFilter, setClassFilter] = useState(() => searchParams.get("class") ?? "");
  const [search, setSearch] = useState("");  const [classRows, setClassRows] = useState<ClassRow[]>([]);
  const [teacherRows, setTeacherRows] = useState<TeacherRow[]>([]);
  const [roomRows, setRoomRows] = useState<RoomRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [modal, setModal] = useState<"clone" | "substitute" | "publish" | "archive" | null>(null);
  const [form, setForm] = useState(emptyForm);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const payload = (await api("/api/timetable")) as Payload;
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Timetables could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api("/api/timetable")
      .then((payload) => {
        if (!active) return;
        setData(payload as Payload);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Timetables could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const versions = useMemo(() => data?.versions ?? [], [data]);
  const today = todayIso();

  /** Current, future, draft, archived - the four kinds of version. */
  const kindOf = useCallback(
    (version: Version): StatusFilter => {
      if (version.status === "Draft") return "draft";
      if (version.status === "Archived") return "archived";
      if (version.effectiveFrom && version.effectiveFrom > today) return "future";
      return "current";
    },
    [today],
  );

  const counts = useMemo(() => {
    const result = { current: 0, future: 0, draft: 0, archived: 0, all: versions.length };
    for (const version of versions) result[kindOf(version)] += 1;
    return result;
  }, [versions, kindOf]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return versions.filter((version) => {
      if (status !== "all" && kindOf(version) !== status) return false;
      if (campus && version.campus !== campus) return false;
      if (session && version.sessionName !== session) return false;
      if (classFilter && version.className !== classFilter) return false;
      if (!term) return true;
      return `${version.label} ${version.campus} ${version.sessionName} ${version.status} ${version.effectiveFrom} ${version.notes}`
        .toLowerCase()
        .includes(term);
    });
  }, [versions, status, kindOf, campus, session, classFilter, search]);

  // The version on screen is the one the user picked, or the first one the
  // filter allows. Deriving it means the filter can change without an
  // effect having to push state back into the component.
  const activeId = useMemo(() => {
    if (!filtered.length) return null;
    if (selectedId && filtered.some((version) => version.id === selectedId)) return selectedId;
    return filtered[0].id;
  }, [filtered, selectedId]);

  useEffect(() => {
    if (!activeId) return;
    let active = true;
    api(`/api/timetable?id=${activeId}`)
      .then((payload) => {
        if (!active) return;
        setDetail(payload as Detail);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "That timetable could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [activeId]);

  useEffect(() => {
    if (mode === "class") {
      api("/api/timetable?view=class-wise")
        .then((payload) => setClassRows((payload as { rows: ClassRow[] }).rows ?? []))
        .catch(() => setClassRows([]));
    }
    if (mode === "teacher") {
      api("/api/timetable?view=teacher-wise")
        .then((payload) => setTeacherRows((payload as { rows: TeacherRow[] }).rows ?? []))
        .catch(() => setTeacherRows([]));
    }
    if (mode === "room") {
      api("/api/timetable?view=room-wise")
        .then((payload) => setRoomRows((payload as { rows: RoomRow[] }).rows ?? []))
        .catch(() => setRoomRows([]));
    }
  }, [mode]);

  const openDetail = async (id: number) => {
    setSelectedId(id);
    setDetail(null);
    try {
      setDetail((await api(`/api/timetable?id=${id}`)) as Detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That timetable could not be loaded.");
    }
  };

  const runAction = async (action: string, body: Record<string, unknown> = {}) => {
    if (!activeId) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/timetable", {
        method: "POST",
        body: JSON.stringify({ action, id: activeId, ...body }),
      })) as { message?: string; version?: Version };
      setMessage(result.message ?? "Done.");
      setModal(null);
      setForm(emptyForm);
      await load();
      if (result.version) await openDetail(result.version.id);
      else if (activeId) await openDetail(activeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action could not be completed.");
      setModal(null);
    } finally {
      setWorking(false);
    }
  };

  const publish = async (replaceExisting = false) => {
    if (!detail) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/timetable", {
        method: "POST",
        body: JSON.stringify({
          action: "publish",
          id: detail.version.id,
          effectiveFrom: detail.version.effectiveFrom,
          effectiveTo: detail.version.effectiveTo,
          replaceExisting,
        }),
      })) as { message?: string };
      setMessage(result.message ?? "Published.");
      setModal(null);
      await load();
      await openDetail(detail.version.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The timetable could not be published.");
      setModal(null);
    } finally {
      setWorking(false);
    }
  };

  const editDraft = () => {
    if (!activeId) return;
    router.push(`/academics/timetable/new?edit=${activeId}`);
  };

  const weekdays = useMemo(() => {
    const days = [...new Set((detail?.periods ?? []).map((period) => period.weekday))].sort((a, b) => a - b);
    return days.length ? days : [1, 2, 3, 4, 5];
  }, [detail]);

  const slotNumbers = useMemo(() => {
    const numbers = [...new Set((detail?.periods ?? []).map((period) => period.periodNo))].sort((a, b) => a - b);
    return numbers;
  }, [detail]);

  const slotInfo = useCallback(
    (weekday: number, periodNo: number) =>
      (detail?.periods ?? []).find((period) => period.weekday === weekday && period.periodNo === periodNo) ?? null,
    [detail],
  );

  const entryAt = useCallback(
    (weekday: number, periodNo: number) =>
      (detail?.entries ?? []).find((entry) => entry.weekday === weekday && entry.periodNo === periodNo) ?? null,
    [detail],
  );

  const teachersInVersion = useMemo(
    () => [...new Set((detail?.entries ?? []).map((entry) => entry.teacherName).filter(Boolean))],
    [detail],
  );

  const hardConflicts = (detail?.conflicts ?? []).filter((conflict) => conflict.kind !== "section");
  const sectionConflicts = (detail?.conflicts ?? []).filter((conflict) => conflict.kind === "section");

  return (
    <div className="tm-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Manage Timetable</h1>
          <p>
            Every version of every week in one place. A published timetable is never rewritten - a change becomes a new
            version with its own dates, and the attendance already recorded stays exactly where it is.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={() => load()} type="button">
            <RefreshCw size={15} />Refresh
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
      <section className="tm-filters">
        <div className="tm-status-row">
          {STATUS_FILTERS.map((filter) => (
            <button
              className={status === filter.key ? "on" : ""}
              key={filter.key}
              onClick={() => setStatus(filter.key)}
              title={filter.hint}
              type="button"
            >
              {filter.label}
              <span>{counts[filter.key]}</span>
            </button>
          ))}
        </div>
        <div className="tm-filter-row">
          <label className="tm-search">
            <Search size={15} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search scope, date or note"
            />
          </label>
          <label>
            Campus
            <select value={campus} onChange={(event) => setCampus(event.target.value)}>
              <option value="">All campuses</option>
              {(data?.options.campuses ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Session
            <select value={session} onChange={(event) => setSession(event.target.value)}>
              <option value="">All sessions</option>
              {(data?.options.sessions ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Class
            <select value={classFilter} onChange={(event) => setClassFilter(event.target.value)}>
              <option value="">All classes</option>
              {(data?.options.classes ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {/* ---------------- view switch ---------------- */}
      <div className="tm-views">
        {(
          [
            { key: "grid", label: "Weekly grid", icon: Grid3x3 },
            { key: "class", label: "Class wise", icon: Layers },
            { key: "teacher", label: "Teacher wise", icon: Users },
            { key: "room", label: "Room wise", icon: DoorOpen },
          ] as { key: ViewMode; label: string; icon: typeof Grid3x3 }[]
        ).map((view) => {
          const Icon = view.icon;
          return (
            <button className={mode === view.key ? "on" : ""} key={view.key} onClick={() => setMode(view.key)} type="button">
              <Icon size={15} />
              {view.label}
            </button>
          );
        })}
      </div>

      {mode === "grid" ? (
        <div className="tm-layout">
          <aside className="tm-list">
            <div className="tm-list-head">
              <h2>Versions</h2>
              <span>
                {filtered.length} of {versions.length}
              </span>
            </div>
            {filtered.length ? (
              filtered.map((version) => (
                <button
                  className={`tm-version ${activeId === version.id ? "on" : ""} ${version.status.toLowerCase()}`}
                  key={version.id}
                  onClick={() => openDetail(version.id)}
                  type="button"
                >
                  <div className="tm-version-top">
                    <b>{version.className} - {version.sectionName}</b>
                    <span className={`tm-status ${version.status.toLowerCase()}`}>
                      {kindOf(version) === "current" ? "Current" : kindOf(version) === "future" ? "Future" : version.status}
                    </span>
                  </div>
                  <div className="tm-version-meta">
                    <span>
                      <CalendarClock size={12} />
                      {version.effectiveFrom ? `from ${version.effectiveFrom}` : "no start date"}
                    </span>
                    <span>v{version.versionNo}</span>
                    <span>{version.shift}</span>
                    <span>{version.teachingSlots} slots</span>
                  </div>
                </button>
              ))
            ) : (
              <div className="empty-state">No version matches this filter.</div>
            )}
          </aside>

          <div className="tm-main">
            {detail ? (
              <>
                <section className="tm-detail-head">
                  <div>
                    <h2>{detail.version.label}</h2>
                    <p>
                      {detail.version.campus} &middot; {detail.version.sessionName} &middot; version {detail.version.versionNo}
                      {detail.version.effectiveFrom ? (
                        <>
                          {" "}
                          &middot; <b>starts {detail.version.effectiveFrom}</b>
                          {detail.version.effectiveTo ? `, runs until ${detail.version.effectiveTo}` : ""}
                        </>
                      ) : (
                        " Ã‚Â· no start date yet"
                      )}
                    </p>
                  </div>
                  <div className="tm-detail-actions">
                    {detail.version.status === "Draft" ? (
                      <button className="btn secondary" onClick={editDraft} type="button">
                        <Pencil size={15} />Edit draft
                      </button>
                    ) : null}
                    <button className="btn secondary" onClick={() => setModal("clone")} type="button">
                      <Copy size={15} />Clone
                    </button>
                    <button className="btn secondary" onClick={() => setModal("substitute")} type="button">
                      <UserRound size={15} />Substitute teacher
                    </button>
                    {detail.version.status !== "Published" ? (
                      <button
                        className="btn primary"
                        disabled={hardConflicts.length > 0}
                        onClick={() => setModal("publish")}
                        type="button"
                      >
                        <Send size={15} />Publish
                      </button>
                    ) : null}
                    {detail.version.status !== "Archived" ? (
                      <button className="btn secondary" onClick={() => setModal("archive")} type="button">
                        <Archive size={15} />Archive
                      </button>
                    ) : null}
                    <button className="btn secondary" onClick={() => window.print()} type="button">
                      <Printer size={15} />Print
                    </button>
                  </div>
                </section>

                <div className="tm-banners">
                  {detail.version.status === "Published" ? (
                    <div className="tm-banner live">
                      <CheckCircle2 size={16} />
                      <span>
                        {detail.version.effectiveFrom && detail.version.effectiveFrom > today ? (
                          <>
                            This version goes live on <b>{detail.version.effectiveFrom}</b>. Until then the running
                            timetable stays in charge. Changing it means publishing a new version - the old one is
                            archived with its dates, never deleted.
                          </>
                        ) : (
                          <>
                            This version is live from <b>{detail.version.effectiveFrom || "an unknown date"}</b>. Changing
                            it means publishing a new version - the old one is archived with its dates, never deleted.
                          </>
                        )}
                      </span>
                    </div>
                  ) : null}
                  <div className="tm-banner info">
                    <Sparkles size={16} />
                    <span>{detail.attendance?.note}</span>
                  </div>
                  {hardConflicts.length ? (
                    <div className="tm-banner bad">
                      <CircleAlert size={16} />
                      <span>
                        {hardConflicts.length} booking conflict(s) on this version. Publishing is refused until they are
                        resolved.
                      </span>
                    </div>
                  ) : null}
                </div>

                <section className="tm-grid-card">
                  <div className="tm-grid-scroll">
                    <table className="tm-grid">
                      <thead>
                        <tr>
                          <th>Day</th>
                          {slotNumbers.map((periodNo) => {
                            const info = slotInfo(weekdays[0], periodNo);
                            return (
                              <th className={info?.kind === "Break" ? "break" : ""} key={periodNo}>
                                <b>{info?.periodLabel ?? `Period ${periodNo}`}</b>
                                <small>
                                  {info ? `${info.startTime} - ${info.endTime}` : ""}
                                </small>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {weekdays.map((weekday) => (
                          <tr key={weekday}>
                            <th className="tm-grid-day">{weekdayShort(weekday)}</th>
                            {slotNumbers.map((periodNo) => {
                              const info = slotInfo(weekday, periodNo);
                              if (info?.kind === "Break") {
                                return (
                                  <td className="tm-grid-break" key={periodNo}>
                                    <span>BREAK</span>
                                  </td>
                                );
                              }
                              const entry = entryAt(weekday, periodNo);
                              return (
                                <td key={periodNo}>
                                  {entry ? (
                                    <div className="tm-cell">
                                      <b>{entry.subjectName}</b>
                                      <small>{entry.teacherName || "No teacher"}</small>
                                      {entry.room ? <em>{entry.room}</em> : null}
                                    </div>
                                  ) : (
                                    <div className="tm-cell empty">
                                      <span>-</span>
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <div className="tm-bottom">
                  <section className="tm-panel">
                    <h3>
                      <Layers size={15} /> Required weekly periods
                    </h3>
                    {detail.coverage.length ? (
                      <ul className="tm-coverage">
                        {detail.coverage.map((row) => (
                          <li className={row.short > 0 ? "short" : ""} key={row.subjectName}>
                            <div>
                              <b>{row.subjectName}</b>
                              <span>
                                {row.scheduled} / {row.required || "-"}
                              </span>
                            </div>
                            <div className="tm-bar">
                              <i
                                style={{
                                  width: `${row.required ? Math.min(100, (row.scheduled / row.required) * 100) : 100}%`,
                                }}
                              />
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="tt-muted">No subject requirement recorded for this class.</p>
                    )}
                  </section>

                  <section className="tm-panel">
                    <h3>
                      <CalendarClock size={15} /> History
                    </h3>
                    <ul className="tm-log">
                      {(detail.log ?? []).map((entry, index) => (
                        <li key={`${entry.at}-${index}`}>
                          <b>{entry.action}</b>
                          <span>{entry.detail}</span>
                          <em>
                            {entry.actor} Ã‚Â· {entry.at}
                          </em>
                        </li>
                      ))}
                      {!(detail.log ?? []).length ? <li className="tt-muted">No history yet.</li> : null}
                    </ul>
                  </section>
                </div>
              </>
            ) : (
              <div className="empty-state">{loading ? "Loading the weekÃ¢â‚¬Â¦" : "Pick a version to see its week."}</div>
            )}
          </div>
        </div>
      ) : null}

      {/* ---------------- class wise ---------------- */}
      {mode === "class" ? (
        <section className="records-table-card">
          <div className="ar-table-head">
            <div>
              <h2>Class wise</h2>
              <p>Every live section with the week it runs and when that week started.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>Class</th>
                  <th>Section</th>
                  <th>Shift</th>
                  <th>Days</th>
                  <th>Periods</th>
                  <th>Subjects</th>
                  <th>Teachers</th>
                  <th>Rooms</th>
                  <th>Starts on</th>
                </tr>
              </thead>
              <tbody>
                {classRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.className}</td>
                    <td>{row.sectionName}</td>
                    <td>{row.shift}</td>
                    <td className="ar-right">{row.days}</td>
                    <td className="ar-right">{row.periods}</td>
                    <td>{row.subjects.join(", ") || "-"}</td>
                    <td>{row.teachers.join(", ") || "-"}</td>
                    <td>{row.rooms.join(", ") || "-"}</td>
                    <td>
                      <span className="ar-chip ar-green">{row.startsOn || "not set"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------------- teacher wise ---------------- */}
      {mode === "teacher" ? (
        <section className="records-table-card">
          <div className="ar-table-head">
            <div>
              <h2>Teacher wise</h2>
              <p>How much of the week each teacher carries, and where.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>Teacher</th>
                  <th>Periods / week</th>
                  <th>Days</th>
                  <th>Classes</th>
                  <th>Subjects</th>
                </tr>
              </thead>
              <tbody>
                {teacherRows.map((row) => (
                  <tr key={row.teacher}>
                    <td>
                      <b>{row.teacher}</b>
                    </td>
                    <td className="ar-right">{row.periods}</td>
                    <td className="ar-right">{row.days}</td>
                    <td>{row.classes.join(", ") || "-"}</td>
                    <td>{row.subjects.join(", ") || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------------- room wise ---------------- */}
      {mode === "room" ? (
        <section className="records-table-card">
          <div className="ar-table-head">
            <div>
              <h2>Room wise</h2>
              <p>How hard each room is working, and who is in it.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>Room</th>
                  <th>Periods / week</th>
                  <th>Days</th>
                  <th>Used by</th>
                </tr>
              </thead>
              <tbody>
                {roomRows.map((row) => (
                  <tr key={row.room}>
                    <td>
                      <b>{row.room}</b>
                    </td>
                    <td className="ar-right">{row.periods}</td>
                    <td className="ar-right">{row.days}</td>
                    <td>{row.classes.join(", ") || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* ---------------- modals ---------------- */}
      {modal === "clone" && detail ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Clone timetable">
            <h2>Clone this timetable</h2>
            <p className="ar-conflict-line">
              A copy of {detail.version.label} becomes a new DRAFT with the next version number. Nothing goes live until
              you publish it, and the live version keeps running meanwhile.
            </p>
            <div className="tt-grid-3">
              <label>
                New start date
                <input
                  type="date"
                  value={form.fromDate}
                  onChange={(event) => setForm((current) => ({ ...current, fromDate: event.target.value }))}
                />
              </label>
              <label>
                New end date
                <input
                  type="date"
                  value={form.toDate}
                  onChange={(event) => setForm((current) => ({ ...current, toDate: event.target.value }))}
                />
              </label>
              <label>
                Note
                <input
                  value={form.notes}
                  onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                  placeholder="Optional"
                />
              </label>
            </div>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setModal(null)} type="button">
                Cancel
              </button>
              <button
                className="btn primary"
                disabled={working}
                onClick={() =>
                  runAction("clone", {
                    effectiveFrom: form.fromDate,
                    effectiveTo: form.toDate,
                    notes: form.notes,
                  })
                }
                type="button"
              >
                {working ? <Loader2 size={15} /> : <Copy size={15} />}Create the draft
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {modal === "substitute" && detail ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Substitute teacher">
            <h2>Substitute a teacher</h2>
            <p className="ar-conflict-line">
              The substitution is saved as a new DRAFT version with its own start date, so the week that has already run
              - and the attendance recorded against it - is left untouched.
            </p>
            <div className="tt-grid-3">
              <label>
                Teacher being replaced
                <select
                  value={form.teacherFrom}
                  onChange={(event) => setForm((current) => ({ ...current, teacherFrom: event.target.value }))}
                >
                  <option value="">Select teacher</option>
                  {teachersInVersion.map((teacher) => (
                    <option key={teacher} value={teacher}>
                      {teacher}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Replacement teacher
                <input
                  list="tm-teachers"
                  value={form.teacherTo}
                  onChange={(event) => setForm((current) => ({ ...current, teacherTo: event.target.value }))}
                  placeholder="Teacher name"
                />
              </label>
              <label>
                From
                <input
                  type="date"
                  value={form.fromDate}
                  onChange={(event) => setForm((current) => ({ ...current, fromDate: event.target.value }))}
                />
              </label>
              <label>
                To
                <input
                  type="date"
                  value={form.toDate}
                  onChange={(event) => setForm((current) => ({ ...current, toDate: event.target.value }))}
                />
              </label>
            </div>
            <datalist id="tm-teachers">
              {(data?.options.teachers ?? []).map((teacher) => (
                <option key={teacher} value={teacher} />
              ))}
            </datalist>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setModal(null)} type="button">
                Cancel
              </button>
              <button
                className="btn primary"
                disabled={working}
                onClick={() =>
                  runAction("substitute-teacher", {
                    teacherFrom: form.teacherFrom,
                    teacherTo: form.teacherTo,
                    effectiveFrom: form.fromDate,
                    effectiveTo: form.toDate,
                  })
                }
                type="button"
              >
                {working ? <Loader2 size={15} /> : <UserRound size={15} />}Save as a new draft
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {modal === "publish" && detail ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Publish timetable">
            <h2>Publish this version</h2>
            <p className="ar-conflict-line">
              {detail.version.className} - {detail.version.sectionName} ({detail.version.shift}) becomes live from{" "}
              <b>{detail.version.effectiveFrom || "no start date"}</b>
              {detail.version.effectiveTo ? ` until ${detail.version.effectiveTo}` : ""}. Any other published version for
              the same scope is archived with its dates intact.
            </p>
            {hardConflicts.length ? (
              <div className="notice ar-notice-error">
                <AlertTriangle size={16} />
                {hardConflicts.length} booking conflict(s) must be resolved first.
              </div>
            ) : null}
            {sectionConflicts.length ? (
              <div className="notice ar-notice-info">
                <CircleAlert size={16} />
                This section already has a live timetable over these dates. Publishing supersedes it.
              </div>
            ) : null}
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setModal(null)} type="button">
                Cancel
              </button>
              <button
                className="btn primary"
                disabled={working || hardConflicts.length > 0}
                onClick={() => publish(sectionConflicts.length > 0)}
                type="button"
              >
                {working ? <Loader2 size={15} /> : <Send size={15} />}
                {sectionConflicts.length ? "Publish and supersede" : "Publish"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {modal === "archive" && detail ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Archive timetable">
            <h2>Archive this version</h2>
            <p className="ar-conflict-line">
              {detail.version.label} will stop being live. It is archived, not deleted: its dates, its entries and its
              history stay readable, and the attendance already recorded against it is untouched.
            </p>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setModal(null)} type="button">
                Cancel
              </button>
              <button className="btn primary" disabled={working} onClick={() => runAction("archive")} type="button">
                {working ? <Loader2 size={15} /> : <Archive size={15} />}Archive
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
