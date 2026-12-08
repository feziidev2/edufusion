import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";

const isHr = (role: string) => ["admin", "hr"].includes(role.toLowerCase());

export async function GET(_request: Request, context: RouteContext<"/api/job-inquiries/[id]/cv">) {
  const user = await getSessionUser();
  if (!user || !isHr(user.role)) return Response.json({ error: "CV access is restricted to HR and administrators." }, { status: 403 });
  const id = Number((await context.params).id);
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Invalid application." }, { status: 400 });
  const [rows] = await db.query("SELECT cv_filename AS filename, cv_mime AS mime, cv_data AS data FROM job_applications WHERE id = ?", [id]);
  const cv = (rows as { filename: string; mime: string; data: Buffer }[])[0];
  if (!cv) return Response.json({ error: "CV not found." }, { status: 404 });
  const safeName = cv.filename.replace(/[\r\n"\\/]/g, "_");
  return new Response(new Uint8Array(cv.data), { headers: { "Content-Type": cv.mime, "Content-Disposition": `inline; filename="${safeName}"`, "Cache-Control": "private, no-store" } });
}
