import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { staffCertificateTitles, type StaffCertificateType } from "@/lib/staff-certificates";
import { certificateTitles, type CertificatePublicResult, type CertificateType } from "@/lib/student-certificates";

const normalizeName = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };

export async function POST(request: Request) {
  const input = await request.json().catch(() => null) as { code?: unknown; holder?: unknown } | null;
  const code = typeof input?.code === "string" && input.code.length <= 64 ? input.code.replace(/[\s-]+/g, "").toUpperCase() : "";
  const holder = typeof input?.holder === "string" && input.holder.length <= 160 ? normalizeName(input.holder) : "";
  if (!/^[0-9A-F]{32}$/.test(code)) return NextResponse.json({ error: "Enter a valid verification code." }, { status: 400, headers });

  try {
    const [rows] = await db.query(`SELECT certificate_no, certificate_type, status, DATE_FORMAT(issue_date,'%Y-%m-%d') AS issue_date,
      JSON_UNQUOTE(JSON_EXTRACT(snapshot,'$.school.name')) AS school,
      JSON_UNQUOTE(JSON_EXTRACT(snapshot,'$.student.name')) AS holder
      FROM student_certificates WHERE verification_code=? AND status IN ('Issued','Revoked') LIMIT 1`, [code]);
    const [row] = rows as Record<string, unknown>[];
    if (!row) {
      // Staff certificates share the same public verification trail.
      const [staffRows] = await db.query(`SELECT certificate_no, certificate_type, status, DATE_FORMAT(issue_date,'%Y-%m-%d') AS issue_date,
        JSON_UNQUOTE(JSON_EXTRACT(snapshot,'$.school.name')) AS school,
        JSON_UNQUOTE(JSON_EXTRACT(snapshot,'$.staff.name')) AS holder
        FROM staff_certificates WHERE verification_code=? AND status IN ('Issued','Revoked') LIMIT 1`, [code]);
      const [staffRow] = staffRows as Record<string, unknown>[];
      if (!staffRow) return NextResponse.json({ error: "No certificate matches that code." }, { status: 404, headers });
      const staffResult: CertificatePublicResult = {
        status: staffRow.status === "Revoked" ? "Revoked" : "Issued",
        number: String(staffRow.certificate_no),
        title: staffCertificateTitles[staffRow.certificate_type as StaffCertificateType],
        school: String(staffRow.school || "EduFusion School"),
        issueDate: String(staffRow.issue_date),
        holderMatches: holder ? holder === normalizeName(String(staffRow.holder || "")) : null,
      };
      return NextResponse.json(staffResult, { headers });
    }
    const result: CertificatePublicResult = {
      status: row.status === "Revoked" ? "Revoked" : "Issued",
      number: String(row.certificate_no),
      title: certificateTitles[row.certificate_type as CertificateType],
      school: String(row.school || "EduFusion School"),
      issueDate: String(row.issue_date),
      holderMatches: holder ? holder === normalizeName(String(row.holder || "")) : null,
    };
    return NextResponse.json(result, { headers });
  } catch (error) {
    console.error("Certificate verification failed", error instanceof Error ? error.name : "Unknown error");
    return NextResponse.json({ error: "Verification is temporarily unavailable." }, { status: 503, headers });
  }
}

