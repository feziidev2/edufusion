import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string; docId: string }> };

/**
 * GET /api/admission-requests/[id]/documents/[docId]
 * Streams one uploaded document so staff can inspect it in the preview
 * viewport before verifying. The base64 payload is never sent through the
 * list endpoints — this is the only read path, and it is session-gated.
 */
export async function GET(_request: Request, context: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, docId } = await context.params;
  const requestId = Number(id);
  const documentId = Number(docId);
  if (!Number.isInteger(requestId) || requestId < 1 || !Number.isInteger(documentId) || documentId < 1) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  const rows = (await db.query(
    `SELECT file_name, file_type, file_data
       FROM admission_request_documents
      WHERE id = :docId AND request_id = :requestId
      LIMIT 1`,
    { docId: documentId, requestId },
  ))[0] as { file_name: string; file_type: string; file_data: string }[];

  const doc = rows[0];
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });

  // Data URLs written by the upload action carry a "data:...;base64," prefix.
  const base64 = doc.file_data.includes(",") ? doc.file_data.slice(doc.file_data.indexOf(",") + 1) : doc.file_data;
  const buffer = Buffer.from(base64, "base64");
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": doc.file_type || "application/octet-stream",
      "Content-Disposition": `inline; filename="${doc.file_name.replace(/[^\w .-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
