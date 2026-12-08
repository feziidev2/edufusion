export type QuestionType = "choice" | "boolean" | "written";
export type ReleasePolicy = "manual" | "after-review";
export type QuizQuestion = { type: QuestionType; prompt: string; points: number; options: string[]; answer: number | null; rubric: string };
export type QuizDraft = {
  title: string; campus: string; sessionId: number; classId: number; subjectId: number;
  passPercent: number; duration: number; attemptLimit: number; opens: number; closes: number;
  release: ReleasePolicy; questions: QuizQuestion[];
};
export type Quiz = QuizDraft & { id: number; revision: number; sessionName: string; className: string; subjectName: string; publishedAt: number | null };
export type QuizSummary = Pick<Quiz, "id" | "title" | "campus" | "className" | "subjectName" | "opens" | "closes" | "publishedAt"> & {
  questionCount: number; total: number; attempts: number; pending: number; released: number;
};
export type QuizAttempt = {
  id: number; studentId: number; studentName: string; attemptNo: number; started: number; due: number;
  submitted: number | null; released: number | null; revision: number; answers: (number | string | null)[]; scores: (number | null)[];
};
export type QuizCatalog = {
  campuses: string[]; sessions: { id: number; name: string; active: boolean }[];
  classes: { id: number; name: string }[]; subjects: { id: number; name: string }[];
};
export type QuizRoster = { id: number; name: string; admissionNo: string; section: string }[];
export type QuizOverview = { quizzes: QuizSummary[]; catalog: QuizCatalog; serverTime: number };
export type QuizDetail = { quiz: Quiz; students: QuizRoster; attempts: QuizAttempt[]; serverTime: number };
export type LearnerQuestion = Pick<QuizQuestion, "type" | "prompt" | "points" | "options"> & Partial<Pick<QuizQuestion, "answer" | "rubric">>;
export type LearnerAttempt = Omit<QuizAttempt, "studentId" | "studentName" | "scores"> & { scores?: (number | null)[] };
export type LearnerQuiz = {
  quiz: Pick<Quiz, "title" | "subjectName" | "passPercent" | "opens" | "closes" | "attemptLimit" | "duration">;
  student: string; questions: LearnerQuestion[]; attempt: LearnerAttempt | null; canStart: boolean; serverTime: number;
  previousResults: { attemptNo: number; points: number; total: number; passed: boolean }[];
};

export const totalPoints = (questions: Pick<QuizQuestion, "points">[]) => questions.reduce((sum, question) => sum + question.points, 0);
export const scorePoints = (scores: (number | null)[]) => scores.reduce<number>((sum, score) => sum + (score ?? 0), 0);
export const schoolTime = (time: number) => new Intl.DateTimeFormat("en-PK", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi",
}).format(time);
export const quizStatus = (quiz: Pick<Quiz, "publishedAt" | "opens" | "closes">, now: number) =>
  !quiz.publishedAt ? "Draft" : now >= quiz.closes ? "Ended" : now < quiz.opens ? "Scheduled" : "Open";

const integer = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;

export function draftProblem(draft: QuizDraft, publishing = false) {
  if (!draft.title.trim() || draft.title.length > 150) return "Enter a quiz title of up to 150 characters.";
  if (!draft.campus || ![draft.sessionId, draft.classId, draft.subjectId].every((id) => integer(id, 1, Number.MAX_SAFE_INTEGER))) return "Choose a campus, session, class and subject.";
  if (!integer(draft.passPercent, 0, 100) || !integer(draft.duration, 1, 240) || !integer(draft.attemptLimit, 1, 10)) {
    return "Use a pass percentage from 0 to 100, 1 to 240 minutes, and 1 to 10 attempts.";
  }
  if (!integer(draft.opens, 1, 8640000000000000) || !integer(draft.closes, 1, 8640000000000000) || draft.closes <= draft.opens) {
    return "Choose valid opening and closing times with closing after opening.";
  }
  if (draft.release !== "manual" && draft.release !== "after-review") return "Choose a result release policy.";
  if (draft.questions.length > 60) return "Use up to 60 questions.";
  if (publishing && !draft.questions.length) return "Add at least one question.";
  for (const [index, question] of draft.questions.entries()) {
    const number = "Question " + (index + 1);
    if (!["choice", "boolean", "written"].includes(question.type) || !integer(question.points, 1, 100) ||
      question.prompt.length > 2000 || question.options.length > 6 || question.options.some((option) => option.length > 250) ||
      question.rubric.length > 2000) return number + " has an invalid type, length or point value.";
    if (!publishing) continue;
    if (!question.prompt.trim()) return number + " needs a prompt.";
    if (question.type === "written") {
      if (!question.rubric.trim()) return number + " needs a marking rubric.";
    } else if (question.options.length < 2 || question.options.some((option) => !option.trim()) ||
      new Set(question.options.map((option) => option.trim().toLowerCase())).size !== question.options.length ||
      question.answer === null || !integer(question.answer, 0, question.options.length - 1)) {
      return number + " needs distinct options and a correct answer.";
    }
  }
  return "";
}

