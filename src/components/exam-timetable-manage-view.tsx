"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, Clock3, ClipboardList, DoorOpen, Grid2X2, History, List, Pencil, Plus, Printer, RefreshCw, Send, ShieldAlert, Ticket, Trash2, UserRound, X } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { validateSittingWindow, type Options, type SlotRecord, type SlotReview } from "@/lib/exam-timetable";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-timetable-manage-view.module.css";

const endpoint = "/api/exam-management/exam-timetable";
const addPath = "/exam-management/exam-timetable/add-timetable";
type Payload = { options: Options; slots: SlotRecord[]; summary: { total: number; drafts: number; published: number; cardsOutdated: number } };
type Log = { action: string; detail: string; actor: string; happenedAt: string };
type Modal = { kind: "reschedule" | "substitute" | "history"; slot: SlotRecord };
type Failure = { message: string; review?: SlotReview };
const defaultFilters = { exam: "", date: "", className: "", status: "All" };
const statusOptions = ["All", "Draft", "Published"];

async function request<T>(path = "", body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + path, {
    signal, cache: "no-store", ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error || "The timetable request could not be completed."), { review: payload.review });
  return payload as T;
}

function issueOf(error: unknown): Failure {
  return error instanceof Error ? { message: error.message, review: (error as Failure).review } : { message: "The action could not be completed." };
}

function formatDate(date: string) {
  const day = new Date(date + "T00:00:00Z");
  return Number.isFinite(+day) ? new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(day) : date;
}
const examKey = (slot: SlotRecord) => slot.examNo || slot.examLabel;

function printSittings(slots: SlotRecord[], title: string) {
  const popup = window.open("", "_blank");
  if (!popup) return false;
  const html = (value: unknown) => String(value ?? "").replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] || character);
  const rows = slots.map((slot) => [slot.examLabel, slot.campus, slot.className + " " + slot.sectionNames.join(", "), formatDate(slot.examDate),
    slot.startTime + "–" + slot.endTime, slot.room, slot.invigilatorName, slot.status === "Draft" ? "Draft" : `Published · r${slot.revision}`]);
  popup.opener = null;
  popup.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${html(title)}</title>
    <style>body{font:13px Arial,sans-serif;color:#12313e;margin:28px}h1{font-size:22px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #c6dae2;padding:7px;text-align:left;overflow-wrap:anywhere}th{background:#e8f3f4}tr{break-inside:avoid}thead{display:table-header-group}</style></head><body>
    <h1>${html(title)}</h1><p>${slots.length} sitting(s)</p><table><thead><tr>${["Exam","Campus","Class","Date","Time","Room","Invigilator","Status"].map((field) => `<th>${field}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${html(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></body></html>`);
  popup.document.close();
  popup.focus();
  popup.print();
  return true;
}

export default function ExamTimetableManageView() {
  const campus = useCampusValue();
  return <ScheduleBoard campus={campus} key={campus} />;
}

function ScheduleBoard({ campus }: { campus: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [filters, setFilters] = useState(defaultFilters);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [note, setNote] = useState("");
  const [dialog, setDialog] = useState<Modal | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const payload = await request<Payload>("", undefined, signal);
    if (!signal?.aborted) setData(payload);
  }, []);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setFailure(null);
    try { await load(signal); }
    catch (error) { if (!signal?.aborted) setFailure(issueOf(error)); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const run = async (slot: SlotRecord, body: Record<string, unknown>) => {
    setWorking(true);
    setFailure(null);
    setNote("");
    try {
      const result = await request<{ message: string }>("", { id: slot.id, expectedRevision: slot.revision, ...body });
      setDialog(null);
      setNote(result.message);
      try { await load(); } catch { setFailure({ message: "The change was saved. Refresh to reload the board." }); }
    } catch (error) {
      setFailure(issueOf(error));
    } finally {
      setWorking(false);
    }
  };

  const updateFilter = (key: keyof typeof filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const slots = data?.slots ?? [];
  const filtered = slots.filter((slot) => (filters.exam === "" || filters.exam === examKey(slot)) &&
    (!filters.date || filters.date === slot.examDate) && (!filters.className || filters.className === slot.className) &&
    (filters.status === "All" || filters.status === slot.status)).sort((a, b) => a.examDate.localeCompare(b.examDate) || a.startTime.localeCompare(b.startTime) || a.id - b.id);
  const exams = new Map(slots.map((slot) => [examKey(slot), [slot.examNo, slot.examLabel].filter(Boolean).join(" · ")]));
  const classes = [...new Set(slots.map((slot) => slot.className).filter(Boolean))].sort();
  const groups = new Map<string, SlotRecord[]>();
  for (const slot of filtered) {
    const group = groups.get(slot.examDate);
    if (group) group.push(slot);
    else groups.set(slot.examDate, [slot]);
  }
  const disabled = working || loading;
  const open = (kind: Modal["kind"], slot: SlotRecord) => { setFailure(null); setDialog({ kind, slot }); };
  const print = (rows: SlotRecord[], title: string) => {
    if (!printSittings(rows, title)) setFailure({ message: "Allow pop-ups to open the printable schedule." });
  };
  const labels = [
    ["Sittings", data?.summary.total ?? 0, CalendarDays], ["Drafts", data?.summary.drafts ?? 0, Pencil],
    ["Published", data?.summary.published ?? 0, Send], ["Outdated card sittings", data?.summary.cardsOutdated ?? 0, Ticket],
  ] as const;
  const actions = (slot: SlotRecord) => <div className={styles.actions}>
    {slot.status === "Draft" ? <>
      <Link className={base.secondary} href={`${addPath}?edit=${slot.id}`}><Pencil size={13} /> Edit draft</Link>
      <button className={styles.primary} disabled={disabled} type="button" onClick={() => {
        if (window.confirm(`Publish ${slot.examLabel} and notify the selected audiences?`)) void run(slot, { kind: "publish" });
      }}><Send size={13} /> Publish</button>
      <button className={base.secondary} disabled={disabled} type="button" onClick={() => {
        if (window.confirm(`Delete the draft for ${slot.examLabel}?`)) void run(slot, { kind: "delete" });
      }}><Trash2 size={13} /> Delete draft</button>
    </> : slot.examId ? <Link className={base.secondary} href={`/exam-management/print-admit-cards-slips?examId=${slot.examId}`}>
      <Ticket size={13} /> {slot.cardsOutdated ? "Regenerate cards" : "Admit cards"}
    </Link> : null}
    <button className={base.secondary} disabled={disabled} type="button" onClick={() => open("reschedule", slot)}><CalendarDays size={13} /> Reschedule</button>
    <button className={base.secondary} disabled={disabled} type="button" onClick={() => open("substitute", slot)}><UserRound size={13} /> Substitute invigilator</button>
    <button className={base.secondary} disabled={disabled} type="button" onClick={() => open("history", slot)}><History size={13} /> History</button>
    <button className={base.secondary} type="button" onClick={() => print([slot], slot.examLabel + " · Exam sitting")}><Printer size={13} /> Print sitting</button>
  </div>;

  return <section className={`${base.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${styles.hero}`}>
      <div className={base.heroCopy}><p className={base.eyebrow}><CalendarDays size={16} /> Exam management</p>
        <h1>Manage Exam Timetable</h1>
        <p>Review sittings, publish changes, and print the schedule.</p>
        <div className={base.heroActions}>
          <Link className={`${base.secondary} ${styles.heroLink}`} href={addPath}><Plus size={15} /> Add sitting</Link>
          <button className={base.heroSecondary} type="button" disabled={disabled} onClick={() => { setNote(""); void refresh(); }}><RefreshCw size={14} /> Refresh</button>
          <button className={base.heroSecondary} type="button" disabled={!filtered.length || disabled} onClick={() => print(filtered, "Exam timetable")}><Printer size={15} /> Print schedule</button>
        </div>
      </div>
      <div className={styles.art} aria-hidden="true"><div><CalendarDays size={46} /></div><span><ClipboardList size={28} /></span></div>
    </header>

    {failure && !dialog && <Feedback failure={failure} />}
    {note && <p role="status" className={base.notice}>{note}</p>}
    <div className={styles.metrics}>{labels.map(([label, total, Icon]) => <div key={label}><span><Icon size={17} /></span><div><small>{label}</small><strong>{total}</strong></div></div>)}</div>
    <section className={base.panel} aria-labelledby="schedule-filters">
      <div className={base.panelHead}><div className={base.heading}><span className={base.icon}><List size={18} /></span><div><h2 id="schedule-filters">Schedule board</h2>
        <p>{loading ? "Loading sittings…" : `${filtered.length} of ${slots.length} sittings`}</p></div></div>
        <div className={base.actions}><span className={base.campus}>{campus || "All campuses"}</span>
          <button type="button" className={base.iconButton} aria-label="Grid view" aria-pressed={view === "grid"} onClick={() => setView("grid")}><Grid2X2 size={15} /></button>
          <button type="button" className={base.iconButton} aria-label="List view" aria-pressed={view === "list"} onClick={() => setView("list")}><List size={16} /></button></div>
      </div>
      <div className={styles.filters}>
        <div className={styles.control}><label htmlFor="timetable-exam-filter">Exam</label><select id="timetable-exam-filter" value={filters.exam} onChange={(event) => updateFilter("exam", event.target.value)}>
          <option value="">All exams</option>{[...exams].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></div>
        <div className={styles.control}><label htmlFor="timetable-date-filter">Date</label><input id="timetable-date-filter" type="date" value={filters.date} onChange={(event) => updateFilter("date", event.target.value)} /></div>
        <div className={styles.control}><label htmlFor="timetable-class-filter">Class</label><select id="timetable-class-filter" value={filters.className} onChange={(event) => updateFilter("className", event.target.value)}>
          <option value="">All classes</option>{classes.map((name) => <option key={name}>{name}</option>)}
        </select></div>
        <div className={styles.control}><label htmlFor="timetable-status-filter">Status</label><select id="timetable-status-filter" value={filters.status} onChange={(event) => updateFilter("status", event.target.value)}>
          {statusOptions.map((item) => <option key={item}>{item}</option>)}
        </select></div>
        <button type="button" className={base.secondary} onClick={() => setFilters(defaultFilters)} disabled={Object.keys(filters).every((key) => filters[key as keyof typeof filters] === defaultFilters[key as keyof typeof filters])}>Clear filters</button>
      </div>
    </section>

    {!loading && !filtered.length && <div className={`${base.panel} ${styles.empty}`}>
      <CalendarDays size={24} /><h2>{slots.length ? "No sittings match these filters" : "No exam sittings in this campus"}</h2>
      {slots.length ? <button className={base.secondary} onClick={() => setFilters(defaultFilters)} type="button">Reset filters</button> :
        <Link className={base.primary} href={addPath}><Plus size={15} /> Add a sitting</Link>}
    </div>}
    {!!filtered.length && <div className={styles.days} data-view={view}>
      {[...groups].map(([date, group]) => <section key={date} aria-label={formatDate(date)}>
        <div className={styles.dayHead}><CalendarDays size={17} /><h2>{formatDate(date)}</h2><span>{group.length}</span></div>
        <div className={styles.cards}>{group.map((slot) => <article key={slot.id} className={`${base.panel} ${styles.sitting}`} aria-label={slot.examLabel}>
          <div className={styles.sittingHead}><div><h3>{slot.examLabel}</h3><p>{[slot.examNo, slot.subjectName, slot.campus].filter(Boolean).join(" · ")}</p></div>
            <span className={base.badge} data-status={slot.status}>{slot.status}{slot.status === "Published" ? ` · r${slot.revision}` : ""}</span>
          </div>
          <dl className={styles.details}>
            <div><dt><Clock3 size={13} /> Time</dt><dd>{slot.startTime}–{slot.endTime}</dd></div>
            <div><dt><DoorOpen size={13} /> Room</dt><dd>{slot.room}</dd></div>
            <div><dt><UserRound size={13} /> Invigilator</dt><dd>{slot.invigilatorName}</dd></div>
            <div><dt><ClipboardList size={13} /> Class</dt><dd>{slot.className} · {slot.sectionNames.join(", ")} · {slot.studentCount} student(s)</dd></div>
          </dl>
          {slot.cardsOutdated && <p className={styles.warning}><ShieldAlert size={15} /> Admit cards need regeneration for revision {slot.revision}.</p>}
          {actions(slot)}
        </article>)}</div>
      </section>)}
    </div>}

    {dialog && <SittingDialog key={`${dialog.slot.id}:${dialog.kind}`} modal={dialog} working={working}
      failure={failure} staff={data?.options.staff ?? []} close={() => { setDialog(null); setFailure(null); }}
      submit={(body) => void run(dialog.slot, body)} />}
  </section>;
}

function Feedback({ failure }: { failure: Failure }) {
  return <div className={base.error} role="alert">
    <strong>{failure.message}</strong>
    {!!failure.review?.conflicts.length && <ul>{failure.review.conflicts.map((conflict) => <li key={conflict.kind + conflict.detail}>{conflict.message} · {conflict.detail}</li>)}</ul>}
  </div>;
}

function SittingDialog({ modal, working, failure, staff, close, submit }: {
  modal: Modal; working: boolean; failure: Failure | null; staff: Options["staff"];
  close: () => void; submit: (body: Record<string, unknown>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { slot, kind } = modal;
  const [examDate, setDate] = useState(slot.examDate);
  const [startTime, setStart] = useState(slot.startTime);
  const [endTime, setEnd] = useState(slot.endTime);
  const [reason, setReason] = useState("");
  const [invigilatorId, setInvigilator] = useState("");
  const [history, setHistory] = useState<Log[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (kind !== "history") return;
    const controller = new AbortController();
    request<{ logs: Log[] }>(`?id=${slot.id}`, undefined, controller.signal).then((result) => {
      if (!controller.signal.aborted) setHistory(result.logs);
    }).catch((error) => { if (!controller.signal.aborted) setHistoryError(issueOf(error).message); });
    return () => controller.abort();
  }, [kind, slot.id]);

  const title = kind === "history" ? "Sitting history" : kind === "reschedule" ? "Reschedule sitting" : "Substitute invigilator";
  const timeError = kind === "reschedule" ? validateSittingWindow(examDate, startTime, endTime) : "";
  const changed = kind === "reschedule" ? examDate !== slot.examDate || startTime !== slot.startTime || endTime !== slot.endTime : !!invigilatorId;
  const expected = reason.trim().length >= 3 && !timeError && changed;
  const finish = (children: ReactNode) => <div className={base.dialogActions}><button className={base.secondary} type="button" disabled={working} onClick={close}>{kind === "history" ? "Done" : "Cancel"}</button>{children}</div>;
  return <dialog ref={dialog} className={base.dialog} aria-labelledby="exam-manage-dialog-title" onCancel={(event) => { event.preventDefault(); if (!working) close(); }}>
    <header className={base.dialogHead}><h2 id="exam-manage-dialog-title">{title}</h2><button className={base.iconButton} type="button" aria-label="Close dialog" disabled={working} onClick={close}><X size={17} /></button></header>
    {kind === "history" ? <div className={base.dialogBody}>
      {historyError ? <Feedback failure={{ message: historyError }} /> : history?.length ? <ol className={styles.history}>
        {history.map((record, index) => <li key={index}><strong>{record.action}</strong><small>{record.actor} · {record.happenedAt}</small><p>{record.detail}</p></li>)}
      </ol> : <p>{history ? "No history is recorded for this sitting." : "Loading history…"}</p>}
      {finish(null)}
    </div> : <form className={base.dialogBody} onSubmit={(event) => {
      event.preventDefault();
      if (!expected || working) return;
      submit({ kind: kind === "reschedule" ? "reschedule" : "substitute-invigilator", reason: reason.trim(),
        ...(kind === "reschedule" ? { examDate, startTime, endTime } : { invigilatorId: Number(invigilatorId) }) });
    }}>
      <p>{[slot.examLabel, formatDate(slot.examDate), slot.startTime + "–" + slot.endTime, slot.invigilatorName].join(" · ")}</p>
      {slot.status === "Published" && <p className={styles.warning}>Publishing a revision can make previously issued admit cards outdated.</p>}
      {failure && <Feedback failure={failure} />}
      <fieldset className={styles.modalFields} disabled={working}>
        {kind === "reschedule" ? <>
          <label htmlFor="revision-date">New date<input id="revision-date" type="date" required value={examDate} onChange={(event) => setDate(event.target.value)} /></label>
          <label htmlFor="revision-start">Start time<input id="revision-start" type="time" required value={startTime} onChange={(event) => setStart(event.target.value)} /></label>
          <label htmlFor="revision-end">End time<input id="revision-end" type="time" required value={endTime} onChange={(event) => setEnd(event.target.value)} /></label>
        </> : <div className={styles.control}><label htmlFor="revision-invigilator">New invigilator</label><select id="revision-invigilator" required value={invigilatorId} onChange={(event) => setInvigilator(event.target.value)}>
          <option value="">Choose a staff member</option>{staff.filter((member) => member.id !== slot.invigilatorId && (!member.campus || member.campus === slot.campus))
            .map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></div>}
        <div className={`${styles.control} ${styles.wide}`}><label htmlFor="revision-reason">Reason</label><textarea id="revision-reason" rows={3} minLength={3} maxLength={255} required value={reason} onChange={(event) => setReason(event.target.value)} /></div>
      </fieldset>
      {timeError && <p className={base.error} role="alert">{timeError}</p>}
      {finish(<button type="submit" className={styles.primary} disabled={working || !expected}>{slot.status === "Published" ? "Publish revision" : "Save change"}</button>)}
    </form>}
  </dialog>;
}
