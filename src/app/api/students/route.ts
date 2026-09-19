import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type StudentRow = {
  name: string;
  id: string;
  grade: string;
  section: string;
  status: string;
  father: string | null;
  profilePhoto: string | null;
};

export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rows = await query<StudentRow>(
    `SELECT
      full_name AS name,
      admission_no AS id,
      grade,
      section,
      status,
      father_name AS father,
      profile_photo AS profilePhoto
    FROM students
    ORDER BY created_at DESC, id DESC
    LIMIT 1000`,
  );

  return NextResponse.json(rows.map((row) => ({ ...row, father: row.father ?? "Guardian", profilePhoto: row.profilePhoto ?? "" })));
}
