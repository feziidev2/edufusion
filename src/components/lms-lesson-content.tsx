"use client";

import { Download, ExternalLink, FileText, Film, Link2, ListChecks, PlayCircle, Quote } from "lucide-react";
import type { LmsLessonType } from "@/lib/lms";
import {
  assetFileName, embedUrl, isAssetRef, isHttpLink, isImageAsset, isPdfAsset,
  isVideoAsset, lessonContentLabel, sanitizeLessonHtml,
} from "@/lib/lms-content";
import styles from "./lms-lesson-content.module.css";

/**
 * Renders the body of a lesson.
 *
 * One renderer serves both surfaces — the teacher's preview in the course
 * studio and the student's course — so a lesson looks and behaves the same
 * whoever opens it. The `assetToken` is the student course ticket; without
 * it the asset is fetched with the teacher's session.
 */

export type LessonContentProps = {
  lessonType: LmsLessonType;
  content: string;
  title?: string;
  assetToken?: string;
  quizHref?: string;
};

const VIDEO_LINK = /\.(mp4|webm|mov|mkv|avi)(\?|#|$)/i;

export default function LessonContent({ lessonType, content, title, assetToken, quizHref }: LessonContentProps) {
  const value = String(content || "").trim();
  const asset = isAssetRef(value);
  const link = isHttpLink(value);
  const fileName = asset ? assetFileName(value) : "";

  // The asset URL carries the ticket when the reader is a student.
  const assetUrl = asset ? `/api/lms/assets/${fileName}${assetToken ? `?t=${encodeURIComponent(assetToken)}` : ""}` : "";
  const downloadUrl = assetUrl ? `${assetUrl}${assetUrl.includes("?") ? "&" : "?"}download=1` : "";

  if (!value) {
    return <p className={styles.empty}>This lesson has no content yet.</p>;
  }

  if (lessonType === "Text") {
    return (
      <div
        className={styles.prose}
        dangerouslySetInnerHTML={{ __html: sanitizeLessonHtml(value) }}
      />
    );
  }

  if (lessonType === "Quiz") {
    return (
      <div className={styles.stack}>
        <div className={styles.noteCard}>
          <ListChecks size={16} />
          <div>
            <strong>Quiz lesson</strong>
            <p>{value}</p>
          </div>
        </div>
        {quizHref ? (
          <a className={styles.primaryBtn} href={quizHref}>
            <PlayCircle size={15} /> Open the quiz
          </a>
        ) : null}
      </div>
    );
  }

  if (lessonType === "Video") {
    if (asset && isVideoAsset(fileName)) {
      return (
        <div className={styles.stack}>
          <video className={styles.player} controls preload="metadata" src={assetUrl} />
          <div className={styles.metaRow}>
            <span className={styles.metaChip}><Film size={12} /> {fileName}</span>
            <a className={styles.ghostBtn} download href={downloadUrl}>
              <Download size={13} /> Download
            </a>
          </div>
        </div>
      );
    }
    if (link) {
      const embed = embedUrl(value);
      if (embed) {
        return (
          <div className={styles.stack}>
            <div className={styles.embedBox}>
              <iframe
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                loading="lazy"
                src={embed}
                title={title || "Lesson video"}
              />
            </div>
            <a className={styles.ghostBtn} href={value} rel="noopener noreferrer" target="_blank">
              <ExternalLink size={13} /> Open the video source
            </a>
          </div>
        );
      }
      if (VIDEO_LINK.test(value)) {
        return (
          <div className={styles.stack}>
            <video className={styles.player} controls preload="metadata" src={value} />
            <a className={styles.ghostBtn} href={value} rel="noopener noreferrer" target="_blank">
              <ExternalLink size={13} /> Open the video source
            </a>
          </div>
        );
      }
    }
    return (
      <div className={styles.stack}>
        <LinkCard href={value} label={lessonContentLabel(lessonType, value)} icon={<Link2 size={16} />} />
        <p className={styles.hint}>
          This lesson points at an external link rather than a playable file. Open it in a new tab to watch or read it.
        </p>
      </div>
    );
  }

  if (lessonType === "File") {
    if (asset) {
      return (
        <div className={styles.stack}>
          {isImageAsset(fileName) ? (
            // eslint-disable-next-line @next/next/no-img-element -- The file lives on the lesson asset route and carries a ticket.
            <img alt={title || fileName} className={styles.previewImage} src={assetUrl} />
          ) : isPdfAsset(fileName) ? (
            <iframe className={styles.pdfFrame} src={assetUrl} title={title || fileName} />
          ) : null}
          <div className={styles.fileCard}>
            <span className={styles.fileIcon}><FileText size={17} /></span>
            <span className={styles.fileName} title={fileName}>{fileName}</span>
            <a className={styles.primaryBtn} download href={downloadUrl}>
              <Download size={14} /> Download
            </a>
          </div>
          {!isImageAsset(fileName) && !isPdfAsset(fileName) ? (
            <p className={styles.hint}>This file type cannot be previewed here — download it to open it.</p>
          ) : null}
        </div>
      );
    }
    if (link) {
      return (
        <div className={styles.stack}>
          <LinkCard href={value} label={lessonContentLabel(lessonType, value)} icon={<Link2 size={16} />} />
          <p className={styles.hint}>This lesson points at an external file rather than an uploaded one.</p>
        </div>
      );
    }
  }

  return (
    <div className={styles.stack}>
      <LinkCard href={value} label={lessonContentLabel(lessonType, value)} icon={<Link2 size={16} />} />
    </div>
  );
}

function LinkCard({ href, label, icon }: { href: string; label: string; icon: React.ReactNode }) {
  return (
    <a className={styles.linkCard} href={href} rel="noopener noreferrer" target="_blank">
      <span className={styles.fileIcon}>{icon}</span>
      <span className={styles.fileName} title={label}>{label}</span>
      <span className={styles.openMark}><ExternalLink size={14} /></span>
    </a>
  );
}

/** A short quote used by the teacher preview header. */
export function LessonPullQuote({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className={styles.pullQuote}>
      <Quote size={13} /> {text}
    </p>
  );
}
