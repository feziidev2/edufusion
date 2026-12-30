import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getSessionUserFrom } from "@/lib/auth";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { uploadCampusName } from "@/lib/campus-storage";
import { db } from "@/lib/db";
import {
  LIVE_RECORDING_MAX, LIVE_RECORDING_MAX_LABEL, LIVE_RECORDING_TYPES,
  liveRecordingDirectory, liveRecordingSizeLabel,
} from "@/lib/live-recordings";
import { streamUpload, UploadError } from "@/lib/stream-upload";

/**
 * Live class recordings.
 *
 * POST — the teacher uploads the file the browser recorded (MP4 or WebM).
 * The body is streamed to disk, so a long recording is never buffered.
 * GET — the recordings of one class.
 */

type Row = Record<string, unknown>;

const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

async function listRecordings(request: Request) {
  const user = await getSessionUserFrom(request);
  if (!user) return json({ error: "Unauthorized" }, 401);

  const classId = Number(new URL(request.url).searchParams.get("classId") || 0);
  if (!classId) return json({ error: "Which class is this recording for?" }, 400);

  const [rows] = await db.query(
    `SELECT id, class_id, file_name, mime, size_bytes, duration_seconds, recorded_by, created_at
       FROM live_class_recordings WHERE class_id = ? ORDER BY id DESC LIMIT 20`,
    [classId],
  );

  return json({
    recordings: (rows as Row[]).map((row) => ({
      id: Number(row.id),
      classId: Number(row.class_id),
      name: String(row.file_name || ""),
      mime: String(row.mime || ""),
      size: Number(row.size_bytes || 0),
      sizeLabel: liveRecordingSizeLabel(Number(row.size_bytes || 0)),
      durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
      recordedBy: String(row.recorded_by || ""),
      createdAt: String(row.created_at || ""),
      url: `/api/lms/live-classes/recordings/${row.id}`,
    })),
  });
}

async function saveRecording(request: Request) {
  const user = await getSessionUserFrom(request);
  if (!user) return json({ error: "Unauthorized" }, 401);
  if (!["admin", "teacher", "staff", "principal"].includes(String(user.role).toLowerCase())) {
    return json({ error: "Only staff can save a class recording." }, 403);
  }

  const params = new URL(request.url).searchParams;
  const classId = Number(params.get("classId") || 0);
  if (!classId) return json({ error: "Which class is this recording for?" }, 400);

  const [classes] = await db.query("SELECT id, title, room_code, campus FROM live_classes WHERE id = ? LIMIT 1", [classId]);
  const live = (classes as Row[])[0];
  if (!live) return json({ error: "That live class no longer exists." }, 404);

  // The recording follows the live class's campus folder.
  const campus = String(live.campus || "").trim() || (await uploadCampusName(request, user));

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared && declared > LIVE_RECORDING_MAX) {
    return json({ error: `That recording is larger than the ${LIVE_RECORDING_MAX_LABEL} limit.` }, 413);
  }

  let uploaded;
  try {
    uploaded = await streamUpload(request, {
      directory: liveRecordingDirectory(campus),
      maxBytes: LIVE_RECORDING_MAX,
      allowedExtensions: LIVE_RECORDING_TYPES,
      tooLargeMessage: `That recording is larger than the ${LIVE_RECORDING_MAX_LABEL} limit.`,
    });
  } catch (error) {
    if (error instanceof UploadError) return json({ error: error.message }, error.status);
    return json({ error: "The recording could not be read." }, 400);
  }

  const extension = (uploaded.filename.split(".").pop() ?? "").toLowerCase();
  const stored = `${randomUUID()}.${extension}`;
  const target = path.join(liveRecordingDirectory(campus), stored);
  try {
    await rename(uploaded.tempPath, target);
  } catch {
    await rm(uploaded.tempPath, { force: true }).catch(() => undefined);
    return json({ error: "The recording could not be stored." }, 500);
  }

  const durationSeconds = Number(params.get("duration") || 0) || null;
  const [result] = await db.query(
    `INSERT INTO live_class_recordings
       (class_id, file_name, stored_name, mime, size_bytes, duration_seconds, recorded_by, recorded_by_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      classId,
      uploaded.filename.slice(0, 160),
      stored,
      LIVE_RECORDING_TYPES[extension] ?? "application/octet-stream",
      uploaded.size,
      durationSeconds,
      user.name,
      user.id,
    ],
  );

  return json({
    message: "The recording is saved with the class.",
    id: Number((result as { insertId: number }).insertId),
    name: uploaded.filename,
    size: uploaded.size,
    sizeLabel: liveRecordingSizeLabel(uploaded.size),
    url: `/api/lms/live-classes/recordings/${(result as { insertId: number }).insertId}`,
  });
}

/* This route sits outside the proxy (streamed uploads), so the teacher
   app's header session and cross-origin browser build are answered here. */
export async function GET(request: Request) {
  return corsResponse(request, await listRecordings(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function POST(request: Request) {
  return corsResponse(request, await saveRecording(request));
}
