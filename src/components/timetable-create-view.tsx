"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CircleAlert,
  Clock3,
  DoorOpen,
  Download,
  Gauge,
  GraduationCap,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  SHIFTS,
  WEEKDAYS,
  api,
  scopeLabel,
  weekdayLabel,
  weekdayShort,
  type Conflict,
  type Coverage,
  type Entry,
  type Period,
} from "@/lib/timetable";

/**
 * Add Timetable (PRD module 15).
 *
 * The PRD gives the job in one line, and the screen follows it exactly:
 *
 *   campus / session / class / section / shift
 *     -> weekdays and periods and breaks
 *       -> subject, teacher, room, effective dates
 *         -> teacher / room / section overlap check
 *           -> Save Draft -> Publish
 *
 * So the screen is a four step rail, and each step is the thing the PRD
 * names:
 *
 *   1. SCOPE     the five selects
 *   2. STRUCTURE the week: which days, which periods, which are breaks
 *   3. ENTRIES   the grid: subject, teacher, room, effective dates
 *   4. REVIEW    the conflicts, the short subjects, then draft and publish
 *
 * Two things are deliberately loud:
 *
 *   - The live published version and the date it starts on. A timetable
 *     without a visible start date is the thing this screen exists to
 *     prevent, so it is on the page from the first step.
 *   - The coverage of the required weekly periods. A subject that is short
 *     is a warning, printed in plain words, and it travels with the
 *     published version instead of blocking it.
 */

type Slot = {
  periodNo: number;
  label: string;
  kind: "Teaching" | "Break";
  startTime: string;
  endTime: string;
};

type Draft = {
  id?: number;
  campus: string;
  sessionName: string;
  className: string;
  sectionName: string;
  shift: string;
  effectiveFrom: string;
  effectiveTo: string;
  notes: string;
  weekdays: number[];
  slots: Slot[];
  entries: Entry[];
};

type Subject = {
  id: number;
  name: string;
  code: string;
  weeklyPeriods: number;
  requirement: string;
  subjectType: string;
};

type Options = {
  campuses: string[];
  sessions: string[];
  classes: string[];
  sections: { className: string; sectionName: string; roomNumber: string }[];
  subjects: Subject[];
  shifts: readonly string[];
  weekdays: readonly { value: number; short: string; label: string }[];
  rooms: string[];
  teachers: string[];
  staff: { id: number; employeeId: string; name: string; campus: string; departmentId: number }[];
  assignments: { staffId: number; className: string; sectionName: string; subjectName: string }[];
};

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
  publishedAt: string;
  publishedBy: string;
  teachingSlots: number;
  subjectCount: number;
};

type Payload = {
  options: Options;
  versions: Version[];
  canManage: boolean;
};

type Review = {
  conflicts: Conflict[];
  coverage: Coverage[];
  warnings: { subjectName: string; required: number; scheduled: number; short: number; missing: boolean }[];
};

const STEPS = [
  { key: "scope", label: "Scope", hint: "Campus, session, class, section, shift" },
  { key: "structure", label: "Structure", hint: "Weekdays, periods and breaks" },
  { key: "entries", label: "Entries", hint: "Subject, teacher, room, dates" },
  { key: "review", label: "Review", hint: "Conflicts, draft, publish" },
] as const;

type StepKey = (typeof STEPS)[number]["key"];

const todayIso = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const emptyDraft = (): Draft => ({
  campus: "",
  sessionName: "",
  className: "",
  sectionName: "",
  shift: "Morning",
  effectiveFrom: todayIso(),
  effectiveTo: "",
  notes: "",
  weekdays: [1, 2, 3, 4, 5],
  slots: [],
  entries: [],
});

const STANDARD_SLOTS = (): Slot[] => [
  { periodNo: 1, label: "Period 1", kind: "Teaching", startTime: "08:00", endTime: "08:45" },
  { periodNo: 2, label: "Period 2", kind: "Teaching", startTime: "08:45", endTime: "09:30" },
  { periodNo: 3, label: "Break", kind: "Break", startTime: "09:30", endTime: "09:45" },
  { periodNo: 4, label: "Period 3", kind: "Teaching", startTime: "09:45", endTime: "10:30" },
  { periodNo: 5, label: "Period 4", kind: "Teaching", startTime: "10:30", endTime: "11:15" },
  { periodNo: 6, label: "Lunch", kind: "Break", startTime: "11:15", endTime: "11:45" },
  { periodNo: 7, label: "Period 5", kind: "Teaching", startTime: "11:45", endTime: "12:30" },
  { periodNo: 8, label: "Period 6", kind: "Teaching", startTime: "12:30", endTime: "13:15" },
];

const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

export default function TimetableCreateView({ page }: { page: PageSpec }) {
  const searchParams = useSearchParams();
  const editId = searchParams.get("edit");
  const openedRef = useRef<number | null>(null);
  const [step, setStep] = useState<StepKey>("scope");
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [data, setData] = useState<Payload | null>(null);
  const [review, setReview] = useState<Review>({ conflicts: [], coverage: [], warnings: [] });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [slot, setSlot] = useState<{ weekday: number; periodNo: number } | null>(null);
  const [entryDraft, setEntryDraft] = useState<Entry | null>(null);

  useEffect(() => {
    let active = true;
    api("/api/timetable")
      .then((payload) => {
        if (!active) return;
        const result = payload as Payload;
        setData(result);
        setDraft((current) => ({
          ...current,
          campus: current.campus || result.options.campuses[0] || "",
          sessionName: current.sessionName || result.options.sessions[0] || "",
          className: current.className || result.options.classes[0] || "",
        }));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Timetable options could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, []);

  const options = data?.options;
  const versions = useMemo(() => data?.versions ?? [], [data]);

  const sectionOptions = useMemo(
    () => (options?.sections ?? []).filter((section) => section.className === draft.className),
    [options, draft.className],
  );

  /** The live version for the scope being edited, and the date it starts on. */
  const liveVersion = useMemo(() => {
    if (!draft.className || !draft.sectionName) return null;
    return (
      versions.find(
        (version) =>
          version.status === "Published" &&
          version.className === draft.className &&
          version.sectionName === draft.sectionName &&
          version.shift === draft.shift &&
          (!draft.sessionName || version.sessionName === draft.sessionName),
      ) ?? null
    );
  }, [versions, draft.className, draft.sectionName, draft.shift, draft.sessionName]);

  const myDrafts = useMemo(
    () =>
      versions.filter(
        (version) =>
          version.status === "Draft" &&
          version.className === draft.className &&
          version.sectionName === draft.sectionName &&
          version.shift === draft.shift,
      ),
    [versions, draft.className, draft.sectionName, draft.shift],
  );

  const teachingSlots = useMemo(() => draft.slots.filter((slotRow) => slotRow.kind === "Teaching"), [draft.slots]);
  const weeklyCapacity = teachingSlots.length * draft.weekdays.length;
  const scheduledEntries = draft.entries.filter((entry) => entry.subjectName);

  const setField = (key: keyof Draft, value: string | number) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const toggleWeekday = (day: number) =>
    setDraft((current) => ({
      ...current,
      weekdays: current.weekdays.includes(day)
        ? current.weekdays.filter((value) => value !== day)
        : [...current.weekdays, day].sort((a, b) => a - b),
    }));

  const updateSlot = (periodNo: number, patch: Partial<Slot>) =>
    setDraft((current) => ({
      ...current,
      slots: current.slots.map((slotRow) => (slotRow.periodNo === periodNo ? { ...slotRow, ...patch } : slotRow)),
    }));

  const addSlot = () =>
    setDraft((current) => {
      const periodNo = current.slots.length + 1;
      const last = current.slots[current.slots.length - 1];
      const start = last ? last.endTime : "08:00";
      const [h, m] = start.split(":").map(Number);
      const endMinutes = Math.min(23 * 60 + 59, (h || 8) * 60 + (m || 0) + 40);
      const pad = (n: number) => String(n).padStart(2, "0");
      return {
        ...current,
        slots: [
          ...current.slots,
          {
            periodNo,
            label: `Period ${periodNo}`,
            kind: "Teaching",
            startTime: start,
            endTime: `${pad(Math.floor(endMinutes / 60))}:${pad(endMinutes % 60)}`,
          },
        ],
      };
    });

  const removeSlot = (periodNo: number) =>
    setDraft((current) => ({
      ...current,
      slots: current.slots.filter((slotRow) => slotRow.periodNo !== periodNo).map((slotRow, index) => ({ ...slotRow, periodNo: index + 1 })),
      entries: current.entries.filter((entry) => entry.periodNo !== periodNo),
    }));

  const entryAt = useCallback(
    (weekday: number, periodNo: number) =>
      draft.entries.find((entry) => entry.weekday === weekday && entry.periodNo === periodNo) ?? null,
    [draft.entries],
  );

  const openSlot = (weekday: number, periodNo: number) => {
    const existing = entryAt(weekday, periodNo);
    const slotRow = draft.slots.find((item) => item.periodNo === periodNo);
    setSlot({ weekday, periodNo });
    setEntryDraft(
      existing ?? {
        weekday,
        periodNo,
        subjectId: null,
        subjectName: "",
        teacherId: null,
        teacherName: "",
        room: "",
        effectiveFrom: "",
        effectiveTo: "",
        startTime: slotRow?.startTime ?? "",
        endTime: slotRow?.endTime ?? "",
        notes: "",
      },
    );
  };

  const saveEntry = () => {
    if (!slot || !entryDraft) return;
    if (!entryDraft.subjectName.trim()) {
      setError("A subject is required for a teaching slot.");
      return;
    }
    setError("");
    setDraft((current) => {
      const others = current.entries.filter(
        (entry) => !(entry.weekday === entryDraft.weekday && entry.periodNo === entryDraft.periodNo),
      );
      return { ...current, entries: [...others, { ...entryDraft, subjectName: entryDraft.subjectName.trim() }] };
    });
    setSlot(null);
    setEntryDraft(null);
    setMessage("Slot updated. Save the draft to keep it.");
  };

  const clearEntry = () => {
    if (!slot) return;
    setDraft((current) => ({
      ...current,
      entries: current.entries.filter((entry) => !(entry.weekday === slot.weekday && entry.periodNo === slot.periodNo)),
    }));
    setSlot(null);
    setEntryDraft(null);
  };

  const payloadBody = useCallback(
    () => ({
      id: draft.id,
      campus: draft.campus,
      sessionName: draft.sessionName,
      className: draft.className,
      sectionName: draft.sectionName,
      shift: draft.shift,
      effectiveFrom: draft.effectiveFrom,
      effectiveTo: draft.effectiveTo,
      notes: draft.notes,
      periods: draft.weekdays.flatMap((weekday) =>
        draft.slots.map((slotRow) => ({
          weekday,
          periodNo: slotRow.periodNo,
          periodLabel: slotRow.label,
          kind: slotRow.kind,
          startTime: slotRow.startTime,
          endTime: slotRow.endTime,
        })),
      ),
      entries: draft.entries,
    }),
    [draft],
  );

  const runCheck = useCallback(async () => {
    const result = (await api("/api/timetable", {
      method: "POST",
      body: JSON.stringify({ action: "check", ...payloadBody() }),
    })) as Review;
    setReview(result);
    return result;
  }, [payloadBody]);

  const saveDraft = async () => {
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/timetable", {
        method: "POST",
        body: JSON.stringify({ action: "save-draft", ...payloadBody() }),
      })) as { version: Version; conflicts: Conflict[]; coverage: Coverage[]; warnings: Review["warnings"]; message: string };
      setDraft((current) => ({ ...current, id: result.version.id }));
      setReview({ conflicts: result.conflicts, coverage: result.coverage, warnings: result.warnings });
      setMessage("Draft saved. Nothing is live until you publish.");
      setData((current) =>
        current
          ? {
              ...current,
              versions: [
                {
                  ...result.version,
                  label: scopeLabel(result.version),
                  teachingSlots: draft.entries.length,
                  subjectCount: new Set(draft.entries.map((entry) => entry.subjectName)).size,
                },
                ...current.versions.filter((version) => version.id !== result.version.id),
              ],
            }
          : current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The draft could not be saved.");
    } finally {
      setWorking(false);
    }
  };

  const publish = async (replaceExisting = false) => {
    if (!draft.id) {
      setError("Save the draft before publishing.");
      return;
    }
    setWorking(true);
    setError("");
    setMessage("");
    try {
      const result = (await api("/api/timetable", {
        method: "POST",
        body: JSON.stringify({
          action: "publish",
          id: draft.id,
          effectiveFrom: draft.effectiveFrom,
          effectiveTo: draft.effectiveTo,
          notes: draft.notes,
          replaceExisting,
        }),
      })) as { version: Version; message: string; warnings: Review["warnings"] };
      setMessage(result.message);
      setReview((current) => ({ ...current, conflicts: [] }));
      const refreshed = (await api("/api/timetable")) as Payload;
      setData(refreshed);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The timetable could not be published.";
      setError(message);
      try {
        const result = (await api("/api/timetable", {
          method: "POST",
          body: JSON.stringify({ action: "check", ...payloadBody() }),
        })) as Review;
        setReview(result);
      } catch {
        // The check is a convenience; the publish error is the real message.
      }
    } finally {
      setWorking(false);
    }
  };

  const loadDraft = async (id: number) => {
    setWorking(true);
    try {
      const result = (await api(`/api/timetable?id=${id}`)) as {
        version: Version;
        periods: Period[];
        entries: Entry[];
        conflicts: Conflict[];
        coverage: Coverage[];
      };
      const weekdays = [...new Set(result.periods.map((period) => period.weekday))].sort((a, b) => a - b);
      const slots: Slot[] = [];
      for (const period of result.periods) {
        if (slots.some((slotRow) => slotRow.periodNo === period.periodNo)) continue;
        slots.push({
          periodNo: period.periodNo,
          label: period.periodLabel,
          kind: period.kind,
          startTime: period.startTime,
          endTime: period.endTime,
        });
      }
      setDraft((current) => ({
        ...current,
        id: result.version.id,
        campus: result.version.campus,
        sessionName: result.version.sessionName,
        className: result.version.className,
        sectionName: result.version.sectionName,
        shift: result.version.shift,
        effectiveFrom: result.version.effectiveFrom,
        effectiveTo: result.version.effectiveTo,
        notes: result.version.notes,
        weekdays,
        slots,
        entries: result.entries,
      }));
      setReview({ conflicts: result.conflicts, coverage: result.coverage, warnings: [] });
      setMessage(`Draft ${result.version.label} loaded.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The draft could not be loaded.");
    } finally {
      setWorking(false);
    }
  };

  // "Edit draft" on the Manage screen opens this screen with ?edit=<id>, so
  // the draft being edited arrives already loaded.
  useEffect(() => {
    if (!editId) return;
    const id = Number(editId);
    if (!id || openedRef.current === id) return;
    openedRef.current = id;
    loadDraft(id);
  }, [editId]);

  const exportGrid = () => {    const header = ["Weekday", ...draft.slots.map((slotRow) => `${slotRow.label} (${slotRow.startTime}-${slotRow.endTime})`)];
    const body = draft.weekdays.map((weekday) => [
      weekdayLabel(weekday),
      ...draft.slots.map((slotRow) => {
        const entry = entryAt(weekday, slotRow.periodNo);
        if (!entry) return slotRow.kind === "Break" ? "BREAK" : "";
        return `${entry.subjectName}${entry.teacherName ? ` - ${entry.teacherName}` : ""}${entry.room ? ` @ ${entry.room}` : ""}`;
      }),
    ]);
    const csv = [header, ...body].map((line) => line.map(csvCell).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = `timetable-${draft.className || "draft"}-${draft.sectionName || ""}.csv`.replace(/\s+/g, "-");
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const stepIndex = STEPS.findIndex((item) => item.key === step);
  const canLeaveScope = Boolean(draft.campus && draft.sessionName && draft.className && draft.sectionName);
  const canLeaveStructure = draft.weekdays.length > 0 && draft.slots.length > 0;
  const canLeaveEntries = scheduledEntries.length > 0;

  const stepBlocked = (key: StepKey) => {
    if (key === "scope") return false;
    if (key === "structure") return !canLeaveScope;
    if (key === "entries") return !canLeaveStructure;
    return !canLeaveEntries;
  };

  const conflictKinds = useMemo(() => {
    const kinds = { teacher: 0, room: 0, section: 0 };
    for (const conflict of review.conflicts) kinds[conflict.kind] += 1;
    return kinds;
  }, [review.conflicts]);

  return (
    <div className="tt-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>Add Timetable</h1>
          <p>
            Build the week for a section, check that no teacher, room or section is booked twice, then save a draft and
            publish it with a clear start date.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn secondary" onClick={exportGrid} type="button">
            <Download size={15} />Export grid
          </button>
          <button className="btn secondary" disabled={working} onClick={() => runCheck().catch(() => undefined)} type="button">
            {working ? <Loader2 size={15} /> : <ShieldCheck size={15} />}Check conflicts
          </button>
          <button className="btn primary" disabled={working} onClick={saveDraft} type="button">
            <Save size={15} />Save Draft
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

      {/* ---------------- the live version, always visible ---------------- */}
      <section className={liveVersion ? "tt-live live" : "tt-live"}>
        <div className="tt-live-icon">{liveVersion ? <CheckCircle2 size={20} /> : <CalendarClock size={20} />}</div>
        <div className="tt-live-text">
          {liveVersion ? (
            <>
              <strong>
                Live timetable: {liveVersion.className} - {liveVersion.sectionName} ({liveVersion.shift})
              </strong>
              <span>
                Starts on <b>{liveVersion.effectiveFrom || "not set"}</b>
                {liveVersion.effectiveTo ? ` and runs until ${liveVersion.effectiveTo}` : " (open ended)"} &middot; published by{" "}
                {liveVersion.publishedBy || "admin"} on {liveVersion.publishedAt || "an unknown date"}
              </span>
            </>
          ) : (
            <>
              <strong>No published timetable for this scope yet</strong>
              <span>
                {draft.className || "Choose a class"} - {draft.sectionName || "choose a section"} ({draft.shift}) has
                nothing live. Saving a draft changes nothing; publishing does.
              </span>
            </>
          )}
        </div>
        {myDrafts.length ? (
          <div className="tt-live-drafts">
            <span>{myDrafts.length} draft(s) on this scope</span>
            <select
              onChange={(event) => {
                const id = Number(event.target.value);
                if (id) loadDraft(id);
                event.target.value = "";
              }}
              defaultValue=""
            >
              <option value="">Open a draftâ€¦</option>
              {myDrafts.map((version) => (
                <option key={version.id} value={version.id}>
                  Draft v{version.versionNo} - {version.effectiveFrom || "no start date"}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </section>

      {/* ---------------- stepper ---------------- */}
      <ol className="tt-steps">
        {STEPS.map((item, index) => {
          const state = index < stepIndex ? "done" : index === stepIndex ? "current" : "todo";
          return (
            <li className={`tt-step ${state}`} key={item.key}>
              <button
                disabled={stepBlocked(item.key) && state === "todo"}
                onClick={() => setStep(item.key)}
                type="button"
              >
                <span className="tt-step-dot">{state === "done" ? <CheckCircle2 size={16} /> : index + 1}</span>
                <span className="tt-step-text">
                  <b>{item.label}</b>
                  <small>{item.hint}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="tt-layout">
        <div className="tt-main">
          {/* ---------------- step 1: scope ---------------- */}
          {step === "scope" ? (
            <section className="tt-card">
              <header className="tt-card-head">
                <span className="tt-card-icon">
                  <GraduationCap size={18} />
                </span>
                <div>
                  <h2>Which timetable is this?</h2>
                  <p>The scope decides which published version this replaces, and who it can clash with.</p>
                </div>
              </header>

              <div className="tt-grid-3">
                <label>
                  Campus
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
                  Academic session
                  <select value={draft.sessionName} onChange={(event) => setField("sessionName", event.target.value)}>
                    <option value="">Select session</option>
                    {(options?.sessions ?? []).map((session) => (
                      <option key={session} value={session}>
                        {session}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Shift
                  <select value={draft.shift} onChange={(event) => setField("shift", event.target.value)}>
                    {SHIFTS.map((shift) => (
                      <option key={shift} value={shift}>
                        {shift}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Class
                  <select
                    value={draft.className}
                    onChange={(event) => {
                      setField("className", event.target.value);
                      setField("sectionName", "");
                    }}
                  >
                    <option value="">Select class</option>
                    {(options?.classes ?? []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Section
                  <select value={draft.sectionName} onChange={(event) => setField("sectionName", event.target.value)}>
                    <option value="">Select section</option>
                    {sectionOptions.map((section) => (
                      <option key={section.sectionName} value={section.sectionName}>
                        {section.sectionName}
                        {section.roomNumber ? ` - room ${section.roomNumber}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Notes
                  <input
                    value={draft.notes}
                    onChange={(event) => setField("notes", event.target.value)}
                    placeholder="Optional note for the admin team"
                  />
                </label>
              </div>

              <div className="tt-dates">
                <label>
                  Effective from
                  <input type="date" value={draft.effectiveFrom} onChange={(event) => setField("effectiveFrom", event.target.value)} />
                </label>
                <label>
                  Effective to
                  <input type="date" value={draft.effectiveTo} onChange={(event) => setField("effectiveTo", event.target.value)} />
                </label>
                <p className="tt-dates-hint">
                  <Sparkles size={14} />
                  The start date is required to publish. It is printed on the published card so everyone knows which
                  version is live.
                </p>
              </div>
            </section>
          ) : null}

          {/* ---------------- step 2: structure ---------------- */}
          {step === "structure" ? (
            <section className="tt-card">
              <header className="tt-card-head">
                <span className="tt-card-icon">
                  <Layers size={18} />
                </span>
                <div>
                  <h2>Shape of the week</h2>
                  <p>Pick the weekdays, then set the periods and the breaks between them.</p>
                </div>
                <button
                  className="btn secondary"
                  onClick={() => setDraft((current) => ({ ...current, slots: STANDARD_SLOTS() }))}
                  type="button"
                >
                  <Sparkles size={14} />Standard day
                </button>
              </header>

              <div className="tt-weekdays">
                {WEEKDAYS.map((day) => (
                  <button
                    className={draft.weekdays.includes(day.value) ? "on" : ""}
                    key={day.value}
                    onClick={() => toggleWeekday(day.value)}
                    type="button"
                  >
                    <b>{day.short}</b>
                    <small>{day.label}</small>
                  </button>
                ))}
              </div>

              <div className="tt-slots-head">
                <h3>Periods</h3>
                <button className="btn secondary" onClick={addSlot} type="button">
                  <Plus size={14} />Add period
                </button>
              </div>

              {draft.slots.length ? (
                <div className="tt-slot-list">
                  <div className="tt-slot-row tt-slot-header">
                    <span>#</span>
                    <span>Label</span>
                    <span>Type</span>
                    <span>Start</span>
                    <span>End</span>
                    <span />
                  </div>
                  {draft.slots.map((slotRow) => (
                    <div className={`tt-slot-row ${slotRow.kind === "Break" ? "break" : ""}`} key={slotRow.periodNo}>
                      <span className="tt-slot-no">{slotRow.periodNo}</span>
                      <input
                        value={slotRow.label}
                        onChange={(event) => updateSlot(slotRow.periodNo, { label: event.target.value })}
                        placeholder="Period 1"
                      />
                      <select
                        value={slotRow.kind}
                        onChange={(event) => updateSlot(slotRow.periodNo, { kind: event.target.value as "Teaching" | "Break" })}
                      >
                        <option value="Teaching">Teaching</option>
                        <option value="Break">Break</option>
                      </select>
                      <input type="time" value={slotRow.startTime} onChange={(event) => updateSlot(slotRow.periodNo, { startTime: event.target.value })} />
                      <input type="time" value={slotRow.endTime} onChange={(event) => updateSlot(slotRow.periodNo, { endTime: event.target.value })} />
                      <button className="tt-icon-btn" onClick={() => removeSlot(slotRow.periodNo)} title="Remove period" type="button">
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  No periods yet. Add one, or start from the standard day.
                </div>
              )}
            </section>
          ) : null}

          {/* ---------------- step 3: entries ---------------- */}
          {step === "entries" ? (
            <section className="tt-card">
              <header className="tt-card-head">
                <span className="tt-card-icon">
                  <UserRound size={18} />
                </span>
                <div>
                  <h2>Fill the week</h2>
                  <p>
                    Click a slot to give it a subject, a teacher and a room. A break slot takes nothing.
                  </p>
                </div>
              </header>

              {draft.slots.length && draft.weekdays.length ? (
                <div className="tt-grid-wrap">
                  <table className="tt-grid">
                    <thead>
                      <tr>
                        <th>Day</th>
                        {draft.slots.map((slotRow) => (
                          <th className={slotRow.kind === "Break" ? "break" : ""} key={slotRow.periodNo}>
                            <b>{slotRow.label}</b>
                            <small>
                              {slotRow.startTime} - {slotRow.endTime}
                            </small>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {draft.weekdays.map((weekday) => (
                        <tr key={weekday}>
                          <th className="tt-grid-day">{weekdayShort(weekday)}</th>
                          {draft.slots.map((slotRow) => {
                            if (slotRow.kind === "Break") {
                              return (
                                <td className="tt-grid-break" key={slotRow.periodNo}>
                                  <span>BREAK</span>
                                </td>
                              );
                            }
                            const entry = entryAt(weekday, slotRow.periodNo);
                            return (
                              <td key={slotRow.periodNo}>
                                <button
                                  className={`tt-cell ${entry ? "filled" : ""} ${slot?.weekday === weekday && slot?.periodNo === slotRow.periodNo ? "active" : ""}`}
                                  onClick={() => openSlot(weekday, slotRow.periodNo)}
                                  type="button"
                                >
                                  {entry ? (
                                    <>
                                      <b>{entry.subjectName}</b>
                                      <small>{entry.teacherName || "No teacher"}</small>
                                      {entry.room ? <em>{entry.room}</em> : null}
                                    </>
                                  ) : (
                                    <span className="tt-cell-empty">+</span>
                                  )}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty-state">Set the weekdays and periods first, then fill the slots.</div>
              )}

              {slot && entryDraft ? (
                <div className="tt-entry-editor">
                  <header>
                    <h3>
                      {weekdayLabel(slot.weekday)} &middot; {draft.slots.find((row) => row.periodNo === slot.periodNo)?.label ?? `Period ${slot.periodNo}`}
                    </h3>
                    <button className="tt-icon-btn" onClick={() => setSlot(null)} title="Close" type="button">
                      <X size={16} />
                    </button>
                  </header>
                  <div className="tt-grid-3">
                    <label>
                      Subject
                      <select
                        value={entryDraft.subjectId ?? ""}
                        onChange={(event) => {
                          const id = event.target.value ? Number(event.target.value) : null;
                          const subject = (options?.subjects ?? []).find((item) => item.id === id);
                          setEntryDraft((current) =>
                            current
                              ? {
                                  ...current,
                                  subjectId: id,
                                  subjectName: subject ? subject.name : current.subjectName,
                                }
                              : current,
                          );
                        }}
                      >
                        <option value="">Select subject</option>
                        {(options?.subjects ?? []).map((subject) => (
                          <option key={subject.id} value={subject.id}>
                            {subject.name} ({subject.weeklyPeriods} periods/week)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Teacher
                      <input
                        list="tt-teachers"
                        value={entryDraft.teacherName}
                        onChange={(event) => setEntryDraft((current) => (current ? { ...current, teacherName: event.target.value } : current))}
                        placeholder="Teacher name"
                      />
                    </label>
                    <label>
                      Room
                      <input
                        list="tt-rooms"
                        value={entryDraft.room}
                        onChange={(event) => setEntryDraft((current) => (current ? { ...current, room: event.target.value } : current))}
                        placeholder="Room number"
                      />
                    </label>
                    <label>
                      Effective from
                      <input
                        type="date"
                        value={entryDraft.effectiveFrom}
                        onChange={(event) => setEntryDraft((current) => (current ? { ...current, effectiveFrom: event.target.value } : current))}
                      />
                    </label>
                    <label>
                      Effective to
                      <input
                        type="date"
                        value={entryDraft.effectiveTo}
                        onChange={(event) => setEntryDraft((current) => (current ? { ...current, effectiveTo: event.target.value } : current))}
                      />
                    </label>
                    <label>
                      Note
                      <input
                        value={entryDraft.notes}
                        onChange={(event) => setEntryDraft((current) => (current ? { ...current, notes: event.target.value } : current))}
                        placeholder="Optional"
                      />
                    </label>
                  </div>
                  <div className="tt-editor-actions">
                    <button className="btn secondary" onClick={clearEntry} type="button">
                      <Trash2 size={14} />Clear slot
                    </button>
                    <button className="btn primary" onClick={saveEntry} type="button">
                      <CheckCircle2 size={15} />Apply to slot
                    </button>
                  </div>
                </div>
              ) : null}

              <datalist id="tt-teachers">
                {(options?.teachers ?? []).map((teacher) => (
                  <option key={teacher} value={teacher} />
                ))}
              </datalist>
              <datalist id="tt-rooms">
                {(options?.rooms ?? []).map((room) => (
                  <option key={room} value={room} />
                ))}
              </datalist>
            </section>
          ) : null}

          {/* ---------------- step 4: review ---------------- */}
          {step === "review" ? (
            <section className="tt-card">
              <header className="tt-card-head">
                <span className="tt-card-icon">
                  <ShieldCheck size={18} />
                </span>
                <div>
                  <h2>Check, then publish</h2>
                  <p>Confusing bookings block publishing. Short subjects are a warning, and the warning is kept.</p>
                </div>
                <button className="btn secondary" disabled={working} onClick={() => runCheck().catch(() => undefined)} type="button">
                  <RefreshCw size={14} />Run the check again
                </button>
              </header>

              <div className="tt-review-grid">
                <div className="tt-panel tt-panel-conflicts">
                  <h3>
                    <CircleAlert size={16} /> Booking conflicts
                    {review.conflicts.length ? <span className="tt-count bad">{review.conflicts.length}</span> : null}
                  </h3>
                  {review.conflicts.length ? (
                    <>
                      <ul className="tt-conflict-list">
                        {review.conflicts.map((conflict, index) => (
                          <li className={`tt-conflict ${conflict.kind}`} key={`${conflict.kind}-${index}`}>
                            <div className="tt-conflict-head">
                              <b>{conflict.message}</b>
                              <span className="tt-kind">{conflict.kind}</span>
                            </div>
                            <p>{conflict.detail}</p>
                            {conflict.entry.weekday ? (
                              <small>
                                This timetable: {weekdayLabel(conflict.entry.weekday)} {conflict.entry.subjectName}
                                {conflict.entry.teacherName ? ` with ${conflict.entry.teacherName}` : ""}
                                {conflict.entry.room ? ` in ${conflict.entry.room}` : ""}
                              </small>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                      <div className="tt-conflict-legend">
                        <span>
                          <i className="teacher" /> Teacher double booked: {conflictKinds.teacher}
                        </span>
                        <span>
                          <i className="room" /> Room double booked: {conflictKinds.room}
                        </span>
                        <span>
                          <i className="section" /> Section has two live timetables: {conflictKinds.section}
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="tt-ok">
                      <CheckCircle2 size={15} /> No teacher, room or section is booked twice.
                    </p>
                  )}
                </div>

                <div className="tt-panel">
                  <h3>
                    <Gauge size={16} /> Required weekly periods
                    {review.warnings.length ? <span className="tt-count warn">{review.warnings.length}</span> : null}
                  </h3>
                  {review.coverage.length ? (
                    <ul className="tt-coverage">
                      {review.coverage.map((row) => (
                        <li className={row.short > 0 ? "short" : ""} key={row.subjectName}>
                          <div className="tt-coverage-head">
                            <b>{row.subjectName}</b>
                            <span>
                              {row.scheduled} / {row.required || "-"} periods
                              {row.compulsory ? " - compulsory" : ""}
                            </span>
                          </div>
                          <div className="tt-bar">
                            <i
                              style={{
                                width: `${row.required ? Math.min(100, (row.scheduled / row.required) * 100) : 100}%`,
                              }}
                            />
                          </div>
                          {row.short > 0 ? (
                            <small className="tt-short-note">
                              {row.missing
                                ? "Not scheduled at all. This subject is short."
                                : `${row.short} period(s) short of the required weekly count.`}
                            </small>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="tt-muted">Save the draft to see how the subjects cover the required weekly periods.</p>
                  )}
                </div>
              </div>

              <div className="tt-publish-bar">
                <div>
                  <strong>
                    {draft.className || "No class"} - {draft.sectionName || "no section"} ({draft.shift})
                  </strong>
                  <span>
                    {scheduledEntries.length} teaching entries &middot; {teachingSlots.length} periods/day &middot;{" "}
                    {draft.weekdays.length} days &middot;{" "}
                    {draft.effectiveFrom ? `starts ${draft.effectiveFrom}` : "no start date yet"}
                  </span>
                </div>
                <div className="tt-publish-actions">
                  <button className="btn secondary" disabled={working} onClick={saveDraft} type="button">
                    <Save size={15} />Save Draft
                  </button>
                  <button
                    className="btn primary"
                    disabled={working || review.conflicts.some((conflict) => conflict.kind !== "section")}
                    onClick={() => publish(false)}
                    type="button"
                  >
                    {working ? <Loader2 size={15} /> : <Send size={15} />}Publish
                  </button>
                  {conflictKinds.section > 0 ? (
                    <button className="btn secondary" disabled={working} onClick={() => publish(true)} type="button">
                      Publish and supersede
                    </button>
                  ) : null}
                </div>
              </div>
              <p className="tt-publish-note">
                Publishing makes this the live version from {draft.effectiveFrom || "the start date you set"}. The version
                it replaces is archived with its own dates, never deleted.
              </p>
            </section>
          ) : null}

          <div className="tt-nav">
            <button
              className="btn secondary"
              disabled={stepIndex === 0}
              onClick={() => setStep(STEPS[Math.max(0, stepIndex - 1)].key)}
              type="button"
            >
              <ArrowLeft size={15} />Back
            </button>
            {stepIndex < STEPS.length - 1 ? (
              <button
                className="btn primary"
                disabled={stepBlocked(STEPS[stepIndex + 1].key)}
                onClick={() => setStep(STEPS[stepIndex + 1].key)}
                type="button"
              >
                Next: {STEPS[stepIndex + 1].label}<ArrowRight size={15} />
              </button>
            ) : null}
          </div>
        </div>

        {/* ---------------- live summary rail ---------------- */}
        <aside className="tt-rail">
          <div className="tt-rail-card">
            <h3>
              <Sparkles size={15} /> Live summary
            </h3>
            <dl>
              <div>
                <dt>Teaching periods / day</dt>
                <dd>{teachingSlots.length}</dd>
              </div>
              <div>
                <dt>Weekdays</dt>
                <dd>{draft.weekdays.length}</dd>
              </div>
              <div>
                <dt>Weekly capacity</dt>
                <dd>{weeklyCapacity} slots</dd>
              </div>
              <div>
                <dt>Slots filled</dt>
                <dd>
                  {scheduledEntries.length} / {weeklyCapacity}
                </dd>
              </div>
              <div>
                <dt>Subjects</dt>
                <dd>{new Set(scheduledEntries.map((entry) => entry.subjectName)).size}</dd>
              </div>
              <div>
                <dt>Teachers</dt>
                <dd>{new Set(scheduledEntries.map((entry) => entry.teacherName).filter(Boolean)).size}</dd>
              </div>
              <div>
                <dt>Rooms</dt>
                <dd>{new Set(scheduledEntries.map((entry) => entry.room).filter(Boolean)).size}</dd>
              </div>
            </dl>
            <div className="tt-rail-bar">
              <i style={{ width: `${weeklyCapacity ? (scheduledEntries.length / weeklyCapacity) * 100 : 0}%` }} />
            </div>
            <small className="tt-rail-note">
              {!weeklyCapacity
                ? "Set the periods first, then fill the week."
                : scheduledEntries.length < weeklyCapacity
                  ? `${weeklyCapacity - scheduledEntries.length} slot(s) still empty.`
                  : "Every teaching slot is filled."}
            </small>
          </div>

          <div className="tt-rail-card">
            <h3>
              <Clock3 size={15} /> Version
            </h3>
            <dl>
              <div>
                <dt>Status</dt>
                <dd>{draft.id ? "Draft in progress" : "Not saved yet"}</dd>
              </div>
              <div>
                <dt>Starts on</dt>
                <dd>{draft.effectiveFrom || "not set"}</dd>
              </div>
              <div>
                <dt>Live version starts</dt>
                <dd>{liveVersion?.effectiveFrom || "nothing published"}</dd>
              </div>
            </dl>
          </div>

          <div className="tt-rail-card">
            <h3>
              <DoorOpen size={15} /> Room load
            </h3>
            {scheduledEntries.filter((entry) => entry.room).length ? (
              <ul className="tt-rooms">
                {[...new Set(scheduledEntries.map((entry) => entry.room).filter(Boolean))].map((room) => (
                  <li key={room}>
                    <span>{room}</span>
                    <b>{scheduledEntries.filter((entry) => entry.room === room).length} slots</b>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tt-muted">No room assigned yet.</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
