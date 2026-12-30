import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { getSessionUser } from "@/lib/auth";
import {
  moveStoredFileToCampus, readStoredFile, removeStoredFile, uploadCampusName, writeCampusFile,
} from "@/lib/campus-storage";
import { db } from "@/lib/db";
import { MAX_CARD_IMAGE_BYTES, normalizeCardDesign } from "@/lib/student-card-design";

const uuid = /^[a-f0-9-]{36}$/i;
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

/** Once a design is saved for a campus, its front/back images move into that campus folder. */
async function alignDesignAssetsWithCampus(campus: string, assetIds: string[]) {
  const ids = assetIds.filter((assetId) => uuid.test(assetId));
  if (!ids.length) return;
  try {
    const [rows] = await db.query(
      `SELECT filename FROM student_card_design_assets WHERE id IN (${ids.map(() => "?").join(",")})`,
      ids,
    );
    for (const row of rows as { filename: string }[]) {
      if (/^[a-f0-9-]{36}\.(png|jpg)$/.test(row.filename)) {
        await moveStoredFileToCampus(campus, ["student-card-designs"], row.filename);
      }
    }
  } catch (error) {
    console.error("Card design asset move failed:", error);
  }
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const assetId = new URL(request.url).searchParams.get("asset");
  if (assetId) {
    if (!uuid.test(assetId)) return NextResponse.json({ error: "Invalid image." }, { status: 400 });
    const [rows] = await db.query("SELECT filename,mime_type AS mimeType FROM student_card_design_assets WHERE id=?", [assetId]);
    const asset = (rows as { filename: string; mimeType: string }[])[0];
    if (!asset || !/^[a-f0-9-]{36}\.(png|jpg)$/.test(asset.filename))
      return NextResponse.json({ error: "Image not found." }, { status: 404 });
    try {
      const bytes = await readStoredFile(["student-card-designs"], asset.filename);
      return new Response(new Uint8Array(bytes), { headers: { "Content-Type": asset.mimeType, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
    } catch {
      return NextResponse.json({ error: "Image not found." }, { status: 404 });
    }
  }
  const [rows] = await db.query(
    "SELECT id,name,campus,layout_json AS layout,front_asset_id AS frontAssetId,back_asset_id AS backAssetId,created_by AS createdBy,DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i') AS updatedAt FROM student_card_designs ORDER BY updated_at DESC LIMIT 100",
  );
  const designs = (rows as { layout: unknown }[]).map((row) => ({ ...row, layout: normalizeCardDesign(typeof row.layout === "string" ? JSON.parse(row.layout) : row.layout) }));
  return NextResponse.json({ designs, canManage: user.role === "admin" });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only an Admin / Principal can manage card designs." }, { status: 403 });
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const declaredSize = Number(request.headers.get("content-length") || 0);
    if (declaredSize > MAX_CARD_IMAGE_BYTES + 1024 * 1024)
      return NextResponse.json({ error: "Image must be 21 MB or smaller." }, { status: 413 });
    const form = await request.formData().catch(() => null);
    const file = form?.get("image");
    if (!(file instanceof File) || !file.size || file.size > MAX_CARD_IMAGE_BYTES)
      return NextResponse.json({ error: "Choose a PNG or JPG image up to 21 MB." }, { status: 400 });
    const bytes = Buffer.from(await file.arrayBuffer());
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const extension = png ? "png" : jpg ? "jpg" : "";
    if (!extension) return NextResponse.json({ error: "Image content must be PNG or JPG." }, { status: 400 });
    if (png && bytes.length >= 24) {
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (width * height > 20_000_000)
        return NextResponse.json({ error: "Image has too many pixels. Use 20 megapixels or less." }, { status: 400 });
    }
    try {
      const pdf = await PDFDocument.create();
      const image = png ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
      if (image.width < 500 || image.height < 300 || image.width > 12000 || image.height > 12000 || image.width * image.height > 20_000_000)
        return NextResponse.json({ error: "Image must be at least 500×300 pixels and no more than 20 megapixels." }, { status: 400 });
      const id = randomUUID();
      const filename = `${id}.${extension}`;
      // The browser sends the design's campus; the cookie is the fallback.
      const uploadCampus = clean(form?.get("campus"), 100) || (await uploadCampusName(request, user));
      await writeCampusFile(uploadCampus, ["student-card-designs"], filename, bytes, { flag: "wx" });
      try {
        await db.query(
          "INSERT INTO student_card_design_assets (id,filename,mime_type,byte_size,width,height,uploaded_by) VALUES (?,?,?,?,?,?,?)",
          [id, filename, png ? "image/png" : "image/jpeg", bytes.length, image.width, image.height, user.name],
        );
      } catch (error) {
        await removeStoredFile(["student-card-designs"], filename, uploadCampus).catch(() => {});
        throw error;
      }
      return NextResponse.json({ asset: { id, url: `/api/student-id-card-designs?asset=${id}`, width: image.width, height: image.height, size: bytes.length } }, { status: 201 });
    } catch (error) {
      console.error("Card image upload failed:", error);
      return NextResponse.json({ error: "Image could not be processed. Use a valid PNG or JPG." }, { status: 400 });
    }
  }
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid design." }, { status: 400 });
  const name = clean(body.name, 100), campus = clean(body.campus, 100);
  const frontAssetId = clean(body.frontAssetId, 36);
  const backAssetId = clean(body.backAssetId, 36);
  const id = clean(body.id, 36);
  if (!name || !campus || (frontAssetId && !uuid.test(frontAssetId)) || (backAssetId && !uuid.test(backAssetId)) || (id && !uuid.test(id)))
    return NextResponse.json({ error: "Enter a design name and select a campus." }, { status: 400 });
  const [campuses] = await db.query("SELECT name FROM campuses WHERE name=? AND status='Active'", [campus]);
  if (!(campuses as unknown[]).length) return NextResponse.json({ error: "Select an active campus." }, { status: 400 });
  for (const assetId of [frontAssetId, backAssetId].filter(Boolean)) {
    const [assets] = await db.query("SELECT id FROM student_card_design_assets WHERE id=?", [assetId]);
    if (!(assets as unknown[]).length) return NextResponse.json({ error: "Uploaded image was not found." }, { status: 400 });
  }
  const layout = normalizeCardDesign(body.layout);
  if (id) {
    const [result] = await db.query(
      "UPDATE student_card_designs SET name=?,campus=?,layout_json=?,front_asset_id=?,back_asset_id=?,updated_by=? WHERE id=?",
      [name, campus, JSON.stringify(layout), frontAssetId || null, backAssetId || null, user.name, id],
    );
    if (!(result as { affectedRows: number }).affectedRows) return NextResponse.json({ error: "Design not found." }, { status: 404 });
    await alignDesignAssetsWithCampus(campus, [frontAssetId, backAssetId]);
    return NextResponse.json({ id });
  }
  const newId = randomUUID();
  await db.query(
    "INSERT INTO student_card_designs (id,name,campus,layout_json,front_asset_id,back_asset_id,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?)",
    [newId, name, campus, JSON.stringify(layout), frontAssetId || null, backAssetId || null, user.name, user.name],
  );
  await alignDesignAssetsWithCampus(campus, [frontAssetId, backAssetId]);
  return NextResponse.json({ id: newId }, { status: 201 });
}
