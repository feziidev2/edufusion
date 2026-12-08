import type { Metadata } from "next";
import LmsStudentView from "@/components/lms-student-view";

export const metadata: Metadata = {
  title: "My course",
  robots: { index: false, follow: false },
};

/**
 * Student entry point for a course.
 *
 * The student has no school login: they open the course with the course code
 * and their admission number, exactly like they join a live class.
 */
export default async function LearnCoursePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <LmsStudentView courseCode={decodeURIComponent(code || "").toUpperCase()} />;
}
