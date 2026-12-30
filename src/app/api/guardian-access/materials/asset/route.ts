import { NextResponse } from "next/server";
import { getSessionUserFrom } from "@/lib/auth";
import { readStoredFile } from "@/lib/campus-storage";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { db } from "@/lib/db";
import { LMS_ASSET_TYPES } from "@/lib/lms-assets";
import { readPermissions } from "@/lib/parent-accounts";
import { verifyMaterialPass } from "@/lib/parent-material-pass";

/**
 * A learning-material file for a parent.
 *
 * Access is granted either by the parent session (header or cookie) or by
 * the short-lived material ticket that the sections API embeds in media
 * URLs. In both cases the file must belong to a published lesson of a
 * course the linked child is enrolled in, and the child's document
 * permission must be enabled.
 *
 * Range requests are answered so a lesson video can stream and seek.
 */

const FILE_NAME = /^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/i;
const CONTENT_TYPES: Record<string, string> = LMS_ASSET_TYPES;

type Row = Record<string, unknown>;

export async function GET(request: Request) {
  return corsResponse(request, await sendAsset(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function sendAsset(request: Request) {
  const params = new URL(request.url).searchParams;
  const filename = (params.get("file") || "").trim();

  let parentId = 0;
  let admissionNo = "";

  const pass = verifyMaterialPass(params.get("t"));
  if (pass) {
    parentId = pass.parentId;
    admissionNo = pass.admissionNo;
  } else {
    const user = await getSessionUserFrom(request);
    if (!user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    if (user.role !== "parent") return NextResponse.json({ error: "Sign in with a parent account." }, { status: 403 });
    parentId = user.id;
    admissionNo = (params.get("admissionNo") || "").trim();
  }

  if (!FILE_NAME.test(filename)) return NextResponse.json({ error: "Invalid asset reference." }, { status: 400 });
  if (!parentId || !admissionNo) return NextResponse.json({ error: "Choose a child linked to your account." }, { status: 400 });

  const [child] = (await db.query(
    `SELECT s.id,p.can_view_documents
       FROM parent_student_links l
       JOIN students s ON s.admission_no=l.admission_no
       JOIN parent_accounts pa ON pa.id=l.parent_id AND pa.status='Active'
       LEFT JOIN parent_child_permissions p ON p.parent_id=l.parent_id AND p.admission_no=l.admission_no
      WHERE l.parent_id=? AND s.admission_no=? LIMIT 1`,
    [parentId, admissionNo],
  ))[0] as Row[];

  if (!child) return NextResponse.json({ error: "Choose a child linked to your account." }, { status: 404 });
  if (!readPermissions(child).canViewDocuments) {
    return NextResponse.json({ error: "The school has not enabled document access for this child on your account." }, { status: 403 });
  }

  const content = `/api/lms/assets/${filename}`;
  const [allowed] = (await db.query(
    `SELECT l.id
       FROM lms_lessons l
       JOIN lms_courses c ON c.id=l.course_id AND c.status='Published'
       JOIN lms_enrollments e ON e.course_id=c.id AND e.student_id=? AND e.status<>'Withdrawn'
      WHERE l.content=? AND l.status='Published' AND (l.release_date IS NULL OR l.release_date<=CURDATE())
      LIMIT 1`,
    [child.id, content],
  ))[0] as Row[];
  if (!allowed) return NextResponse.json({ error: "This material is not available for this child." }, { status: 403 });

  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) return NextResponse.json({ error: "Invalid asset reference." }, { status: 400 });

  let file: Buffer;
  try {
    file = await readStoredFile(["lms-assets"], filename);
  } catch {
    return NextResponse.json({ error: "The asset file is missing." }, { status: 404 });
  }

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Disposition": `inline; filename="${filename}"`,
    "Cache-Control": "private, max-age=600",
    "X-Content-Type-Options": "nosniff",
  };

  const range = request.headers.get("range");
  const rangeMatch = range ? /^bytes=(\d*)-(\d*)$/i.exec(range.trim()) : null;
  if (rangeMatch) {
    const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
    const end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), file.byteLength - 1) : file.byteLength - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= file.byteLength) {
      return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${file.byteLength}` } });
    }
    const slice = file.subarray(start, end + 1);
    return new NextResponse(new Uint8Array(slice), {
      status: 206,
      headers: {
        ...headers,
        "Content-Length": String(slice.byteLength),
        "Content-Range": `bytes ${start}-${end}/${file.byteLength}`,
      },
    });
  }

  return new NextResponse(new Uint8Array(file), {
    headers: { ...headers, "Content-Length": String(file.byteLength) },
  });
}
