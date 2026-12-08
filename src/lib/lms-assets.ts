/**
 * Lesson assets — shared rules for the LMS course studio.
 *
 * The same limits and type list are used by the upload endpoint (which
 * enforces them while streaming to disk) and by the browser (which checks a
 * file before it starts uploading), so the teacher is told what is wrong
 * before a large video travels over the network.
 */

export const LMS_ASSET_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  rtf: "application/rtf",
  csv: "text/csv",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
};

export const LMS_ASSET_ACCEPT = Object.keys(LMS_ASSET_TYPES)
  .map((extension) => `.${extension}`)
  .join(",");

/** Video formats the lesson studio accepts for an uploaded lesson. */
export const VIDEO_ACCEPT = ".mp4,.webm,.mov,.mkv,.avi";

const mb = (value: number) => value * 1024 * 1024;

/** Documents stay small, media can be large — the limit is configurable. */
export const LMS_DOCUMENT_MAX = mb(Number(process.env.LMS_ASSET_MAX_DOCUMENT_MB ?? 25));
export const LMS_MEDIA_MAX = mb(Number(process.env.LMS_ASSET_MAX_MEDIA_MB ?? 500));

export const lmsAssetMime = (fileName: string): string | null => {
  const extension = (fileName.split(".").pop() ?? "").toLowerCase();
  return LMS_ASSET_TYPES[extension] ?? null;
};

export const lmsAssetLimit = (fileName: string): number => {
  const mime = lmsAssetMime(fileName);
  return mime && (mime.startsWith("video/") || mime.startsWith("audio/")) ? LMS_MEDIA_MAX : LMS_DOCUMENT_MAX;
};

export const lmsAssetSizeLabel = (bytes: number): string => {
  if (!bytes) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
};

export const lmsAssetError = (fileName: string, size: number): string => {
  const mime = lmsAssetMime(fileName);
  if (!mime) return "That file type is not supported. Use a document, sheet, slide, image, audio or video file.";
  if (size > lmsAssetLimit(fileName)) {
    return `That file is ${lmsAssetSizeLabel(size)} — the limit is ${lmsAssetSizeLabel(lmsAssetLimit(fileName))}.`;
  }
  return "";
};
