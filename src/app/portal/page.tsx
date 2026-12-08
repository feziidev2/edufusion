import type { Metadata } from "next";
import LmsPortalView from "@/components/lms-portal-view";

export const metadata: Metadata = {
  title: "Student portal",
  robots: { index: false, follow: false },
};

/**
 * The student portal.
 *
 * A separate door into the school: a student signs in with their admission
 * number and their portal PIN, and sees their courses, lessons and live
 * sessions. No school login, no staff console — the same rule the live class
 * follows.
 */
export default function StudentPortalPage() {
  return <LmsPortalView />;
}
