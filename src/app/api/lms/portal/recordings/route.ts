import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { portalStudent } from "@/lib/lms-portal";
import { passOf, portalRecordings } from "@/lib/lms-portal-learn";

/**
 * The recordings of the live classes the student is in.
 *
 * The staff route stays staff only. This one answers for the student, and
 * only for the courses the student is enrolled in.
 */

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request) {
  return corsResponse(request, await readRecordings(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function readRecordings(request: Request) {
  const pass = passOf(request);
  if (!pass) return json({ error: "Your portal pass has expired. Please sign in again." }, 401);

  const courseId = Number(new URL(request.url).searchParams.get("courseId") || 0);

  try {
    const student = await portalStudent(pass.studentId);
    if (!student) return json({ error: "Your student record could not be opened." }, 404);
    return json({ recordings: await portalRecordings(student, courseId > 0 ? courseId : undefined) });
  } catch (error) {
    console.error("Student recordings failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The recordings could not be opened." }, 500);
  }
}
