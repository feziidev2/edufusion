import type { Metadata } from "next";
import QuizAttemptView from "@/components/quiz-attempt-view";

export const metadata: Metadata = { title: "Quiz attempt", robots: { index: false, follow: false } };

export default function QuizAttemptPage() {
  return <QuizAttemptView />;
}

