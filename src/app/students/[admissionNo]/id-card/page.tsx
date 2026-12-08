import { notFound } from "next/navigation";
import QRCode from "qrcode";
import SchoolIdCard from "@/components/school-id-card";
import PrintButton from "@/components/print-button";
import { formatCardDate } from "@/lib/format";
import { query } from "@/lib/db";

type StudentRow = {
  admission_no: string;
  full_name: string;
  grade: string;
  section: string;
  gender: string;
  status: string;
  father_name: string | null;
  profile_photo: string | null;
};
type CredentialRow = { card_id: string };

export default async function StudentIdCardPage({
  params,
}: {
  params: Promise<{ admissionNo: string }>;
}) {
  const { admissionNo } = await params;
  const rows = await query<StudentRow>(
    "SELECT admission_no, full_name, grade, section, gender, status, father_name, profile_photo FROM students WHERE admission_no = ? LIMIT 1",
    [admissionNo],
  );
  if (!rows.length) notFound();
  const student = rows[0];
  const credentials = await query<CredentialRow>(
    `SELECT c.card_id
       FROM student_card_credentials c
       JOIN students s ON s.admission_no = c.admission_no
      WHERE s.admission_no = ? AND c.status = 'Active'
      ORDER BY c.issued_at DESC
      LIMIT 1`,
    [admissionNo],
  );
  const issuedIso = new Date().toISOString().slice(0, 10);
  const validDate = new Date(issuedIso);
  validDate.setUTCFullYear(validDate.getUTCFullYear() + 1);
  const issued = issuedIso;
  const valid = validDate.toISOString().slice(0, 10);

  const qrDataUrl = credentials[0]
    ? await QRCode.toDataURL(`EFCARD:${credentials[0].card_id}`, {
        width: 224,
        margin: 1,
        errorCorrectionLevel: "H",
        color: { dark: "#0f172a", light: "#ffffff" },
      })
    : undefined;

  return (
    <div className="id-card-page">
      <section className="page-head no-print">
        <div>
          <p className="eyebrow">Student Information</p>
          <h1>Student ID Card</h1>
          <p>
            Official identity card for {student.full_name} (
            {student.admission_no}).
          </p>
        </div>
        <div className="head-actions">
          <PrintButton label="Print / Save PDF" />
        </div>
      </section>
      <div className="id-card-stage">
        <SchoolIdCard
          qrDataUrl={qrDataUrl}
          settings={{
            school: "EduFusion Suite",
            session: "2026 - 2027",
            issueDate: issued,
            validUntil: valid,
            principal: "Admin User",
          }}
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
      <p className="issued-note">
        Issued {formatCardDate(issued)} · Valid through {formatCardDate(valid)}{" "}
        · EduFusion Suite Administration
      </p>
    </div>
  );
}
