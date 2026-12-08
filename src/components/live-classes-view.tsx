"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  CirclePlay,
  ClipboardCopy,
  Clock3,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Trash2,
  Users,
  Video,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./live-classes-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import wa from "./exam-marksheets-wa-view.module.css";
import LiveClassRoom from "./live-class-room";

/**
 * Learning Management > Live Classes.
 *
 * Every number and row comes from /api/lms/live-classes — the summary tiles,
 * the filters and the board are derived from the live rows. A class is
 * scheduled against a course, a class and a teacher, it gets a room code, and
 * the room itself streams video over WebRTC on this school server.
 */

type LiveClass = {
  id: number;
  kind: "class" | "call";
  title: string;
  roomCode: string;
  courseTitle: string;
  className: string;
  subject: string;
  teacherName: string;
  campus: string;
  startsAt: string;
  startsDay: string;
  startsTime: string;
  durationMinutes: number;
  meetingLink: string;
  status: "Scheduled" | "Live" | "Completed" | "Cancelled";
  notes: string;
  participants: number;
  pendingRequests: number;
  latestRecording: number | null;
  recordings: number;
};

type Summary = { total: number; live: number; scheduled: number; completed: number; today: number };

type TeacherOption = { userId: number; name: string; campus: string };
type StudentOption = { id: number; admissionNo: string; name: string; className: string; sectionName: string };
/** A course the session can hang off, with the class it belongs to. */
type CourseOption = { id: number; title: string; courseCode: string; className: string; enrolledCount: number };

type Draft = {
  title: string;
  courseId: string;
  className: string;
  subject: string;
  teacherName: string;
  teacherUserId: string;
  date: string;
  time: string;
  durationMinutes: string;
  meetingLink: string;
  notes: string;
};

const todayString = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

const emptyDraft = (today: string): Draft => ({
  title: "", courseId: "", className: "", subject: "", teacherName: "", teacherUserId: "",
  date: today, time: "09:00", durationMinutes: "45", meetingLink: "", notes: "",
});

const STATUS_TONE: Record<LiveClass["status"], string> = {
  Live: wa.tagGreen,
  Scheduled: wa.tagAmber,
  Completed: wa.tagSlate,
  Cancelled: wa.tagRed,
};

export default function LiveClassesView({ page }: { page: PageSpec }) {
  const [classes, setClasses] = useState<LiveClass[]>([]);
  const [summary, setSummary] = useState<Summary>({ total: 0, live: 0, scheduled: 0, completed: 0, today: 0 });
  const [courseOptions, setCourseOptions] = useState<CourseOption[]>([]);
  const [classOptions, setClassOptions] = useState<string[]>([]);
  const [teacherOptions, setTeacherOptions] = useState<TeacherOption[]>([]);
  const [studentOptions, setStudentOptions] = useState<StudentOption[]>([]);
  const [pickedStudents, setPickedStudents] = useState<number[]>([]);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(todayString()));
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [roomKind, setRoomKind] = useState<"class" | "call">("class");
  const timer = useRef<number | null>(null);

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (tone === "bad") setError(text);
    else setToast(text);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setToast("");
      setError("");
    }, 4200);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/lms/live-classes", { cache: "no-store" });
      const payload = (await response.json()) as {
        classes?: LiveClass[]; summary?: Summary; courses?: CourseOption[];
        classNames?: string[]; teachers?: TeacherOption[]; error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "The live classes could not be loaded.");
      setClasses(payload.classes ?? []);
      setSummary(payload.summary ?? { total: 0, live: 0, scheduled: 0, completed: 0, today: 0 });
      setCourseOptions(payload.courses ?? []);
      setClassOptions(payload.classNames ?? []);
      setTeacherOptions(payload.teachers ?? []);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The live classes could not be loaded.", "bad");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    // The first load runs on the next tick so the effect never calls setState
    // synchronously (React lint rule) and the screen paints its shell first.
    const handle = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  /** Students of the class the teacher picked in the schedule form. */
  const loadStudents = async (className: string, courseId = "") => {
    setPickedStudents([]);
    if (!className && !courseId) {
      setStudentOptions([]);
      return;
    }
    try {
      const query = courseId
        ? `/api/lms/live-classes/students?course=${encodeURIComponent(courseId)}`
        : `/api/lms/live-classes/students?class=${encodeURIComponent(className)}`;
      const response = await fetch(query, { cache: "no-store" });
      const payload = (await response.json()) as { students?: StudentOption[] };
      setStudentOptions(payload.students ?? []);
    } catch {
      setStudentOptions([]);
    }
  };

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return classes.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!term) return true;
      return `${item.title} ${item.teacherName} ${item.className} ${item.subject} ${item.courseTitle} ${item.roomCode}`
        .toLowerCase()
        .includes(term);
    });
  }, [classes, search, statusFilter]);

  /** The courses that may be attached to the class chosen in the form. */
  const courseChoices = useMemo(() => {
    if (!draft.className || draft.className === "All Classes") return courseOptions;
    return courseOptions.filter((course) => !course.className || course.className === draft.className);
  }, [courseOptions, draft.className]);

  const send = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/lms/live-classes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => ({}))) as { message?: string; error?: string; roomCode?: string };
      if (!response.ok) throw new Error(result.error || "The live class could not be saved.");
      notify(result.message || "Saved.");
      await load();
      return result;
    } catch (err) {
      notify(err instanceof Error ? err.message : "The live class could not be saved.", "bad");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const schedule = async (event: React.FormEvent) => {
    event.preventDefault();
    const result = await send({
      action: "create",
      title: draft.title,
      courseId: draft.courseId ? Number(draft.courseId) : 0,
      className: draft.className,
      subject: draft.subject,
      teacherName: draft.teacherName,
      teacherUserId: draft.teacherUserId ? Number(draft.teacherUserId) : 0,
      startsAt: `${draft.date}T${draft.time}`,
      durationMinutes: Number(draft.durationMinutes) || 45,
      meetingLink: draft.meetingLink,
      notes: draft.notes,
      studentIds: pickedStudents,
    });
    if (result) {
      setDraft(emptyDraft(draft.date));
      setPickedStudents([]);
      setOpen(false);
    }
  };

  const setStatus = (id: number, status: LiveClass["status"]) => void send({ action: "status", id, status });
  const remove = (id: number) => void send({ action: "delete", id });

  const copyJoinLink = async (item: LiveClass) => {
    const link = `${window.location.origin}/live/join/${item.roomCode}`;
    try {
      await navigator.clipboard.writeText(link);
      notify("Student join link copied.");
    } catch {
      notify(link, "bad");
    }
  };

  return (
    <div className={`${base.workspace} ${styles.page}`}>
      <header className={base.hero}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><CirclePlay size={13} /> {page.module}</p>
          <h1>Live Classes</h1>
          <p className={base.lead}>
            Schedule a live session against a course, share the room code with the class and stream
            the video over WebRTC — on this school server, not on a third-party meeting.
          </p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={busy || loading} onClick={() => setOpen((value) => !value)} type="button">
              <Plus size={15} /> {open ? "Close form" : "Schedule class"}
            </button>
            <button className={base.heroSecondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <Link className={base.heroSecondary} href="/lms">
              Course studio <ArrowRight size={15} />
            </Link>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div className={tabulation.orbit} />
          <div className={tabulation.paper}><i /><i /><i /></div>
          <div className={tabulation.artTile}><Video size={22} /></div>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Live class summary">
        <div className={tabulation.metric}><span>Total classes</span><strong>{summary.total}</strong><small>Scheduled and past</small></div>
        <div className={tabulation.metric}><span>Live now</span><strong>{summary.live}</strong><small>Running this moment</small></div>
        <div className={tabulation.metric}><span>Scheduled</span><strong>{summary.scheduled}</strong><small>Waiting to start</small></div>
        <div className={tabulation.metric}><span>Today</span><strong>{summary.today}</strong><small>Classes on today</small></div>
      </div>

      {toast ? (
        <div className={styles.toast} role="status">
          <CheckCircle2 size={15} /> {toast}
          <button aria-label="Dismiss" onClick={() => setToast("")} type="button"><X size={13} /></button>
        </div>
      ) : null}
      {error ? (
        <div className={styles.notice} role="alert">
          <span>{error}</span>
          <button aria-label="Dismiss" onClick={() => setError("")} type="button"><X size={13} /></button>
        </div>
      ) : null}

      {open ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>Schedule a live class</h2>
                <p>
        The class gets a room code; students join with that code and their admission number. They watch the
        teacher&apos;s video and use the class chat — students never send video.
      </p>
              </div>
            </div>
          </div>
          <form className={styles.form} onSubmit={schedule}>
            <label className={styles.wide}>
              <span>Class title *</span>
              <input
                maxLength={160}
                onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
                placeholder="Fractions — live doubt clearing"
                required
                value={draft.title}
              />
            </label>
            <label>
              <span>Course</span>
              <select
                onChange={(event) => {
                  const course = courseOptions.find((item) => String(item.id) === event.target.value);
                  // A course carries its own class, so choosing the course
                  // fills the class in and invites that course's learners.
                  const nextClass = course?.className || draft.className;
                  setDraft((current) => ({ ...current, courseId: event.target.value, className: nextClass }));
                  void loadStudents(nextClass, event.target.value);
                }}
                value={draft.courseId}
              >
                <option value="">No course</option>
                {courseChoices.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.title}{course.className ? ` · ${course.className}` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Class</span>
              <select
                onChange={(event) => {
                  const className = event.target.value;
                  // The class decides which courses make sense, so the course
                  // follows the class instead of standing apart from it.
                  const matches = courseOptions.filter((course) => course.className === className);
                  const courseId = matches.length === 1 ? String(matches[0].id) : "";
                  setDraft((current) => ({ ...current, className, courseId }));
                  void loadStudents(className, courseId);
                }}
                value={draft.className}
              >
                <option value="">All Classes</option>
                {classOptions.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label>
              <span>Subject</span>
              <input
                maxLength={80}
                onChange={(event) => setDraft((current) => ({ ...current, subject: event.target.value }))}
                placeholder="Mathematics"
                value={draft.subject}
              />
            </label>
            <label>
              <span>Teacher *</span>
              <select
                onChange={(event) => {
                  const teacher = teacherOptions.find((item) => String(item.userId) === event.target.value);
                  setDraft((current) => ({
                    ...current,
                    teacherUserId: event.target.value,
                    teacherName: teacher?.name ?? current.teacherName,
                  }));
                }}
                required
                value={draft.teacherUserId}
              >
                <option value="">Choose a teacher</option>
                {teacherOptions.map((teacher) => (
                  <option key={`${teacher.userId}-${teacher.name}`} value={teacher.userId}>
                    {teacher.name}{teacher.campus ? ` · ${teacher.campus}` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Date *</span>
              <input
                onChange={(event) => setDraft((current) => ({ ...current, date: event.target.value }))}
                required
                type="date"
                value={draft.date}
              />
            </label>
            <label>
              <span>Start time *</span>
              <input
                onChange={(event) => setDraft((current) => ({ ...current, time: event.target.value }))}
                required
                type="time"
                value={draft.time}
              />
            </label>
            <label>
              <span>Duration (minutes)</span>
              <input
                max={600}
                min={5}
                onChange={(event) => setDraft((current) => ({ ...current, durationMinutes: event.target.value }))}
                type="number"
                value={draft.durationMinutes}
              />
            </label>
            <label className={styles.wide}>
              <span>Notes</span>
              <textarea
                maxLength={500}
                onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))}
                placeholder="Anything the class should know"
                rows={3}
                value={draft.notes}
              />
            </label>

            <div className={styles.wide}>
              <span className={styles.fieldLabel}>
        Invite students {draft.courseId
          ? `of ${courseOptions.find((course) => String(course.id) === draft.courseId)?.title ?? "the course"}`
          : draft.className ? `of ${draft.className}` : "(pick a class first)"} — they watch and chat
      </span>
              {draft.className && studentOptions.length ? (
                <div className={styles.studentBox}>
                  <div className={styles.studentList}>
                    {studentOptions.map((student) => (
                      <label className={styles.student} key={student.id}>
                        <input
                          checked={pickedStudents.includes(student.id)}
                          onChange={(event) => setPickedStudents((current) =>
                            event.target.checked
                              ? [...current, student.id]
                              : current.filter((id) => id !== student.id))}
                          type="checkbox"
                        />
                        <span>
                          <strong>{student.name}</strong>
                          <small>{student.admissionNo}{student.sectionName ? ` · ${student.sectionName}` : ""}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                  <button
                    className={wa.btn}
                    onClick={() => setPickedStudents(pickedStudents.length === studentOptions.length ? [] : studentOptions.map((item) => item.id))}
                    type="button"
                  >
                    <Users size={13} /> {pickedStudents.length === studentOptions.length ? "Clear all" : `Select all (${studentOptions.length})`}
                  </button>
                </div>
              ) : (
                <p className={styles.hint}>
                  {draft.className ? "No active student found in this class." : "Choose a class to load its students."}
                </p>
              )}
              <div className={styles.linkRow}>
                <Link className={styles.linkAction} href={`/lms?newCourse=1&className=${encodeURIComponent(draft.className || "")}`}>
                  <BookOpen size={13} /> New course for {draft.className || "this class"}
                </Link>
                <small>A class without a course gets one here — the session then stays linked to it.</small>
              </div>
            </div>

            <div className={styles.actions}>
              <button className={wa.btnPrimary} disabled={busy} type="submit"><Plus size={14} /> Schedule class</button>
              <button className={wa.btn} disabled={busy} onClick={() => setOpen(false)} type="button">Cancel</button>
            </div>
          </form>
        </section>
      ) : null}

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>{open ? "02" : "01"}</span>
            <div>
              <h2>Class board</h2>
              <p>Go live with the built-in room, share the code with the class, or end a session afterwards.</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={14} />
              <input
                aria-label="Search live classes"
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Title, teacher, class, code"
                type="search"
                value={search}
              />
            </label>
            <select
              aria-label="Filter by status"
              className={styles.select}
              onChange={(event) => setStatusFilter(event.target.value)}
              value={statusFilter}
            >
              <option value="">All statuses</option>
              <option value="Live">Live</option>
              <option value="Scheduled">Scheduled</option>
              <option value="Completed">Completed</option>
              <option value="Cancelled">Cancelled</option>
            </select>
            {search || statusFilter ? (
              <button className={wa.btn} onClick={() => { setSearch(""); setStatusFilter(""); }} type="button">Clear</button>
            ) : null}
          </div>
        </div>

        {loading ? (
          <div className={styles.skeleton} aria-hidden="true"><i /><i /><i /></div>
        ) : visible.length ? (
          <div className={styles.list}>
            {visible.map((item) => (
              <article className={styles.row} key={item.id}>
                <span className={styles.rowTime}>
                  <Clock3 size={13} />
                  <strong>{item.startsTime}</strong>
                  <small>{item.startsDay}</small>
                </span>
                <span className={styles.rowBody}>
                  <strong>
                    {item.title}
                    {item.roomCode ? <em className={styles.code}>{item.roomCode}</em> : null}
                  </strong>
                  <small>
                    {item.teacherName}
                    {item.className ? ` · ${item.className}` : ""}
                    {item.subject ? ` · ${item.subject}` : ""}
                    {item.courseTitle ? ` · ${item.courseTitle}` : ""}
                    {` · ${item.durationMinutes} min`}
                    {item.participants ? ` · ${item.participants} in room` : ""}
                    {item.pendingRequests ? ` · ${item.pendingRequests} invited` : ""}
                    {item.recordings ? ` · ${item.recordings} recording${item.recordings === 1 ? "" : "s"}` : ""}
                  </small>
                  {item.notes ? <em>{item.notes}</em> : null}
                </span>
                <span className={styles.rowEnd}>
                  <span className={STATUS_TONE[item.status]}>{item.status}</span>
                  {item.roomCode ? (
                    <button
                      aria-label={`Copy the join link of ${item.title}`}
                      className={wa.btn}
                      disabled={busy}
                      onClick={() => void copyJoinLink(item)}
                      type="button"
                    >
                      <ClipboardCopy size={13} /> Copy link
                    </button>
                  ) : null}
                  {item.status !== "Completed" && item.status !== "Cancelled" ? (
                    <button
                      className={wa.btn}
                      disabled={busy || !item.roomCode}
                      onClick={() => {
                        setRoomKind(item.kind);
                        setRoomCode(item.roomCode);
                      }}
                      type="button"
                    >
                      <Radio size={13} /> {item.status === "Live" ? "Open room" : "Go live"}
                    </button>
                  ) : null}
                  {item.status === "Live" ? (
                    <button className={wa.btn} disabled={busy} onClick={() => setStatus(item.id, "Completed")} type="button">
                      <CheckCircle2 size={13} /> Complete
                    </button>
                  ) : null}
                  {item.status !== "Completed" && item.status !== "Cancelled" ? (
                    <button className={wa.btn} disabled={busy} onClick={() => setStatus(item.id, "Cancelled")} type="button">Cancel</button>
                  ) : null}
                  {item.latestRecording ? (
                    <a
                      className={wa.btn}
                      download
                      href={`/api/lms/live-classes/recordings/${item.latestRecording}`}
                    >
                      <Video size={13} /> Recording
                    </a>
                  ) : null}
                  <button
                    aria-label={`Remove ${item.title}`}
                    className={wa.btn}
                    disabled={busy}
                    onClick={() => remove(item.id)}
                    type="button"
                  >
                    <Trash2 size={13} />
                  </button>
                </span>
              </article>
            ))}
          </div>
        ) : (
          <p className={wa.empty}>
            {classes.length
              ? "No live class matches this filter — clear it to see the whole board."
              : "No live class scheduled yet — use “Schedule class” to plan the first session."}
          </p>
        )}
      </section>

      <section className={styles.banner}>
        <span className={styles.bannerIcon}><CalendarClock size={16} /></span>
        <div className={styles.bannerText}>
          <strong>Live classes belong to a course</strong>
          <p>
            A session can be attached to a course in the studio, but it stays a class of its own —
            its own time, teacher, room code and record of what happened.
          </p>
        </div>
        <Link className={styles.bannerLink} href="/lms">Open the studio <ArrowRight size={14} /></Link>
      </section>

      {roomCode ? (
        <div className={styles.overlay}>
          <LiveClassRoom
            canManage
            kind={roomKind}
            code={roomCode}
            name="Teacher"
            onClose={() => {
            // The room may have saved a recording — read the board again so
            // the recording link shows up right away.
            setRoomCode(null);
            void load();
          }}
            role="teacher"
          />
        </div>
      ) : null}
    </div>
  );
}
