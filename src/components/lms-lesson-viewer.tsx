"use client";

import { useEffect } from "react";
import { CalendarDays, Clock, FileText, Film, Link2, ListChecks, Send, X } from "lucide-react";
import type { LmsLesson } from "@/lib/lms";
import { lessonContentLabel } from "@/lib/lms-content";
import LessonContent from "./lms-lesson-content";
import styles from "./lms-lesson-viewer.module.css";

/**
 * Teacher preview of a lesson.
 *
 * Opening a lesson shows exactly what a student will see — the uploaded
 * video, the document, the file or the link — so a teacher can check the
 * upload before the class sees it.
 */

const TYPE_ICON = {
  Video: Film,
  Text: FileText,
  File: FileText,
  Link: Link2,
  Quiz: ListChecks,
} as const;

export type LessonViewerProps = {
  lesson: LmsLesson | null;
  busy?: boolean;
  onClose: () => void;
  onPublish?: (lessonId: number) => void;
};

export default function LessonViewer({ lesson, busy, onClose, onPublish }: LessonViewerProps) {
  useEffect(() => {
    if (!lesson) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [lesson, onClose]);

  if (!lesson) return null;
  const Icon = TYPE_ICON[lesson.lessonType] ?? FileText;

  return (
    <div className={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div aria-modal="true" className={styles.sheet} role="dialog" aria-label={`Lesson ${lesson.sequenceNo}: ${lesson.title}`}>
        <header className={styles.head}>
          <span className={styles.step}>{lesson.sequenceNo}</span>
          <div className={styles.headCopy}>
            <h2>{lesson.title}</h2>
            <p>{lessonContentLabel(lesson.lessonType, lesson.content)}</p>
          </div>
          <button aria-label="Close lesson" className={styles.closeBtn} onClick={onClose} type="button">
            <X size={16} />
          </button>
        </header>

        <div className={styles.chips}>
          <span className={styles.chip}><Icon size={12} /> {lesson.lessonType}</span>
          {lesson.durationMinutes ? <span className={styles.chip}><Clock size={12} /> {lesson.durationMinutes} min</span> : null}
          {lesson.releaseDate ? <span className={styles.chip}><CalendarDays size={12} /> releases {lesson.releaseDate}</span> : null}
          <span className={lesson.status === "Published" ? styles.chipGreen : styles.chipAmber}>{lesson.status}</span>
          {lesson.completedCount ? <span className={styles.chip}>{lesson.completedCount} completed</span> : null}
        </div>

        <div className={styles.body}>
          <LessonContent
            content={lesson.content}
            lessonType={lesson.lessonType}
            quizHref="/quiz-management/manage-quizzes"
            title={lesson.title}
          />
        </div>

        <footer className={styles.foot}>
          <p className={styles.footNote}>This is exactly what an enrolled student sees when they open the lesson.</p>
          <div className={styles.footActions}>
            <button className={styles.ghostBtn} onClick={onClose} type="button">Close</button>
            {lesson.status !== "Published" && onPublish ? (
              <button className={styles.primaryBtn} disabled={busy} onClick={() => onPublish(lesson.id)} type="button">
                <Send size={13} /> Publish this lesson
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  );
}
