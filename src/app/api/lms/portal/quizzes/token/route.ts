import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { portalStudent } from "@/lib/lms-portal";
import { passOf, portalQuizToken } from "@/lib/lms-portal-learn";

/**
 * An attempt token for one quiz.
 *
 * The phone cannot score a quiz and does not try: it asks for a token here
 * and hands it to the same attempt route the web uses. The server checks the
 * pass, the roster and the publication before a token is written.
 */

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  return corsResponse(request, await issueToken(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function issueToken(request: Request) {
  const pass = passOf(request);
  if (!pass) return json({ error: "Your portal pass has expired. Please sign in again." }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "The request could not be read." }, 400);
  }

  const quizId = Number(body.quizId);
  if (!Number.isSafeInteger(quizId) || quizId <= 0) return json({ error: "Choose a quiz." }, 400);

  try {
    const student = await portalStudent(pass.studentId);
    if (!student) return json({ error: "Your student record could not be opened." }, 404);
    const grant = await portalQuizToken(student, quizId);
    return json(grant);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The quiz could not be opened.";
    const status = /not on the list/i.test(message) ? 403 : /not available/i.test(message) ? 404 : 500;
    if (status === 500) {
      console.error("Student quiz token failed", message);
      return json({ error: "The quiz could not be opened." }, 500);
    }
    return json({ error: message }, status);
  }
}
