import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";

const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return new Response("Unauthorized", { status: 401 });
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id < 1) return new Response("Certificate not found", { status: 404 });
  const campus = campusFromCookie(request);
  const [rows] = await db.query(`SELECT c.certificate_no AS certificateNo,c.person_name AS name,c.person_code AS code,
    c.person_type AS personType,c.campus,c.scope_name AS scope,DATE_FORMAT(c.period_start,'%M %Y') AS period,
    c.attendance_percent AS percentage,DATE_FORMAT(c.issued_at,'%d %M %Y') AS issuedAt,
    r.approved_by AS approvedBy FROM attendance_award_certificates c
    JOIN attendance_award_runs r ON r.id=c.run_id WHERE c.id=?${campus ? " AND c.campus=?" : ""}`, campus ? [id, campus] : [id]);
  const row = (rows as Record<string, unknown>[])[0];
  if (!row) return new Response("Certificate not found", { status: 404 });
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(row.certificateNo)} · Attendance Award</title><style>
    body{font-family:Georgia,serif;background:#eaf3f2;color:#173a38;margin:0;padding:32px}main{background:#fff;border:14px double #0d8178;max-width:900px;margin:auto;padding:55px;text-align:center;box-shadow:0 15px 35px #0002}
    h1{font-size:42px;margin:24px 0;color:#096a63}h2{font-size:32px;margin:18px}p{font-size:19px;line-height:1.6}.brand{font-family:Arial,sans-serif;font-size:22px;font-weight:bold;color:#087e76;letter-spacing:.06em}.meta{font-family:Arial,sans-serif;font-size:13px;color:#567;display:flex;justify-content:space-between;gap:16px;margin-top:65px;text-align:left}.button{display:block;margin:20px auto;background:#087e76;color:white;border:0;border-radius:7px;padding:10px 20px;cursor:pointer}@media print{body{background:#fff;padding:0}main{box-shadow:none;max-width:none;min-height:calc(100vh - 140px)}.button{display:none}}
    </style></head><body><button class="button" onclick="window.print()">Print certificate</button><main><div class="brand">EDUFUSION SUITE</div><h1>Certificate of Attendance</h1><p>This certificate is proudly presented to</p><h2>${escapeHtml(row.name)}</h2><p>${escapeHtml(row.personType)} ID: ${escapeHtml(row.code)}<br>${escapeHtml(row.scope)} · ${escapeHtml(row.campus)}</p><p>For achieving <strong>${Number(row.percentage).toFixed(1)}%</strong> attendance in <strong>${escapeHtml(row.period)}</strong>.</p><div class="meta"><span>Certificate: ${escapeHtml(row.certificateNo)}<br>Issued: ${escapeHtml(row.issuedAt)}</span><span>Approved by: ${escapeHtml(row.approvedBy)}</span></div></main></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } });
}
