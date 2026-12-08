"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, BookOpen, CalendarDays, CheckCircle2, ChevronRight, Clock, FileText, Film,
  GraduationCap, Link2, ListChecks, LogOut, PlayCircle, Radio, Users,
} from "lucide-react";
import type { LmsLesson, LmsLessonType } from "@/lib/lms";
import LessonContent from "./lms-lesson-content";
import styles from "./lms-student.module.css";

/**
 * The student face of a course.
 *
 * A student has no school login. They open the course with the course code
 * and their admission number — the same way they join a live class — and the
 * server checks both against the register and the enrolment before it hands
 * over a ticket. With that ticket they open every published lesson, read the
 * document, watch the video, and mark a lesson complete themselves.
 */

type Lesson = LmsLesson & { learnerState: string };

type Payload = {
  ticket: string;
  student: { id: number; name: string; admissionNo: string; className: string; sectionName: string };
  course: {
    id: number; courseCode: string; title: string; summary: string; className: string;
    teacherName: string; version: number; publishedAt: string;
  };
  enrollment: { id: number; status: string; progressPct: number; enrolledAt: string };
  lessons: Lesson[];
  liveClasses: {
    id: number; kind: string; title: string; subject: string; teacherName: string;
    status: string; roomCode: string; startsAt: string; durationMinutes: number;
    courseId: number;
  }[];
};

const TYPE_ICON: Record<LmsLessonType, typeof Film> = {
  Video: Film,
  Text: FileText,
  File: FileText,
  Link: Link2,
  Quiz: ListChecks,
};

const STORAGE = "ef-lms-ticket";

export default function LmsStudentView({ courseCode }: { courseCode: string }) {
  const [code, setCode] = useState(courseCode);
  const [admissionNo, setAdmissionNo] = useState("");
  const [payload, setPayload] = useState<Payload | null>(null);
  const [openLesson, setOpenLesson] = useState<Lesson | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [showAllLive, setShowAllLive] = useState(false);

  const refresh = useCallback(async (ticket: string) => {
    const response = await fetch(`/api/lms/learn?t=${encodeURIComponent(ticket)}`);
    const data = await response.json().catch(() => null) as Payload & { error?: string } | null;
    if (!response.ok || !data) {
      setError(data?.error || "The course could not be opened.");
      setPayload(null);
      return;
    }
    setError("");
    setPayload(data);
    try { window.sessionStorage.setItem(`${STORAGE}:${courseCode}`, ticket); } catch { /* optional */ }
  }, [courseCode]);

  // A ticket survives a reload of the same course.
  useEffect(() => {
    if (!courseCode) return;
    try {
      const saved = window.sessionStorage.getItem(`${STORAGE}:${courseCode}`);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The saved ticket is the initial request of this page.
      if (saved) void refresh(saved);
    } catch { /* storage is optional */ }
  }, [courseCode, refresh]);

  const enter = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!code.trim() || !admissionNo.trim()) {
      setError("Enter the course code and your admission number.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/lms/learn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enter", code: code.trim(), admissionNo: admissionNo.trim() }),
      });
      const data = await response.json().catch(() => null) as Payload & { error?: string } | null;
      if (!response.ok || !data) {
        setError(data?.error || "The course could not be opened.");
        return;
      }
      setPayload(data);
      try { window.sessionStorage.setItem(`${STORAGE}:${code.trim().toUpperCase()}`, data.ticket); } catch { /* optional */ }
    } catch {
      setError("The course could not be opened. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const mark = async (lesson: Lesson, status: "Started" | "Completed") => {
    if (!payload) return;
    setBusy(true);
    setNote("");
    try {
      const response = await fetch("/api/lms/learn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "progress", ticket: payload.ticket, lessonId: lesson.id, status }),
      });
      const data = await response.json().catch(() => null) as { error?: string; done?: number; total?: number } | null;
      if (!response.ok || !data) {
        setError(data?.error || "The lesson could not be updated.");
        return;
      }
      setError("");
      await refresh(payload.ticket);
      setOpenLesson((current) => current && current.id === lesson.id ? { ...current, learnerState: status } : current);
      setNote(status === "Completed" ? "Lesson completed — well done." : "Lesson started.");
    } catch {
      setError("The lesson could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    try { window.sessionStorage.removeItem(`${STORAGE}:${courseCode}`); } catch { /* optional */ }
    setPayload(null);
    setOpenLesson(null);
  };

  const doneCount = useMemo(
    () => (payload?.lessons || []).filter((lesson) => lesson.learnerState === "Completed").length,
    [payload],
  );

  if (!payload) {
    return (
      <main className={styles.shell}>
        <div className={styles.entryWrap}>
          <form className={styles.entryCard} onSubmit={enter}>
            <span className={styles.entryIcon}><GraduationCap size={22} /></span>
            <h1>Open my course</h1>
            <p className={styles.entryLead}>
              Enter the course code your teacher gave you together with your admission number.
              You will see every lesson of the course and can open the video, document or file yourself.
            </p>

            <label>
              <span>Course code</span>
              <input
                autoComplete="off"
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="LMS-2026-33307"
                required
                value={code}
              />
            </label>
            <label>
              <span>Admission number</span>
              <input
                autoComplete="off"
                onChange={(event) => setAdmissionNo(event.target.value.toUpperCase())}
                placeholder="EF-2026-0005"
                required
                value={admissionNo}
              />
            </label>

            {error ? <p className={styles.error} role="alert"><AlertTriangle size={14} /> {error}</p> : null}

            <button className={styles.primaryBtn} disabled={busy} type="submit">
              <PlayCircle size={15} /> {busy ? "Opening…" : "Open my course"}
            </button>
            <p className={styles.entryNote}>
              Your admission number is checked against the school register. A student can only open the course they are enrolled in.
            </p>
          </form>
        </div>
      </main>
    );
  }

  const { course, student, enrollment, lessons, liveClasses } = payload;

  // The live rooms are a long list on a busy campus, so only the nearest few
  // are shown until the student asks for the rest.
  const visibleLive = showAllLive ? liveClasses.length : 3;

  return (
    <main className={styles.shell}>
      <header className={styles.head}>
        <div className={styles.brand}>
          <span className={styles.brandIcon}><GraduationCap size={17} /></span>
          <div>
            <strong>EduFusion Suite</strong>
            <span>{student.name} · {student.admissionNo}</span>
          </div>
        </div>
        <button className={styles.ghostBtn} onClick={signOut} type="button"><LogOut size={14} /> Sign out</button>
      </header>

      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>{course.courseCode} · {course.className}</p>
          <h1>{course.title}</h1>
          <p className={styles.heroLead}>{course.summary || `Taught by ${course.teacherName}.`}</p>
          <div className={styles.chips}>
            <span className={styles.chip}><BookOpen size={12} /> {lessons.length} lessons</span>
            <span className={styles.chip}><Users size={12} /> {course.teacherName}</span>
            <span className={styles.chip}><CheckCircle2 size={12} /> {doneCount}/{lessons.length} done</span>
          </div>
        </div>
        <div className={styles.progressCard}>
          <span className={styles.progressValue}>{enrollment.progressPct}%</span>
          <span className={styles.progressLabel}>Course progress</span>
          <span className={styles.progressTrack}><span style={{ width: `${enrollment.progressPct}%` }} /></span>
        </div>
      </section>

      {liveClasses.length ? (
        <section className={styles.liveRow}>
          {liveClasses.slice(0, visibleLive).map((live) => (
            <a className={styles.liveCard} href={`/live/join/${live.roomCode}`} key={live.id} rel="noopener noreferrer" target="_blank">
              <span className={live.status === "Live" ? styles.liveIconLive : styles.liveIcon}>
                {live.kind === "call" ? <Radio size={15} /> : <PlayCircle size={15} />}
              </span>
              <span className={styles.liveCopy}>
                <strong>{live.kind === "call" ? "Video call" : "Live class"} · {live.title}</strong>
                <small>
                  {live.subject || course.className} · {live.startsAt || "time to be announced"}
                  {live.roomCode ? ` · code ${live.roomCode}` : ""}
                </small>
              </span>
              {live.courseId === course.id ? <span className={styles.liveBadge}>This course</span> : null}
              <ChevronRight size={16} />
            </a>
          ))}
          {liveClasses.length > visibleLive ? (
            <button className={styles.liveMore} onClick={() => setShowAllLive(true)} type="button">
              Show all {liveClasses.length} sessions
            </button>
          ) : null}
          {showAllLive && liveClasses.length > 3 ? (
            <button className={styles.liveMore} onClick={() => setShowAllLive(false)} type="button">
              Show fewer
            </button>
          ) : null}
        </section>
      ) : null}

      <div className={styles.columns}>
        <section className={styles.lessonPane}>
          <h2>Lessons</h2>
          <ol className={styles.lessonList}>
            {lessons.map((lesson) => {
              const Icon = TYPE_ICON[lesson.lessonType] ?? FileText;
              const done = lesson.learnerState === "Completed";
              return (
                <li key={lesson.id}>
                  <button
                    className={styles.lessonCard + (done ? ` ${styles.lessonCardDone}` : "") + (openLesson?.id === lesson.id ? ` ${styles.lessonCardOpen}` : "")}
                    onClick={() => { setOpenLesson(lesson); setNote(""); }}
                    type="button"
                  >
                    <span className={styles.lessonNo}>{done ? <CheckCircle2 size={14} /> : lesson.sequenceNo}</span>
                    <span className={styles.lessonInfo}>
                      <strong>{lesson.title}</strong>
                      <small>
                        <Icon size={11} /> {lesson.lessonType}
                        {lesson.durationMinutes ? ` · ${lesson.durationMinutes} min` : ""}
                        {lesson.releaseDate ? ` · ${lesson.releaseDate}` : ""}
                      </small>
                    </span>
                    {done ? <span className={styles.doneTag}>Done</span> : null}
                  </button>
                </li>
              );
            })}
            {!lessons.length ? <li className={styles.emptyLessons}>No lesson is open for you yet.</li> : null}
          </ol>
        </section>

        <section className={styles.viewerPane}>
          {openLesson ? (
            <>
              <div className={styles.viewerHead}>
                <div>
                  <p className={styles.eyebrow}>Lesson {openLesson.sequenceNo}</p>
                  <h2>{openLesson.title}</h2>
                </div>
                <button className={styles.ghostBtn} onClick={() => setOpenLesson(null)} type="button"><ChevronRight size={14} /> Close</button>
              </div>

              <div className={styles.chips}>
                <span className={styles.chip}><Clock size={12} /> {openLesson.durationMinutes || 0} min</span>
                {openLesson.releaseDate ? <span className={styles.chip}><CalendarDays size={12} /> {openLesson.releaseDate}</span> : null}
                {openLesson.learnerState === "Completed" ? <span className={styles.chipDone}><CheckCircle2 size={12} /> Completed</span> : null}
              </div>

              <div className={styles.viewerBody}>
                <LessonContent
                  assetToken={payload.ticket}
                  content={openLesson.content}
                  lessonType={openLesson.lessonType}
                  quizHref="/quiz-management/manage-quizzes"
                  title={openLesson.title}
                />
              </div>

              {note ? <p className={styles.okNote}>{note}</p> : null}
              {error ? <p className={styles.error} role="alert"><AlertTriangle size={14} /> {error}</p> : null}

              <div className={styles.viewerActions}>
                <button className={styles.ghostBtn} disabled={busy} onClick={() => void mark(openLesson, "Started")} type="button">
                  I have started this lesson
                </button>
                <button className={styles.primaryBtn} disabled={busy || openLesson.learnerState === "Completed"} onClick={() => void mark(openLesson, "Completed")} type="button">
                  <CheckCircle2 size={15} /> Mark complete
                </button>
              </div>
            </>
          ) : (
            <div className={styles.placeholder}>
              <span className={styles.placeholderIcon}><BookOpen size={22} /></span>
              <h2>Pick a lesson</h2>
              <p>Choose a lesson on the left to watch the video, read the document or open the file.</p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
