"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, BookOpen, CalendarDays, CheckCircle2, ChevronRight, Clock, FileText, Film,
  GraduationCap, KeyRound, Link2, ListChecks, LogIn, LogOut, PlayCircle, Radio, Sparkles,
} from "lucide-react";
import LessonContent from "./lms-lesson-content";
import styles from "./lms-portal.module.css";

/**
 * The student portal.
 *
 * A separate door into the school for students: they sign in with their
 * admission number and the PIN the school set for them, and the portal shows
 * every course they are enrolled in, the lessons of those courses, and the
 * live sessions they may join.
 *
 * The pass that sign-in hands back is what every later call carries, so the
 * portal never needs a school session — the same rule the live class follows.
 */

type Course = {
  id: number;
  courseCode: string;
  title: string;
  summary: string;
  className: string;
  teacherName: string;
  lessonCount: number;
  completedLessons: number;
  progressPct: number;
  enrollmentStatus: string;
  enrolledAt: string;
};

type Lesson = {
  id: number;
  courseId: number;
  sequenceNo: number;
  title: string;
  lessonType: string;
  content: string;
  durationMinutes: number;
  releaseDate: string;
  learnerState: string;
};

type Live = {
  id: number;
  kind: string;
  title: string;
  subject: string;
  teacherName: string;
  status: string;
  roomCode: string;
  startsAt: string;
  durationMinutes: number;
  courseId: number;
};

type Student = {
  id: number;
  name: string;
  admissionNo: string;
  grade: string;
  section: string;
  campus: string;
};

type HomePayload = {
  pass: string;
  student: Student;
  courses: Course[];
  liveClasses: Live[];
  summary: { courses: number; lessons: number; completed: number; averageProgress: number; liveNow: number };
};

type CoursePayload = {
  pass: string;
  student: Student;
  course: { id: number; courseCode: string; title: string; summary: string; className: string; teacherName: string };
  enrollment: { id: number; status: string; progressPct: number };
  lessons: Lesson[];
  liveClasses: Live[];
};

const STORAGE = "ef-portal-pass";

const TYPE_ICON: Record<string, typeof Film> = {
  Video: Film,
  Text: FileText,
  File: FileText,
  Link: Link2,
  Quiz: ListChecks,
};

export default function LmsPortal() {
  const [admissionNo, setAdmissionNo] = useState("");
  const [pin, setPin] = useState("");
  const [pass, setPass] = useState("");
  const [home, setHome] = useState<HomePayload | null>(null);
  const [course, setCourse] = useState<CoursePayload | null>(null);
  const [openLesson, setOpenLesson] = useState<Lesson | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [showAllLive, setShowAllLive] = useState(false);
  // The portal asks for a PIN, so the card has to say where that PIN comes
  // from — and let a student who never had one set it themselves.
  const [mode, setMode] = useState<"signin" | "setup">("signin");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");

  const loadHome = useCallback(async (token: string) => {
    const response = await fetch(`/api/lms/portal?t=${encodeURIComponent(token)}`, { cache: "no-store" });
    const data = (await response.json().catch(() => null)) as HomePayload & { error?: string } | null;
    if (!response.ok || !data) {
      setError(data?.error || "The portal could not be opened.");
      setHome(null);
      setPass("");
      return false;
    }
    setError("");
    setHome(data);
    setPass(data.pass);
    try { window.sessionStorage.setItem(STORAGE, data.pass); } catch { /* optional */ }
    return true;
  }, []);

  const openCourse = useCallback(async (courseId: number, token: string, keepLesson = false) => {
    setBusy(true);
    try {
      const response = await fetch(`/api/lms/portal?course=${courseId}&t=${encodeURIComponent(token)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as CoursePayload & { error?: string } | null;
      if (!response.ok || !data) {
        setError(data?.error || "The course could not be opened.");
        return;
      }
      setError("");
      setCourse(data);
      setPass(data.pass);
      // A refresh after marking a lesson must not close the lesson the
      // student is reading.
      if (!keepLesson) {
        setOpenLesson(null);
        setNote("");
      }
    } catch {
      setError("The course could not be opened.");
    } finally {
      setBusy(false);
    }
  }, []);

  // A pass survives a reload of the portal.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      let saved = "";
      try { saved = window.sessionStorage.getItem(STORAGE) || ""; } catch { /* optional */ }
      if (saved) void loadHome(saved);
    }, 0);
    return () => window.clearTimeout(handle);
  }, [loadHome]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/lms/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "signin", admissionNo: admissionNo.trim(), pin }),
      });
      const data = (await response.json().catch(() => null)) as HomePayload & { error?: string } | null;
      if (!response.ok || !data) {
        setError(data?.error || "The portal could not be opened.");
        return;
      }
      setHome(data);
      setPass(data.pass);
      setPin("");
      try { window.sessionStorage.setItem(STORAGE, data.pass); } catch { /* optional */ }
    } catch {
      setError("The portal could not be opened. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const setUpPin = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    if (newPin !== confirmPin) {
      setBusy(false);
      setError("The two PINs do not match.");
      return;
    }
    try {
      const response = await fetch("/api/lms/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set-own-pin",
          admissionNo: admissionNo.trim(),
          dateOfBirth,
          pin: newPin,
        }),
      });
      const data = (await response.json().catch(() => null)) as HomePayload & { error?: string } | null;
      if (!response.ok || !data) {
        setError(data?.error || "Your PIN could not be set.");
        return;
      }
      setHome(data);
      setPass(data.pass);
      setNewPin("");
      setConfirmPin("");
      try { window.sessionStorage.setItem(STORAGE, data.pass); } catch { /* optional */ }
    } catch {
      setError("Your PIN could not be set. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    try { window.sessionStorage.removeItem(STORAGE); } catch { /* optional */ }
    setHome(null);
    setCourse(null);
    setOpenLesson(null);
    setPass("");
  };

  const mark = async (lesson: Lesson, status: "Started" | "Completed") => {
    if (!course || !pass) return;
    setBusy(true);
    setNote("");
    try {
      const response = await fetch("/api/lms/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "progress",
          pass,
          courseId: course.course.id,
          lessonId: lesson.id,
          status,
        }),
      });
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok || !data) {
        setError(data?.error || "The lesson could not be updated.");
        return;
      }
      setError("");
      // The course and the home figures both move when a lesson is marked,
      // so both are read again.
      await Promise.all([
        openCourse(course.course.id, pass, true),
        loadHome(pass),
      ]);
      setOpenLesson((current) => current && current.id === lesson.id ? { ...current, learnerState: status } : current);
      setNote(status === "Completed" ? "Lesson completed — well done." : "Lesson started.");
    } catch {
      setError("The lesson could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  const liveList = course?.liveClasses ?? home?.liveClasses ?? [];
  const visibleLive = showAllLive ? liveList.length : 3;

  const courses = home?.courses ?? [];
  const summary = home?.summary;

  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 12) return "Good morning";
    if (hour < 17) return "Good afternoon";
    return "Good evening";
  }, []);

  /* --------------------------------------------------------------- sign in */

  if (!home) {
    return (
      <main className={styles.shell}>
        <header className={styles.head}>
          <div className={styles.brand}>
            <span className={styles.brandIcon}><GraduationCap size={18} /></span>
            <div>
              <strong>EduFusion Suite</strong>
              <span>Student portal</span>
            </div>
          </div>
        </header>

        <div className={styles.entryWrap}>
          <form className={styles.entryCard} onSubmit={mode === "signin" ? signIn : setUpPin}>
            <span className={styles.entryIcon}>{mode === "signin" ? <LogIn size={22} /> : <KeyRound size={22} />}</span>
            <h1>{mode === "signin" ? "Student portal" : "Set your portal PIN"}</h1>
            <p className={styles.entryLead}>
              {mode === "signin"
                ? "Sign in with your admission number and your portal PIN. You will see your courses, your lessons and the live classes you can join."
                : "Never used the portal before? Set your own PIN once with your admission number and the date of birth the school has on file."}
            </p>

            <label>
              <span>Admission number</span>
              <input
                autoComplete="username"
                onChange={(event) => setAdmissionNo(event.target.value.toUpperCase())}
                placeholder="EF-2026-0005"
                required
                value={admissionNo}
              />
            </label>

            {mode === "setup" ? (
              <>
                <label>
                  <span>Date of birth</span>
                  <input
                    max={new Date().toISOString().slice(0, 10)}
                    onChange={(event) => setDateOfBirth(event.target.value)}
                    required
                    type="date"
                    value={dateOfBirth}
                  />
                </label>
                <label>
                  <span>New PIN (4–12 digits)</span>
                  <input
                    inputMode="numeric"
                    maxLength={12}
                    minLength={4}
                    onChange={(event) => setNewPin(event.target.value.replace(/\D/g, ""))}
                    placeholder="••••"
                    required
                    type="password"
                    value={newPin}
                  />
                </label>
                <label>
                  <span>Repeat the PIN</span>
                  <input
                    inputMode="numeric"
                    maxLength={12}
                    minLength={4}
                    onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, ""))}
                    placeholder="••••"
                    required
                    type="password"
                    value={confirmPin}
                  />
                </label>
              </>
            ) : (
              <label>
                <span>PIN</span>
                <input
                  autoComplete="current-password"
                  inputMode="numeric"
                  maxLength={12}
                  onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
                  placeholder="••••"
                  required
                  type="password"
                  value={pin}
                />
              </label>
            )}

            {error ? <p className={styles.error} role="alert"><AlertTriangle size={14} /> {error}</p> : null}

            <button className={styles.primaryBtn} disabled={busy} type="submit">
              {mode === "signin" ? <LogIn size={15} /> : <KeyRound size={15} />}
              {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Set my PIN and enter"}
            </button>

            <button
              className={styles.switchBtn}
              onClick={() => { setMode(mode === "signin" ? "setup" : "signin"); setError(""); }}
              type="button"
            >
              {mode === "signin"
                ? "I do not have a PIN yet — set one now"
                : "I already have a PIN — sign in"}
            </button>

            <p className={styles.entryNote}>
              {mode === "signin" ? (
                <>
                  <b>Where does the PIN come from?</b> The school office issues it: Learning Management →
                  Student Portal picks the student and presses “Issue PIN”, and the PIN is written on
                  your slip. A PIN you set yourself works the same way.
                </>
              ) : (
                <>
                  <b>This works only once.</b> When a PIN already exists, the school office resets it —
                  nobody else can, and five wrong tries lock the account for fifteen minutes.
                </>
              )}
            </p>
          </form>
        </div>
      </main>
    );
  }

  /* ------------------------------------------------------------- the home */

  const student = home.student;

  return (
    <main className={styles.shell}>
      <header className={styles.head}>
        <div className={styles.brand}>
          <span className={styles.brandIcon}><GraduationCap size={18} /></span>
          <div>
            <strong>EduFusion Suite</strong>
            <span>{student.name} · {student.admissionNo}</span>
          </div>
        </div>
        <div className={styles.headActions}>
          {summary?.liveNow ? (
            <span className={styles.chip}><Radio size={12} /> {summary.liveNow} live now</span>
          ) : null}
          <button className={styles.ghostBtn} onClick={signOut} type="button"><LogOut size={14} /> Sign out</button>
        </div>
      </header>

      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>Student portal</p>
          <h1>{greeting}, {student.name.split(/\s+/)[0]}</h1>
          <p className={styles.heroLead}>
            {student.grade}{student.section ? ` · section ${student.section}` : ""}
            {student.campus ? ` · ${student.campus}` : ""} — here is where your learning stands today.
          </p>
          <div className={styles.chips}>
            <span className={styles.chip}><BookOpen size={12} /> {summary?.courses ?? 0} courses</span>
            <span className={styles.chip}><FileText size={12} /> {summary?.lessons ?? 0} lessons</span>
            <span className={styles.chip}><CheckCircle2 size={12} /> {summary?.completed ?? 0} completed</span>
          </div>
        </div>
        <div className={styles.progressCard}>
          <span className={styles.progressValue}>{summary?.averageProgress ?? 0}%</span>
          <span className={styles.progressLabel}>Average progress</span>
          <span className={styles.progressTrack}>
            <span style={{ width: `${Math.min(100, summary?.averageProgress ?? 0)}%` }} />
          </span>
        </div>
      </section>

      {/* ------------------------------------------------------ live sessions */}
      {liveList.length ? (
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <div>
              <h2>Live sessions</h2>
              <p>Join a live class or a video call with your code.</p>
            </div>
          </div>
          <div className={styles.liveRow}>
            {liveList.slice(0, visibleLive).map((live) => (
              <a className={styles.liveCard} href={`/live/join/${live.roomCode}`} key={live.id} rel="noopener noreferrer" target="_blank">
                <span className={live.status === "Live" ? styles.liveIconLive : styles.liveIcon}>
                  {live.kind === "call" ? <Radio size={15} /> : <PlayCircle size={15} />}
                </span>
                <span className={styles.liveCopy}>
                  <strong>{live.kind === "call" ? "Video call" : "Live class"} · {live.title}</strong>
                  <small>
                    {live.subject || student.grade} · {live.startsAt || "time to be announced"}
                    {live.roomCode ? ` · code ${live.roomCode}` : ""}
                  </small>
                </span>
                {live.courseId ? <span className={styles.liveBadge}>Your course</span> : null}
                <ChevronRight size={16} />
              </a>
            ))}
            {liveList.length > visibleLive ? (
              <button className={styles.liveMore} onClick={() => setShowAllLive(true)} type="button">
                Show all {liveList.length} sessions
              </button>
            ) : null}
            {showAllLive && liveList.length > 3 ? (
              <button className={styles.liveMore} onClick={() => setShowAllLive(false)} type="button">
                Show fewer
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* --------------------------------------------------------- my courses */}
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <div>
            <h2>My courses</h2>
            <p>Open a course to read its lessons and follow your progress.</p>
          </div>
        </div>

        {courses.length ? (
          <div className={styles.courseGrid}>
            {courses.map((item) => (
              <button
                className={styles.courseCard + (course?.course.id === item.id ? ` ${styles.courseCardOn}` : "")}
                key={item.id}
                onClick={() => void openCourse(item.id, pass)}
                type="button"
              >
                <span className={styles.courseTop}>
                  <span>
                    <p className={styles.courseTitle}>{item.title}</p>
                    <span className={styles.courseCode}>{item.courseCode}</span>
                  </span>
                  <span className={item.progressPct >= 100 ? styles.tagGreen : styles.tag}>
                    {item.progressPct}%
                  </span>
                </span>
                <p className={styles.courseMeta}>
                  {item.className || "All classes"} · {item.teacherName || "Unassigned"}<br />
                  {item.completedLessons}/{item.lessonCount} lessons done
                </p>
                <span className={styles.progressTrack}>
                  <span style={{ width: `${Math.min(100, item.progressPct)}%` }} />
                </span>
                <span className={styles.courseFoot}>
                  <span className={styles.tag}>Open course</span>
                  <span>{item.enrolledAt ? `since ${item.enrolledAt}` : ""}</span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.placeholder}>
            <span className={styles.placeholderIcon}><Sparkles size={22} /></span>
            <h2>No course yet</h2>
            <p>You are not enrolled in a course at the moment. Your teacher will enrol you and it will appear here.</p>
          </div>
        )}
      </section>

      {/* --------------------------------------------------------- the course */}
      {course ? (
        <section className={styles.columns}>
          <div className={styles.lessonPane}>
            <h2>{course.course.title}</h2>
            <ol className={styles.lessonList}>
              {course.lessons.map((lesson) => {
                const Icon = TYPE_ICON[lesson.lessonType] ?? FileText;
                const done = lesson.learnerState === "Completed";
                return (
                  <li key={lesson.id}>
                    <button
                      className={styles.lessonCard + (done ? ` ${styles.lessonCardDone}` : "") + (openLesson?.id === lesson.id ? ` ${styles.lessonCardOpen}` : "")}
                      onClick={() => { setOpenLesson(lesson); setNote(""); }}
                      type="button"
                    >
                      <span className={styles.lessonNo}>{done ? <CheckCircle2 size={13} /> : lesson.sequenceNo}</span>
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
              {!course.lessons.length ? <li className={styles.emptyLessons}>No lesson is open for you yet.</li> : null}
            </ol>
          </div>

          <div className={styles.viewerPane}>
            {openLesson ? (
              <>
                <div className={styles.viewerHead}>
                  <div>
                    <p className={styles.eyebrow}>Lesson {openLesson.sequenceNo}</p>
                    <h2>{openLesson.title}</h2>
                  </div>
                  <button className={styles.ghostBtn} onClick={() => setOpenLesson(null)} type="button">
                    <ChevronRight size={14} /> Close
                  </button>
                </div>

                <div className={styles.chips} style={{ marginTop: 10 }}>
                  <span className={styles.chip}><Clock size={12} /> {openLesson.durationMinutes || 0} min</span>
                  {openLesson.releaseDate ? <span className={styles.chip}><CalendarDays size={12} /> {openLesson.releaseDate}</span> : null}
                  {openLesson.learnerState === "Completed" ? <span className={styles.tagGreen}>Completed</span> : null}
                </div>

                <div className={styles.viewerBody}>
                  <LessonContent
                    assetToken={pass}
                    content={openLesson.content}
                    lessonType={openLesson.lessonType as never}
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
          </div>
        </section>
      ) : null}
    </main>
  );
}
