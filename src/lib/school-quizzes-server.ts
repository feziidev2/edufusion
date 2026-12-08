import "server-only";

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { examRows, type ExamRow } from "@/lib/exam-workflow";
import { type Quiz, type QuizAttempt, type QuizDraft, type QuizQuestion, type QuizRoster, type QuestionType } from "@/lib/school-quizzes";

export type QuizQuery = (sql: string, args?: unknown[]) => Promise<ExamRow[]>;
export const quizQuery: QuizQuery = (sql, args = []) => db.query(sql, args).then(([rows]) => rows as ExamRow[]);
export const goodId = (id: number) => Number.isSafeInteger(id) && id > 0;
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export class QuizError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function quizResponse(payload: unknown, status = 200) {
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function quizFailure(error: unknown) {
  if (error instanceof QuizError) return quizResponse({ error: error.message }, error.status);
  // SQL driver messages can contain query parameters, including quiz content.
  console.error("Quiz operation failed", error instanceof Error ? error.name : "Unknown error");
  return quizResponse({ error: "The quiz operation could not be completed." }, 500);
}

export async function quizTransaction<T>(work: (q: QuizQuery) => Promise<T>) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work((sql, args) => examRows(connection, sql, args));
    await connection.commit();
    return result;
  } finally {
    try {
      await connection.rollback();
      connection.release();
    } catch {
      connection.destroy();
    }
  }
}

export function readQuiz(row: ExamRow): Quiz {
  return {
    id: Number(row.id), title: String(row.title), campus: String(row.campus), sessionId: Number(row.session_id),
    sessionName: String(row.session_name), classId: Number(row.class_id), className: String(row.class_name),
    subjectId: Number(row.subject_id), subjectName: String(row.subject_name), passPercent: Number(row.pass_percent),
    duration: Number(row.duration_minutes), attemptLimit: Number(row.attempt_limit), opens: Number(row.opens_at), closes: Number(row.closes_at),
    release: row.release_policy === "after-review" ? "after-review" : "manual", questions: fromJson(row.questions),
    publishedAt: row.published_at == null ? null : Number(row.published_at), revision: Number(row.revision),
  };
}

export function readAttempt(row: ExamRow): QuizAttempt {
  return {
    id: Number(row.id), studentId: Number(row.student_id), studentName: String(row.student_name || ""),
    attemptNo: Number(row.attempt_no), started: Number(row.started_at), due: Number(row.due_at),
    submitted: row.submitted_at == null ? null : Number(row.submitted_at), released: row.released_at == null ? null : Number(row.released_at),
    revision: Number(row.revision), answers: fromJson(row.answers), scores: fromJson(row.scores),
  };
}

function fromJson<T>(value: unknown): T {
  return typeof value === "string" ? JSON.parse(value) as T : value as T;
}

export function readDraft(body: Record<string, unknown>): QuizDraft {
  if (!Array.isArray(body.questions) || body.questions.length > 60) throw new QuizError("Use up to 60 questions.");
  if (body.release !== "manual" && body.release !== "after-review") throw new QuizError("Choose a result release policy.");
  const questions: QuizQuestion[] = body.questions.map((question) => {
    if (!question || typeof question !== "object" || !Array.isArray(question.options) || question.options.length > 6) {
      throw new QuizError("Provide valid options for each question.");
    }
    const type = question.type as QuestionType;
    return { type, prompt: String(question.prompt ?? "").trim(), points: Number(question.points),
      options: type === "boolean" ? ["True", "False"] : type === "written" ? [] : question.options.map((option: unknown) => String(option ?? "").trim()),
      answer: type === "written" || question.answer === null ? null : Number(question.answer),
      rubric: type === "written" ? String(question.rubric ?? "").trim() : "",
    };
  });
  return {
    title: String(body.title ?? "").trim(), campus: String(body.campus ?? "").trim(), sessionId: Number(body.sessionId),
    classId: Number(body.classId), subjectId: Number(body.subjectId), passPercent: Number(body.passPercent),
    duration: Number(body.duration), attemptLimit: Number(body.attemptLimit), opens: Number(body.opens), closes: Number(body.closes),
    release: body.release, questions,
  };
}

export async function quizRoster(q: QuizQuery, quiz: Quiz, id?: number): Promise<QuizRoster> {
  const rows = await q(`SELECT s.id, s.full_name, s.admission_no, COALESCE(e.section_name, s.section) AS section
    FROM students s LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.session_name = ?
    WHERE s.status = 'Active' AND
      ((e.id IS NOT NULL AND e.status = 'Active' AND e.class_name = ? AND COALESCE(NULLIF(e.campus, ''), s.campus) = ?)
      OR (e.id IS NULL AND s.grade = ? AND s.campus = ? AND EXISTS (SELECT 1 FROM academic_years y WHERE y.id = ? AND y.status = 'Active')))
    ${id ? "AND s.id = ?" : ""} ORDER BY s.full_name, s.id`,
  [quiz.sessionName, quiz.className, quiz.campus, quiz.className, quiz.campus, quiz.sessionId, ...(id ? [id] : [])]);
  return rows.map((row) => ({ id: Number(row.id), name: String(row.full_name), admissionNo: String(row.admission_no), section: String(row.section || "") }));
}

export function validateAnswers(questions: QuizQuestion[], input: unknown) {
  if (!Array.isArray(input) || input.length !== questions.length) throw new QuizError("Provide one response slot for each question.");
  return questions.map((question, index): number | string | null => {
    const value = input[index];
    if (value === null || value === "") return null;
    if (question.type === "written") {
      if (typeof value !== "string" || value.length > 4000) throw new QuizError("Written answers must be at most 4,000 characters.");
      return value.trim() || null;
    }
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value >= question.options.length) {
      throw new QuizError("Choose a valid answer option.");
    }
    return value;
  });
}

export async function submitAttempt(q: QuizQuery, quiz: Quiz, attempt: QuizAttempt, now: number, answers = attempt.answers) {
  const scores = quiz.questions.map((question, index) =>
    question.type === "written" ? (answers[index] === null ? 0 : null) : (answers[index] === question.answer ? question.points : 0));
  const submitted = Math.min(now, attempt.due);
  const released = quiz.release === "after-review" && scores.every((score) => score !== null) ? now : null;
  await q("UPDATE school_quiz_attempts SET answers = ?, scores = ?, submitted_at = ?, released_at = ?, revision = revision + 1 WHERE id = ?",
    [JSON.stringify(answers), JSON.stringify(scores), submitted, released, attempt.id]);
  return { ...attempt, answers, scores, submitted, released, revision: attempt.revision + 1 };
}

