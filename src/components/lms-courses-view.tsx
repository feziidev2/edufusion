"use client";

import {
  AlertTriangle, ArrowDownRight, BadgeCheck, BookOpen, CheckCircle2, CirclePlay, Copy, Eye, FileText,
  GraduationCap, Link2, ListChecks, Paperclip, Plus, RefreshCw, Search, Send, ShieldCheck,
  Upload, Users, X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { PageSpec } from "@/lib/data";
import {
  lmsGrade, lmsLessonTypes, type LmsCourseDetail, type LmsDirectory, type LmsLesson, type LmsLessonType,
} from "@/lib/lms";
import { LMS_ASSET_ACCEPT, VIDEO_ACCEPT, lmsAssetError, lmsAssetSizeLabel } from "@/lib/lms-assets";
import LmsRichTextEditor from "./lms-rich-text-editor";
import LessonViewer from "./lms-lesson-viewer";
import styles from "./lms-courses-view.module.css";
import wa from "./exam-marksheets-wa-view.module.css";

/**
 * Learning Management System.
 *
 * Real course studio: courses are drafted and published, lessons are versioned,
 * learners are enrolled from the student register and their progress is marked
 * against published lessons. Opening a lesson never completes it on its own —
 * completion is an explicit action, and the course completes only when every
 * published lesson is done.
 */

const ENDPOINT = "/api/lms/courses";

type CourseDraft = { title: string; className: string; teacherName: string; summary: string; requireAllLessons: boolean };
type LessonDraft = {
  title: string;
  lessonType: LmsLessonType;
  content: string;
  text: string;
  link: string;
  assetUrl: string;
  assetName: string;
  assetSize: number;
  durationMinutes: string;
  releaseDate: string;
};

const emptyCourse = (): CourseDraft => ({ title: "", className: "", teacherName: "", summary: "", requireAllLessons: true });
const emptyLesson = (today: string): LessonDraft => ({
  title: "", lessonType: "Text", content: "", text: "", link: "",
  assetUrl: "", assetName: "", assetSize: 0, durationMinutes: "", releaseDate: today,
});

/** The payload content for a lesson, depending on what the teacher picked. */
const lessonContent = (draft: LessonDraft): string => {
  if (draft.lessonType === "Text") return draft.text;
  if (draft.lessonType === "Link") return draft.link.trim();
  if (draft.lessonType === "File") return draft.assetUrl;
  if (draft.lessonType === "Video") return draft.assetUrl || draft.link.trim();
  return draft.text;
};

const fileSize = (bytes: number) => {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/** A short, readable preview of whatever the lesson content holds. */
const lessonPreview = (lesson: LmsLesson): string => {
  const content = String(lesson.content || "").trim();
  if (!content) return "";
  if (lesson.lessonType === "Text") {
    const plain = content.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    return plain.length > 110 ? `${plain.slice(0, 110)}…` : plain;
  }
  if (lesson.lessonType === "File" || lesson.lessonType === "Video") {
    if (content.startsWith("/api/lms/assets/")) return `Uploaded asset · ${content.split("/").pop()}`;
    return content.length > 110 ? `${content.slice(0, 110)}…` : content;
  }
  return content.length > 110 ? `${content.slice(0, 110)}…` : content;
};

const ACTION_LABEL: Record<string, string> = {
  "create-course": "Course draft saved.",
  "publish-course": "Course published.",
  "add-lesson": "Lesson added to the course.",
  "publish-lesson": "Lesson published.",
  enroll: "Learner enrolled.",
  "enroll-class": "Whole class enrolled.",
  unenroll: "Learner withdrawn.",
  progress: "Progress recorded.",
};

const lessonIcon = (type: LmsLessonType) => (type === "Video" ? CirclePlay : type === "Link" ? Link2 : type === "Quiz" ? ListChecks : FileText);

/**
 * The upload target for a lesson file or video: a button that opens the file
 * picker, a drop target, live progress and a cancel button.
 */
function AssetDrop({
  accept, busy, dragging, hint, label, progress, speed, onCancel, onDrag, onFile,
}: {
  accept: string;
  busy: boolean;
  dragging: boolean;
  hint: string;
  label: string;
  progress: number;
  speed: string;
  onCancel: () => void;
  onDrag: (dragging: boolean) => void;
  onFile: (file: File) => void;
}) {
  return (
    <label
      className={styles.dropZone + (dragging ? " " + styles.dropZoneActive : "")}
      onDragEnter={(event) => { event.preventDefault(); onDrag(true); }}
      onDragLeave={(event) => { event.preventDefault(); onDrag(false); }}
      onDragOver={(event) => { event.preventDefault(); onDrag(true); }}
      onDrop={(event) => {
        event.preventDefault();
        onDrag(false);
        const file = event.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
    >
      <Upload size={16} />
      <span>
        <strong>{busy ? "Uploading " + progress + "%" : label}</strong>
        <small>{busy ? speed || "Sending the file to the server…" : hint}</small>
      </span>
      {busy ? (
        <>
          <i className={styles.dropProgress}><i style={{ width: progress + "%" }} /></i>
          <button
            className={styles.dropCancel}
            onClick={(event) => { event.preventDefault(); event.stopPropagation(); onCancel(); }}
            type="button"
          >
            Cancel
          </button>
        </>
      ) : null}
      <input
        accept={accept}
        disabled={busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onFile(file);
          event.target.value = "";
        }}
        type="file"
      />
    </label>
  );
}

export default function LmsCoursesView({ page }: { page: PageSpec }) {
  return <LmsStudio key={page.path} page={page} />;
}

function LmsStudio({ page }: { page: PageSpec }) {
  const [directory, setDirectory] = useState<LmsDirectory | null>(null);
  const [detail, setDetail] = useState<LmsCourseDetail | null>(null);
  const [courseDraft, setCourseDraft] = useState<CourseDraft>(emptyCourse());
  const [lessonDraft, setLessonDraft] = useState<LessonDraft>(emptyLesson(""));
  const [created, setCreated] = useState(false);
  const [lessonOpen, setLessonOpen] = useState(false);
  const [studentSearch, setStudentSearch] = useState("");
  const [students, setStudents] = useState<{ id: number; fullName: string; admissionNo: string; className: string; sectionName: string }[]>([]);
  const [studentId, setStudentId] = useState("");
  const [progressLesson, setProgressLesson] = useState<Record<number, string>>({});
  const [courseSearch, setCourseSearch] = useState("");
  const [assetBusy, setAssetBusy] = useState(false);
  const [assetError, setAssetError] = useState("");
  const [assetProgress, setAssetProgress] = useState(0);
  const [assetSpeed, setAssetSpeed] = useState("");
  const [assetDragging, setAssetDragging] = useState(false);
  const uploadRequest = useRef<XMLHttpRequest | null>(null);
  const [pending, setPending] = useState<string | null>("load");
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [openLesson, setOpenLesson] = useState<LmsLesson | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const busy = pending !== null;

  // A lesson can only be saved once the content its type needs is there.
  const lessonReady = (() => {
    const draft = lessonDraft;
    if (!draft.title.trim()) return false;
    if (draft.lessonType === "Text") return draft.text.replace(/<[^>]*>/g, "").trim().length > 0;
    if (draft.lessonType === "Link") return /^https?:\/\//i.test(draft.link.trim());
    if (draft.lessonType === "File") return Boolean(draft.assetUrl);
    if (draft.lessonType === "Video") return Boolean(draft.assetUrl) || /^https?:\/\//i.test(draft.link.trim());
    return draft.text.trim().length > 0;
  })();

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setFeedback({ text, tone });
    toastTimer.current = window.setTimeout(() => setFeedback(null), 12000);
  }, []);

  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  // The Live Classes page can send a teacher here to start a course for a
  // class that has none: the form opens with that class already filled in.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      if (params.get("newCourse") !== "1") return;
      const className = params.get("className") || "";
      setCourseDraft((current) => ({ ...current, className }));
      setCreated(true);
    }, 0);
    return () => window.clearTimeout(handle);
  }, []);

  const request = useCallback(async <T,>(query = "", options?: RequestInit): Promise<T> => {
    const response = await fetch(ENDPOINT + query, { cache: "no-store", ...options });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || "The request could not be completed.");
    return data as T;
  }, []);

  const load = useCallback(async () => {
    setPending("load");
    try {
      const data = await request<LmsDirectory>();
      setDirectory(data);
      setLessonDraft((current) => current.releaseDate ? current : { ...current, releaseDate: data.today });
    } catch (error) {
      notify(error instanceof Error ? error.message : "The LMS could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openCourse = useCallback(async (id: number) => {
    setPending(`course-${id}`);
    try {
      const data = await request<LmsCourseDetail>(`?courseId=${id}`);
      setDetail(data);
      setLessonOpen(false);
      setStudentSearch("");
      setStudentId("");
      setProgressLesson({});
    } catch (error) {
      notify(error instanceof Error ? error.message : "The course could not be loaded.", "bad");
    } finally {
      setPending(null);
    }
  }, [notify, request]);

  const act = async (action: string, payload: Record<string, unknown> = {}) => {
    setPending(action);
    try {
      const result = await request<{ message?: string; courseId?: number; courseCode?: string }>("", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      notify(result.message || ACTION_LABEL[action] || "Saved.");
      if (action === "create-course") {
        setCourseDraft(emptyCourse());
        setCreated(false);
      }
      if (action === "add-lesson") {
        setLessonDraft(emptyLesson(directory?.today || ""));
        setLessonOpen(false);
      }
      await load();
      if (detail) await openCourse(detail.course.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The action could not be completed.", "bad");
    } finally {
      setPending(null);
    }
  };

  const uploadAsset = (file: File) => {
    const problem = lmsAssetError(file.name, file.size);
    if (problem) {
      setAssetError(problem);
      return;
    }
    setAssetError("");
    setAssetBusy(true);
    setAssetProgress(0);
    setAssetSpeed("");

    const form = new FormData();
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    uploadRequest.current = xhr;
    const startedAt = Date.now();

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
      setAssetProgress(percent);
      const seconds = Math.max(0.5, (Date.now() - startedAt) / 1000);
      const speed = event.loaded / seconds;
      setAssetSpeed(`${lmsAssetSizeLabel(speed)}/s · ${lmsAssetSizeLabel(event.loaded)} of ${lmsAssetSizeLabel(event.total)}`);
    };

    xhr.onload = () => {
      uploadRequest.current = null;
      setAssetBusy(false);
      setAssetProgress(0);
      setAssetSpeed("");
      let payload: { url?: string; name?: string; size?: number; error?: string } = {};
      try {
        payload = JSON.parse(xhr.responseText || "{}");
      } catch {
        payload = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload.url) {
        setLessonDraft((current) => ({
          ...current,
          assetUrl: payload.url || "",
          assetName: payload.name || file.name,
          assetSize: Number(payload.size || file.size),
        }));
        setAssetError("");
        return;
      }
      setAssetError(payload.error || "The file could not be uploaded.");
    };

    xhr.onerror = () => {
      uploadRequest.current = null;
      setAssetBusy(false);
      setAssetProgress(0);
      setAssetSpeed("");
      setAssetError("The upload was interrupted — check your connection and try again.");
    };

    xhr.onabort = () => {
      uploadRequest.current = null;
      setAssetBusy(false);
      setAssetProgress(0);
      setAssetSpeed("");
      setAssetError("The upload was cancelled.");
    };

    xhr.open("POST", "/api/lms/assets");
    xhr.send(form);
  };

  const cancelUpload = () => {
    uploadRequest.current?.abort();
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      void request<{ students: { id: number; fullName: string; admissionNo: string; className: string; sectionName: string }[] }>(
        `?search=${encodeURIComponent(studentSearch)}`, { signal }).then((data) => { if (!signal.aborted) setStudents(data.students); })
        .catch(() => { if (!signal.aborted) setStudents([]); });
    }, 190);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [request, studentSearch]);

  const courses = directory?.courses ?? [];
  const needle = courseSearch.trim().toLowerCase();
  const visibleCourses = courses.filter((course) =>
    [course.title, course.courseCode, course.className, course.teacherName, course.status]
      .some((value) => (value || "").toLowerCase().includes(needle)));

  const metrics = [
    { label: "Published courses", value: directory?.summary.published, icon: BadgeCheck },
    { label: "Lessons", value: directory?.summary.lessons, icon: ListChecks },
    { label: "Enrolled learners", value: directory?.summary.learners, icon: Users },
    { label: "Average completion", value: directory ? `${directory.summary.averageProgress}%` : undefined, icon: GraduationCap },
  ];

  const lessons = detail?.lessons ?? [];
  const publishedLessons = lessons.filter((lesson) => lesson.status === "Published");
  const learners = useMemo(() => detail?.learners ?? [], [detail]);
  const enrolledIds = new Set(learners.map((learner) => learner.studentId));
  const enrollable = students.filter((student) => !enrolledIds.has(student.id));
  const step = detail ? 1 : 0;
  const steps = [
    { label: "Course library", href: "#lms-courses" },
    { label: "Lessons & learners", href: "#lms-workspace" },
    { label: "Activity", href: "#lms-activity" },
  ];

  const completionSummary = useMemo(() => {
    const total = learners.length;
    const complete = learners.filter((learner) => learner.status === "Completed").length;
    const active = learners.filter((learner) => learner.status === "Active").length;
    return { total, complete, active };
  }, [learners]);

  return (
    <section className={styles.page}>
      <header className={wa.head}>
        <div className={wa.heroCopy}>
          <p className={wa.eyebrow}>{page.module}</p>
          <h1>Learning Management</h1>
          <p className={wa.lead}>
            Draft a course, publish its lessons, enrol the learner and track honest progress — completion is an
            explicit action, never a side effect of opening a video.
          </p>
          <div className={wa.actions}>
            <a className={wa.heroLink} href="#lms-courses">Course library <ArrowDownRight size={16} /></a>
            <Link className={wa.heroLink} href="/lms/live-class">Live classes <ArrowDownRight size={16} /></Link>
            <Link className={wa.heroLink} href="/portal">Student portal <ArrowDownRight size={16} /></Link>
            <button className={wa.btn} disabled={busy} onClick={() => void load()} type="button">
              <RefreshCw size={15} className={pending === "load" ? styles.spin : undefined} /> {pending === "load" ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className={wa.heroArt} aria-hidden="true">
          <div className={wa.artSheet}><BookOpen size={30} strokeWidth={1.5} /><span /><span /><span /></div>
          <div className={wa.artSend}><GraduationCap size={24} strokeWidth={1.8} /></div>
          <i className={wa.artDot} />
        </div>
      </header>

      {feedback ? (
        <div className={`${wa.toast} ${feedback.tone === "bad" ? wa.toastBad : ""}`} role="status">
          <span>{feedback.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {feedback.text}</span>
          <button className={wa.toastX} onClick={() => setFeedback(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}

      <div className={wa.channel}>
        <span className={wa.channelIcon}><ShieldCheck size={18} /></span>
        <div>
          <b>Completion policy</b>
          <div>A learner completes a course when every published lesson is completed. Opening a lesson only starts it.</div>
        </div>
        <span className={wa.channelTag}>Enrolled only</span>
      </div>

      <div className={wa.metrics} aria-label="LMS totals">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div className={wa.metric} key={label}>
            <Icon size={19} aria-hidden="true" />
            <div><strong>{value ?? "—"}</strong><span>{label}</span></div>
          </div>
        ))}
      </div>

      <nav aria-label="LMS workflow">
        <ol className={wa.rail}>
          {steps.map(({ label, href }, index) => {
            const current = index === step;
            return (
              <li key={href} className={`${wa.railItem} ${current ? wa.railActive : index < step ? wa.railDone : ""}`}>
                <a aria-current={current ? "step" : undefined} href={href}>
                  <span className={wa.railDot}>{index < step ? "✓" : index + 1}</span>{label}
                </a>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* ------------------------------------------------------ 01 courses */}
      <section className={wa.panel} id="lms-courses">
        <div className={wa.panelHead}>
          <div className={wa.panelTitle}>
            <span className={wa.step}>01</span>
            <div>
              <h2>Course library</h2>
              <p>{visibleCourses.length} of {courses.length} courses · open one to manage its lessons and learners</p>
            </div>
          </div>
          <div className={wa.controls}>
            <label className={wa.search}>
              <Search size={14} />
              <input aria-label="Search courses" placeholder="Title, code, class or teacher" type="search" value={courseSearch} onChange={(event) => setCourseSearch(event.target.value)} />
            </label>
            <button className={wa.miniBtn} type="button" onClick={() => setCreated((value) => !value)}>
              {created ? <X size={13} /> : <Plus size={13} />} {created ? "Close" : "New course"}
            </button>
          </div>
        </div>

        {created ? (
          <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void act("create-course", { ...courseDraft }); }}>
            <label className={styles.formWide}><span>Course title *</span>
              <input required maxLength={180} placeholder="Mathematics Fundamentals" value={courseDraft.title}
                onChange={(event) => setCourseDraft((current) => ({ ...current, title: event.target.value }))} /></label>
            <label><span>Class *</span>
              <select required value={courseDraft.className} onChange={(event) => setCourseDraft((current) => ({ ...current, className: event.target.value }))}>
                <option value="">Select class</option>
                {(directory?.classes ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
              </select></label>
            <label><span>Teacher *</span>
              <input required maxLength={120} list="lms-teachers" placeholder="Teacher name"
                value={courseDraft.teacherName} onChange={(event) => setCourseDraft((current) => ({ ...current, teacherName: event.target.value }))} />
              <datalist id="lms-teachers">{(directory?.teacherNames ?? []).map((name) => <option key={name} value={name} />)}</datalist>
            </label>
            <label className={styles.formWide}><span>Summary</span>
              <textarea maxLength={400} rows={2} placeholder="What this course covers"
                value={courseDraft.summary} onChange={(event) => setCourseDraft((current) => ({ ...current, summary: event.target.value }))} /></label>
            <div className={styles.formActions}>
              <button className={`${wa.btn} ${wa.btnPrimary}`} type="submit" disabled={busy}><Plus size={14} /> Save course draft</button>
              <button className={wa.miniBtn} type="button" onClick={() => setCreated(false)}>Cancel</button>
            </div>
          </form>
        ) : null}

        {visibleCourses.length ? (
          <div className={wa.grid} style={{ marginTop: created ? 12 : 0 }}>
            {visibleCourses.map((course) => (
              <button className={`${styles.courseCard} ${detail?.course.id === course.id ? styles.courseCardOn : ""}`} key={course.id}
                type="button" aria-pressed={detail?.course.id === course.id} disabled={busy} onClick={() => void openCourse(course.id)}>
                <span className={styles.courseTop}>
                  <span>
                    <p className={styles.courseTitle}>{course.title}</p>
                    <span className={styles.courseCode}>{course.courseCode}</span>
                  </span>
                  <span className={course.status === "Published" ? wa.tagGreen : wa.tagAmber}>{course.status}</span>
                </span>
                <p className={styles.courseMeta}>
                  {course.className || "All classes"} · {course.teacherName || "Unassigned"}<br />
                  {course.lessonCount} lessons · {course.enrolledCount} learners
                </p>
                <span className={styles.progressTrack}>
                  <span className={`${styles.progressFill} ${course.averageProgress ? "" : styles.progressFillIdle}`}
                    style={{ width: `${Math.min(100, course.averageProgress)}%` }} />
                </span>
                <span className={styles.courseFoot}>
                  <span className={wa.tagSlate}>{course.averageProgress}% average</span>
                  <span className={wa.tagBlue}>v{course.version}</span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className={wa.sourceEmpty}>
            <BookOpen size={24} />
            <div><b>{courses.length ? "No course matches this search." : "No course yet"}</b>
              <p>{courses.length ? "Clear the search to see every course." : "Create the first course draft to start a learning path."}</p></div>
            {!courses.length ? <button className={wa.miniBtn} type="button" onClick={() => setCreated(true)}>Create a course</button> : null}
          </div>
        )}
      </section>

      {/* ------------------------------------------------- 02 course studio */}
      {detail ? (
        <section className={wa.panel} id="lms-workspace">
          <div className={wa.panelHead}>
            <div className={wa.panelTitle}>
              <span className={wa.step}>02</span>
              <div>
                <h2>{detail.course.title}</h2>
                <p>{detail.course.className || "All classes"} · {detail.course.teacherName || "Unassigned"} · {detail.course.courseCode} · v{detail.course.version}</p>
              </div>
            </div>
            <span className={wa.controls}>
              {detail.course.status === "Draft"
                ? <button className={`${wa.btn} ${wa.btnPrimary}`} type="button" disabled={busy || !publishedLessons.length}
                  onClick={() => void act("publish-course", { courseId: detail.course.id })}><Send size={14} /> Publish course</button>
                : <span className={wa.tagGreen}>Published {detail.course.publishedAt}</span>}
              <button className={wa.miniBtn} type="button" onClick={() => { setAccessOpen((value) => !value); setCopied(false); }}>
                <Users size={13} /> Student access
              </button>
              <button className={wa.miniBtn} type="button" onClick={() => setLessonOpen((value) => !value)}>
                {lessonOpen ? <X size={13} /> : <Plus size={13} />} {lessonOpen ? "Close" : "Add lesson"}
              </button>
            </span>
          </div>

          {detail.course.summary ? <p className={wa.lead} style={{ margin: "0 0 12px" }}>{detail.course.summary}</p> : null}

          <div className={`${wa.split} ${styles.lmsSplit}`}>
            <div>
              <span className={wa.label}>Lessons · {lessons.length}</span>
              {lessonOpen ? (
                <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void act("add-lesson", { ...lessonDraft, content: lessonContent(lessonDraft), courseId: detail.course.id }); }}>
                  <label className={styles.formWide}><span>Lesson title *</span>
                    <input required maxLength={180} placeholder="Place value and expanded form" value={lessonDraft.title}
                      onChange={(event) => setLessonDraft((current) => ({ ...current, title: event.target.value }))} /></label>
                  <label><span>Type</span>
                    <select value={lessonDraft.lessonType} onChange={(event) => setLessonDraft((current) => ({ ...current, lessonType: event.target.value as LmsLessonType }))}>
                      {lmsLessonTypes.map((type) => <option key={type} value={type}>{type}</option>)}
                    </select></label>
                  <label><span>Duration (minutes)</span>
                    <input type="number" min={0} max={600} value={lessonDraft.durationMinutes}
                      onChange={(event) => setLessonDraft((current) => ({ ...current, durationMinutes: event.target.value }))} /></label>
                  <label><span>Release date</span>
                    <input type="date" value={lessonDraft.releaseDate}
                      onChange={(event) => setLessonDraft((current) => ({ ...current, releaseDate: event.target.value }))} /></label>

                  {/* The content control follows the lesson type: a document
                      editor, a link, an upload, or a video plus its link box. */}
                  {lessonDraft.lessonType === "Text" ? (
                    <div className={styles.formWide}>
                      <span className={styles.fieldLabel}>Lesson document</span>
                      <LmsRichTextEditor
                        onChange={(html) => setLessonDraft((current) => ({ ...current, text: html }))}
                        placeholder="Write the lesson like a document…"
                        value={lessonDraft.text}
                      />
                    </div>
                  ) : lessonDraft.lessonType === "Link" ? (
                    <label className={styles.formWide}>
                      <span>Lesson link *</span>
                      <input
                        onChange={(event) => setLessonDraft((current) => ({ ...current, link: event.target.value }))}
                        placeholder="https://example.com/reading"
                        type="url"
                        value={lessonDraft.link}
                      />
                      {lessonDraft.link && !/^https?:\/\//i.test(lessonDraft.link.trim()) ? (
                        <small className={styles.fieldError}>The link has to start with http:// or https://</small>
                      ) : null}
                    </label>
                  ) : lessonDraft.lessonType === "File" ? (
                    <div className={styles.formWide}>
                      <span className={styles.fieldLabel}>Lesson file *</span>
                      {lessonDraft.assetUrl ? (
                        <div className={styles.assetChip}>
                          <Paperclip size={14} />
                          <span>
                            <strong>{lessonDraft.assetName}</strong>
                            <small>{fileSize(lessonDraft.assetSize)} · uploaded and ready</small>
                          </span>
                          <button
                            aria-label="Remove file"
                            onClick={() => setLessonDraft((current) => ({ ...current, assetUrl: "", assetName: "", assetSize: 0 }))}
                            type="button"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ) : (
                      <AssetDrop
                      accept={LMS_ASSET_ACCEPT}
                      busy={assetBusy}
                      dragging={assetDragging}
                      hint="PDF, document, sheet, slide, image, audio or video — or drop the file here"
                      label="Choose a file"
                      onCancel={cancelUpload}
                      onDrag={setAssetDragging}
                      onFile={uploadAsset}
                      progress={assetProgress}
                      speed={assetSpeed}
                      />
                      )}
                      {assetError ? <small className={styles.fieldError}>{assetError}</small> : null}
                    </div>
                  ) : lessonDraft.lessonType === "Video" ? (
                    <div className={styles.formWide}>
                      <span className={styles.fieldLabel}>Lesson video *</span>
                      {lessonDraft.assetUrl ? (
                        <div className={styles.assetChip}>
                          <CirclePlay size={14} />
                          <span>
                            <strong>{lessonDraft.assetName}</strong>
                            <small>{fileSize(lessonDraft.assetSize)} · uploaded and ready</small>
                          </span>
                          <button
                            aria-label="Remove video"
                            onClick={() => setLessonDraft((current) => ({ ...current, assetUrl: "", assetName: "", assetSize: 0 }))}
                            type="button"
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ) : (
                      <AssetDrop
                      accept={VIDEO_ACCEPT}
                      busy={assetBusy}
                      dragging={assetDragging}
                      hint="MP4, WebM or MOV — or drop the file here, or paste a video link below"
                      label="Upload a video"
                      onCancel={cancelUpload}
                      onDrag={setAssetDragging}
                      onFile={uploadAsset}
                      progress={assetProgress}
                      speed={assetSpeed}
                      />
                      )}
                      {lessonDraft.assetUrl ? (
                        <video
                          className={styles.videoPreview}
                          controls
                          preload="metadata"
                          src={lessonDraft.assetUrl}
                        />
                      ) : null}
                      <input
                        className={styles.linkBox}
                        onChange={(event) => setLessonDraft((current) => ({ ...current, link: event.target.value }))}
                        placeholder="https://… video link (use this when you are not uploading)"
                        type="url"
                        value={lessonDraft.link}
                      />
                      {lessonDraft.link && !/^https?:\/\//i.test(lessonDraft.link.trim()) ? (
                        <small className={styles.fieldError}>The link has to start with http:// or https://</small>
                      ) : null}
                      {assetError ? <small className={styles.fieldError}>{assetError}</small> : null}
                    </div>
                  ) : (
                    <label className={styles.formWide}>
                      <span>Quiz notes / questions *</span>
                      <textarea
                        onChange={(event) => setLessonDraft((current) => ({ ...current, text: event.target.value }))}
                        placeholder="Add the quiz blueprint or the question notes"
                        rows={4}
                        value={lessonDraft.text}
                      />
                    </label>
                  )}
                  <div className={styles.formActions}>
                    <button className={`${wa.btn} ${wa.btnPrimary}`} type="submit" disabled={busy || !lessonReady}><Plus size={14} /> Save lesson</button>
                    <button className={wa.miniBtn} type="button" onClick={() => setLessonOpen(false)}>Cancel</button>
                  </div>
                </form>
              ) : null}

              <div className={styles.lessonList} style={{ marginTop: 12 }}>
                {lessons.length ? lessons.map((lesson) => {
                  const Icon = lessonIcon(lesson.lessonType);
                  return (
                    <div className={styles.lessonRow} key={lesson.id}>
                      <span className={styles.lessonNo}>{lesson.sequenceNo}</span>
                      <span className={styles.lessonBody}>
                        <button className={styles.lessonTitle} onClick={() => setOpenLesson(lesson)} type="button">
                          {lesson.title}
                        </button>
                        <small>{lesson.lessonType}{lesson.durationMinutes ? ` · ${lesson.durationMinutes} min` : ""}
                          {lesson.releaseDate ? ` · releases ${lesson.releaseDate}` : ""} · {lesson.completedCount} completed</small>
                        {lessonPreview(lesson) ? <em className={styles.lessonPreview}>{lessonPreview(lesson)}</em> : null}
                      </span>
                      <span className={styles.lessonEnd}>
                        <button className={wa.miniBtn} onClick={() => setOpenLesson(lesson)} type="button">
                          <Eye size={12} /> Open
                        </button>
                        <span className={lesson.status === "Published" ? wa.tagGreen : wa.tagAmber}>{lesson.status}</span>
                        {lesson.status === "Draft" && detail.course.status !== "Archived"
                          ? <button className={wa.miniBtn} type="button" disabled={busy}
                            onClick={() => void act("publish-lesson", { courseId: detail.course.id, lessonId: lesson.id })}>Publish</button>
                          : null}
                        {lesson.status === "Published" && detail.course.status !== "Archived"
                          ? <button className={wa.miniBtn} type="button" disabled={busy}
                            onClick={() => void act("unpublish-lesson", { courseId: detail.course.id, lessonId: lesson.id })}>Unpublish</button>
                          : null}
                        <Icon size={15} color="#667085" />
                      </span>
                    </div>
                  );
                }) : <p className={wa.empty}>No lesson yet — add the first one to publish this course.</p>}
              </div>
            </div>

            <div>
              <span className={wa.label}>Learners · {learners.length}</span>
              <div className={`${wa.controls} ${styles.lmsControls}`} style={{ marginTop: 6 }}>
                <label className={wa.search}>
                  <Search size={14} />
                  <input aria-label="Search students" placeholder="Student or admission no" type="search" value={studentSearch}
                    onChange={(event) => setStudentSearch(event.target.value)} />
                </label>
                <select aria-label="Enrol student" value={studentId} onChange={(event) => setStudentId(event.target.value)}>
                  <option value="">Select student</option>
                  {enrollable.map((student) => <option key={student.id} value={student.id}>
                    {student.fullName} ({student.admissionNo})
                  </option>)}
                </select>
                <button className={wa.miniBtn} type="button" disabled={busy || !studentId}
                  onClick={() => void act("enroll", { courseId: detail.course.id, studentId: Number(studentId) })}>Enrol</button>
                <button className={wa.miniBtn} type="button" disabled={busy || !detail.course.className || detail.course.status !== "Published"}
                  title={detail.course.className ? `Enrol every active student of ${detail.course.className}` : "Set the course class first"}
                  onClick={() => void act("enroll-class", { courseId: detail.course.id })}>Enrol whole class</button>
              </div>

              <div className={styles.learnerList} style={{ marginTop: 10 }}>
                {learners.length ? learners.map((learner) => (
                  <div className={`${styles.learnerRow} ${learner.status === "Completed" ? styles.learnerRowComplete : ""}`} key={learner.enrollmentId}>
                    <span className={wa.ava}>{learner.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")}</span>
                    <span className={styles.learnerName}>
                      <strong>{learner.fullName}</strong>
                      <small>{learner.admissionNo} · {learner.className} {learner.sectionName} · {learner.completedLessons}/{learner.totalLessons} lessons · Grade {lmsGrade(learner.progressPct)}</small>
                    </span>
                    <span className={styles.learnerMeter}>
                      <span>{learner.progressPct}% · {learner.status}</span>
                      <span className={styles.progressTrack}>
                        <span className={`${styles.progressFill} ${learner.progressPct ? "" : styles.progressFillIdle}`}
                          style={{ width: `${Math.min(100, learner.progressPct)}%` }} />
                      </span>
                    </span>
                    <span className={styles.learnerActions}>
                      <select aria-label={`Lesson for ${learner.fullName}`} value={progressLesson[learner.enrollmentId] ?? ""}
                        onChange={(event) => setProgressLesson((current) => ({ ...current, [learner.enrollmentId]: event.target.value }))}>
                        <option value="">Select lesson</option>
                        {publishedLessons.map((lesson) => <option key={lesson.id} value={lesson.id}>{lesson.sequenceNo}. {lesson.title}</option>)}
                      </select>
                      <button className={wa.miniBtn} type="button" disabled={busy || !progressLesson[learner.enrollmentId]}
                        onClick={() => void act("progress", {
                          courseId: detail.course.id, enrollmentId: learner.enrollmentId,
                          lessonId: Number(progressLesson[learner.enrollmentId]), status: "Completed",
                        })}>Complete</button>
                      <button className={wa.miniBtn} type="button" disabled={busy || learner.status === "Withdrawn"}
                        onClick={() => void act("unenroll", { courseId: detail.course.id, enrollmentId: learner.enrollmentId })}>Withdraw</button>
                    </span>
                  </div>
                )) : <p className={wa.empty}>No learner enrolled yet.</p>}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* ----------------------------------------------------- 03 activity */}
      <section className={wa.panel} id="lms-activity">
        <div className={wa.panelHead}>
          <div className={wa.panelTitle}>
            <span className={wa.step}>03</span>
            <div>
              <h2>Learning activity</h2>
              <p>Course events, enrolments and completion — the audit trail of the studio.</p>
            </div>
          </div>
          {detail ? <span className={wa.tagSlate}>
            {completionSummary.complete} completed · {completionSummary.active} active · {completionSummary.total} enrolled
          </span> : null}
        </div>

        {detail ? (
          <>
            <div className={wa.meter} aria-hidden="true" style={{ marginTop: 4 }}>
              <span className={wa.meterSent} style={{ width: `${completionSummary.total ? (completionSummary.complete / completionSummary.total) * 100 : 0}%` }} />
              <span className={wa.meterSkipped} style={{ width: `${completionSummary.total ? (completionSummary.active / completionSummary.total) * 100 : 0}%` }} />
            </div>
            <ol className={styles.activity}>
              {detail.history.length ? detail.history.map((event) => (
                <li key={event.id}><strong>{event.event}</strong><small>{event.occurred} · {event.actor}{event.note ? ` · ${event.note}` : ""}</small></li>
              )) : <li><strong>No activity yet</strong><small>Publish the course and enrol a learner to start the trail.</small></li>}
            </ol>
          </>
        ) : (
          <ul className={styles.steps}>
            <li className={styles.stepsCard}><h3>1 · Draft the course</h3><p>Title, class, teacher and summary. A draft is editable and invisible to learners until it is published with at least one published lesson.</p></li>
            <li className={styles.stepsCard}><h3>2 · Version the lessons</h3><p>Text, video, file, link or quiz lessons with a release date. Publishing a lesson bumps the course version and is logged.</p></li>
            <li className={styles.stepsCard}><h3>3 · Enrol the learner</h3><p>Enrolment comes from the student register — only active students can join, and a learner joins a course once.</p></li>
            <li className={styles.stepsCard}><h3>4 · Mark progress honestly</h3><p>Opening a lesson starts it; only an explicit completion counts. The course completes when every published lesson is done.</p></li>
          </ul>
        )}
      </section>

      {/* ------------------------------------------ student access (public) */}
      {detail && accessOpen ? (
        <section className={styles.accessPanel} id="lms-access">
          <div className={styles.accessHead}>
            <span className={styles.accessIcon}><Users size={16} /></span>
            <div>
              <h3>Student access</h3>
              <p>Students have no school login. They open the course with this code and their admission number — the register and the enrolment are both checked.</p>
            </div>
          </div>
          <div className={styles.accessRow}>
            <code className={styles.accessCode}>{detail.course.courseCode}</code>
            <a className={wa.miniBtn} href={`/lms/learn/${detail.course.courseCode}`} rel="noopener noreferrer" target="_blank">
              <Link2 size={12} /> Open student view
            </a>
            <button className={wa.miniBtn} onClick={() => {
              void navigator.clipboard?.writeText(`${window.location.origin}/lms/learn/${detail.course.courseCode}`);
              setCopied(true);
            }} type="button">
              <Copy size={12} /> {copied ? "Link copied" : "Copy link"}
            </button>
          </div>
          <p className={styles.accessHint}>
            A student ticket lasts two hours and opens one course only. Enrolled learners can open every published lesson, watch the video or read the document, and mark a lesson complete.
          </p>
        </section>
      ) : null}

      <LessonViewer
        busy={busy}
        lesson={openLesson}
        onClose={() => setOpenLesson(null)}
        onPublish={(lessonId) => void act("publish-lesson", { courseId: detail?.course.id, lessonId })}
      />
    </section>
  );
}
