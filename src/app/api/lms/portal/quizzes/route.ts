import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { portalStudent } from "@/lib/lms-portal";
import { passOf, portalQuizzes } from "@/lib/lms-portal-learn";

/**
 * The quizzes of one student.
 *
 * A published quiz the student is on the roster for, with the state of their
 * own attempts. The student never names a student: the pass does.
 */

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request) {
  return corsResponse(request, await readQuizzes(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function readQuizzes(request: Request) {
  const pass = passOf(request);
  if (!pass) return json({ error: "Your portal pass has expired. Please sign in again." }, 401);

  try {
    const student = await portalStudent(pass.studentId);
    if (!student) return json({ error: "Your student record could not be opened." }, 404);
    return json({ quizzes: await portalQuizzes(student) });
  } catch (error) {
    console.error("Student quiz list failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The quizzes could not be opened." }, 500);
  }
}
