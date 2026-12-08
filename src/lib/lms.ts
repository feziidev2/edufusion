/**
 * Learning Management System — shared contract for courses, lessons and
 * enrolment progress.
 *
 * Completion follows the course policy: with `requireAllLessons` a learner
 * only completes the course when every published lesson is completed, and
 * opening a lesson (a video for instance) never marks it complete by itself.
 */

export const lmsLessonTypes = ["Text", "Video", "File", "Link", "Quiz"] as const;
export type LmsLessonType = typeof lmsLessonTypes[number];

export const lmsCourseStatuses = ["Draft", "Published", "Archived"] as const;
export type LmsCourseStatus = typeof lmsCourseStatuses[number];

export type LmsCourse = {
  id: number;
  courseCode: string;
  title: string;
  summary: string;
  className: string;
  teacherName: string;
  requireAllLessons: boolean;
  status: LmsCourseStatus;
  version: number;
  publishedAt: string;
  createdBy: string;
  lessonCount: number;
  publishedLessons: number;
  enrolledCount: number;
  completedCount: number;
  averageProgress: number;
};

export type LmsLesson = {
  id: number;
  courseId: number;
  sequenceNo: number;
  title: string;
  lessonType: LmsLessonType;
  content: string;
  durationMinutes: number;
  releaseDate: string;
  status: "Draft" | "Published";
  completedCount: number;
};

export type LmsLearner = {
  enrollmentId: number;
  studentId: number;
  admissionNo: string;
  fullName: string;
  className: string;
  sectionName: string;
  status: "Active" | "Completed" | "Withdrawn";
  progressPct: number;
  completedLessons: number;
  totalLessons: number;
  enrolledAt: string;
  completedAt: string;
};

export type LmsCourseDetail = {
  course: LmsCourse;
  lessons: LmsLesson[];
  learners: LmsLearner[];
  history: { id: number; event: string; actor: string; note: string; occurred: string }[];
};

export type LmsDirectory = {
  courses: LmsCourse[];
  summary: { courses: number; published: number; lessons: number; learners: number; averageProgress: number };
  classes: string[];
  teacherNames: string[];
  userRole: string;
  today: string;
};

export const lmsProgressTone = (pct: number) => (pct >= 100 ? "done" : pct > 0 ? "active" : "idle");

/** Letter grade for a LMS completion percentage — mirrors the school grading habit. */
export const lmsGrade = (pct: number) => {
  if (pct >= 90) return "A+";
  if (pct >= 80) return "A";
  if (pct >= 70) return "B";
  if (pct >= 60) return "C";
  if (pct > 0) return "D";
  return "—";
};
