"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCopy,
  PhoneCall,
  PhoneOff,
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
 * Learning Management > Video Call Class.
 *
 * An instant call: the teacher picks a class (and optionally a few students),
 * starts the call and shares the join code. The room is the same WebRTC room
 * the live classes use — the video, the chat, the recording and the screen
 * share all stay on this school server.
 */

type VideoCall = {
  id: number;
  title: string;
  roomCode: string;
  className: string;
  subject: string;
  teacherName: string;
  campus: string;
  startsAt: string;
  startsDay: string;
  startsTime: string;
  durationMinutes: number;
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

type Draft = {
  title: string;
  className: string;
  subject: string;
  teacherName: string;
  teacherUserId: string;
  durationMinutes: string;
  notes: string;
};

const STATUS_TONE: Record<VideoCall["status"], string> = {
  Live: wa.tagGreen,
  Scheduled: wa.tagAmber,
  Completed: wa.tagSlate,
  Cancelled: wa.tagRed,
};

const emptyDraft = (): Draft => ({
  title: "", className: "", subject: "", teacherName: "", teacherUserId: "",
  durationMinutes: "30", notes: "",
});

export default function VideoCallClassView({ page }: { page: PageSpec }) {
  const [calls, setCalls] = useState<VideoCall[]>([]);
  const [summary, setSummary] = useState<Summary>({ total: 0, live: 0, scheduled: 0, completed: 0, today: 0 });
  const [classOptions, setClassOptions] = useState<string[]>([]);
  const [teacherOptions, setTeacherOptions] = useState<TeacherOption[]>([]);
  const [studentOptions, setStudentOptions] = useState<StudentOption[]>([]);
  const [pickedStudents, setPickedStudents] = useState<number[]>([]);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft());
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [callerName, setCallerName] = useState("");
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
      const response = await fetch("/api/lms/live-classes?kind=call", { cache: "no-store" });
      const payload = (await response.json()) as {
        calls?: VideoCall[];
        summary?: Summary;
        classNames?: string[];
        teachers?: TeacherOption[];
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "The calls could not be loaded.");
      setCalls(payload.calls ?? []);
      setSummary(payload.summary ?? { total: 0, live: 0, scheduled: 0, completed: 0, today: 0 });
      setClassOptions(payload.classNames ?? []);
      setTeacherOptions(payload.teachers ?? []);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The calls could not be loaded.", "bad");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    const handle = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  /** The students of the class the caller picked. */
  const loadStudents = async (className: string) => {
    setPickedStudents([]);
    if (!className) {
      setStudentOptions([]);
      return;
    }
    try {
      const response = await fetch(`/api/lms/live-classes/students?class=${encodeURIComponent(className)}`, { cache: "no-store" });
      const payload = (await response.json()) as { students?: StudentOption[] };
      setStudentOptions(payload.students ?? []);
    } catch {
      setStudentOptions([]);
    }
  };

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return calls.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!term) return true;
      return `${item.title} ${item.teacherName} ${item.className} ${item.subject} ${item.roomCode}`
        .toLowerCase()
        .includes(term);
    });
  }, [calls, search, statusFilter]);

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
      if (!response.ok) throw new Error(result.error || "The call could not be saved.");
      notify(result.message || "Saved.");
      await load();
      return result;
    } catch (err) {
      notify(err instanceof Error ? err.message : "The call could not be saved.", "bad");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const startCall = async (event: React.FormEvent) => {
    event.preventDefault();
    const result = await send({
      action: "create",
      kind: "call",
      title: draft.title,
      className: draft.className,
      subject: draft.subject,
      teacherName: draft.teacherName,
      teacherUserId: draft.teacherUserId ? Number(draft.teacherUserId) : 0,
      durationMinutes: Number(draft.durationMinutes) || 30,
      notes: draft.notes,
      studentIds: pickedStudents,
    });
    if (result) {
      setCallerName(draft.teacherName);
      setDraft(emptyDraft());
      setPickedStudents([]);
      setOpen(false);
      if (result.roomCode) setRoomCode(result.roomCode);
    }
  };

  const setStatus = (id: number, status: VideoCall["status"]) => void send({ action: "status", id, status });
  const remove = (id: number) => void send({ action: "delete", id });

  const copyJoinLink = async (item: VideoCall) => {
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
          <p className={base.eyebrow}><PhoneCall size={13} /> {page.module}</p>
          <h1>Video Call Class</h1>
          <p className={base.lead}>
            Start an instant call with a class or a single student, share the join code and talk over
            WebRTC — on this school server, not on a third-party meeting.
          </p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={busy || loading} onClick={() => setOpen((value) => !value)} type="button">
              <PhoneCall size={15} /> {open ? "Close form" : "Start a call"}
            </button>
            <button className={base.heroSecondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <Link className={base.heroSecondary} href="/lms/live-class">
              Live Classes <ArrowRight size={15} />
            </Link>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div className={tabulation.orbit} />
          <div className={tabulation.paper}><i /><i /><i /></div>
          <div className={tabulation.artTile}><PhoneCall size={22} /></div>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Video call summary">
        <div className={tabulation.metric}><span>Total calls</span><strong>{summary.total}</strong><small>Started from here</small></div>
        <div className={tabulation.metric}><span>Live now</span><strong>{summary.live}</strong><small>Waiting for someone</small></div>
        <div className={tabulation.metric}><span>Ended</span><strong>{summary.completed}</strong><small>Finished calls</small></div>
        <div className={tabulation.metric}><span>Today</span><strong>{summary.today}</strong><small>Calls on today</small></div>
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
                <h2>Start a video call</h2>
                <p>
                  The call opens straight away and gets a room code. Share the code or the join link —
                  every participant can turn their camera on and talk in the chat. This build holds up to
                  12 people in one call; beyond that a media server is needed.
                </p>
              </div>
            </div>
          </div>
          <form className={styles.form} onSubmit={startCall}>
            <label className={styles.wide}>
              <span>Topic *</span>
              <input
                maxLength={160}
                onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
                placeholder="Maths doubt clearing — call the class"
                required
                value={draft.title}
              />
            </label>
            <label>
              <span>Class</span>
              <select
                onChange={(event) => {
                  setDraft((current) => ({ ...current, className: event.target.value }));
                  void loadStudents(event.target.value);
                }}
                value={draft.className}
              >
                <option value="">All Classes</option>
                {classOptions.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label>
              <span>Caller</span>
              <select
                onChange={(event) => {
                  const teacher = teacherOptions.find((item) => String(item.userId) === event.target.value);
                  setDraft((current) => ({
                    ...current,
                    teacherUserId: event.target.value,
                    teacherName: teacher?.name ?? current.teacherName,
                  }));
                }}
                value={draft.teacherUserId}
              >
                <option value="">Choose a caller</option>
                {teacherOptions.map((teacher) => (
                  <option key={`${teacher.userId}-${teacher.name}`} value={teacher.userId}>{teacher.name}</option>
                ))}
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
              <span>Length (minutes)</span>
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
              <input
                maxLength={500}
                onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))}
                placeholder="Chapter 4 — fractions"
                value={draft.notes}
              />
            </label>

            <div className={styles.wide}>
              <span className={styles.fieldLabel}>
                Call these students {draft.className ? `of ${draft.className}` : "(pick a class first)"}
              </span>
              {draft.className && studentOptions.length ? (
                <div className={styles.studentBox}>
                  <div className={styles.controls}>
                    <button
                      className={styles.select}
                      onClick={() => setPickedStudents(
                        pickedStudents.length === studentOptions.length
                          ? []
                          : studentOptions.map((item) => item.id),
                      )}
                      type="button"
                    >
                      <Users size={13} /> {pickedStudents.length === studentOptions.length
                        ? "Clear all"
                        : `Select all (${studentOptions.length})`}
                    </button>
                    <span className={styles.hint}>
                      {pickedStudents.length ? `${pickedStudents.length} selected` : "Nobody picked yet"}
                    </span>
                  </div>
                  <div className={styles.studentList}>
                    {studentOptions.map((student) => (
                      <label className={styles.student} key={student.id}>
                        <input
                          checked={pickedStudents.includes(student.id)}
                          onChange={(event) => setPickedStudents((current) => (
                            event.target.checked
                              ? [...current, student.id]
                              : current.filter((id) => id !== student.id)
                          ))}
                          type="checkbox"
                        />
                        <span>
                          <strong>{student.name}</strong>
                          <small>{student.admissionNo}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : (
                <p className={styles.hint}>
                  {draft.className ? "No active student found in this class." : "Choose a class to load its students."}
                </p>
              )}
            </div>

            <div className={`${styles.wide} ${styles.actions}`}>
              <button className={base.heroPrimary} disabled={busy} type="submit">
                <PhoneCall size={15} /> {busy ? "Starting…" : "Start call"}
              </button>
              <button className={base.heroSecondary} onClick={() => setOpen(false)} type="button">
                Cancel
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Calls</h2>
              <p>Open a room, share the code, end the call when it is over. The recording stays with the class.</p>
            </div>
          </div>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={13} />
              <input
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Topic, caller, class or code"
                value={search}
              />
            </label>
            <select
              className={styles.select}
              onChange={(event) => setStatusFilter(event.target.value)}
              value={statusFilter}
            >
              <option value="">All statuses</option>
              <option value="Live">Live</option>
              <option value="Completed">Completed</option>
              <option value="Cancelled">Cancelled</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className={styles.skeleton} />
        ) : visible.length ? (
          <div className={styles.list}>
            {visible.map((item) => (
              <article className={styles.row} key={item.id}>
                <span className={styles.rowTime}>
                  <strong>{item.startsTime || "—"}</strong>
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
                    {` · ${item.durationMinutes} min`}
                    {item.participants ? ` · ${item.participants} in room` : ""}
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
                        setCallerName(item.teacherName);
                        setRoomCode(item.roomCode);
                      }}
                      type="button"
                    >
                      <Video size={13} /> Open room
                    </button>
                  ) : null}
                  {item.status === "Live" ? (
                    <button className={wa.btn} disabled={busy} onClick={() => setStatus(item.id, "Completed")} type="button">
                      <PhoneOff size={13} /> End call
                    </button>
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
            {calls.length
              ? "No call matches this filter."
              : "No video call yet — start one and share the code with the class."}
          </p>
        )}
      </section>

      {roomCode ? (
        <div className={styles.overlay}>
          <LiveClassRoom
            canManage
            code={roomCode}
            kind="call"
            name={callerName || "Teacher"}
            onClose={() => {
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
