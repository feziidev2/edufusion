"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  Eye,
  Grid3x3,
  List,
  Lock,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import Link from "next/link";
import type { PageSpec } from "@/lib/data";
import { EVENT_TYPES, EVENT_TYPE_TONE, api } from "@/lib/events";

/**
 * View Calendar (PRD module 16, reading half).
 *
 * The same week read three ways - a month, a week and a list - over the
 * same filtered set, with the details of any event one click away.
 *
 * WHAT THIS SCREEN IS CAREFUL ABOUT
 *
 * - A PARENT sees only what concerns their children: published events,
 *   public events, and the ones that touch their own classes. The filter
 *   lives in the API, so a hidden event is never sent to the browser.
 *   Staff can flip the "parent view" to see exactly what a parent would
 *   get, which is the only honest way to check that rule.
 *
 * - A DAY IS A DOOR FOR STAFF. Clicking a date opens the add form with
 *   that date filled in. A parent never gets the door.
 *
 * - STAFF-ONLY EVENTS NEVER LEAVE IN AN EXPORT. The CSV and the calendar
 *   file both drop them, whoever downloads them.
 *
 * - EVERY EVENT POINTS AT THE WEEK IT BELONGS TO. The related timetable
 *   of the class it touches opens in one click, and so does the exam
 *   schedule.
 */

type CalendarEvent = {
  id: number;
  title: string;
  eventType: string;
  startsOn: string;
  endsOn: string;
  allDay: number;
  startTime: string;
  endTime: string;
  campus: string;
  audience: string;
  audienceValue: string;
  visibility: string;
  status: string;
  location: string;
  description: string;
  publishedAt: string;
  classes: { className: string; sections: string[] }[];
};

type Timetable = {
  id: number;
  className: string;
  sectionName: string;
  shift: string;
  sessionName: string;
  effectiveFrom: string;
  effectiveTo: string;
  versionNo: number;
};

type Payload = {
  view: string;
  anchor: string;
  from: string;
  to: string;
  windowFrom: string;
  windowTo: string;
  role: string;
  parentView: boolean;
  canAdd: boolean;
  events: CalendarEvent[];
  days: Record<string, number[]>;
  options: { campuses: string[]; classes: string[]; types: readonly string[] };
  parents: { id: number; name: string; status: string; children: number }[];
  timetables: Timetable[];
  counts: { total: number; holidays: number; exams: number; private: number; published: number };
  childClasses: { className: string; sectionName: string }[];
};

type ViewMode = "month" | "week" | "list";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00`);
  date.setDate(date.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addMonths(iso: string, months: number): string {
  const date = new Date(`${iso.slice(0, 7)}-01T00:00:00`);
  date.setMonth(date.getMonth() + months);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const monthLabel = (iso: string) => {
  const [year, month] = iso.split("-").map(Number);
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[month - 1]} ${year}`;
};

const dayNumber = (iso: string) => Number(iso.slice(8, 10));

const shortDate = (iso: string) => {
  if (!iso) return "";
  const [year, month, day] = iso.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${day} ${names[Number(month) - 1]} ${year.slice(2)}`;
};

export default function CalendarView({ page }: { page: PageSpec }) {
  const router = useRouter();
  const [view, setView] = useState<ViewMode>("month");
  const [anchor, setAnchor] = useState(todayIso());
  const [campus, setCampus] = useState("");
  const [className, setClassName] = useState("");
  const [eventType, setEventType] = useState("");
  const [search, setSearch] = useState("");
  const [parentPreview, setParentPreview] = useState(false);
  const [parentId, setParentId] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [error, setError] = useState("");

  const queryString = useCallback(() => {
    const params = new URLSearchParams();
    params.set("view", view);
    params.set("anchor", anchor);
    if (campus) params.set("campus", campus);
    if (className) params.set("className", className);
    if (eventType) params.set("eventType", eventType);
    if (search.trim()) params.set("search", search.trim());
    if (parentPreview) {
      params.set("audience", "parent");
      if (parentId) params.set("parentId", parentId);
    }
    return params.toString();
  }, [view, anchor, campus, className, eventType, search, parentPreview, parentId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const payload = (await api(`/api/calendar?${queryString()}`)) as Payload;
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The calendar could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    let active = true;
    api(`/api/calendar?${queryString()}`)
      .then((payload) => {
        if (!active) return;
        setData(payload as Payload);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "The calendar could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [queryString]);

  const events = useMemo(() => data?.events ?? [], [data]);
  const byId = useMemo(() => {
    const map = new Map<number, CalendarEvent>();
    for (const event of events) map.set(Number(event.id), event);
    return map;
  }, [events]);

  const selected = selectedId ? byId.get(selectedId) ?? null : null;

  /** The month grid, Monday first. */
  const monthWeeks = useMemo(() => {
    if (!data) return [];
    const weeks: { iso: string; inMonth: boolean }[][] = [];
    let cursor = data.windowFrom;
    const first = new Date(`${data.windowFrom}T00:00:00`);
    const offset = (first.getDay() + 6) % 7;
    cursor = addDays(data.windowFrom, -offset);
    const lastDay = new Date(`${data.windowTo}T00:00:00`);
    const total = Math.ceil((lastDay.getTime() - new Date(`${cursor}T00:00:00`).getTime()) / 86400000) + 1;
    for (let index = 0; index < total; index += 7) {
      const week: { iso: string; inMonth: boolean }[] = [];
      for (let day = 0; day < 7; day += 1) {
        const iso = addDays(cursor, index + day);
        week.push({ iso, inMonth: iso.slice(0, 7) === anchor.slice(0, 7) });
      }
      weeks.push(week);
    }
    return weeks;
  }, [data, anchor]);

  const weekDays = useMemo(() => {
    if (!data) return [];
    const days: string[] = [];
    let cursor = data.from;
    for (let index = 0; index < 7; index += 1) {
      days.push(cursor);
      cursor = addDays(cursor, 1);
    }
    return days;
  }, [data]);

  const eventsOn = useCallback(
    (iso: string) => (data?.days?.[iso] ?? []).map((id) => byId.get(id)).filter(Boolean) as CalendarEvent[],
    [data, byId],
  );

  const relatedTimetables = useMemo(() => {
    if (!selected || !data) return [];
    const names = new Set(selected.classes.map((entry) => entry.className));
    if (selected.audienceValue) names.add(selected.audienceValue);
    return (data.timetables ?? []).filter((timetable) => names.has(timetable.className));
  }, [selected, data]);

  const exportUrl = (kind: "csv" | "ics") => {
    const params = new URLSearchParams(queryString());
    params.set("export", kind);
    return `/api/calendar?${params.toString()}`;
  };

  const addOn = (iso: string) => {
    router.push(`/academics/calendar/new?date=${iso}`);
  };

  const isToday = (iso: string) => iso === todayIso();
  const isParent = data?.parentView ?? false;

  return (
    <div className="cal-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>View Calendar</h1>
          <p>
            Holidays, exams, meetings and activities in one place - as a month, a week or a list. Every event opens the
            week it belongs to and the exam schedule beside it.
          </p>
        </div>
        <div className="head-actions">
          {data?.canAdd ? (
            <button className="btn primary" onClick={() => addOn(todayIso())} type="button">
              <Plus size={15} />Add event
            </button>
          ) : null}
          <a className="btn secondary" href={exportUrl("csv")}>
            <Download size={15} />Export CSV
          </a>
          <a className="btn secondary" href={exportUrl("ics")}>
            <Download size={15} />Calendar file
          </a>
          <button className="btn secondary" onClick={() => load()} type="button">
            <RefreshCw size={15} />Refresh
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

      {isParent ? (
        <div className="cal-banner parent">
          <Eye size={16} />
          <span>
            <b>Parent view.</b> Only published events that concern your own children are shown, and private staff events
            are never included - not on screen, and not in an export.
          </span>
        </div>
      ) : null}

      {data && data.counts.private > 0 && !isParent ? (
        <div className="cal-banner staff">
          <Lock size={16} />
          <span>
            {data.counts.private} staff-only event(s) on screen. They are left out of every export, so a private staff
            event cannot leave through a downloaded file.
          </span>
        </div>
      ) : null}

      {/* ---------------- toolbar ---------------- */}
      <section className="cal-toolbar">
        <div className="cal-views">
          {(
            [
              { key: "month", label: "Month", icon: Grid3x3 },
              { key: "week", label: "Week", icon: CalendarDays },
              { key: "list", label: "List", icon: List },
            ] as { key: ViewMode; label: string; icon: typeof Grid3x3 }[]
          ).map((entry) => {
            const Icon = entry.icon;
            return (
              <button className={view === entry.key ? "on" : ""} key={entry.key} onClick={() => setView(entry.key)} type="button">
                <Icon size={15} />
                {entry.label}
              </button>
            );
          })}
        </div>

        <div className="cal-nav">
          <button className="cal-nav-btn" onClick={() => setAnchor(view === "month" ? addMonths(anchor, -1) : addDays(anchor, -7))} type="button">
            <ChevronLeft size={16} />
          </button>
          <b>{view === "month" ? monthLabel(anchor) : `${shortDate(data?.from ?? anchor)} - ${shortDate(data?.to ?? anchor)}`}</b>
          <button className="cal-nav-btn" onClick={() => setAnchor(view === "month" ? addMonths(anchor, 1) : addDays(anchor, 7))} type="button">
            <ChevronRight size={16} />
          </button>
          <button className="btn secondary" onClick={() => setAnchor(todayIso())} type="button">
            Today
          </button>
        </div>

        <div className="cal-filters">
          <label className="cal-search">
            <Search size={15} />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search events" />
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
            Class
            <select value={className} onChange={(event) => setClassName(event.target.value)}>
              <option value="">All classes</option>
              {(data?.options.classes ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Event type
            <select value={eventType} onChange={(event) => setEventType(event.target.value)}>
              <option value="">All types</option>
              {EVENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>
          {data && data.role !== "parent" ? (
            <label className="cal-toggle">
              <input type="checkbox" checked={parentPreview} onChange={(event) => setParentPreview(event.target.checked)} />
              <span>Parent view</span>
            </label>
          ) : null}
          {data && data.role !== "parent" && parentPreview ? (
            <label>
              Guardian
              <select value={parentId} onChange={(event) => setParentId(event.target.value)}>
                <option value="">Any guardian</option>
                {(data.parents ?? []).map((parent) => (
                  <option key={parent.id} value={parent.id}>
                    {parent.name} ({parent.children} child{parent.children === 1 ? "" : "ren"})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </section>

      <section className="cal-stats">
        {loading ? <span className="cal-loading">Loading the calendarâ€¦</span> : null}
        {[
          { label: "Events", value: data?.counts.total ?? 0, tone: "blue" },
          { label: "Holidays", value: data?.counts.holidays ?? 0, tone: "red" },
          { label: "Exams", value: data?.counts.exams ?? 0, tone: "purple" },
          { label: "Published", value: data?.counts.published ?? 0, tone: "green" },
          { label: "Staff only", value: data?.counts.private ?? 0, tone: "orange" },
        ].map((stat) => (
          <div className={`cal-stat ${stat.tone}`} key={stat.label}>
            <b>{stat.value}</b>
            <span>{stat.label}</span>
          </div>
        ))}
      </section>

      <div className="cal-layout">
        {/* ---------------- the calendar ---------------- */}
        <div className="cal-main">
          {view === "month" ? (
            <section className="cal-month">
              <div className="cal-week-head">
                {WEEKDAYS.map((day) => (
                  <span key={day}>{day}</span>
                ))}
              </div>
              <div className="cal-month-body">
                {monthWeeks.map((week, weekIndex) => (
                  <div className="cal-week-row" key={`week-${weekIndex}`}>
                    {week.map((day) => {
                      const dayEvents = eventsOn(day.iso);
                      return (
                        <div className={`cal-day ${day.inMonth ? "" : "out"} ${isToday(day.iso) ? "today" : ""}`} key={day.iso}>
                          <div className="cal-day-head">
                            <b>{dayNumber(day.iso)}</b>
                            {data?.canAdd ? (
                              <button className="cal-day-add" onClick={() => addOn(day.iso)} title="Add an event on this day" type="button">
                                <Plus size={13} />
                              </button>
                            ) : null}
                          </div>
                          <div className="cal-day-events">
                            {dayEvents.map((event) => (
                              <button
                                className={`cal-chip ${EVENT_TYPE_TONE[event.eventType] ?? "gray"} ${event.visibility === "Staff Only" ? "private" : ""}`}
                                key={event.id}
                                onClick={() => setSelectedId(event.id)}
                                type="button"
                              >
                                {event.visibility === "Staff Only" ? <Lock size={10} /> : null}
                                {event.allDay ? "" : `${event.startTime} `}
                                {event.title}
                              </button>
                            ))}
                            {dayEvents.length > 3 ? <span className="cal-more">+{dayEvents.length - 3} more</span> : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {view === "week" ? (
            <section className="cal-week">
              {weekDays.map((iso) => {
                const dayEvents = eventsOn(iso);
                return (
                  <div className={`cal-week-col ${isToday(iso) ? "today" : ""}`} key={iso}>
                    <header>
                      <b>{WEEKDAYS[(new Date(`${iso}T00:00:00`).getDay() + 6) % 7]}</b>
                      <span>{dayNumber(iso)}</span>
                      {data?.canAdd ? (
                        <button className="cal-day-add" onClick={() => addOn(iso)} title="Add an event" type="button">
                          <Plus size={12} />
                        </button>
                      ) : null}
                    </header>
                    <div className="cal-week-events">
                      {dayEvents.map((event) => (
                        <button
                          className={`cal-event ${EVENT_TYPE_TONE[event.eventType] ?? "gray"} ${event.visibility === "Staff Only" ? "private" : ""}`}
                          key={event.id}
                          onClick={() => setSelectedId(event.id)}
                          type="button"
                        >
                          <b>{event.title}</b>
                          <span>
                            {event.allDay ? "All day" : `${event.startTime} - ${event.endTime}`} Ã‚Â· {event.campus}
                          </span>
                          {event.visibility === "Staff Only" ? <em>Staff only</em> : null}
                        </button>
                      ))}
                      {!dayEvents.length ? <p className="cal-empty-day">Nothing on this day.</p> : null}
                    </div>
                  </div>
                );
              })}
            </section>
          ) : null}

          {view === "list" ? (
            <section className="records-table-card">
              <div className="table-wrap">
                <table className="ar-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Event</th>
                      <th>Type</th>
                      <th>Campus</th>
                      <th>Audience</th>
                      <th>Classes</th>
                      <th>Status</th>
                      <th>Visibility</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((event) => (
                      <tr key={event.id} onClick={() => setSelectedId(event.id)} className="cal-row">
                        <td>
                          {shortDate(event.startsOn)}
                          {event.endsOn !== event.startsOn ? ` - ${shortDate(event.endsOn)}` : ""}
                        </td>
                        <td>
                          <b>{event.title}</b>
                        </td>
                        <td>
                          <span className={`ar-chip ar-${EVENT_TYPE_TONE[event.eventType] ?? "gray"}`}>{event.eventType}</span>
                        </td>
                        <td>{event.campus}</td>
                        <td>{event.audience}</td>
                        <td>{event.classes.map((entry) => entry.className).join(", ") || "-"}</td>
                        <td>
                          <span className="ar-chip ar-gray">{event.status}</span>
                        </td>
                        <td>
                          {event.visibility === "Staff Only" ? (
                            <span className="ar-chip ar-orange">
                              <Lock size={10} /> Staff only
                            </span>
                          ) : (
                            <span className="ar-chip ar-green">Public</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!events.length ? <div className="empty-state">No event matches these filters.</div> : null}
            </section>
          ) : null}
        </div>

        {/* ---------------- details ---------------- */}
        <aside className={`cal-detail ${selected ? "open" : ""}`}>
          {selected ? (
            <>
              <header>
                <div>
                  <span className={`ar-chip ar-${EVENT_TYPE_TONE[selected.eventType] ?? "gray"}`}>{selected.eventType}</span>
                  <span className="ar-chip ar-gray">{selected.status}</span>
                  {selected.visibility === "Staff Only" ? (
                    <span className="ar-chip ar-orange">
                      <Lock size={10} /> Staff only
                    </span>
                  ) : null}
                </div>
                <button className="tt-icon-btn" onClick={() => setSelectedId(null)} title="Close" type="button">
                  <X size={16} />
                </button>
              </header>

              <h2>{selected.title}</h2>
              <dl>
                <div>
                  <dt>Date</dt>
                  <dd>
                    {shortDate(selected.startsOn)}
                    {selected.endsOn !== selected.startsOn ? ` to ${shortDate(selected.endsOn)}` : ""}
                  </dd>
                </div>
                <div>
                  <dt>Time</dt>
                  <dd>{selected.allDay ? "All day" : `${selected.startTime} - ${selected.endTime}`}</dd>
                </div>
                <div>
                  <dt>Campus</dt>
                  <dd>{selected.campus}</dd>
                </div>
                <div>
                  <dt>Audience</dt>
                  <dd>
                    {selected.audience}
                    {selected.audienceValue ? ` - ${selected.audienceValue}` : ""}
                  </dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{selected.location || "-"}</dd>
                </div>
                {selected.classes.length ? (
                  <div>
                    <dt>Classes</dt>
                    <dd>
                      {selected.classes
                        .map((entry) => `${entry.className}${entry.sections.length ? ` (${entry.sections.join(", ")})` : ""}`)
                        .join(", ")}
                    </dd>
                  </div>
                ) : null}
              </dl>

              {selected.description ? <p className="cal-detail-text">{selected.description}</p> : null}

              <div className="cal-related">
                <h3>
                  <ClipboardList size={15} /> Related
                </h3>
                {relatedTimetables.length ? (
                  relatedTimetables.map((timetable) => (
                    <a
                      className="cal-related-link"
                      key={timetable.id}
                      href={`/academics/timetable?class=${encodeURIComponent(timetable.className)}`}
                    >
                      <b>
                        Timetable: {timetable.className} - {timetable.sectionName}
                      </b>
                      <span>
                        {timetable.shift} Ã‚Â· live from {timetable.effectiveFrom || "not set"} Ã‚Â· v{timetable.versionNo}
                      </span>
                    </a>
                  ))
                ) : (
                  <p className="cal-muted">No published timetable for this scope yet.</p>
                )}
                {selected.eventType === "Exam" ? (
                  <Link className="cal-related-link" href="/examinations">
                    <b>Open the exam schedule</b>
                    <span>Examination planner, marks and results for this session</span>
                  </Link>
                ) : null}
              </div>

              {data?.canAdd ? (
                <div className="cal-detail-actions">
                  <a className="btn secondary" href={`/academics/calendar/new?id=${selected.id}`}>
                    <Eye size={15} />Open in Add / Manage
                  </a>
                </div>
              ) : null}
            </>
          ) : (
            <div className="cal-detail-empty">
              <CalendarDays size={26} />
              <p>Pick an event to see its details, the classes it touches and the week it belongs to.</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
