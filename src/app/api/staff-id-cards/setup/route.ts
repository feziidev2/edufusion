import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";

type Setup = {
  school: string;
  template: "Classic" | "Executive";
  layout: "A4 - 8 cards" | "Single Card";
  validFrom: string;
  validUntil: string;
  designId: string | null;
};

const date = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : "";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const [rows] = await db.query(
      `SELECT school_name AS school,template_name AS template,print_layout AS layout,
              DATE_FORMAT(valid_from,'%Y-%m-%d') AS validFrom,
              DATE_FORMAT(valid_until,'%Y-%m-%d') AS validUntil,design_id AS designId
       FROM staff_card_saved_setups WHERE user_id=?`,
      [user.id],
    );
    return NextResponse.json({ setup: (rows as Setup[])[0] ?? null });
  } catch (error) {
    console.error("Staff card setup load failed:", error);
    return NextResponse.json({ error: "Saved staff card setup could not be loaded." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const school = typeof body?.school === "string" ? body.school.trim() : "";
  const validFrom = date(body?.validFrom);
  const validUntil = date(body?.validUntil);
  const designId = typeof body?.designId === "string" ? body.designId : "";
  if (!school || school.length > 100 || !["Classic", "Executive", "Custom"].includes(String(body?.template)) ||
      !["A4 - 8 cards", "A4 - 6 cards", "Single Card"].includes(String(body?.layout)) ||
      (body?.template === "Custom" && !/^[a-f0-9-]{36}$/i.test(designId)) ||
      !validFrom || !validUntil || validUntil < validFrom) {
    return NextResponse.json({ error: "Enter a school name and valid card setup before saving." }, { status: 400 });
  }
  try {
    if (body?.template === "Custom") {
      const [designs] = await db.query("SELECT id FROM staff_card_designs WHERE id=?", [designId]);
      if (!(designs as unknown[]).length) return NextResponse.json({ error: "Save a custom design before saving this setup." }, { status: 400 });
    }
    await db.query(
      `INSERT INTO staff_card_saved_setups (user_id,school_name,template_name,print_layout,valid_from,valid_until,design_id)
       VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE school_name=VALUES(school_name),
       template_name=VALUES(template_name),print_layout=VALUES(print_layout),
       valid_from=VALUES(valid_from),valid_until=VALUES(valid_until),design_id=VALUES(design_id)`,
      [user.id, school, body!.template, body!.layout, validFrom, validUntil, body!.template === "Custom" ? designId : null],
    );
    return NextResponse.json({ setup: { school, template: body!.template, layout: body!.layout, validFrom, validUntil, designId: body!.template === "Custom" ? designId : null } });
  } catch (error) {
    console.error("Staff card setup save failed:", error);
    return NextResponse.json({ error: "Staff card setup could not be saved." }, { status: 500 });
  }
}
