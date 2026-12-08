import { NextResponse } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { portalStudent } from "@/lib/lms-portal";
import { passOf, portalCertificates } from "@/lib/lms-portal-learn";

/**
 * The certificates that were issued to this student.
 *
 * Only the student's own, and only the ones the school has finished with. A
 * certificate of another student is a 404, never an empty list.
 */

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request) {
  return corsResponse(request, await readCertificates(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function readCertificates(request: Request) {
  const pass = passOf(request);
  if (!pass) return json({ error: "Your portal pass has expired. Please sign in again." }, 401);

  try {
    const student = await portalStudent(pass.studentId);
    if (!student) return json({ error: "Your student record could not be opened." }, 404);
    return json({ certificates: await portalCertificates(student) });
  } catch (error) {
    console.error("Student certificates failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "The certificates could not be opened." }, 500);
  }
}
