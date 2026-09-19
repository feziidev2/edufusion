import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { getSessionUser } from "@/lib/auth";

export async function GET(_request: Request, { params }: { params: Promise<{ admissionNo: string }> }) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { admissionNo } = await params;
  const safeId = admissionNo.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 32);
  const payload = JSON.stringify({ iss: "EduFusion", id: safeId, u: "/students/" + safeId });
  const dataUrl = await QRCode.toDataURL(payload, { width: 224, margin: 1, errorCorrectionLevel: "H", color: { dark: "#0f172a", light: "#ffffff" } });
  return NextResponse.json({ dataUrl }, { headers: { "Cache-Control": "private, max-age=3600" } });
}
