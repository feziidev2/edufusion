"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  ClipboardCheck,
  Copy,
  Eye,
  Loader2,
  Megaphone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  AUDIENCES,
  EVENT_TYPES,
  EVENT_TYPE_TONE,
  EVENT_VISIBILITIES,
  api,
  emptyEvent,
  validateEvent,
  type Audience,
  type EventDraft,
  type EventStatus,
  type EventType,
  type EventVisibility,
} from "@/lib/events";

/**
 * Add / Manage Events (PRD module 16, Academic & Holiday Calendar).
 *
 * The PRD gives the flow in one line:
 *
 *   create -> date overlap and affected classes preview -> approve/publish
 *          -> audience notify
 *
 * so the screen is that flow, in that order, and every step shows what
 * the next step will do before it is allowed to happen.
 *
 * TWO THINGS THIS SCREEN IS CAREFUL ABOUT
 *
 * 1. PUBLISHING A HOLIDAY MOVES THE ATTENDANCE SCHEDULE, and only the
 *    schedule. A unit that already carries a finalized attendance record
 *    is never rewritten - the preview says how many are "kept" and why,
 *    and the publish reports it back.
 *
 * 2. THE AUDIENCE IS NOTIFIED LAST, and the message is previewed before
 *    it is queued. A cancellation can notify too, and it goes through the
 *    same preview.
 */

type EventRow = {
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
  workingDayOverride: number;
  location: string;
  description: string;
  status: string;
  notifyAudience: number;
  notificationTitle: string;
  notificationBody: string;
  approvedAt: string;
  approvedBy: string;
  publishedAt: string;
  publishedBy: string;
  cancelledAt: string;
  cancelledBy: string;
  cancelReason: string;
  createdBy: string;
  createdAt: string;
};

type Overlap = {
  eventId: number;
  title: string;
  eventType: string;
  status: string;
  startsOn: string;
  endsOn: string;
  campus: string;
  audience: string;
  kind: string;
  acknowledged: boolean;
};

type Preview = {
  overlaps: Overlap[];
  affectedClasses: { className: string; sections: string[]; direct: boolean }[];
  attendance: { total: number; markedHoliday: number; keptWorkingDay: number; keptFinalized: number };
  attendanceRows: {
    id: number;
    personType: string;
    personName: string;
    className: string;
    sectionName: string;
    unitDate: string;
    action: string;
    note: string;
  }[];
  notification: { title: string; body: string; recipients: number; channels: string[]; audience: string };
  audienceCounts: { students: number; parents: number; staff: number; classes: number; sections: number };
};

type Options = {
  campuses: string[];
  eventTypes: readonly string[];
  audiences: readonly string[];
  classes: { className: string; sections: string[] }[];
};

type Payload = {
  events: EventRow[];
  summary: { total: number; draft: number; approved: number; published: number; cancelled: number; holidays: number };
  options: Options;
  canManage: boolean;
};

type Detail = {
  event: EventRow;
  scopes?: { className: string; sections: string[] }[];
  preview: Preview;
  log: { action: string; detail: string; actor: string; at: string }[];
  impacts: { personType: string; personName: string; className: string; sectionName: string; unitDate: string; action: string; note: string }[];
  notifications: { channel: string; audience: string; recipients: number; title: string; body: string; status: string; actor: string; at: string }[];
};

type ScopeEntry = { className: string; sections: string[] };

const STATUS_FILTERS = ["All", "Draft", "Approved", "Published", "Cancelled"] as const;

export default function AcademicEventsView({ page }: { page: PageSpec }) {
  const searchParams = useSearchParams();
  const openEventId = searchParams.get("id");
  const startDate = searchParams.get("date");
  const [data, setData] = useState<Payload | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [draft, setDraft] = useState<EventDraft>(emptyEvent());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [statusFilter, setStatusFilter] = useState<(typeof STATUS_FILTERS)[number]>("All");
  const [typeFilter, setTypeFilter] = useState("");
  const [campusFilter, setCampusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<"affected" | "unaffected" | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelNotify, setCancelNotify] = useState(false);
  const [notifyPreview, setNotifyPreview] = useState<Preview["notification"] | null>(null);

  useEffect(() => {
    let active = true;
    api("/api/events")
      .then((payload) => {
        if (!active) return;
        const result = payload as Payload;
        setData(result);
        setDraft((current) => ({
          ...current,
          campus: current.campus || result.options.campuses[0] || "",
          // A day picked on the calendar arrives as ?date= and opens the form
          // on that day.
          startsOn: current.startsOn || startDate || "",
          endsOn: current.endsOn || startDate || "",
          // A new event starts from the audience: "All" means every class is
          // affected until the admin drags some out.
          affectedScopes: current.affectedScopes.length
            ? current.affectedScopes
            : result.options.classes.map((entry) => ({ className: entry.className, sections: [...entry.sections] })),
        }));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Calendar events could not be loaded.");
      })
    return () => {
      active = false;
    };
  }, [startDate]);

  const events = useMemo(() => data?.events ?? [], [data]);
  const options = data?.options;



  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return events.filter((event) => {
      if (statusFilter !== "All" && event.status !== statusFilter) return false;
      if (typeFilter && event.eventType !== typeFilter) return false;
      if (campusFilter && event.campus !== campusFilter) return false;
      if (!term) return true;
      return `${event.title} ${event.eventType} ${event.campus} ${event.audience} ${event.location} ${event.description}`
        .toLowerCase()
        .includes(term);
    });
  }, [events, statusFilter, typeFilter, campusFilter, search]);

  const setField = (key: keyof EventDraft, value: string | boolean) =>
    setDraft((current) => ({ ...current, [key]: value as never }));

  /* ---------------------------------------------------------------- *
   * The class scope: two columns, drag and drop.
   *
   * "Without affected classes" holds every class. "Affected classes"
   * holds the ones this event touches. A class is moved by dragging it
   * across, and a section can be moved on its own when a class needs
   * only part of itself.
   * ---------------------------------------------------------------- */
  const classTree = useMemo(() => options?.classes ?? [], [options]);

  const affectedScopes = useMemo(() => draft.affectedScopes ?? [], [draft.affectedScopes]);

  const unaffectedClasses = useMemo(
    () => classTree.filter((entry) => !affectedScopes.some((scope) => scope.className === entry.className)),
    [classTree, affectedScopes],
  );

  const affectedClasses = useMemo(
    () =>
      affectedScopes
        .map((scope) => {
          const found = classTree.find((entry) => entry.className === scope.className);
          return {
            className: scope.className,
            sections: scope.sections.length ? scope.sections : (found?.sections ?? []),
          };
        })
        .sort((a, b) => a.className.localeCompare(b.className)),
    [affectedScopes, classTree],
  );

  const setScopes = (scopes: ScopeEntry[]) => setDraft((current) => ({ ...current, affectedScopes: scopes }));

  /** Move a whole class into the affected column. */
  const markAffected = (className: string) => {
    const found = classTree.find((entry) => entry.className === className);
    setScopes([...affectedScopes.filter((scope) => scope.className !== className), { className, sections: [...(found?.sections ?? [])] }]);
  };

  /** Move a whole class out of the affected column. */
  const markUnaffected = (className: string) =>
    setScopes(affectedScopes.filter((scope) => scope.className !== className));

  /** Move one section of an affected class. */
  const toggleSection = (className: string, section: string) => {
    const found = classTree.find((entry) => entry.className === className);
    const allSections = found?.sections ?? [];
    const current = affectedScopes.find((scope) => scope.className === className);
    const currentSections = current?.sections.length ? current.sections : allSections;
    const next = currentSections.includes(section)
      ? currentSections.filter((value) => value !== section)
      : [...currentSections, section];
    if (!next.length) {
      markUnaffected(className);
      return;
    }
    setScopes(
      affectedScopes.map((scope) => (scope.className === className ? { className, sections: next } : scope)),
    );
  };

  const moveAll = () =>
    setScopes(
      classTree.map((entry) => ({ className: entry.className, sections: [...entry.sections] })),
    );
  const moveNone = () => setScopes([]);

  /**
   * The audience dropdown sets the starting point; the drag and drop
   * then narrows it. Choosing "All" puts every class in the affected
   * column, and choosing a class or a section starts from just that one.
   */
  const scopeForAudience = useCallback(
    (audience: Audience, value: string): ScopeEntry[] => {
      if (audience === "All") {
        return classTree.map((entry) => ({ className: entry.className, sections: [...entry.sections] }));
      }
      if (audience === "Class" && value) {
        const found = classTree.find((entry) => entry.className === value);
        return [{ className: value, sections: [...(found?.sections ?? [])] }];
      }
      if (audience === "Section" && value) {
        const found = classTree.find((entry) => entry.sections.includes(value));
        return found ? [{ className: found.className, sections: [value] }] : [];
      }
      return [];
    },
    [classTree],
  );

  const applyAudience = (audience: Audience, value: string) => {
    setDraft((current) => ({
      ...current,
      audience,
      audienceValue: value,
      affectedScopes: scopeForAudience(audience, value),
    }));
  };

  const openEvent = async (id: number) => {
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api(`/api/events?id=${id}`)) as Detail;
      setDetail(result);
      setPreview(result.preview);
      setEditingId(id);
      setDraft({
        id: result.event.id,
        title: result.event.title,
        eventType: result.event.eventType as EventType,
        startsOn: result.event.startsOn,
        endsOn: result.event.endsOn,
        allDay: Number(result.event.allDay) === 1,
        startTime: result.event.startTime || "08:00",
        endTime: result.event.endTime || "16:00",
        campus: result.event.campus,
        audience: result.event.audience as Audience,
        audienceValue: result.event.audienceValue,
        visibility: (result.event.visibility as EventVisibility) ?? "Public",
        // An event whose scope was never decided on the screen falls back to
        // its audience, so the two columns start where the preview does.
        affectedScopes: result.scopes?.length
          ? result.scopes
          : scopeForAudience(result.event.audience as Audience, result.event.audienceValue),
        workingDayOverride: Number(result.event.workingDayOverride) === 1,
        location: result.event.location,
        description: result.event.description,
        notifyAudience: Number(result.event.notifyAudience) === 1,
        notificationTitle: result.event.notificationTitle,
        notificationBody: result.event.notificationBody,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That event could not be loaded.");
    } finally {
      setWorking(false);
    }
  };

  // "Open in Add / Manage" and "add an event on this day" arrive as query
  // parameters, so the form opens ready to use.
  useEffect(() => {
    if (!openEventId) return;
    const id = Number(openEventId);
    if (!id) return;
    void Promise.resolve().then(() => openEvent(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openEventId]);
  const resetForm = () => {
    setEditingId(null);
    setDetail(null);
    setPreview(null);
    setErrors([]);
    setDraft({ ...emptyEvent(), campus: options?.campuses[0] ?? "" });
  };

  /** The live preview: overlaps, affected classes, attendance, notification. */
  const runPreview = useCallback(async () => {
    const problems = validateEvent(draft);
    setErrors(problems);
    if (problems.length) {
      setPreview(null);
      return false;
    }
    try {
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "preview", ...draft }),
      })) as { preview: Preview };
      setPreview(result.preview);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The preview could not be built.");
      return false;
    }
  }, [draft]);

  const save = async () => {
    setWorking(true);
    setError("");
    setMessage("");
    const problems = validateEvent(draft);
    setErrors(problems);
    if (problems.length) {
      setWorking(false);
      return;
    }
    try {
      const action = editingId ? "update" : "create";
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action, ...draft, id: editingId ?? undefined }),
      })) as { eventId: number; preview: Preview; message: string };
      setMessage(result.message);
      setPreview(result.preview);
      setEditingId(result.eventId);
      const refreshed = (await api("/api/events")) as Payload;
      setData(refreshed);
      await openEvent(result.eventId);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The event could not be saved.";
      setError(message);
      if (message.includes("overlaps")) {
        const built = await runPreview().catch(() => false);
        void built;
      }
    } finally {
      setWorking(false);
    }
  };

  const approve = async (acknowledge: number[]) => {
    if (!editingId) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "approve", id: editingId, acknowledge }),
      })) as { message: string; preview: Preview };
      setMessage(result.message);
      setPreview(result.preview);
      const refreshed = (await api("/api/events")) as Payload;
      setData(refreshed);
      await openEvent(editingId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The event could not be approved.");
      const built = await runPreview().catch(() => false);
      void built;
    } finally {
      setWorking(false);
    }
  };

  const publish = async () => {
    if (!editingId) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "publish", id: editingId }),
      })) as { message: string };
      setMessage(result.message);
      const refreshed = (await api("/api/events")) as Payload;
      setData(refreshed);
      await openEvent(editingId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The event could not be published.");
    } finally {
      setWorking(false);
    }
  };

  const cancelEvent = async () => {
    if (!editingId) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "cancel", id: editingId, reason: cancelReason, notify: cancelNotify }),
      })) as { message: string };
      setMessage(result.message);
      setCancelOpen(false);
      setCancelReason("");
      setCancelNotify(false);
      const refreshed = (await api("/api/events")) as Payload;
      setData(refreshed);
      await openEvent(editingId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The event could not be cancelled.");
    } finally {
      setWorking(false);
    }
  };

  const acknowledgeOverlap = async (otherId: number) => {
    if (!editingId) return;
    setWorking(true);
    try {
      await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "acknowledge-overlap", id: editingId, otherId }),
      });
      const built = await runPreview();
      void built;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The overlap could not be acknowledged.");
    } finally {
      setWorking(false);
    }
  };

  const previewNotification = async () => {
    if (!editingId) return;
    setWorking(true);
    try {
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "notify", id: editingId, previewOnly: true, ...draft }),
      })) as { message: Preview["notification"] };
      setNotifyPreview(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The notification could not be prepared.");
    } finally {
      setWorking(false);
    }
  };

  const sendNotification = async () => {
    if (!editingId) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/events", {
        method: "POST",
        body: JSON.stringify({ action: "notify", id: editingId, previewOnly: false, ...draft }),
      })) as { message: string };
      setMessage(result.message);
      setNotifyPreview(null);
      await openEvent(editingId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The notification could not be queued.");
    } finally {
      setWorking(false);
    }
  };

  const unacknowledged = (preview?.overlaps ?? []).filter((overlap) => !overlap.acknowledged);
  const currentStatus = detail?.event.status as EventStatus | undefined;
  const isHoliday = draft.eventType === "Holiday";
  const editable = !currentStatus || currentStatus === "Draft" || currentStatus === "Approved";

  return (
    <div className="ev-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Add / Manage Events</h1>
          <p>
            Holidays, exams, meetings and activities. Every event is previewed - the dates it covers, the classes it
            touches and what it does to the attendance schedule - before it is approved and published.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={resetForm} type="button">
            <RefreshCw size={15} />New event
          </button>
          <button className="btn primary" onClick={save} type="button">
            {working ? <Loader2 size={15} /> : <Plus size={15} />}Save event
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
      {errors.length ? (
        <div className="notice ar-notice-error">
          <CircleAlert size={16} />
          <div>
            {errors.map((problem) => (
              <div key={problem}>{problem}</div>
            ))}
          </div>
        </div>
      ) : null}

      <section className="ev-metrics">
        {[
          { label: "Events", value: data?.summary.total ?? 0, detail: "In the calendar", tone: "blue", icon: CalendarDays },
          { label: "Draft", value: data?.summary.draft ?? 0, detail: "Not approved yet", tone: "orange", icon: ClipboardCheck },
          { label: "Approved", value: data?.summary.approved ?? 0, detail: "Ready to publish", tone: "purple", icon: ShieldCheck },
          { label: "Published", value: data?.summary.published ?? 0, detail: "Live on the calendar", tone: "green", icon: CheckCircle2 },
          { label: "Holidays live", value: data?.summary.holidays ?? 0, detail: "Attendance schedule updated", tone: "red", icon: CalendarClock },
        ].map((tile) => {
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

      <div className="ev-layout">
        {/* ---------------- the form ---------------- */}
        <div className="ev-main">
          <section className="ev-card">
            <header className="ev-card-head">
              <span className="ev-card-icon">
                <CalendarDays size={18} />
              </span>
              <div>
                <h2>{editingId ? "Event details" : "New event"}</h2>
                <p>Every field the PRD asks for. The starred ones are required.</p>
              </div>
              {editingId ? (
                <span className={`ev-status ${(currentStatus ?? "draft").toLowerCase()}`}>{currentStatus}</span>
              ) : null}
            </header>

            <div className="ev-grid">
              <label className="wide">
                Title *
                <input
                  value={draft.title}
                  onChange={(event) => setField("title", event.target.value)}
                  placeholder="Annual sports day"
                />
              </label>
              <label>
                Event type *
                <select value={draft.eventType} onChange={(event) => setField("eventType", event.target.value)}>
                  {EVENT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Campus *
                <select value={draft.campus} onChange={(event) => setField("campus", event.target.value)}>
                  <option value="">Select campus</option>
                  {(options?.campuses ?? []).map((campus) => (
                    <option key={campus} value={campus}>
                      {campus}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Start date *
                <input
                  type="date"
                  value={draft.startsOn}
                  onChange={(event) => {
                    const value = event.target.value;
                    setDraft((current) => ({
                      ...current,
                      startsOn: value,
                      endsOn: current.endsOn && current.endsOn < value ? value : current.endsOn,
                    }));
                  }}
                />
              </label>
              <label>
                End date *
                <input
                  type="date"
                  value={draft.endsOn}
                  onChange={(event) => setField("endsOn", event.target.value)}
                />
              </label>
              <label>
                Audience *
                <select
                  value={draft.audience}
                  onChange={(event) => applyAudience(event.target.value as Audience, "")}
                >
                  {AUDIENCES.map((audience) => (
                    <option key={audience} value={audience}>
                      {audience}
                    </option>
                  ))}
                </select>
              </label>
              {draft.audience === "Class" || draft.audience === "Section" ? (
                <label>
                  {draft.audience === "Class" ? "Class" : "Section"} *
                  <select
                    value={draft.audienceValue}
                    onChange={(event) => applyAudience(draft.audience, event.target.value)}
                  >
                    <option value="">Select</option>
                    {draft.audience === "Class"
                      ? (options?.classes ?? []).map((entry) => (
                          <option key={entry.className} value={entry.className}>
                            {entry.className}
                          </option>
                        ))
                      : (options?.classes ?? [])
                          .flatMap((entry) => entry.sections.map((section) => ({ className: entry.className, section })))
                          .map((entry) => (
                            <option key={`${entry.className}-${entry.section}`} value={entry.section}>
                              {entry.className} - {entry.section}
                            </option>
                          ))}
                  </select>
                </label>
              ) : null}
              <label>
                Visibility
                <select value={draft.visibility} onChange={(event) => setField("visibility", event.target.value)}>
                  {EVENT_VISIBILITIES.map((visibility) => (
                    <option key={visibility} value={visibility}>
                      {visibility}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wide">
                Location
                <input
                  value={draft.location}
                  onChange={(event) => setField("location", event.target.value)}
                  placeholder="Main hall"
                />
              </label>
              <label className="wide">
                Description
                <textarea
                  rows={3}
                  value={draft.description}
                  onChange={(event) => setField("description", event.target.value)}
                  placeholder="What happens, and what people should bring."
                />
              </label>
            </div>

            {/* ---------------- the class scope, by drag and drop ---------------- */}
            <div className="ev-scope">
              <div className="ev-scope-head">
                <div>
                  <h3>
                    <Users size={15} /> Which classes does this event affect?
                  </h3>
                  <p>
                    Drag a class across to mark it as affected, and drag it back to leave it out. Open a class to move its
                    sections one by one.
                  </p>
                </div>
                <div className="ev-scope-tools">
                  <button className="btn secondary" onClick={moveAll} type="button">
                    <CheckCircle2 size={14} />All
                  </button>
                  <button className="btn secondary" onClick={moveNone} type="button">
                    <X size={14} />None
                  </button>
                </div>
              </div>

              <div className="ev-scope-grid">
                <section
                  className={`ev-scope-col ${dropTarget === "unaffected" ? "over" : ""}`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDropTarget("unaffected");
                  }}
                  onDragLeave={() => setDropTarget(null)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDropTarget(null);
                    if (dragging) markUnaffected(dragging);
                    setDragging(null);
                  }}
                >
                  <header>
                    <b>Without affected classes</b>
                    <span>{unaffectedClasses.length}</span>
                  </header>
                  <div className="ev-scope-list">
                    {unaffectedClasses.map((entry) => (
                      <div
                        className="ev-class-chip"
                        draggable
                        key={entry.className}
                        onDragStart={() => setDragging(entry.className)}
                        onDragEnd={() => setDragging(null)}
                      >
                        <span className="ev-chip-grip">ÃƒÂ¢Ã‚Â Ã‚Â¿</span>
                        <b>{entry.className}</b>
                        <small>{entry.sections.length} sections</small>
                        <button
                          className="ev-chip-move"
                          onClick={() => markAffected(entry.className)}
                          title="Mark as affected"
                          type="button"
                        >
                          <ArrowRight size={13} />
                        </button>
                      </div>
                    ))}
                    {!unaffectedClasses.length ? (
                      <p className="ev-scope-empty">Every class is marked as affected.</p>
                    ) : null}
                  </div>
                </section>

                <section
                  className={`ev-scope-col affected ${dropTarget === "affected" ? "over" : ""}`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDropTarget("affected");
                  }}
                  onDragLeave={() => setDropTarget(null)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDropTarget(null);
                    if (dragging) markAffected(dragging);
                    setDragging(null);
                  }}
                >
                  <header>
                    <b>Affected classes</b>
                    <span>{affectedClasses.length}</span>
                  </header>
                  <div className="ev-scope-list">
                    {affectedClasses.map((entry) => (
                      <div className="ev-class-card" key={entry.className}>
                        <div
                          className="ev-class-chip on"
                          draggable
                          onDragStart={() => setDragging(entry.className)}
                          onDragEnd={() => setDragging(null)}
                        >
                          <span className="ev-chip-grip">ÃƒÂ¢Ã‚Â Ã‚Â¿</span>
                          <b>{entry.className}</b>
                          <small>{entry.sections.length} sections</small>
                          <button
                            className="ev-chip-toggle"
                            onClick={() => setExpanded(expanded === entry.className ? null : entry.className)}
                            type="button"
                          >
                            {expanded === entry.className ? "ÃƒÂ¢Ã¢â‚¬â€œÃ‚Â´" : "ÃƒÂ¢Ã¢â‚¬â€œÃ‚Â¾"}
                          </button>
                          <button
                            className="ev-chip-move"
                            onClick={() => markUnaffected(entry.className)}
                            title="Remove from affected"
                            type="button"
                          >
                            <ArrowLeft size={13} />
                          </button>
                        </div>
                        {expanded === entry.className ? (
                          <div className="ev-section-list">
                            {entry.sections.map((section) => {
                              const on = affectedScopes.some(
                                (scope) =>
                                  scope.className === entry.className &&
                                  (scope.sections.length ? scope.sections.includes(section) : true),
                              );
                              return (
                                <button
                                  className={on ? "ev-section-chip on" : "ev-section-chip"}
                                  key={section}
                                  onClick={() => toggleSection(entry.className, section)}
                                  type="button"
                                >
                                  {section}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ))}
                    {!affectedClasses.length ? (
                      <p className="ev-scope-empty">
                        No class is affected yet. Drag one across, or pick an audience above.
                      </p>
                    ) : null}
                  </div>
                </section>
              </div>
              <p className="ev-scope-note">
                {affectedClasses.length
                  ? `${affectedClasses.length} class(es) and ${affectedClasses.reduce((sum, entry) => sum + entry.sections.length, 0)} section(s) are affected by this event.`
                  : "No class is affected. The event still reaches the audience, but no class week changes."}
              </p>
            </div>

            <div className="ev-toggles">
              <label className="ev-toggle">
                <input type="checkbox" checked={draft.allDay} onChange={(e) => setField("allDay", e.target.checked)} />
                <span>
                  <b>All day</b>
                  <small>An event that lasts the whole day, with no start or end time.</small>
                </span>
              </label>
              <label className="ev-toggle">
                <input
                  type="checkbox"
                  checked={draft.workingDayOverride}
                  onChange={(e) => setField("workingDayOverride", e.target.checked)}
                />
                <span>
                  <b>Working-day override</b>
                  <small>This day still counts as a working day, even on a weekend or another holiday.</small>
                </span>
              </label>
              <label className="ev-toggle">
                <input
                  type="checkbox"
                  checked={draft.notifyAudience}
                  onChange={(e) => setField("notifyAudience", e.target.checked)}
                />
                <span>
                  <b>Notify the audience</b>
                  <small>Queued after publishing, with the message previewed first.</small>
                </span>
              </label>
            </div>

            {!draft.allDay ? (
              <div className="ev-times">
                <label>
                  Start time *
                  <input type="time" value={draft.startTime} onChange={(e) => setField("startTime", e.target.value)} />
                </label>
                <label>
                  End time *
                  <input type="time" value={draft.endTime} onChange={(e) => setField("endTime", e.target.value)} />
                </label>
              </div>
            ) : null}

            {draft.notifyAudience ? (
              <div className="ev-notify">
                <h3>
                  <Megaphone size={15} /> Notification
                </h3>
                <div className="ev-grid">
                  <label>
                    Notification title
                    <input
                      value={draft.notificationTitle}
                      onChange={(e) => setField("notificationTitle", e.target.value)}
                      placeholder={draft.title || "Title used in the notification"}
                    />
                  </label>
                  <label className="wide">
                    Message
                    <textarea
                      rows={2}
                      value={draft.notificationBody}
                      onChange={(e) => setField("notificationBody", e.target.value)}
                      placeholder="Left empty, a clear one-line message is used."
                    />
                  </label>
                </div>
              </div>
            ) : null}

            <div className="ev-actions">
              <button className="btn secondary" onClick={resetForm} type="button">
                <Trash2 size={15} />Clear form
              </button>
              <button className="btn secondary" disabled={working} onClick={() => runPreview()} type="button">
                <Eye size={15} />Preview
              </button>
              <button className="btn primary" disabled={working || !editable} onClick={save} type="button">
                {working ? <Loader2 size={15} /> : <Copy size={15} />}
                {editingId ? "Save changes" : "Create event"}
              </button>
            </div>
            {!editable ? (
              <p className="ev-note">
                A published event is not rewritten. Cancel it and create a new one, so the attendance schedule stays
                consistent.
              </p>
            ) : null}
          </section>

          {/* ---------------- the preview ---------------- */}
          {preview ? (
            <section className="ev-card">
              <header className="ev-card-head">
                <span className="ev-card-icon">
                  <Eye size={18} />
                </span>
                <div>
                  <h2>What this event will do</h2>
                  <p>Shown before anything is approved, so nothing is a surprise later.</p>
                </div>
              </header>

              <div className="ev-preview-grid">
                <div className="ev-panel">
                  <h3>
                    <CircleAlert size={15} /> Date overlaps
                    {preview.overlaps.length ? <span className="ev-count warn">{preview.overlaps.length}</span> : null}
                  </h3>
                  {preview.overlaps.length ? (
                    <ul className="ev-overlaps">
                      {preview.overlaps.map((overlap) => (
                        <li className={overlap.acknowledged ? "done" : ""} key={overlap.eventId}>
                          <div>
                            <b>{overlap.title}</b>
                            <span>
                              {overlap.eventType} ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â· {overlap.startsOn}
                              {overlap.endsOn !== overlap.startsOn ? ` to ${overlap.endsOn}` : ""} ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â· {overlap.kind}
                            </span>
                          </div>
                          {overlap.acknowledged ? (
                            <span className="ev-ack">Acknowledged</span>
                          ) : (
                            <button
                              className="btn secondary"
                              disabled={working}
                              onClick={() => acknowledgeOverlap(overlap.eventId)}
                              type="button"
                            >
                              Acknowledge
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ev-ok">
                      <CheckCircle2 size={15} /> No other event covers these dates for this audience.
                    </p>
                  )}
                </div>

                <div className="ev-panel">
                  <h3>
                    <Users size={15} /> Affected classes
                    {preview.affectedClasses.length ? (
                      <span className="ev-count">{preview.affectedClasses.length}</span>
                    ) : null}
                  </h3>
                  <p className="ev-muted">
                    The confirmed list, taken from the drag and drop above. This is exactly what the publish will act
                    on.
                  </p>
                  {preview.affectedClasses.length ? (
                    <ul className="ev-classes">
                      {preview.affectedClasses.map((entry) => (
                        <li key={entry.className}>
                          <b>{entry.className}</b>
                          <span>{entry.sections.length ? entry.sections.join(", ") : "All sections"}</span>
                          {entry.direct ? <em>directly chosen</em> : <em>whole campus</em>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ev-muted">
                      {draft.audience === "Staff" || draft.audience === "Parents"
                        ? "This audience has no classes attached to it."
                        : "No class is affected by this event."}
                    </p>
                  )}
                </div>

                <div className="ev-panel">
                  <h3>
                    <ClipboardCheck size={15} /> Attendance schedule
                  </h3>
                  <div className="ev-impact">
                    <div>
                      <b>{preview.attendance.total}</b>
                      <span>scheduled units in range</span>
                    </div>
                    <div className="warn">
                      <b>{preview.attendance.markedHoliday}</b>
                      <span>taken out of the schedule</span>
                    </div>
                    <div className="info">
                      <b>{preview.attendance.keptWorkingDay}</b>
                      <span>kept as working day</span>
                    </div>
                    <div className="keep">
                      <b>{preview.attendance.keptFinalized}</b>
                      <span>already finalized - not touched</span>
                    </div>
                  </div>
                  {isHoliday ? (
                    <p className="ev-muted">
                      Publishing a holiday changes the schedule only. A unit that already carries a finalized attendance
                      record is left exactly as it is - it is reported above, never overwritten.
                    </p>
                  ) : (
                    <p className="ev-muted">Only a holiday changes the attendance schedule.</p>
                  )}
                </div>

                <div className="ev-panel">
                  <h3>
                    <Bell size={15} /> Audience notification
                  </h3>
                  <div className="ev-notice-preview">
                    <b>{preview.notification.title}</b>
                    <p>{preview.notification.body}</p>
                    <div>
                      <span>{preview.notification.recipients} recipient(s)</span>
                      <span>via {preview.notification.channels.join(" + ")}</span>
                      <span>audience: {preview.notification.audience}</span>
                    </div>
                  </div>
                  <div className="ev-audience-counts">
                    <span>Students {preview.audienceCounts.students}</span>
                    <span>Parents {preview.audienceCounts.parents}</span>
                    <span>Staff {preview.audienceCounts.staff}</span>
                  </div>
                </div>
              </div>

              <div className="ev-flow">
                <div className="ev-flow-steps">
                  <span className={currentStatus === "Draft" ? "on" : "done"}>1. Draft</span>
                  <span className={currentStatus === "Approved" ? "on" : currentStatus === "Published" ? "done" : ""}>
                    2. Approved
                  </span>
                  <span className={currentStatus === "Published" ? "on" : ""}>3. Published</span>
                  <span className={currentStatus === "Cancelled" ? "on" : ""}>4. Notified</span>
                </div>
                <div className="ev-flow-actions">
                  {editingId && currentStatus === "Draft" ? (
                    <button
                      className="btn primary"
                      disabled={working}
                      onClick={() =>
                        approve(unacknowledged.map((overlap) => overlap.eventId))
                      }
                      type="button"
                    >
                      {working ? <Loader2 size={15} /> : <ShieldCheck size={15} />}
                      {unacknowledged.length ? `Approve with ${unacknowledged.length} overlap(s)` : "Approve"}
                    </button>
                  ) : null}
                  {editingId && currentStatus === "Approved" ? (
                    <button className="btn primary" disabled={working} onClick={publish} type="button">
                      {working ? <Loader2 size={15} /> : <Send size={15} />}Publish
                    </button>
                  ) : null}
                  {editingId && currentStatus === "Published" ? (
                    <>
                      <button className="btn secondary" disabled={working} onClick={previewNotification} type="button">
                        <Eye size={15} />Preview notification
                      </button>
                      <button className="btn primary" disabled={working} onClick={sendNotification} type="button">
                        <Bell size={15} />Notify audience
                      </button>
                    </>
                  ) : null}
                  {editingId && currentStatus !== "Cancelled" ? (
                    <button className="btn secondary" onClick={() => setCancelOpen(true)} type="button">
                      <X size={15} />Cancel event
                    </button>
                  ) : null}
                </div>
              </div>
            </section>
          ) : null}
        </div>

        {/* ---------------- the list ---------------- */}
        <aside className="ev-list">
          <div className="ev-list-head">
            <h2>Calendar</h2>
            <span>
              {filtered.length} of {events.length}
            </span>
          </div>

          <div className="ev-list-filters">
            <label className="ev-search">
              <Search size={15} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search events" />
            </label>
            <div className="ev-chips">
              {STATUS_FILTERS.map((filter) => (
                <button
                  className={statusFilter === filter ? "on" : ""}
                  key={filter}
                  onClick={() => setStatusFilter(filter)}
                  type="button"
                >
                  {filter}
                </button>
              ))}
            </div>
            <div className="ev-selects">
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <option value="">All types</option>
                {EVENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
              <select value={campusFilter} onChange={(e) => setCampusFilter(e.target.value)}>
                <option value="">All campuses</option>
                {(options?.campuses ?? []).map((campus) => (
                  <option key={campus} value={campus}>
                    {campus}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filtered.length ? (
            filtered.map((event) => (
              <button
                className={`ev-item ${editingId === event.id ? "on" : ""}`}
                key={event.id}
                onClick={() => openEvent(event.id)}
                type="button"
              >
                <div className="ev-item-top">
                  <b>{event.title}</b>
                  <span className={`ev-type ${EVENT_TYPE_TONE[event.eventType] ?? "gray"}`}>{event.eventType}</span>
                </div>
                <div className="ev-item-meta">
                  <span>
                    <CalendarClock size={12} />
                    {event.startsOn}
                    {event.endsOn !== event.startsOn ? ` to ${event.endsOn}` : ""}
                  </span>
                  <span>{event.campus}</span>
                  <span>{event.audience}</span>
                </div>
                <div className="ev-item-foot">
                  <span className={`ev-status ${event.status.toLowerCase()}`}>{event.status}</span>
                  {Number(event.workingDayOverride) === 1 ? <span className="ev-flag">working day</span> : null}
                  {Number(event.notifyAudience) === 1 ? <span className="ev-flag">notify</span> : null}
                </div>
              </button>
            ))
          ) : (
            <div className="empty-state">No event matches this filter.</div>
          )}
        </aside>
      </div>

      {/* ---------------- cancel ---------------- */}
      {cancelOpen ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Cancel event">
            <h2>Cancel this event</h2>
            <p className="ar-conflict-line">
              A reason is required, so the cancellation can be explained later. If the event was a holiday, the
              scheduled days it removed are put back - but a finalized attendance record is still never touched.
            </p>
            <label>
              Reason
              <textarea
                rows={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Why the event is being cancelled"
              />
            </label>
            <label className="ev-toggle">
              <input type="checkbox" checked={cancelNotify} onChange={(e) => setCancelNotify(e.target.checked)} />
              <span>
                <b>Also notify the audience</b>
                <small>The message is previewed before it is queued.</small>
              </span>
            </label>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setCancelOpen(false)} type="button">
                Close
              </button>
              <button className="btn primary" disabled={working || !cancelReason.trim()} onClick={cancelEvent} type="button">
                {working ? <Loader2 size={15} /> : <X size={15} />}Cancel the event
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------------- notification preview ---------------- */}
      {notifyPreview ? (
        <div className="ar-modal-backdrop" role="presentation">
          <div className="ar-modal" role="dialog" aria-modal="true" aria-label="Notification preview">
            <h2>Notification preview</h2>
            <div className="ev-notice-preview">
              <b>{notifyPreview.title}</b>
              <p>{notifyPreview.body}</p>
              <div>
                <span>{notifyPreview.recipients} recipient(s)</span>
                <span>via {notifyPreview.channels.join(" + ")}</span>
                <span>audience: {notifyPreview.audience}</span>
              </div>
            </div>
            <p className="ar-conflict-line">
              Nothing has been sent yet. Queuing it writes the message against the event, so it can be traced later.
            </p>
            <div className="ar-modal-actions">
              <button className="btn secondary" onClick={() => setNotifyPreview(null)} type="button">
                Close
              </button>
              <button className="btn primary" disabled={working} onClick={sendNotification} type="button">
                {working ? <Loader2 size={15} /> : <Send size={15} />}Queue the notification
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
