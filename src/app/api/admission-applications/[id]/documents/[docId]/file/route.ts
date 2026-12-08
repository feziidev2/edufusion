import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type Ctx = RouteContext<"/api/admission-applications/[id]/documents/[docId]/file">;

/**
 * Serves a stored admission document to signed-in staff only. Files live as
 * base64 data URLs in admission_documents (same pattern as student photos) —
 * they are never exposed as public static files.
 */
export async function GET(_request: Request, context: Ctx) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, docId } = await context.params;
  const applicationId = Number(id);
  const documentId = Number(docId);
  if (!Number.isInteger(applicationId) || !Number.isInteger(documentId)) {
    return NextResponse.json({ error: "Invalid document reference." }, { status: 400 });
  }

  const rows = await db
    .query(
      `SELECT file_name, file_type, file_data FROM admission_documents
       WHERE id = :docId AND admission_id = :id AND file_data IS NOT NULL LIMIT 1`,
      { docId: documentId, id: applicationId },
    )
    .then(([rows]) => rows as { file_name: string | null; file_type: string | null; file_data: string }[]);

  const doc = rows[0];
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });

  const match = doc.file_data.match(/^data:([^;,]+)(;base64)?,([\s\S]*)$/);
  if (!match) return NextResponse.json({ error: "Stored file could not be decoded." }, { status: 500 });
  const contentType = match[1] || "application/octet-stream";
  const buffer = Buffer.from(match[3], match[2] ? "base64" : "utf8");

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `inline; filename="${encodeURIComponent(doc.file_name ?? "document")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
