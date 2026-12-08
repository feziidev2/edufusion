import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { normalizeCardDesign } from "@/lib/student-card-design";
import { campusFromCookie, campusScope } from "@/lib/campus-scope";

const uuid = /^[a-f0-9-]{36}$/i;
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const scope = campusScope(request, "campus");
    const [rows] = await db.query(
      `SELECT id,name,campus,layout_json AS layout,front_asset_id AS frontAssetId,back_asset_id AS backAssetId,created_by AS createdBy,DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i') AS updatedAt FROM staff_card_designs ${scope.sql ? `WHERE ${scope.sql}` : ""} ORDER BY updated_at DESC LIMIT 100`,
      scope.values,
    );
    const designs = (rows as { layout: unknown }[]).map((row) => ({ ...row, layout: normalizeCardDesign(typeof row.layout === "string" ? JSON.parse(row.layout) : row.layout) }));
    return NextResponse.json({ designs, canManage: user.role === "admin" });
  } catch (error) {
    console.error("Staff card designs load failed:", error);
    return NextResponse.json({ error: "Staff card designs could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only an Admin / Principal can manage card designs." }, { status: 403 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid design." }, { status: 400 });
  const name = clean(body.name, 100), campus = clean(body.campus, 100);
  const frontAssetId = clean(body.frontAssetId, 36), backAssetId = clean(body.backAssetId, 36), id = clean(body.id, 36);
  if (!name || !campus || (frontAssetId && !uuid.test(frontAssetId)) || (backAssetId && !uuid.test(backAssetId)) || (id && !uuid.test(id)))
    return NextResponse.json({ error: "Enter a design name and select a campus." }, { status: 400 });
  const selectedCampus = campusFromCookie(request);
  if (selectedCampus && selectedCampus !== campus) return NextResponse.json({ error: `Select ${campus} in the campus switcher to edit this design.` }, { status: 400 });
  try {
    const [campuses] = await db.query("SELECT name FROM campuses WHERE name=? AND status='Active'", [campus]);
    if (!(campuses as unknown[]).length) return NextResponse.json({ error: "Select an active campus." }, { status: 400 });
    for (const assetId of [frontAssetId, backAssetId].filter(Boolean)) {
      const [assets] = await db.query("SELECT id FROM student_card_design_assets WHERE id=?", [assetId]);
      if (!(assets as unknown[]).length) return NextResponse.json({ error: "Uploaded image was not found." }, { status: 400 });
    }
    const layout = JSON.stringify(normalizeCardDesign(body.layout));
    if (id) {
      const [result] = await db.query(
        "UPDATE staff_card_designs SET name=?,campus=?,layout_json=?,front_asset_id=?,back_asset_id=?,updated_by=? WHERE id=?",
        [name, campus, layout, frontAssetId || null, backAssetId || null, user.name, id],
      );
      if (!(result as { affectedRows: number }).affectedRows) return NextResponse.json({ error: "Design not found." }, { status: 404 });
      return NextResponse.json({ id });
    }
    const newId = randomUUID();
    await db.query(
      "INSERT INTO staff_card_designs (id,name,campus,layout_json,front_asset_id,back_asset_id,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?)",
      [newId, name, campus, layout, frontAssetId || null, backAssetId || null, user.name, user.name],
    );
    return NextResponse.json({ id: newId }, { status: 201 });
  } catch (error) {
    console.error("Staff card design save failed:", error);
    return NextResponse.json({ error: "Staff card design could not be saved." }, { status: 500 });
  }
}
