import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

type AlumniRow = {
  name: string;
  id: string;
  grade: string;
  section: string;
  father: string | null;
  profilePhoto: string | null;
};

export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rows = await query<AlumniRow>(
    `SELECT
      full_name AS name,
      admission_no AS id,
      grade,
      section,
      father_name AS father,
      profile_photo AS profilePhoto
    FROM students
    WHERE status = 'Alumni'
    ORDER BY created_at DESC, id DESC
    LIMIT 500`,
  );

  return NextResponse.json(rows.map((row) => ({ ...row, father: row.father ?? "Guardian", profilePhoto: row.profilePhoto ?? "" })));
}
