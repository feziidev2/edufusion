import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { readStoredFile } from "@/lib/campus-storage";
import { db } from "@/lib/db";

type Ctx = RouteContext<"/api/staff/[id]/documents/[filename]">;
const FILE_NAME = /^[a-f0-9-]{36}\.(pdf|png|jpe?g|webp|docx?)$/i;
const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export async function GET(request: Request, context: Ctx) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, filename } = await context.params;
  const staffId = Number(id);
  const match = filename.match(FILE_NAME);
  if (!Number.isInteger(staffId) || staffId <= 0 || !match) {
    return NextResponse.json({ error: "Invalid document reference." }, { status: 400 });
  }
  const reference = `/api/staff/${staffId}/documents/${filename}`;
  const scope = campusScope(request, "s.campus");
  const [rows] = await db.query(
    `SELECT d.document_name AS name, s.campus AS campus FROM staff_documents d JOIN staff s ON s.id = d.staff_id
     WHERE d.staff_id = ? AND d.file_reference = ? ${scope.sql ? `AND ${scope.sql}` : ""}
       AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.record_type = 'staff' AND rb.record_id = s.id AND rb.restored_at IS NULL)
     LIMIT 1`,
    [staffId, reference, ...scope.values],
  );
  const document = (rows as { name: string; campus: string }[])[0];
  if (!document) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  let content: Buffer;
  try {
    content = await readStoredFile(["staff-documents", String(staffId)], filename, String(document.campus || ""));
  } catch {
    return NextResponse.json({ error: "Document file is missing." }, { status: 404 });
  }
  const extension = match[1].toLowerCase();
  const safeName = document.name.replace(/[\r\n"\\]/g, "_");
  const displayName = safeName.toLowerCase().endsWith(`.${extension}`) ? safeName : `${safeName}.${extension}`;
  return new NextResponse(new Uint8Array(content), {
    headers: {
      "Content-Type": CONTENT_TYPES[extension],
      "Content-Disposition": `${extension === "doc" || extension === "docx" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(displayName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
