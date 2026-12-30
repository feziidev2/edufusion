import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusUploadDir, uploadCampusName } from "@/lib/campus-storage";
import {
  LMS_ASSET_TYPES, LMS_DOCUMENT_MAX, LMS_MEDIA_MAX, lmsAssetSizeLabel,
} from "@/lib/lms-assets";
import { streamUpload, UploadError } from "@/lib/stream-upload";

/**
 * Learning Management — lesson asset upload.
 *
 * The body is streamed straight to disk instead of being buffered in memory
 * (a lesson video is easily a few hundred megabytes), and the file is never
 * executed from the app origin: it is stored under uploads/<Campus>/lms-assets
 * with a UUID name and served through /api/lms/assets/<file>.
 */

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Selected campus (ef_campus cookie) decides the folder; "All Campuses"
  // only when the admin is viewing every campus at once.
  const campus = await uploadCampusName(request, user);
  const directory = campusUploadDir(campus, "lms-assets");

  const declared = Number(request.headers.get("content-length") ?? 0);
  const hardCap = Math.max(LMS_MEDIA_MAX, LMS_DOCUMENT_MAX);
  if (declared && declared > hardCap) {
    return NextResponse.json(
      { error: `That file is larger than the ${lmsAssetSizeLabel(hardCap)} limit.` },
      { status: 413 },
    );
  }

  let parsed;
  try {
    parsed = await streamUpload(request, {
      directory,
      maxBytes: hardCap,
      allowedExtensions: LMS_ASSET_TYPES,
      tooLargeMessage: `That file is larger than the ${lmsAssetSizeLabel(hardCap)} limit.`,
    });
  } catch (error) {
    if (error instanceof UploadError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "The upload could not be read." }, { status: 400 });
  }

  const extension = (parsed.filename.split(".").pop() ?? "").toLowerCase();
  const mime = LMS_ASSET_TYPES[extension] ?? "application/octet-stream";
  const stored = `${randomUUID()}.${extension}`;
  const target = path.join(directory, stored);
  try {
    await rename(parsed.tempPath, target);
  } catch {
    await rm(parsed.tempPath, { force: true }).catch(() => undefined);
    return NextResponse.json({ error: "The file could not be stored." }, { status: 500 });
  }

  return NextResponse.json({
    url: `/api/lms/assets/${stored}`,
    name: parsed.filename,
    size: parsed.size,
    mime,
    storedAs: stored,
  });
}
