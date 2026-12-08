"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarDays, Check, Clock3, DoorOpen, FilePenLine, LockKeyhole, RefreshCw, Save, Send, ShieldCheck, Trash2, Users } from "lucide-react";
import { useCampusValue } from "@/lib/campus-context";
import { capacityOf, slotAnnouncement, validateSlot, type Options, type SlotDraft, type SlotRecord, type SlotReview } from "@/lib/exam-timetable";
import base from "./exam-grades-particular-view.module.css";
import styles from "./exam-timetable-create-view.module.css";

type Directory = { options: Options; slots: SlotRecord[]; userRole: string };
type ActionResult = { slotId?: number; review?: SlotReview; message?: string };
const api = "/api/exam-management/exam-timetable";
const steps = ["Sitting details", "Collision check", "Review & publish"] as const;

function emptyDraft(campus = "", sessionName = ""): SlotDraft {
  return {
    campus, sessionName, examId: null, examNo: "", examLabel: "", classId: null, className: "", sectionIds: [], sectionNames: [],
    subjectId: null, subjectName: "", examDate: new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Karachi" }).format(new Date()),
    startTime: "09:00", endTime: "10:30", room: "", invigilatorId: null, invigilatorName: "", accommodationsRestricted: false, restrictedNotes: "",
    notifyParents: true, notifyStaff: true,
  };
}

async function request<T>(suffix = "", body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(api + suffix, {
    signal, cache: "no-store", ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || "The timetable request could not be completed."), { review: result.review });
  return result as T;
}

function fieldsInScope(section: Options["sections"][number], slot: SlotDraft) {
  return section.className === slot.className && (!section.campus || section.campus === slot.campus) &&
    (!section.sessionName || section.sessionName === slot.sessionName);
}

export default function ExamTimetableCreateView() {
  const campus = useCampusValue();
  const id = Number(useSearchParams().get("edit")) || 0;
  return <TimetableWorkspace key={campus + ":" + id} campus={campus} editId={id} />;
}

function TimetableWorkspace({ campus, editId }: { campus: string; editId: number }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [draft, setDraft] = useState(() => emptyDraft(campus));
  const [saved, setSaved] = useState<SlotDraft>(() => emptyDraft(campus));
  const [status, setStatus] = useState<"New" | "Draft" | "Published">("New");
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(true);
  const [review, setReview] = useState<SlotReview | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const jump = useRef(false);
  const readOnly = status === "Published";
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const load = useCallback(async (id: number, signal?: AbortSignal) => {
    setBusy(true);
    setError("");
    try {
      const [data, record] = await Promise.all([
        request<Directory>("", undefined, signal),
        id ? request<{ slot: SlotRecord }>(`?id=${id}`, undefined, signal) : null,
      ]);
      if (signal?.aborted) return;
      setDirectory(data);
      const slot = record?.slot;
      const loaded = slot ?? emptyDraft(campus || data.options.campuses[0], data.options.sessions[0]);
      setDraft(loaded);
      setSaved(loaded);
      setStatus(slot?.status ?? "New");
      setReview(null);
      setStep(0);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "The timetable could not be loaded.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, [campus]);

  useEffect(() => {
    const control = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(editId, control.signal);
    return () => control.abort();
  }, [editId, load]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (!jump.current) return;
    jump.current = false;
    stepHeading.current?.focus({ preventScroll: true });
    stepHeading.current?.scrollIntoView({ block: "start" });
  }, [step]);

  const options = directory?.options;
  const isAdmin = directory?.userRole === "admin";
  const linked = options?.exams.find((exam) => exam.id === draft.examId);
  const availableSections = (options?.sections ?? []).filter((section) => fieldsInScope(section, draft) &&
    (!linked?.sectionNames || linked.sectionNames.split(",").some((name) => name.trim() === section.name)));
  const rooms = (options?.rooms ?? []).filter((room) => !room.campus || room.campus === draft.campus);
  const room = rooms.find((item) => item.room.toLowerCase() === draft.room.trim().toLowerCase() && item.campus === draft.campus) ??
    rooms.find((item) => item.room.toLowerCase() === draft.room.trim().toLowerCase());
  const estimate = availableSections.filter((section) => draft.sectionIds.includes(section.id)).reduce((count, section) => count + section.students, 0);
  const capacity = review?.capacity ?? capacityOf(readOnly ? (draft as SlotRecord).studentCount : estimate, readOnly ? (draft as SlotRecord).roomCapacity : room?.capacity ?? 0);
  const fieldErrors = validateSlot(draft);
  const publishBlocked = !review || review.errors.length > 0 || review.conflicts.some((conflict) => conflict.severity === "error") || capacity.status === "over";
  const drafts = (directory?.slots ?? []).filter((slot) => slot.status === "Draft" && slot.id !== draft.id);
  const related = (directory?.slots ?? []).filter((slot) => slot.status === "Published" && slot.id !== draft.id &&
    slot.examDate === draft.examDate && slot.campus === draft.campus && slot.className === draft.className && draft.className);

  const change = (next: Partial<SlotDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setReview(null);
    setMessage("");
    setError("");
  };

  const reload = (id: number) => {
    if (dirty && !window.confirm("Discard unsaved changes and open the selected sitting?")) return;
    setMessage("");
    void load(id);
  };

  const navigate = (index: number) => {
    if (index === step) return;
    jump.current = true;
    setStep(index);
  };

  const pickExam = (value: string) => {
    const exam = options?.exams.find((item) => String(item.id) === value);
    if (!exam) { change({ examId: null, examNo: "" }); return; }
    const next = {
      examId: exam.id, examNo: exam.examNo, examLabel: exam.name, classId: exam.classId, className: exam.className,
      campus: exam.campus || draft.campus, sessionName: exam.sessionName || draft.sessionName,
      subjectId: exam.subjectId, subjectName: exam.subjectName, examDate: exam.assessmentDate || draft.examDate,
      ...(exam.campus !== draft.campus ? { room: "", invigilatorId: null, invigilatorName: "" } : {}),
    };
    const selected = options?.sections.filter((section) => fieldsInScope(section, { ...draft, ...next }) &&
      (exam.sectionIds?.includes(section.id) || exam.sectionNames.split(",").some((name) => name.trim() === section.name))) ?? [];
    change({ ...next, sectionIds: selected.map((section) => section.id), sectionNames: selected.map((section) => section.name) });
  };

  const toggleSection = (section: Options["sections"][number]) => {
    const selected = draft.sectionIds.includes(section.id);
    change({
      sectionIds: selected ? draft.sectionIds.filter((id) => id !== section.id) : [...draft.sectionIds, section.id],
      sectionNames: selected ? draft.sectionNames.filter((name) => name !== section.name) : [...draft.sectionNames, section.name],
    });
  };

  const act = async (kind: "check" | "save-draft" | "publish" | "delete") => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (kind === "check") {
        const result = await request<SlotReview>("", { kind, ...draft });
        setReview(result);
        navigate(1);
        return;
      }
      const result = await request<ActionResult>("", kind === "save-draft" ? { kind, ...draft } : { kind, id: draft.id });
      if (result.review) setReview(result.review);
      if (kind === "save-draft") {
        const next = { ...draft, id: result.slotId };
        setDraft(next);
        setSaved(next);
        setStatus("Draft");
      } else if (kind === "publish") {
        const published = { ...draft, studentCount: result.review?.capacity.studentCount ?? estimate, roomCapacity: result.review?.capacity.roomCapacity ?? 0 };
        setDraft(published);
        setSaved(published);
        setStatus("Published");
      } else {
        const next = emptyDraft(campus || options?.campuses[0], options?.sessions[0]);
        setDraft(next);
        setSaved(next);
        setStatus("New");
        setReview(null);
        navigate(0);
      }
      setMessage(result.message || "");
      try { setDirectory(await request<Directory>()); }
      catch { setError("The sitting was updated. Refresh to reload the directory."); }
    } catch (err) {
      const failure = err as Error & { review?: SlotReview };
      if (failure.review) {
        setReview(failure.review);
        navigate(1);
      }
      setError(failure.message || "The action could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  return <section className={`${base.workspace} ${styles.workspace}`}>
    <header className={`${base.hero} ${styles.hero}`}>
      <div className={base.heroCopy}>
        <p className={base.eyebrow}><CalendarDays size={17} /> Exam management</p>
        <h1>Add Exam Timetable</h1>
        <p>Plan a sitting, check the room and roster, and publish the schedule when it’s ready.</p>
        <div className={base.heroActions}>
          <button type="button" className={base.heroPrimary} disabled={busy || !directory || readOnly} onClick={() => void act("check")}><ShieldCheck size={16} /> Check collisions</button>
          <button type="button" className={base.heroSecondary} disabled={busy} onClick={() => reload(draft.id || (directory ? 0 : editId))}><RefreshCw size={15} className={busy ? base.spin : undefined} /> Refresh</button>
        </div>
      </div>
      <div className={styles.art} aria-hidden="true"><div><CalendarDays size={49} /></div><span><Clock3 size={30} /></span></div>
    </header>

    {error && <div className={base.error} role="alert">{error}</div>}
    {message && <div className={base.notice} role="status">{message}</div>}
    <section className={styles.draftStrip} aria-label="Draft directory">
      <div><strong>{status === "New" ? "New sitting" : status === "Draft" ? "Saved draft" : "Published sitting"}</strong>
        <small>{draft.examLabel || "Select a linked exam or enter a title."}{dirty ? " · Unsaved changes" : ""}</small></div>
      <div className={base.actions}>
        {status !== "New" && <button type="button" className={base.secondary} disabled={busy} onClick={() => reload(0)}>New sitting</button>}
        {!!drafts.length && <select aria-label="Open a saved draft" value="" disabled={busy} onChange={(event) => reload(Number(event.target.value))}>
          <option value="" disabled>Open a saved draft</option>{drafts.map((slot) => <option key={slot.id} value={slot.id}>{slot.examLabel} · {slot.examDate}</option>)}
        </select>}
        <Link className={base.secondary} href="/exam-management/exam-timetable/manage-timetable">Manage timetable <ArrowRight size={14} /></Link>
      </div>
    </section>

    <ol className={styles.steps} aria-label="Timetable setup">{steps.map((label, index) => <li key={label}>
      <button type="button" aria-current={index === step ? "step" : undefined} disabled={busy || !directory || (index === 2 && !readOnly && (fieldErrors.length > 0 || !review || review.errors.length > 0))}
        onClick={() => { if (index === 1 && !review && !readOnly) void act("check"); else navigate(index); }}>
        <span>{index < step ? <Check size={15} /> : index + 1}</span> {label}
      </button>
    </li>)}</ol>

    <div className={styles.layout}>
      <section className={base.panel}>
        {step === 0 && <>
          <div className={base.heading}><span className={base.icon}><FilePenLine size={18} /></span><div>
            <h2 tabIndex={-1} ref={stepHeading}>Sitting details</h2><p>Choose the audience, room, and invigilator.</p>
          </div></div>
          <fieldset className={styles.fields} disabled={busy || !directory || readOnly}>
            <label>Linked exam<select value={draft.examId ?? ""} onChange={(event) => pickExam(event.target.value)}>
              <option value="">Enter exam manually</option>
              {draft.examId && !linked && <option value={draft.examId}>{draft.examNo || draft.examLabel}</option>}
              {(options?.exams ?? []).map((exam) => <option key={exam.id} value={exam.id}>{exam.name} · {exam.examNo}</option>)}
            </select></label>
            <label>Exam title<input required maxLength={150} value={draft.examLabel} onChange={(event) => change({ examLabel: event.target.value })} /></label>
            <label>Campus<select aria-label="Sitting campus" required disabled={!!draft.examId || !!campus} value={draft.campus} onChange={(event) => change({
              campus: event.target.value, sectionIds: [], sectionNames: [], room: "", invigilatorId: null, invigilatorName: "",
            })}><option value="">Choose campus</option>{(options?.campuses ?? []).map((item) => <option key={item}>{item}</option>)}</select></label>
            <label>Academic session<select required disabled={!!draft.examId} value={draft.sessionName} onChange={(event) => change({ sessionName: event.target.value, sectionIds: [], sectionNames: [] })}>
              <option value="">Choose session</option>{(options?.sessions ?? []).map((item) => <option key={item}>{item}</option>)}
            </select></label>
            <label>Class<select required disabled={!!draft.examId} value={draft.className} onChange={(event) => {
              const item = options?.classes.find((choice) => choice.name === event.target.value);
              change({ className: item?.name || "", classId: item?.id ?? null, sectionIds: [], sectionNames: [] });
            }}><option value="">Choose class</option>{(options?.classes ?? []).map((item) => <option key={item.id}>{item.name}</option>)}</select></label>
            <label>Subject<select required disabled={!!draft.examId} value={draft.subjectId ?? options?.subjects.find((item) => item.name === draft.subjectName)?.id ?? ""} onChange={(event) => {
              const item = options?.subjects.find((choice) => choice.id === Number(event.target.value));
              change({ subjectName: item?.name || "", subjectId: item?.id ?? null });
            }}><option value="">Choose subject</option>{(options?.subjects ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Exam date<input required type="date" value={draft.examDate} onChange={(event) => change({ examDate: event.target.value })} /></label>
            <label>Start time<input required type="time" value={draft.startTime} onChange={(event) => change({ startTime: event.target.value })} /></label>
            <label>End time<input required type="time" value={draft.endTime} onChange={(event) => change({ endTime: event.target.value })} /></label>
            <label>Room<input required list="exam-timetable-rooms" maxLength={60} value={draft.room} onChange={(event) => change({ room: event.target.value })} />
              <datalist id="exam-timetable-rooms">{[...new Set(rooms.map((item) => item.room))].map((item) => <option key={item} value={item} />)}</datalist>
            </label>
            <label>Invigilator<select required value={draft.invigilatorId ?? ""} onChange={(event) => {
              const staff = options?.staff.find((item) => item.id === Number(event.target.value));
              change({ invigilatorId: staff?.id ?? null, invigilatorName: staff?.name.trim() || "" });
            }}><option value="">Choose invigilator</option>{(options?.staff ?? []).filter((staff) => !staff.campus || staff.campus === draft.campus)
              .map((staff) => <option key={staff.id} value={staff.id}>{staff.name}</option>)}</select></label>

            <fieldset className={styles.sections}>
              <legend>Sections</legend>
              {availableSections.length ? availableSections.map((item) => <label key={item.id}>
                <input type="checkbox" checked={draft.sectionIds.includes(item.id)} onChange={() => toggleSection(item)} />
                <span>{item.name}</span>
              </label>) : <small>{draft.className ? "No sections match the current class, campus, and session." : "Choose a class to see its sections."}</small>}
            </fieldset>
            <div className={styles.private}>
              <label><input type="checkbox" disabled={!isAdmin} checked={draft.accommodationsRestricted} onChange={(event) => change({
                accommodationsRestricted: event.target.checked, ...(event.target.checked ? {} : { restrictedNotes: "" }),
              })} /> <LockKeyhole size={15} /> Special accommodations</label>
              {draft.accommodationsRestricted && (isAdmin ? <div className={base.field}><label htmlFor="sitting-private-notes">Restricted notes</label>
                <textarea id="sitting-private-notes" rows={3} maxLength={2000} value={draft.restrictedNotes} onChange={(event) => change({ restrictedNotes: event.target.value })} /></div> :
                <p>Only administrators can access these notes.</p>)}
            </div>
          </fieldset>
          <div className={styles.footer}>
            <button type="button" className={base.secondary} disabled={busy || !directory || readOnly || !!fieldErrors.length} onClick={() => void act("save-draft")}><Save size={15} /> Save draft</button>
            <button type="button" className={base.primary} disabled={busy || !directory} onClick={() => readOnly ? navigate(1) : void act("check")}><ShieldCheck size={15} /> Review collisions <ArrowRight size={14} /></button>
          </div>
        </>}

        {step === 1 && <>
          <div className={base.heading}><span className={base.icon}><ShieldCheck size={18} /></span><div><h2 tabIndex={-1} ref={stepHeading}>Collision check</h2>
            <p>Checks use the current school roster and published sittings.</p></div></div>
          {readOnly && !review ? <p className={base.notice}>This sitting has been published.</p> : review && <div className={styles.checkResults}>
            {!!review.errors.length && <ul className={base.error}>{review.errors.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
            {!review.errors.length && <>
              <p className={review.capacity.status === "over" ? base.error : review.capacity.status === "ok" ? base.notice : styles.warning}>{review.capacity.message}</p>
              {review.conflicts.length ? <ul>{review.conflicts.map((conflict) => <li key={conflict.kind + conflict.detail}><strong>{conflict.message}</strong><small>{conflict.detail}</small></li>)}</ul> :
                <p className={base.notice}><Check size={15} /> No published sitting conflicts.</p>}
            </>}
          </div>}
          <div className={styles.footer}><button type="button" className={base.secondary} disabled={busy} onClick={() => navigate(0)}><ArrowLeft size={15} /> Back</button>
            <button type="button" className={base.secondary} disabled={busy || readOnly} onClick={() => void act("check")}><RefreshCw size={15} /> Run checks again</button>
            <button type="button" className={base.primary} disabled={busy || (!readOnly && (!review || !!review.errors.length))} onClick={() => navigate(2)}>Review & publish <ArrowRight size={15} /></button>
          </div>
        </>}

        {step === 2 && <>
          <div className={base.heading}><span className={base.icon}><Send size={17} /></span><div><h2 tabIndex={-1} ref={stepHeading}>Review & publish</h2>
            <p>{readOnly ? "This sitting is live." : "Confirm the sitting and choose who to notify."}</p></div></div>
          <p className={styles.announcement}>{slotAnnouncement(draft)}</p>
          <fieldset className={styles.notifications} disabled={busy || readOnly}>
            <legend>Publication notifications</legend>
            <label><input type="checkbox" checked={draft.notifyParents} onChange={(event) => {
              setDraft((current) => ({ ...current, notifyParents: event.target.checked }));
            }} /> Parent inbox and SMS queue</label>
            <label><input type="checkbox" checked={draft.notifyStaff} onChange={(event) => {
              setDraft((current) => ({ ...current, notifyStaff: event.target.checked }));
            }} /> Invigilator and class teacher inbox</label>
          </fieldset>
          {!readOnly && <p className={publishBlocked ? styles.warning : styles.helper}>{publishBlocked ? "Resolve blocking checks before publishing." : "Save the latest changes before publishing."}</p>}
          <div className={styles.footer}><button type="button" className={base.secondary} disabled={busy} onClick={() => navigate(1)}><ArrowLeft size={15} /> Back</button>
            {!readOnly && <><button type="button" className={base.secondary} disabled={busy || !!fieldErrors.length} onClick={() => void act("save-draft")}><Save size={15} /> Save draft</button>
              <button type="button" className={base.primary} disabled={busy || !draft.id || dirty || publishBlocked} onClick={() => {
                if (window.confirm("Publish this sitting and notify the selected audiences?")) void act("publish");
              }}><Send size={15} /> Publish sitting</button></>}
          </div>
        </>}
      </section>

      <aside className={styles.rail}>
        <section className={base.panel}>
          <h3><Users size={17} /> Sitting load</h3>
          <dl><div><dt>{review || readOnly ? "Students expected" : "Student estimate"}</dt><dd>{capacity.studentCount}</dd></div>
            <div><dt>Room seats</dt><dd>{capacity.roomCapacity || "Unknown"}</dd></div><div><dt>Sections</dt><dd>{draft.sectionNames.length}</dd></div></dl>
          {capacity.roomCapacity > 0 && <progress aria-label="Room occupancy" max={capacity.roomCapacity} value={Math.min(capacity.studentCount, capacity.roomCapacity)} />}
          <p className={capacity.status === "over" ? styles.warning : styles.helper}>{capacity.message}</p>
        </section>
        <section className={base.panel}>
          <h3><DoorOpen size={17} /> Sitting preview</h3>
          <dl><div><dt>Campus</dt><dd>{draft.campus || "—"}</dd></div><div><dt>Date</dt><dd>{draft.examDate || "—"}</dd></div>
            <div><dt>Time</dt><dd>{draft.startTime}–{draft.endTime}</dd></div><div><dt>Room</dt><dd>{draft.room || "—"}</dd></div></dl>
          {!!related.length && <p className={styles.helper}>{related.length} published sitting(s) for this class on the same date.</p>}
          {status === "Draft" && draft.id && <button type="button" className={base.secondary} disabled={busy} onClick={() => {
            if (window.confirm("Delete this saved draft?")) void act("delete");
          }}><Trash2 size={14} /> Delete draft</button>}
        </section>
      </aside>
    </div>
  </section>;
}
