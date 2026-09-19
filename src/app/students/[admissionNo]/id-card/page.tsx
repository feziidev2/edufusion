import { notFound } from "next/navigation";
import QRCode from "qrcode";
import SchoolIdCard from "@/components/school-id-card";
import PrintButton from "@/components/print-button";
import { formatCardDate } from "@/lib/format";
import { query } from "@/lib/db";

type StudentRow = { admission_no: string; full_name: string; grade: string; section: string; gender: string; status: string; father_name: string | null; profile_photo: string | null };

export default async function StudentIdCardPage({ params }: { params: Promise<{ admissionNo: string }> }) {
  const { admissionNo } = await params;
  const rows = await query<StudentRow>(
    "SELECT admission_no, full_name, grade, section, gender, status, father_name, profile_photo FROM students WHERE admission_no = ? LIMIT 1",
    [admissionNo],
  );
  if (!rows.length) notFound();
  const student = rows[0];
  const issuedIso = new Date().toISOString().slice(0, 10);
  const validDate = new Date(issuedIso);
  validDate.setUTCFullYear(validDate.getUTCFullYear() + 1);
  const issued = issuedIso;
  const valid = validDate.toISOString().slice(0, 10);

  const qrPayload = JSON.stringify({ iss: "EduFusion", id: student.admission_no, name: student.full_name, cls: student.grade.replace("Grade ", ""), sec: student.section, v: valid });
  const qrDataUrl = await QRCode.toDataURL(qrPayload, { width: 224, margin: 1, errorCorrectionLevel: "H", color: { dark: "#0f172a", light: "#ffffff" } });

  return (
    <div className="id-card-page">
      <section className="page-head no-print">
        <div>
          <p className="eyebrow">Student Information</p>
          <h1>Student ID Card</h1>
          <p>Official identity card for {student.full_name} ({student.admission_no}).</p>
        </div>
        <div className="head-actions">
          <PrintButton label="Print / Save PDF" />
        </div>
      </section>
      <div className="id-card-stage">
        <SchoolIdCard
          qrDataUrl={qrDataUrl}
          settings={{ school: "EduFusion Suite", session: "2026 - 2027", issueDate: issued, validUntil: valid, principal: "Admin User" }}
          student={{
            name: student.full_name,
            id: student.admission_no,
            grade: student.grade,
            section: student.section,
            gender: student.gender,
            status: student.status,
            father: student.father_name ?? undefined,
            photoUrl: student.profile_photo ?? undefined,
          }}
        />
      </div>
      <p className="issued-note">Issued {formatCardDate(issued)} · Valid through {formatCardDate(valid)} · EduFusion Suite Administration</p>
    </div>
  );
}
