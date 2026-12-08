import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type FamilyAdult = { id: number; name: string; relationship: string; phone: string; cnic: string; email: string; familyCode: string | null };
type FamilyChild = { admissionNo: string; name: string; grade: string; section: string; status: string; relation: string };
type FamilyMatch = {
  familyCode: string | null;
  familyName: string;
  source: "Family Registry" | "Parent Account";
  adults: FamilyAdult[];
  children: FamilyChild[];
};

const clean = (value: unknown) => String(value ?? "").trim();
const digits = (value: string) => value.replace(/\D/g, "");

/**
 * Existing-family search (Step 2). Searches the family registry and parent
 * accounts by mobile, CNIC, family ID or name. This is an explicit,
 * staff-driven lookup — the system never merges families automatically just
 * because two adults share a phone number.
 */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const query = clean(new URL(request.url).searchParams.get("q"));
  if (query.length < 3) {
    return NextResponse.json({ families: [], priorAdmissions: [], note: "Type at least 3 characters (mobile, CNIC, family ID or name)." });
  }

  const like = `%${query}%`;
  const phoneLike = `%${digits(query).slice(-7)}%`;

  // Adults either belong to a registered family or exist as a parent account.
  const adultRows = await db
    .query(
      `SELECT p.id, p.full_name, p.relationship, COALESCE(p.phone, '') AS phone, COALESCE(p.cnic, '') AS cnic,
              COALESCE(p.email, '') AS email, p.family_code, f.family_name
       FROM parent_accounts p
       LEFT JOIN families f ON f.family_code = p.family_code
       WHERE p.full_name LIKE :like OR p.phone LIKE :like OR p.cnic LIKE :like
          OR (p.family_code IS NOT NULL AND p.family_code LIKE :like)
          OR (p.phone IS NOT NULL AND :phone <> '' AND p.phone LIKE :phoneLike)
       ORDER BY p.full_name
       LIMIT 20`,
      { like, phone: digits(query), phoneLike },
    )
    .then(([rows]) => rows as { id: number; full_name: string; relationship: string; phone: string; cnic: string; email: string; family_code: string | null; family_name: string | null }[]);

  const familyRows = await db
    .query(
      `SELECT family_code, family_name, primary_contact_name, primary_mobile, cnic
       FROM families
       WHERE family_name LIKE :like OR primary_contact_name LIKE :like OR primary_mobile LIKE :like
          OR cnic LIKE :like OR family_code LIKE :like
       LIMIT 20`,
      { like },
    )
    .then(([rows]) => rows as { family_code: string; family_name: string; primary_contact_name: string; primary_mobile: string | null; cnic: string | null }[]);

  const familyCodes = new Set<string>([...adultRows.map((row) => row.family_code).filter(Boolean) as string[], ...familyRows.map((row) => row.family_code)]);
  const matchedAdults: FamilyAdult[] = adultRows.map((row) => ({
    id: row.id,
    name: row.full_name,
    relationship: row.relationship,
    phone: row.phone,
    cnic: row.cnic,
    email: row.email,
    familyCode: row.family_code,
  }));
  for (const row of familyRows) {
    if (matchedAdults.some((adult) => adult.familyCode === row.family_code)) continue;
    matchedAdults.push({ id: 0, name: row.primary_contact_name, relationship: "Primary Contact", phone: row.primary_mobile ?? "", cnic: row.cnic ?? "", email: "", familyCode: row.family_code });
  }

  const childrenByFamily = new Map<string, FamilyChild[]>();
  if (familyCodes.size) {
    const childRows = await db
      .query(
        `SELECT s.admission_no, s.full_name, s.grade, s.section, s.status, s.family_code, l.relation
         FROM parent_student_links l
         JOIN students s ON s.admission_no = l.admission_no
         WHERE s.family_code IN (:codes)
         ORDER BY s.full_name`,
        { codes: Array.from(familyCodes) },
      )
      .then(([rows]) => rows as { admission_no: string; full_name: string; grade: string; section: string; status: string; family_code: string; relation: string }[]);
    for (const row of childRows) {
      const list = childrenByFamily.get(row.family_code) ?? [];
      list.push({ admissionNo: row.admission_no, name: row.full_name, grade: row.grade, section: row.section, status: row.status, relation: row.relation });
      childrenByFamily.set(row.family_code, list);
    }
  }

  const families: FamilyMatch[] = [];
  for (const adult of matchedAdults) {
    if (adult.familyCode && families.some((family) => family.familyCode === adult.familyCode)) {
      const family = families.find((entry) => entry.familyCode === adult.familyCode)!;
      if (!family.adults.some((entry) => entry.id === adult.id && entry.name === adult.name)) family.adults.push(adult);
      continue;
    }
    families.push({
      familyCode: adult.familyCode,
      familyName: adult.familyCode ? (adultRows.find((row) => row.family_code === adult.familyCode)?.family_name ?? `${adult.name} Family`) : `${adult.name} Family`,
      source: "Parent Account",
      adults: [adult],
      children: adult.familyCode ? childrenByFamily.get(adult.familyCode) ?? [] : [],
    });
  }
  for (const row of familyRows) {
    if (families.some((family) => family.familyCode === row.family_code)) continue;
    families.push({
      familyCode: row.family_code,
      familyName: row.family_name,
      source: "Family Registry",
      adults: matchedAdults.filter((adult) => adult.familyCode === row.family_code),
      children: childrenByFamily.get(row.family_code) ?? [],
    });
  }

  // Students already admitted through prior applications whose guardian
  // contact matches — useful even when no portal account exists yet.
  const priorAdmissions = await db
    .query(
      `SELECT application_no, admission_no, full_name, class_name, section_name, status, family_code,
              COALESCE(father_name, mother_name, guardian_name) AS guardian_name,
              COALESCE(father_mobile, mother_mobile, guardian_mobile) AS guardian_mobile,
              COALESCE(father_cnic, mother_cnic) AS guardian_cnic
       FROM admissions
       WHERE status IN ('Active', 'Approved Awaiting Payment')
         AND (COALESCE(father_mobile, mother_mobile, guardian_mobile) LIKE :like
              OR COALESCE(father_cnic, mother_cnic) LIKE :like
              OR full_name LIKE :like)
       ORDER BY updated_at DESC
       LIMIT 10`,
      { like },
    )
    .then(([rows]) => rows as Record<string, string | null>[]);

  return NextResponse.json({
    families: families.map((family) => ({
      ...family,
      adults: family.adults.filter((adult, index, all) => all.findIndex((entry) => entry.name === adult.name && entry.phone === adult.phone) === index),
    })),
    priorAdmissions: priorAdmissions.map((row) => ({
      applicationNo: row.application_no,
      admissionNo: row.admission_no,
      fullName: row.full_name,
      className: row.class_name,
      sectionName: row.section_name,
      status: row.status,
      familyCode: row.family_code,
      guardianName: row.guardian_name,
      guardianMobile: row.guardian_mobile,
      guardianCnic: row.guardian_cnic,
    })),
  });
}
