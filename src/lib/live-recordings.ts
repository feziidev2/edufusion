import { campusUploadDir, legacyStorageDir } from "@/lib/campus-storage";

/**
 * Live class recordings.
 *
 * A recording is written by the browser (MediaRecorder) and uploaded back to
 * the school server so the class keeps it. The files live outside the public
 * folder and are served through the API, staff only.
 */

export const LIVE_RECORDING_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
};

export const LIVE_RECORDING_MAX = 300 * 1024 * 1024; // 300MB
export const LIVE_RECORDING_MAX_LABEL = "300MB";

/** A campus keeps its recordings under uploads/<Campus>/live-recordings. */
export const liveRecordingDirectory = (campusName?: string) =>
  campusName ? campusUploadDir(campusName, "live-recordings") : legacyStorageDir("live-recordings");

export function liveRecordingSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
