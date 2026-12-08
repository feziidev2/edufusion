import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getSettings, nextApplicationNo } from "@/lib/admissions";

/**
 * GET /api/admission-applications/boot
 *
 * Single bootstrap payload for the Admit Student wizard:
 *  - school settings (gender options, required docs, payment-before-activation)
 *  - campuses, gender options, admission types, sources, shifts
 *  - active sessions
 *  - classes -> sections with live enrolled counts + capacity
 *  - fee structures per class (auto-loads Step 5)
 *  - document types + required document types
 *  - next application number
 *
 * This is the only data the wizard fetches on mount; everything else is
 * saved/loaded through /api/admission-applications/[id].
 */
export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [settings, sections, feeRows, enrolledRows, applicationNo, sessionRows] = await Promise.all([
    getSettings(),
    db
      .query(
        `SELECT c.name AS class_name, c.status AS class_status, s.id AS section_id, s.name AS section_name,
                s.student_capacity, s.room_number
         FROM sections s JOIN classes c ON c.id = s.class_id
         WHERE c.status = 'Active' AND s.status = 'Active'
         ORDER BY c.id, s.name`,
      )
      .then(([rows]) => rows as { class_name: string; class_status: string; section_id: number; section_name: string; student_capacity: number; room_number: string | null }[]),
    db
      .query(
        `SELECT class_name, fee_type, amount, frequency, refundable, optional
         FROM fee_structures WHERE status = 'Active' ORDER BY class_name, id`,
      )
      .then(([rows]) => rows as { class_name: string; fee_type: string; amount: number; frequency: string; refundable: number; optional: number }[]),
    db
      .query(
        `SELECT section_id, COUNT(*) AS enrolled FROM student_enrollments WHERE status = 'Active' GROUP BY section_id`,
      )
      .then(([rows]) => rows as { section_id: number; enrolled: number }[]),
    nextApplicationNo(),
    db
      .query(
        `SELECT name, status FROM academic_years
         ORDER BY status = 'Active' DESC, start_date DESC, id DESC`,
      )
      .then(([rows]) => rows as { name: string; status: string }[]),
  ]);

  const enrolledBySection = new Map(enrolledRows.map((row) => [row.section_id, row.enrolled]));
  const classes = new Map<
    string,
    { name: string; sections: { id: number; name: string; capacity: number; enrolled: number; roomNumber: string | null }[] }
  >();
  for (const row of sections) {
    if (!classes.has(row.class_name)) classes.set(row.class_name, { name: row.class_name, sections: [] });
    classes.get(row.class_name)!.sections.push({
      id: row.section_id,
      name: row.section_name,
      capacity: row.student_capacity,
      enrolled: enrolledBySection.get(row.section_id) ?? 0,
      roomNumber: row.room_number,
    });
  }

  const feeStructures: Record<string, { feeType: string; amount: number; frequency: string; refundable: boolean; optional: boolean }[]> = {};
  for (const row of feeRows) {
    (feeStructures[row.class_name] ??= []).push({
      feeType: row.fee_type,
      amount: Number(row.amount),
      frequency: row.frequency,
      refundable: row.refundable === 1,
      optional: row.optional === 1,
    });
  }

  return NextResponse.json({
    settings,
    campuses: (settings.campuses ?? "Main Campus").split(",").map((v) => v.trim()).filter(Boolean),
    genderOptions: (settings.gender_options ?? "Male,Female,Other").split(",").map((v) => v.trim()).filter(Boolean),
    sessions: sessionRows.map((row) => row.name),
    activeSession: sessionRows.find((row) => row.status === "Active")?.name ?? "",
    classes: Array.from(classes.values()),
    feeStructures,
    admissionTypes: ["New", "Transfer", "Readmission"],
    admissionSources: ["Walk-In", "Inquiry", "Referral", "Website", "Social Media", "Other"],
    docTypes: ["Birth Certificate / B-Form", "Student Photo", "Parent / Guardian ID", "Previous Result Card", "Leaving Certificate", "Other Attachment"],
    requiredDocTypes: settings.require_birth_certificate === "1" ? ["Birth Certificate / B-Form"] : [],
    shifts: ["Morning", "Evening"],
    nextApplicationNo: applicationNo,
  });
}
