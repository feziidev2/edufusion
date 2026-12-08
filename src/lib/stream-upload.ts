import { randomUUID } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";

/**
 * Streaming multipart upload.
 *
 * A recording can be far bigger than the 10MB the proxy is willing to buffer,
 * so the body is walked chunk by chunk and the file part is written straight
 * to disk. Nothing is held in memory and nothing is trusted from the client
 * except the file name, which is only used for the extension.
 */

export class UploadError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type StreamUpload = {
  filename: string;
  mime: string;
  size: number;
  tempPath: string;
};

const CRLF = Buffer.from("\r\n");

export async function streamUpload(
  request: Request,
  options: {
    directory: string;
    maxBytes: number;
    allowedExtensions: Record<string, string>;
    fileField?: string;
    tooLargeMessage: string;
  },
): Promise<StreamUpload> {
  const { directory, maxBytes, allowedExtensions, fileField = "file", tooLargeMessage } = options;

  const contentType = request.headers.get("content-type") ?? "";
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!boundaryMatch) throw new UploadError("The upload is missing its multipart boundary.");
  const boundary = Buffer.from(`--${(boundaryMatch[1] ?? boundaryMatch[2]).trim()}`);
  const reader = request.body?.getReader();
  if (!reader) throw new UploadError("The upload has no body.");

  await mkdir(directory, { recursive: true });
  const tempPath = path.join(directory, `${randomUUID()}.part`);
  const handle = await open(tempPath, "w");

  let buffer: Buffer = Buffer.alloc(0);
  let size = 0;
  let filename = "";
  let mime = "";
  let state: "preamble" | "headers" | "body" | "skip" | "tail" | "done" = "preamble";

  const writeChunk = async (chunk: Buffer) => {
    if (!chunk.length) return;
    size += chunk.length;
    if (size > maxBytes) throw new UploadError(tooLargeMessage, 413);
    await handle.write(chunk);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;

      for (;;) {
        if (state === "preamble") {
          const index = buffer.indexOf(boundary);
          if (index === -1) {
            if (buffer.length > boundary.length) buffer = buffer.subarray(buffer.length - boundary.length);
            break;
          }
          buffer = buffer.subarray(index + boundary.length);
          state = "headers";
          continue;
        }

        if (state === "headers") {
          const end = buffer.indexOf("\r\n\r\n");
          if (end === -1) break;
          const headers = buffer.subarray(0, end).toString("utf8");
          buffer = buffer.subarray(end + 4);
          const disposition = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] ?? "";
          const name = /name="([^"]*)"/i.exec(disposition)?.[1] ?? "";
          const file = /filename="([^"]*)"/i.exec(disposition)?.[1] ?? "";
          const type = /content-type:\s*([^\r\n;]+)/i.exec(headers)?.[1]?.trim() ?? "";
          if (name === fileField && file) {
            filename = file.slice(0, 160);
            mime = type;
            state = "body";
          } else {
            state = "skip";
          }
          continue;
        }

        if (state === "body" || state === "skip") {
          const marker = Buffer.concat([CRLF, boundary]);
          const index = buffer.indexOf(marker);
          if (index === -1) {
            const keep = marker.length;
            if (buffer.length > keep) {
              const piece = buffer.subarray(0, buffer.length - keep);
              if (state === "body") await writeChunk(piece);
            }
            buffer = buffer.subarray(Math.max(0, buffer.length - keep));
            break;
          }
          const piece = buffer.subarray(0, index);
          if (state === "body") await writeChunk(piece);
          buffer = buffer.subarray(index + marker.length);
          state = "tail";
          continue;
        }

        if (state === "tail") {
          if (buffer.length < 2) break;
          if (buffer[0] === 0x2d && buffer[1] === 0x2d) {
            state = "done";
            break;
          }
          if (buffer[0] === 0x0d && buffer[1] === 0x0a) {
            buffer = buffer.subarray(2);
            state = "headers";
            continue;
          }
          buffer = buffer.subarray(1);
          continue;
        }

        break;
      }

      if (state === "done") break;
    }

    if (!filename) throw new UploadError("No file was sent with the upload.");
    if (!size) throw new UploadError("The selected file is empty.");

    const extension = (filename.split(".").pop() ?? "").toLowerCase();
    if (!allowedExtensions[extension]) {
      throw new UploadError("That recording format is not supported.");
    }

    await handle.close();
    return { filename, mime: mime || allowedExtensions[extension], size, tempPath };
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
