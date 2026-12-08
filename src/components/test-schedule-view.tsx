"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowDown, ArrowUpRight, Ban, BookOpen, CalendarClock, CalendarDays, Check, ChevronRight,
  Clock3, Eye, FilePenLine, GitBranch, History, MapPin, Pencil, Plus, RefreshCw, Search, Send, ShieldCheck, UserRound, X,
} from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import type { PageSpec } from "@/lib/data";
import styles from "./test-schedule-view.module.css";

const endpoint = "/api/test-management/test-schedule";
const statuses = [
  { value: "Draft", label: "Drafts", key: "drafts", icon: FilePenLine },
  { value: "Published", label: "Published", key: "published", icon: Check },
  { value: "Rescheduled", label: "Rescheduled", key: "rescheduled", icon: GitBranch },
  { value: "Cancelled", label: "Cancelled", key: "cancelled", icon: Ban },
] as const;
const emptyForm = { scheduleDate: "", startTime: "", endTime: "", room: "", invigilator: "" };
const dateFormat = new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

type Sitting = typeof emptyForm;
type Schedule = Sitting & {
  id: number; scheduleNo: string; testId: number | null; testName: string; className: string;
  sectionNames: string; subjectName: string; campus: string; session: string; status: string;
  version: number; parentScheduleId: number | null; rescheduleReason: string;
};
type Test = { id: number; testNo: string; name: string; className: string; sectionNames: string; subjectName: string; campus: string; assessmentDate: string };
type Options = { tests: Test[]; invigilators: { id: number; name: string; campus: string }[] };
type List = { schedules: Schedule[]; options: Options; summary: Record<typeof statuses[number]["key"], number> };
type Detail = { schedule: Schedule; history: Schedule[]; rosterCount: number; events: { event: string; actor: string; note: string; createdAt: string }[] };
type Mutation = "save-schedule" | "publish-schedule" | "reschedule" | "cancel-schedule";
type Action = "publish-schedule" | "reschedule" | "cancel-schedule" | "view";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.error || "The request could not be completed. Try again.");
  return payload as T;
}

function displayDate(date: string) {
  return date ? dateFormat.format(new Date(date + "T00:00:00Z")) : "Choose a test";
}

function groupLabel(test: Pick<Test, "className" | "sectionNames">) {
  return [test.className, test.sectionNames && `Section ${test.sectionNames}`].filter(Boolean).join(" · ");
}

function sittingOf(schedule: Schedule): Sitting {
  const { scheduleDate, startTime, endTime, room, invigilator } = schedule;
  return { scheduleDate, startTime, endTime, room, invigilator };
}

export default function TestScheduleView({ page }: { page: PageSpec }) {
  const campus = useCampusValue();
  return <ScheduleWorkspace key={campus} title={page.title} campus={campus} />;
}

function ScheduleWorkspace({ title, campus }: { title: string; campus: string }) {
  const [data, setData] = useState<List | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [formError, setFormError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [sitting, setSitting] = useState(emptyForm);
  const [testId, setTestId] = useState("");
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [action, setAction] = useState<{ kind: Action; row: Schedule } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const isSubmitting = useRef(false);
  const listRequest = useRef<AbortController | null>(null);
  const isMounted = useRef(false);
  const selectedTest = data?.options.tests.find((test) => String(test.id) === testId);
  const context = editing ?? selectedTest;

  const load = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    setLoadError("");
    try {
      setData(await request<List>(endpoint, { signal: controller.signal }));
    } catch (error) {
      if (!controller.signal.aborted) setLoadError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    isMounted.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => {
      isMounted.current = false;
      listRequest.current?.abort();
    };
  }, [load]);

  function goToForm() {
    formRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    formRef.current?.focus({ preventScroll: true });
  }

  function resetForm() {
    setEditing(null);
    setTestId("");
    setSitting(emptyForm);
    setFormError("");
  }

  function edit(row: Schedule) {
    setEditing(row);
    setTestId(String(row.testId ?? ""));
    setSitting(sittingOf(row));
    setFormError("");
    goToForm();
  }

  async function mutate(kind: Mutation, fields: Record<string, unknown>) {
    if (isSubmitting.current) return false;
    isSubmitting.current = true;
    setBusy(true);
    setSuccess("");
    try {
      const result = await request<{ message: string; scheduleId: number }>(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, ...fields }),
      });
      if (!isMounted.current) return false;
      setSuccess(result.message);
      await load();
      return isMounted.current;
    } finally {
      isSubmitting.current = false;
      if (isMounted.current) setBusy(false);
    }
  }

  async function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    try {
      if (!await mutate("save-schedule", { ...sitting, testId, scheduleId: editing?.id ?? 0 })) return;
      resetForm();
      setSearch("");
      setFilter("Draft");
      listRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
      listRef.current?.focus({ preventScroll: true });
    } catch (err) {
      setFormError((err as Error).message);
    }
  }

  const searchTerm = search.trim().toLowerCase();
  const rows = (data?.schedules ?? []).filter((row) =>
    (!filter || row.status === filter) &&
    (!searchTerm || [row.scheduleNo, row.testName, row.subjectName, row.className, row.sectionNames, row.room, row.invigilator, row.campus]
      .some((value) => value.toLowerCase().includes(searchTerm))),
  );
  const canCreate = Boolean(data?.options.tests.length);
  const isRevision = Boolean(editing?.parentScheduleId);

  return (
    <section className={styles.workspace}>
      <header className={styles.hero}>
        <div className={styles.heroContent}>
          <div className={styles.breadcrumb}><CalendarDays size={16} /> Test Management <ChevronRight size={13} /> <span>Scheduling</span></div>
          <h1>{title}</h1>
          <p>Plan test sittings, check for clashes, and share the timetable with families.</p>
          <div className={styles.heroActions}>
            <a href="#test-schedule-form" className={styles.heroPrimary} onClick={(event) => { event.preventDefault(); goToForm(); }}><Plus size={17} /> Plan a sitting</a>
            <button className={styles.heroSecondary} disabled={loading || busy} onClick={() => void load()} type="button">
              <RefreshCw className={loading ? styles.spinning : undefined} size={16} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={styles.heroArt} aria-hidden="true">
          <div className={styles.artGrid} />
          <div className={styles.artCalendar}>
            <div className={styles.artBar}><i /><i /></div>
            <div className={styles.artDays}>{Array.from({ length: 15 }, (_, index) => <i key={index} className={index === 8 ? styles.artSelected : undefined}>{index === 8 && <Check size={15} />}</i>)}</div>
          </div>
          <div className={styles.artClock}><Clock3 size={30} strokeWidth={1.65} /></div>
        </div>
      </header>

      <div className={styles.metrics} aria-label="Filter schedules by status">
        {statuses.map(({ value, key, label, icon: Icon }) => (
          <button type="button" className={styles.metric} data-tone={key} aria-pressed={filter === value} key={value}
            onClick={() => { setFilter(filter === value ? "" : value); listRef.current?.scrollIntoView({ block: "start", behavior: "instant" }); }}>
            <span className={styles.metricIcon}><Icon size={18} /></span>
            <span><strong>{data?.summary[key] ?? "—"}</strong><span>{label}</span></span>
            <ArrowUpRight className={styles.metricArrow} size={15} />
          </button>
        ))}
      </div>

      {loadError && <p className={styles.error} role="alert">{loadError}</p>}
      <div className={styles.planner}>
        <form id="test-schedule-form" ref={formRef} tabIndex={-1} className={styles.card} onSubmit={(event) => void saveDraft(event)}>
          <div className={styles.cardHeading}>
            <span className={styles.sectionIcon}><CalendarClock size={21} /></span>
            <div><h2>{editing ? "Edit draft" : "Plan a test sitting"}</h2><p>{editing ? `${editing.scheduleNo} · Version ${editing.version}` : "Choose a test and set its time, room, and invigilator."}</p></div>
          </div>
          <fieldset className={styles.fields} disabled={busy || (!editing && (!canCreate || loading || Boolean(loadError)))}>
            <label className={styles.wide}><span id="test-schedule-test-label">Test</span>
              <select aria-labelledby="test-schedule-test-label" required value={testId} disabled={Boolean(editing)} onChange={(event) => {
                const test = data?.options.tests.find((item) => String(item.id) === event.target.value);
                setTestId(event.target.value);
                setSitting((current) => ({ ...current, scheduleDate: test?.assessmentDate ?? "", invigilator: selectedTest?.campus === test?.campus ? current.invigilator : "" }));
                setFormError("");
              }}>
                <option value="">{loading ? "Loading tests…" : canCreate ? "Select a test" : "No schedulable tests"}</option>
                {editing ? <option value={testId}>{editing.testName} · {editing.className}</option> :
                  data?.options.tests.map((test) => <option key={test.id} value={test.id}>{test.name} · {test.className} · {test.subjectName} · {test.testNo}</option>)}
              </select>
            </label>
            <SittingFields sitting={sitting} setSitting={setSitting} lockDate={!isRevision} options={data?.options.invigilators ?? []} campus={context?.campus ?? campus} listId="test-schedule-staff" />
          </fieldset>
          {formError && <p className={styles.error} role="alert">{formError}</p>}
          {!loading && !loadError && !canCreate && !editing && <p className={styles.inlineEmpty}>Mark a test as scheduled in <Link href="/test-management/test-list">Test List</Link> to plan its sitting.</p>}
          <div className={styles.formFooter}>
            <p><span className={styles.draftDot} /> Drafts stay private until published</p>
            <div className={styles.buttons}>
              {editing && <button className={styles.secondary} type="button" disabled={busy} onClick={resetForm}>Cancel edit</button>}
              <button className={styles.primary} type="submit" disabled={busy || !testId || loading || Boolean(loadError)}><FilePenLine size={16} /> {busy ? "Working…" : editing ? "Update draft" : "Save draft"}</button>
            </div>
          </div>
        </form>

        <aside className={`${styles.card} ${styles.preview}`} aria-label="Sitting preview">
          <div className={styles.cardHeading}>
            <span className={styles.sectionIcon}><Eye size={20} /></span>
            <div><h2>Sitting preview</h2><p>{context?.campus || campus || "All campuses"}</p></div>
          </div>
          <div className={styles.ticket}>
            <div className={styles.ticketTop}>
              <BookOpen size={19} />
              <div><strong>{editing?.testName || selectedTest?.name || "No test selected"}</strong><span>{context ? [context.subjectName, groupLabel(context)].filter(Boolean).join(" · ") : "Select a test to see its class and subject."}</span></div>
            </div>
            <div className={styles.ticketRows}>
              <span><CalendarDays size={15} /> {displayDate(sitting.scheduleDate)}</span>
              <span><Clock3 size={15} /> {sitting.startTime ? `${sitting.startTime} – ${sitting.endTime || "…"}` : "Time to be set"}</span>
              <span><MapPin size={15} /> {sitting.room.trim() || "Room to be assigned"}</span>
              <span><UserRound size={15} /> {sitting.invigilator.trim() || "Invigilator to be assigned"}</span>
            </div>
          </div>
          <div className={styles.publishNote}><ShieldCheck size={19} /><p>Publishing checks room, invigilator, and class availability, then sends an in-app notice to linked guardians.</p></div>
        </aside>
      </div>

      <section className={styles.card} ref={listRef} tabIndex={-1} aria-labelledby="schedule-register">
        <div className={`${styles.cardHeading} ${styles.registerHeading}`}>
          <span className={styles.sectionIcon}><History size={21} /></span>
          <div><h2 id="schedule-register">Schedule register</h2><p>{loading && !data ? "Loading sittings…" : `${rows.length} of ${data?.schedules.length ?? 0} sittings · ${campus || "All campuses"}`}</p></div>
          <a href="#test-schedule-form" className={styles.textLink} onClick={(event) => { event.preventDefault(); goToForm(); }}>Plan a sitting <ArrowUpRight size={15} /></a>
        </div>
        <div className={styles.filters}>
          <label className={styles.search}><Search size={17} /><input type="search" aria-label="Search schedules" placeholder="Search tests, rooms, or schedule IDs…" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <select aria-label="Schedule status" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">All statuses</option>
            {statuses.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
          {(search || filter) && <button type="button" className={styles.secondary} onClick={() => { setSearch(""); setFilter(""); }}>Clear filters</button>}
        </div>
        {success && <div className={styles.success} role="status"><Check size={17} /><span>{success}</span><button className={styles.iconButton} type="button" aria-label="Dismiss message" onClick={() => setSuccess("")}><X size={16} /></button></div>}
        {rows.length > 0 ? (
          <div className={styles.tableScroll} tabIndex={0} aria-label="Test schedules">
            <table className={styles.table}>
              <thead><tr><th scope="col">Test / class</th><th scope="col">Date <ArrowDown size={12} /></th><th scope="col">Room / invigilator</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
              <tbody>{rows.map((row) => (
                <tr key={row.id}>
                  <td><strong>{row.testName}</strong><small>{[groupLabel(row), row.subjectName].filter(Boolean).join(" · ")}</small><small>{row.scheduleNo} · v{row.version}{!campus && row.campus ? ` · ${row.campus}` : ""}</small></td>
                  <td><strong>{displayDate(row.scheduleDate)}</strong><small>{row.startTime} – {row.endTime}</small></td>
                  <td><strong>{row.room}</strong><small>{row.invigilator}</small></td>
                  <td><Status status={row.status} /></td>
                  <td><div className={styles.rowActions}>
                    {row.status === "Draft" && <><button type="button" className={styles.secondary} disabled={busy} onClick={() => edit(row)}><Pencil size={14} /> Edit</button>
                      <button type="button" className={styles.primary} disabled={busy} onClick={() => setAction({ kind: "publish-schedule", row })}><Send size={14} /> Publish</button></>}
                    {row.status === "Published" && <button type="button" className={styles.secondary} disabled={busy} onClick={() => setAction({ kind: "reschedule", row })}><GitBranch size={14} /> Reschedule</button>}
                    {["Published", "Draft"].includes(row.status) && <button type="button" className={styles.secondary} disabled={busy} onClick={() => setAction({ kind: "cancel-schedule", row })}>Cancel</button>}
                    <button type="button" className={styles.secondary} disabled={busy} onClick={() => setAction({ kind: "view", row })}><Eye size={15} /> View</button>
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <div className={styles.empty}>
          <CalendarDays size={25} /><strong>{loading ? "Loading schedules…" : loadError ? "Register unavailable" : search || filter ? "No matching schedules" : "No test sittings yet"}</strong>
          {!loading && !loadError && <p>{search || filter ? "Clear or adjust your filters to see more sittings." : "Saved drafts and published sittings will appear here."}</p>}
        </div>}
      </section>

      {action && <ScheduleDialog key={`${action.kind}-${action.row.id}`} action={action} busy={busy}
        options={data?.options.invigilators ?? []} onClose={() => setAction(null)}
        onSubmit={async (kind, fields) => {
          if (!await mutate(kind, { scheduleId: action.row.id, ...fields })) return;
          if (editing?.id === action.row.id) resetForm();
          if (kind === "reschedule") {
            setSearch("");
            setFilter("Draft");
          }
          setAction(null);
        }} />}
    </section>
  );
}

function SittingFields({ sitting, setSitting, lockDate, options, campus, listId }: {
  sitting: Sitting; setSitting: (sitting: Sitting) => void; lockDate?: boolean;
  options: Options["invigilators"]; campus: string; listId: string;
}) {
  const update = (key: keyof Sitting, value: string) => setSitting({ ...sitting, [key]: value });
  const staffNames = [...new Set(options.filter((staff) => !campus || staff.campus === campus).map((staff) => staff.name))];
  return <>
    <label className={styles.wide}><span id={`${listId}-date-label`}>Sitting date</span>
      <input type="date" aria-labelledby={`${listId}-date-label`} aria-describedby={lockDate ? `${listId}-date-help` : undefined} required={!lockDate} readOnly={lockDate} value={sitting.scheduleDate} onChange={(event) => update("scheduleDate", event.target.value)} />
      {lockDate && <small id={`${listId}-date-help`}>Set by the assessment date in Test List.</small>}
    </label>
    <label><span>Start time</span><input type="time" required value={sitting.startTime} onChange={(event) => update("startTime", event.target.value)} /></label>
    <label><span>End time</span><input type="time" required value={sitting.endTime} onChange={(event) => update("endTime", event.target.value)} /></label>
    <label><span>Room</span><input type="text" required maxLength={60} placeholder="e.g. Room 12" value={sitting.room} onChange={(event) => update("room", event.target.value)} /></label>
    <label><span>Invigilator</span><input type="text" required maxLength={160} list={listId} placeholder="Type or choose a staff name" value={sitting.invigilator} onChange={(event) => update("invigilator", event.target.value)} />
      <datalist id={listId}>{staffNames.map((name) => <option value={name} key={name} />)}</datalist>
    </label>
  </>;
}

function Status({ status }: { status: string }) {
  return <span className={styles.status} data-tone={statuses.find((item) => item.value === status)?.key}><i />{status}</span>;
}

function Dialog({ title, subtitle, busy, onClose, children }: {
  title: string; subtitle: string; busy: boolean; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return (
    <dialog className={styles.dialog} ref={ref} aria-labelledby="test-schedule-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <div className={styles.dialogInner}>
        <header className={styles.dialogHeader}>
          <div><h2 id="test-schedule-dialog-title">{title}</h2><p>{subtitle}</p></div>
          <button type="button" className={styles.iconButton} aria-label="Close dialog" onClick={onClose} disabled={busy}><X size={20} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function ScheduleDialog({ action, options, busy, onClose, onSubmit }: {
  action: { kind: Action; row: Schedule }; options: Options["invigilators"]; busy: boolean;
  onClose: () => void; onSubmit: (kind: Mutation, fields: Record<string, unknown>) => Promise<void>;
}) {
  const { kind, row } = action;
  const [sitting, setSitting] = useState(() => sittingOf(row));
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const isRevision = kind === "reschedule";
  const isCancel = kind === "cancel-schedule";
  const title = isRevision ? "Reschedule sitting" : isCancel ? "Cancel sitting" : kind === "view" ? "Schedule details" : "Publish sitting";
  const subtitle = `${row.testName} · ${row.scheduleNo} · v${row.version}`;

  if (kind === "view") return <Dialog title={title} subtitle={subtitle} busy={busy} onClose={onClose}><ScheduleDetails id={row.id} /></Dialog>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (kind === "view") return;
    try {
      await onSubmit(kind, isRevision ? { ...sitting, reason } : {});
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return <Dialog title={title} subtitle={subtitle} busy={busy} onClose={onClose}>
    <form onSubmit={(event) => void submit(event)}>
      <p className={styles.dialogIntro}>{isRevision
        ? "Save a revised draft with a reason. Publish the draft to share the new sitting."
        : isCancel ? row.status === "Published"
          ? "This sitting will be marked cancelled, and linked guardians will receive an in-app notice."
          : "This draft will be marked cancelled and kept in the register."
        : `Publish the saved sitting for ${displayDate(row.scheduleDate)}, ${row.startTime}–${row.endTime}, in ${row.room}. The system will check availability before sending guardian notices.`}</p>
      {isRevision && <fieldset disabled={busy} className={styles.fields}>
        <SittingFields sitting={sitting} setSitting={setSitting} options={options} campus={row.campus} listId="schedule-revision-staff" />
        <label className={styles.wide}><span>Reason for rescheduling</span><textarea required minLength={10} maxLength={255} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="At least 10 characters" /></label>
      </fieldset>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <footer className={styles.dialogFooter}>
        <button type="button" className={styles.secondary} onClick={onClose} disabled={busy}>Go back</button>
        <button type="submit" className={isCancel ? styles.danger : styles.primary} disabled={busy}>
          {isRevision ? <GitBranch size={16} /> : isCancel ? <Ban size={16} /> : <Send size={16} />}
          {busy ? "Working…" : isRevision ? "Save revised draft" : isCancel ? "Cancel sitting" : "Publish sitting"}
        </button>
      </footer>
    </form>
  </Dialog>;
}

function ScheduleDetails({ id }: { id: number }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void request<Detail>(`${endpoint}?scheduleId=${id}`, { signal: controller.signal }).then(setDetail).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [id]);
  if (error) return <p className={styles.error} role="alert">{error}</p>;
  if (!detail) return <p className={styles.dialogIntro} role="status">Loading schedule details…</p>;
  const { schedule, rosterCount, history, events } = detail;
  return <div className={styles.detailContent}>
    <div className={styles.detailSummary}>
      <Status status={schedule.status} />
      <strong>{groupLabel(schedule)} · {schedule.subjectName}</strong>
      <span><CalendarDays size={15} /> {displayDate(schedule.scheduleDate)} · {schedule.startTime}–{schedule.endTime}</span>
      <span><MapPin size={15} /> {schedule.room} · {schedule.campus}</span>
      <span><UserRound size={15} /> {schedule.invigilator} · {rosterCount} students on the roster</span>
    </div>
    <section><h3>Version history</h3>
      <ul className={styles.timeline}>{history.map((row) => <li key={row.id}>
        <div><strong>v{row.version} · {row.scheduleNo}</strong><Status status={row.status} /></div>
        <p>{displayDate(row.scheduleDate)} · {row.startTime}–{row.endTime} · {row.room}</p>
        {row.rescheduleReason && <p>{row.rescheduleReason}</p>}
      </li>)}</ul>
    </section>
    <section><h3>Activity</h3>
      {events.length ? <ul className={styles.timeline}>{events.map((event, index) => <li key={index}>
        <strong>{event.event}</strong><p>{event.createdAt} · {event.actor}</p><p>{event.note}</p>
      </li>)}</ul> : <p>No schedule activity yet.</p>}
    </section>
  </div>;
}
