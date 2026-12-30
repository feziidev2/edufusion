import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { findStoredFile } from "@/lib/campus-storage";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { passOf, studentMaySeeRecording } from "@/lib/lms-portal-learn";

/**
 * A recording file, for a student of the course the class belongs to.
 *
 * The file never sits in the public folder: the pass opens it, and only for
 * the classes the student is enrolled in.
 */

const STORED_NAME = /^[a-f0-9-]{36}\.(mp4|webm)$/;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return corsResponse(request, await sendRecording(request, context));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function sendRecording(request: Request, context: { params: Promise<{ id: string }> }) {
  const pass = passOf(request);
  if (!pass) return NextResponse.json({ error: "Your portal pass has expired. Please sign in again." }, { status: 401 });

  const { id } = await context.params;
  const recordingId = Number(id);
  if (!Number.isInteger(recordingId) || recordingId <= 0) {
    return NextResponse.json({ error: "That recording id is not valid." }, { status: 400 });
  }

  let row: Record<string, unknown> | null = null;
  try {
    row = await studentMaySeeRecording(pass.studentId, recordingId);
  } catch (error) {
    console.error("Student recording read failed", error instanceof Error ? error.message : "Unknown error");
    return NextResponse.json({ error: "The recording could not be opened." }, { status: 500 });
  }
  if (!row) return NextResponse.json({ error: "That recording was not found." }, { status: 404 });

  const stored = String(row.stored_name || "");
  if (!STORED_NAME.test(stored)) {
    return NextResponse.json({ error: "That recording file is not valid." }, { status: 400 });
  }

  const filePath = await findStoredFile(["live-recordings"], stored, String(row.campus || ""));
  if (!filePath) {
    return NextResponse.json({ error: "The recording file is missing from the server." }, { status: 404 });
  }
  let size = Number(row.size_bytes || 0);
  try {
    const info = await stat(filePath);
    size = info.size;
  } catch {
    return NextResponse.json({ error: "The recording file is missing from the server." }, { status: 404 });
  }

  const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": String(row.mime || "video/mp4"),
      "Content-Length": String(size),
      "Content-Disposition": `inline; filename="${String(row.file_name || "live-class.mp4").replace(/"/g, "")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
