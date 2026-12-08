import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { getSessionUser } from "@/lib/auth";
import { query } from "@/lib/db";

type CredentialRow = { card_id: string };

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ admissionNo: string }> },
) {
  if (!(await getSessionUser()))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { admissionNo } = await params;
  const credentials = await query<CredentialRow>(
    `SELECT c.card_id
       FROM student_card_credentials c
       JOIN students s ON s.admission_no = c.admission_no
      WHERE s.admission_no = ? AND c.status = 'Active'
      ORDER BY c.issued_at DESC
      LIMIT 1`,
    [admissionNo],
  );
  if (!credentials.length) {
    return NextResponse.json(
      { error: "No active card credential" },
      { status: 404 },
    );
  }

  const payload = `EFCARD:${credentials[0].card_id}`;
  const dataUrl = await QRCode.toDataURL(payload, {
    width: 224,
    margin: 1,
    errorCorrectionLevel: "H",
    color: { dark: "#0f172a", light: "#ffffff" },
  });
  return NextResponse.json(
    { dataUrl },
    { headers: { "Cache-Control": "private, max-age=3600" } },
  );
}
