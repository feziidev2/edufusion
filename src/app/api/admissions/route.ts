import { NextResponse } from "next/server";
import { db, query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

const required = ["firstName", "lastName", "dateOfBirth", "nationality", "className", "section", "admissionDate", "address", "fatherFirstName", "fatherLastName", "residentialAddress"] as const;
const genders = ["Male", "Female", "Other"];
const statuses = ["Active", "Inactive", "On Leave", "Transferred", "Dropped", "Alumni"];

const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const pick = (data: Record<string, string>, keys: string[]) => Object.fromEntries(keys.map((key) => [key, data[key]]));

function jsonObject(value: unknown) {
  if (typeof value === "string" && value) {
    try {
      return JSON.parse(value) as Record<string, string>;
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" ? (value as Record<string, string>) : {};
}

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admissionNo = text(new URL(request.url).searchParams.get("admissionNo") ?? "", 32);
  if (!admissionNo) {
    return NextResponse.json({ error: "Missing admission number." }, { status: 400 });
  }

  const [applications, students] = await Promise.all([
    query<{ application_no: string; student_json: unknown; guardian_json: unknown }>(
      `SELECT application_no, student_json, guardian_json
       FROM admission_applications
       WHERE application_no = :admissionNo
       ORDER BY id DESC
       LIMIT 1`,
      { admissionNo },
    ),
    query<{ admission_no: string; full_name: string; grade: string; section: string; gender: string; status: string; father_name: string | null; profile_photo: string | null }>(
      `SELECT admission_no, full_name, grade, section, gender, status, father_name, profile_photo
       FROM students
       WHERE admission_no = :admissionNo
       LIMIT 1`,
      { admissionNo },
    ),
  ]);

  const application = applications[0];
  const student = students[0];
  if (!application && !student) {
    return NextResponse.json({ error: "Admission not found." }, { status: 404 });
  }

  const name = (student?.full_name ?? "").split(" ");
  const father = (student?.father_name ?? "").split(" ");

  return NextResponse.json({
    admissionNo,
    applicationNo: application?.application_no ?? admissionNo,
    firstName: name[0] ?? "",
    middleName: name[1] ?? "",
    lastName: name.slice(2).join(" "),
    className: student?.grade ?? "",
    section: student?.section ?? "A",
    gender: student?.gender ?? "Male",
    status: student?.status ?? "Active",
    profilePhoto: student?.profile_photo ?? "",
    fatherFirstName: father[0] ?? "",
    fatherMiddleName: father[1] ?? "",
    fatherLastName: father.slice(2).join(" "),
    ...jsonObject(application?.student_json),
    ...jsonObject(application?.guardian_json),
  });
}

export async function POST(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid admission payload." }, { status: 400 });
  }

  const raw = Object.fromEntries(
    Object.entries(body as Record<string, unknown>).map(([key, value]) => [key, text(value, key === "profilePhoto" ? 2_000_000 : 255)]),
  );
  const missing = required.filter((key) => !raw[key]);
  if (missing.length) {
    return NextResponse.json({ error: `Missing required fields: ${missing.join(", ")}` }, { status: 400 });
  }

  const applicationNo = (raw.applicationNo || raw.admissionNo || `ADM-${Date.now()}`).slice(0, 32);
  const admissionNo = (raw.admissionNo || raw.grNumber || applicationNo).slice(0, 32);
  const data: Record<string, string> = {
    ...raw,
    applicationNo,
    admissionNo,
    fullName: [raw.firstName, raw.middleName, raw.lastName].filter(Boolean).join(" "),
    fatherName: [raw.fatherFirstName, raw.fatherMiddleName, raw.fatherLastName].filter(Boolean).join(" "),
    gender: genders.includes(raw.gender) ? raw.gender : "Other",
    status: statuses.includes(raw.status) ? raw.status : "Active",
  };

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO admission_applications
        (application_no, full_name, class_name, section_name, status, student_json, guardian_json)
       VALUES
        (:applicationNo, :fullName, :className, :sectionName, 'Submitted', CAST(:studentJson AS JSON), CAST(:guardianJson AS JSON))
       ON DUPLICATE KEY UPDATE
        full_name = VALUES(full_name),
        class_name = VALUES(class_name),
        section_name = VALUES(section_name),
        status = 'Submitted',
        student_json = VALUES(student_json),
        guardian_json = VALUES(guardian_json)`,
      {
        applicationNo,
        fullName: data.fullName,
        className: data.className,
        sectionName: data.section,
        studentJson: JSON.stringify(pick(data, ["admissionNo", "applicationNo", "profilePhoto", "firstName", "middleName", "lastName", "dateOfBirth", "gender", "bloodGroup", "grNumber", "nationality", "placeOfBirth", "religion", "maritalStatus", "status", "medium", "shift", "startDate", "admissionDate", "admissionType", "previousSchool", "rollNumber", "address", "birthCertificate", "previousResult"])),
        guardianJson: JSON.stringify(pick(data, ["fatherFirstName", "fatherMiddleName", "fatherLastName", "cnicNumber", "mobileNumber", "parentEmail", "motherFirstName", "motherMobileNumber", "motherOccupation", "residentialAddress", "emergencyContact", "relationship"])),
      },
    );

    await connection.execute(
      `INSERT INTO students
        (admission_no, full_name, grade, section, gender, status, father_name, profile_photo)
       VALUES
        (:admissionNo, :fullName, :grade, :section, :gender, :status, :fatherName, :profilePhoto)
       ON DUPLICATE KEY UPDATE
        full_name = VALUES(full_name),
        grade = VALUES(grade),
        section = VALUES(section),
        gender = VALUES(gender),
        status = VALUES(status),
        father_name = VALUES(father_name),
        profile_photo = VALUES(profile_photo)`,
      {
        admissionNo,
        fullName: data.fullName,
        grade: data.className,
        section: data.section,
        gender: data.gender,
        status: data.status,
        fatherName: data.fatherName,
        profilePhoto: data.profilePhoto || null,
      },
    );
    await connection.commit();
  } catch (error) {
    console.error("Admission save failed:", error);
    await connection.rollback();
    return NextResponse.json({ error: "Admission could not be saved." }, { status: 500 });
  } finally {
    connection.release();
  }

  return NextResponse.json({ applicationNo, admissionNo });
}
