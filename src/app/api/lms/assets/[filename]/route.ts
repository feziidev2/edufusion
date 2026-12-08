import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { LMS_ASSET_TYPES } from "@/lib/lms-assets";
import { verifyPortalPass } from "@/lib/lms-portal-pass";
import { verifyLmsTicket } from "@/lib/lms-ticket";

/**
 * Serves an uploaded lesson asset. The file name is a UUID plus an extension,
 * so a request can never walk out of the storage folder. Range requests are
 * answered so a lesson video can stream and seek instead of being downloaded
 * again from the start.
 *
 * A teacher reaches the file with their session. A student has no session, so
 * they carry a pass instead: the course ticket of the single-course surface
 * or the portal pass of the student portal. The pass only opens an asset that
 * a lesson of a course the student is enrolled in points at.
 */

type Ctx = RouteContext<"/api/lms/assets/[filename]">;

const FILE_NAME = /^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/i;
const CONTENT_TYPES: Record<string, string> = LMS_ASSET_TYPES;

/** Does a lesson of the ticket's course point at this asset? */
async function assetBelongsToCourse(filename: string, courseId: number) {
  const rows = await query<{ id: number }>(
    "SELECT id FROM lms_lessons WHERE course_id = ? AND content = ? LIMIT 1",
    [courseId, `/api/lms/assets/${filename}`],
  );
  return rows.length > 0;
}

/** Does a lesson of any course the portal student is enrolled in point at this asset? */
async function assetBelongsToStudent(filename: string, studentId: number) {
  const rows = await query<{ id: number }>(
    `SELECT l.id
       FROM lms_lessons l
       JOIN lms_enrollments e ON e.course_id = l.course_id AND e.student_id = ?
      WHERE l.content = ? AND l.status = 'Published' AND e.status <> 'Withdrawn'
      LIMIT 1`,
    [studentId, `/api/lms/assets/${filename}`],
  );
  return rows.length > 0;
}

export async function GET(request: Request, context: Ctx) {
  const { filename } = await context.params;
  const match = filename.match(FILE_NAME);
  if (!match) return NextResponse.json({ error: "Invalid asset reference." }, { status: 400 });

  const session = await getSessionUser();
  if (!session) {
    // No session — the student surfaces prove themselves with a pass. The
    // header comes first: a pass in a query string ends up in every log
    // between the phone and the school.
    const token = request.headers.get("x-portal-pass") || new URL(request.url).searchParams.get("t");
    const ticket = verifyLmsTicket(token);
    const portal = verifyPortalPass(token);
    if (!ticket && !portal) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    let allowed = false;
    try {
      allowed = ticket
        ? await assetBelongsToCourse(filename, ticket.courseId)
        : await assetBelongsToStudent(filename, portal!.studentId);
    } catch {
      allowed = false;
    }
    if (!allowed) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) return NextResponse.json({ error: "Invalid asset reference." }, { status: 400 });

  let content: Buffer;
  try {
    content = await readFile(path.join(process.cwd(), "storage", "lms-assets", filename));
  } catch {
    return NextResponse.json({ error: "The asset file is missing." }, { status: 404 });
  }

  const range = request.headers.get("range");
  const rangeMatch = range ? /^bytes=(\d*)-(\d*)$/i.exec(range.trim()) : null;
  if (rangeMatch) {
    const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
    const end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), content.byteLength - 1) : content.byteLength - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= content.byteLength) {
      return new NextResponse(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${content.byteLength}` },
      });
    }
    const slice = content.subarray(start, end + 1);
    return new NextResponse(new Uint8Array(slice), {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(slice.byteLength),
        "Content-Range": `bytes ${start}-${end}/${content.byteLength}`,
        "Accept-Ranges": "bytes",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new NextResponse(new Uint8Array(content), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(content.byteLength),
      "Accept-Ranges": "bytes",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
