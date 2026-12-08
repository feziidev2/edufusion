import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import bwipjs from "bwip-js/node";
import { PDFDocument, StandardFonts, appendBezierCurve, clip, closePath, endPath, moveTo, popGraphicsState, pushGraphicsState, rgb, type PDFImage, type PDFFont } from "pdf-lib";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { CARD_FIELDS, cardFieldText, normalizeCardDesign, type CardDesignLayout, type CardField } from "@/lib/student-card-design";
import { staffCardCode, staffBarcodeCode } from "@/lib/staff-card-code";

const clean = (value: unknown, max = 255) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const validDate = (value: unknown) =>
  /^\d{4}-\d{2}-\d{2}$/.test(clean(value, 10)) ? clean(value, 10) : "";

type CardStaff = {
  id: number;
  employeeId: string;
  name: string;
  photo: string;
  designation: string;
  department: string;
  campus: string;
  status: string;
  activeCard: number;
  activeCardId: string | null;
  barcodeCode: string | null;
};
type CustomDesign = { id: string; name: string; campus: string; layout: CardDesignLayout; frontAssetId: string | null; backAssetId: string | null; background?: Uint8Array; backgroundMime?: string; back?: Uint8Array; backMime?: string };
const color = (value: string) => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const pdfText = (value: string) => value.replace(/[^\x20-\x7e]/g, "?");

async function loadCustomDesign(id: string): Promise<CustomDesign | null> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  const [rows] = await db.query(
    "SELECT d.id,d.name,d.campus,d.layout_json AS layout,d.front_asset_id AS frontAssetId,d.back_asset_id AS backAssetId,a.filename,a.mime_type AS backgroundMime,b.filename AS backFilename,b.mime_type AS backMime FROM staff_card_designs d LEFT JOIN student_card_design_assets a ON a.id=d.front_asset_id LEFT JOIN student_card_design_assets b ON b.id=d.back_asset_id WHERE d.id=?",
    [id],
  );
  const row = (rows as { id: string; name: string; campus: string; layout: unknown; frontAssetId: string | null; backAssetId: string | null; filename: string | null; backgroundMime: string | null; backFilename: string | null; backMime: string | null }[])[0];
  if (!row) return null;
  const design: CustomDesign = { id: row.id, name: row.name, campus: row.campus, layout: normalizeCardDesign(typeof row.layout === "string" ? JSON.parse(row.layout) : row.layout), frontAssetId: row.frontAssetId, backAssetId: row.backAssetId };
  if (row.filename && /^[a-f0-9-]{36}\.(png|jpg)$/.test(row.filename)) {
    design.background = new Uint8Array(await readFile(path.join(process.cwd(), "storage", "student-card-designs", row.filename)));
    design.backgroundMime = row.backgroundMime || undefined;
  }
  if (row.backFilename && /^[a-f0-9-]{36}\.(png|jpg)$/.test(row.backFilename)) {
    design.back = new Uint8Array(await readFile(path.join(process.cwd(), "storage", "student-card-designs", row.backFilename)));
    design.backMime = row.backMime || undefined;
  }
  return design;
}

async function drawCustomCard(pdf: PDFDocument, page: ReturnType<PDFDocument["addPage"]>, item: { staff: CardStaff; cardId: string; barcodeCode: string }, design: CustomDesign, settings: { school: string; validUntil: string }, x: number, y: number, w: number, h: number, background: PDFImage | null, bold: PDFFont, regular: PDFFont) {
  const { layout } = design;
  const scaleX = w / layout.canvasWidth, scaleY = h / layout.canvasHeight;
  page.drawRectangle({ x, y, width: w, height: h, color: color(layout.backgroundColor) });
  if (background) {
    const ratio = Math.min(w / background.width, h / background.height);
    const iw = background.width * ratio, ih = background.height * ratio;
    page.drawImage(background, { x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih });
  } else page.drawRectangle({ x, y: y + h - 35, width: w, height: 35, color: color(layout.accentColor) });
  const values: Record<Exclude<CardField, "photo" | "qr">, string> = {
    school: settings.school, name: item.staff.name, admission: `Employee ID: ${item.staff.employeeId}`,
    className: item.staff.designation, campus: item.staff.campus, session: item.staff.department,
    expiry: `Valid until ${settings.validUntil}`,
  };
  for (const key of CARD_FIELDS) {
    const field = layout.fields[key];
    if (!field.visible) continue;
    const fieldY = key === "expiry" ? Math.min(field.y, layout.canvasHeight - 90) : field.y;
    const fx = x + field.x * scaleX, fy = y + h - fieldY * scaleY;
    if (key === "photo") {
      const pw = field.size * scaleX, ph = field.size * (layout.photoShape === "circle" ? 1 : 1.2) * scaleY;
      const match = item.staff.photo.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/);
      let drawn = false;
      if (match) try {
        const image = match[1] === "png" ? await pdf.embedPng(Buffer.from(match[2], "base64")) : await pdf.embedJpg(Buffer.from(match[2], "base64"));
        if (layout.photoShape === "circle") {
          const radius = Math.min(pw, ph) / 2, cx = fx + pw / 2, cy = fy - ph / 2, k = radius * .5522847498;
          page.pushOperators(pushGraphicsState(), moveTo(cx + radius, cy),
            appendBezierCurve(cx + radius, cy + k, cx + k, cy + radius, cx, cy + radius),
            appendBezierCurve(cx - k, cy + radius, cx - radius, cy + k, cx - radius, cy),
            appendBezierCurve(cx - radius, cy - k, cx - k, cy - radius, cx, cy - radius),
            appendBezierCurve(cx + k, cy - radius, cx + radius, cy - k, cx + radius, cy), closePath(), clip(), endPath());
          try { page.drawImage(image, { x: fx, y: fy - ph, width: pw, height: ph }); }
          finally { page.pushOperators(popGraphicsState()); }
        } else page.drawImage(image, { x: fx, y: fy - ph, width: pw, height: ph });
        drawn = true;
      } catch {}
      if (!drawn) {
        if (layout.photoShape === "circle") page.drawCircle({ x: fx + pw / 2, y: fy - ph / 2, size: Math.min(pw, ph) / 2, color: rgb(.9, .94, .95) });
        else page.drawRectangle({ x: fx, y: fy - ph, width: pw, height: ph, color: rgb(.9, .94, .95) });
        page.drawText(pdfText(item.staff.name.slice(0, 2).toUpperCase()), { x: fx + 9, y: fy - ph / 2, size: 16, font: bold, color: color(layout.textColor) });
      }
    } else if (key === "qr") {
      const qr = await QRCode.toDataURL(staffCardCode(item.cardId), { width: 180, margin: 0 });
      const image = await pdf.embedPng(Buffer.from(qr.split(",")[1], "base64"));
      const size = field.size * scaleX;
      page.drawImage(image, { x: fx, y: fy - size, width: size, height: size });
    } else {
      page.drawText(pdfText(cardFieldText(values[key], field, layout.canvasWidth)), { x: fx, y: fy, size: field.size * scaleX, font: key === "school" || key === "name" ? bold : regular, color: color(key === "school" && !background ? "#ffffff" : layout.textColor) });
    }
  }
  if (!layout.fields.qr.visible) {
    const qr = await QRCode.toDataURL(staffCardCode(item.cardId), { width: 180, margin: 0 });
    const image = await pdf.embedPng(Buffer.from(qr.split(",")[1], "base64"));
    const size = Math.min(48, h * .25);
    page.drawRectangle({ x: x + w - size - 7, y: y + 2, width: size + 4, height: size + 4, color: rgb(1, 1, 1) });
    page.drawImage(image, { x: x + w - size - 5, y: y + 4, width: size, height: size });
  }
  await drawBarcode(pdf, page, item.barcodeCode, x + 10, y + 4, Math.min(w - 20, 155), 25);
}

async function drawBarcode(pdf: PDFDocument, page: ReturnType<PDFDocument["addPage"]>, code: string, x: number, y: number, width: number, height: number) {
  const png = await bwipjs.toBuffer({ bcid: "code128", text: code, scale: 3, height: 10, includetext: false, paddingwidth: 8, paddingheight: 4 });
  const image = await pdf.embedPng(png);
  page.drawRectangle({ x: x - 2, y: y - 2, width: width + 4, height: height + 4, color: rgb(1, 1, 1) });
  page.drawImage(image, { x, y, width, height });
}

async function listStaff(request: Request) {
  const params = new URL(request.url).searchParams;
  const scope = campusScope(request, "s.campus");
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (scope.sql) {
    conditions.push(scope.sql);
    values.push(...scope.values);
  }
  for (const [param, column] of [
    ["campus", "s.campus"],
    ["department", "COALESCE(d.name,'Unassigned')"],
    ["status", "s.status"],
  ] as const) {
    const value = clean(params.get(param), 100);
    if (value) {
      conditions.push(`${column}=?`);
      values.push(value);
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const [rows] = await db.query(
    `SELECT s.id,s.employee_id AS employeeId,
            TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
            COALESCE(p.photo_data,'') AS photo,s.designation,
            COALESCE(d.name,'Unassigned') AS department,s.campus,s.status,
            EXISTS(SELECT 1 FROM staff_card_credentials c
                   WHERE c.staff_id=s.id AND c.status='Active' AND c.valid_until>=CURDATE()) AS activeCard,
            (SELECT c.card_id FROM staff_card_credentials c WHERE c.staff_id=s.id AND c.status='Active'
             ORDER BY c.id DESC LIMIT 1) AS activeCardId,s.current_barcode_code AS barcodeCode
     FROM staff s
     LEFT JOIN departments d ON d.id=s.department_id
     LEFT JOIN staff_profiles p ON p.staff_id=s.id
     ${where}
     ORDER BY s.employee_id`,
    values,
  );
  return rows as CardStaff[];
}

export async function GET(request: Request) {
  if (!(await getSessionUser()))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const staff = await listStaff(request);
    const [history] = await db.query(
      `SELECT b.id,b.template_name AS templateName,b.print_layout AS printLayout,
              b.output_type AS outputType,b.card_count AS cardCount,b.printed_by AS printedBy,
              DATE_FORMAT(b.printed_at,'%Y-%m-%d %H:%i') AS printedAt,
              SUM(c.status='Active') AS activeCards,SUM(c.status='Revoked') AS revokedCards
       FROM staff_card_print_batches b
       JOIN staff_card_credentials c ON c.batch_id=b.id
       GROUP BY b.id ORDER BY b.printed_at DESC LIMIT 100`,
    );
    return NextResponse.json({ staff, history });
  } catch (error) {
    console.error("Staff card query failed:", error);
    return NextResponse.json(
      { error: "Staff cards could not be loaded." },
      { status: 500 },
    );
  }
}

async function makePdf(
  cards: { staff: CardStaff; cardId: string; barcodeCode: string }[],
  settings: { school: string; validFrom: string; validUntil: string; template: string; layout: string },
  customDesign?: CustomDesign | null,
) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const single = settings.layout === "Single Card";
  const portrait = Boolean(customDesign && customDesign.layout.canvasHeight > customDesign.layout.canvasWidth);
  const pageSize: [number, number] = single ? portrait ? [180, 270] : [270, 180] : [595.28, 841.89];
  const slots = single ? 1 : portrait ? 6 : 8;
  const customWidth = (portrait ? 54 : 85.6) * 72 / 25.4;
  const customHeight = (portrait ? 85.6 : 54) * 72 / 25.4;
  const background = customDesign?.background ? customDesign.backgroundMime === "image/png" ? await pdf.embedPng(customDesign.background) : await pdf.embedJpg(customDesign.background) : null;
  const back = customDesign?.back ? customDesign.backMime === "image/png" ? await pdf.embedPng(customDesign.back) : await pdf.embedJpg(customDesign.back) : null;
  for (let offset = 0; offset < cards.length; offset += slots) {
    const page = pdf.addPage(pageSize);
    for (let index = 0; index < Math.min(slots, cards.length - offset); index++) {
      const item = cards[offset + index];
      const col = single ? 0 : index % 2;
      const row = single ? 0 : Math.floor(index / 2);
      const width = customDesign ? customWidth : single ? 250 : 255;
      const height = customDesign ? customHeight : single ? 160 : 175;
      const x = single ? (pageSize[0] - width) / 2 : portrait ? 36 + index % 3 * 180 : 28 + col * 270;
      const y = single ? (pageSize[1] - height) / 2 : portrait ? pageSize[1] - (48 + (Math.floor(index / 3) + 1) * 260) : pageSize[1] - (customDesign ? 25 + (row + 1) * 180 : 25 + (row + 1) * 195);
      if (customDesign) {
        await drawCustomCard(pdf, page, item, customDesign, settings, x, y, width, height, background, bold, font);
        continue;
      }
      const accent = settings.template === "Executive" ? rgb(0.04, 0.29, 0.27) : rgb(0.02, 0.58, 0.56);
      page.drawRectangle({ x, y, width, height, color: rgb(1, 1, 1), borderColor: rgb(0.76, 0.81, 0.85), borderWidth: 1 });
      page.drawRectangle({ x, y: y + height - 38, width, height: 38, color: accent });
      page.drawText(settings.school.slice(0, 31), { x: x + 12, y: y + height - 23, size: 13, font: bold, color: rgb(1, 1, 1) });
      page.drawText("STAFF ID CARD", { x: x + width - 81, y: y + height - 22, size: 7, font, color: rgb(1, 1, 1) });
      let photoDrawn = false;
      const match = item.staff.photo.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/);
      if (match) {
        try {
          const image = match[1] === "png"
            ? await pdf.embedPng(Buffer.from(match[2], "base64"))
            : await pdf.embedJpg(Buffer.from(match[2], "base64"));
          page.drawImage(image, { x: x + 12, y: y + 52, width: 62, height: 75 });
          photoDrawn = true;
        } catch {}
      }
      if (!photoDrawn) {
        page.drawRectangle({ x: x + 12, y: y + 52, width: 62, height: 75, color: rgb(0.92, 0.94, 0.96) });
        const initials = item.staff.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
        page.drawText(initials, { x: x + 29, y: y + 82, size: 19, font: bold, color: rgb(0.35, 0.4, 0.48) });
      }
      page.drawText(item.staff.name.slice(0, 28), { x: x + 84, y: y + 112, size: 11, font: bold, color: rgb(0.06, 0.09, 0.16) });
      page.drawText(`Employee ID: ${item.staff.employeeId}`, { x: x + 84, y: y + 94, size: 8, font });
      page.drawText(`Designation: ${item.staff.designation.slice(0, 24)}`, { x: x + 84, y: y + 78, size: 8, font });
      page.drawText(`Department: ${item.staff.department.slice(0, 25)}`, { x: x + 84, y: y + 62, size: 8, font });
      page.drawText(`Valid until: ${settings.validUntil}`, { x: x + 84, y: y + 46, size: 8, font });
      const qr = await QRCode.toDataURL(staffCardCode(item.cardId), { width: 140, margin: 0, errorCorrectionLevel: "M" });
      const qrImage = await pdf.embedPng(Buffer.from(qr.split(",")[1], "base64"));
      page.drawImage(qrImage, { x: x + width - 49, y: y + 4, width: 42, height: 42 });
      await drawBarcode(pdf, page, item.barcodeCode, x + 10, y + 5, 175, 26);
    }
    if (customDesign && back) {
      const backPage = pdf.addPage(pageSize);
      for (let index = 0; index < Math.min(slots, cards.length - offset); index++) {
        const x = single ? (pageSize[0] - customWidth) / 2 : portrait ? 36 + index % 3 * 180 : 28 + index % 2 * 270;
        const y = single ? (pageSize[1] - customHeight) / 2 : portrait ? pageSize[1] - (48 + (Math.floor(index / 3) + 1) * 260) : pageSize[1] - (25 + (Math.floor(index / 2) + 1) * 180);
        backPage.drawRectangle({ x, y, width: customWidth, height: customHeight, color: rgb(1, 1, 1) });
        const ratio = Math.min(customWidth / back.width, customHeight / back.height);
        backPage.drawImage(back, { x: x + (customWidth - back.width * ratio) / 2, y: y + (customHeight - back.height * ratio) / 2, width: back.width * ratio, height: back.height * ratio });
      }
    }
  }
  return pdf.save();
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid card request." }, { status: 400 });
  const staffIds = Array.isArray(body.staffIds)
    ? [...new Set(body.staffIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 200)
    : [];
  const validFrom = validDate(body.validFrom);
  const validUntil = validDate(body.validUntil);
  const output = body.output === "Print" ? "Print" : "PDF";
  if (!staffIds.length || !validFrom || !validUntil || validUntil < validFrom)
    return NextResponse.json({ error: "Select staff and enter a valid card period." }, { status: 400 });

  const placeholders = staffIds.map(() => "?").join(",");
  const scope = campusScope(request, "s.campus");
  const [staffRows] = await db.query(
    `SELECT s.id,s.employee_id AS employeeId,
            TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
            COALESCE(p.photo_data,'') AS photo,s.designation,
            COALESCE(d.name,'Unassigned') AS department,s.campus,s.status,0 AS activeCard,
            s.current_barcode_code AS barcodeCode
     FROM staff s LEFT JOIN departments d ON d.id=s.department_id
     LEFT JOIN staff_profiles p ON p.staff_id=s.id
     WHERE s.id IN (${placeholders}) ${scope.sql ? `AND ${scope.sql}` : ""}`,
    [...staffIds, ...scope.values],
  );
  const staff = staffRows as CardStaff[];
  if (staff.length !== staffIds.length)
    return NextResponse.json({ error: "One or more staff records were not found." }, { status: 404 });

  const designId = clean(body.designId, 36);
  let customDesign: CustomDesign | null = null;
  if (body.template === "Custom") {
    if (!designId) return NextResponse.json({ error: "Save a custom design before issuing cards." }, { status: 400 });
    try { customDesign = await loadCustomDesign(designId); }
    catch (error) { console.error("Staff card design load failed:", error); return NextResponse.json({ error: "Custom design could not be loaded." }, { status: 500 }); }
    if (!customDesign) return NextResponse.json({ error: "Custom design was not found." }, { status: 404 });
    if (staff.some((member) => member.campus !== customDesign!.campus))
      return NextResponse.json({ error: `This design belongs to ${customDesign.campus}. Select staff from that campus.` }, { status: 400 });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(`SELECT id FROM staff WHERE id IN (${placeholders}) ORDER BY id FOR UPDATE`, staffIds);
    const [activeRows] = await connection.query(
      `SELECT staff_id AS staffId FROM staff_card_credentials
       WHERE staff_id IN (${placeholders}) AND status='Active' FOR UPDATE`,
      staffIds,
    );
    if ((activeRows as unknown[]).length && !body.reissue) {
      await connection.rollback();
      return NextResponse.json(
        { error: "An active card already exists for one or more selected staff. Use Lost Card Reissue to disable the old barcode first.", code: "REISSUE_REQUIRED" },
        { status: 409 },
      );
    }
    const batchId = randomUUID();
    const template = customDesign ? `Custom: ${customDesign.name}`.slice(0, 40) : clean(body.template, 40) || "Classic";
    const layout = clean(body.layout, 40) || "A4 - 8 cards";
    await connection.query(
      "INSERT INTO staff_card_print_batches (id,template_name,print_layout,output_type,card_count,printed_by,design_id,design_snapshot) VALUES (?,?,?,?,?,?,?,?)",
      [batchId, template, layout, output, staff.length, user.name, customDesign?.id || null, customDesign ? JSON.stringify({ layout: customDesign.layout, frontAssetId: customDesign.frontAssetId, backAssetId: customDesign.backAssetId }) : null],
    );
    if ((activeRows as unknown[]).length) {
      await connection.query(
        `UPDATE staff_card_credentials SET status='Revoked',revoked_at=NOW(),revoked_by=?,revoke_reason='Lost card reissue'
         WHERE staff_id IN (${placeholders}) AND status='Active'`,
        [user.name, ...staffIds],
      );
    }
    const cards: { staff: CardStaff; cardId: string; barcodeCode: string }[] = [];
    for (const member of staff) {
      const cardId = randomUUID();
      const barcodeCode = !body.reissue && member.barcodeCode ? member.barcodeCode : staffBarcodeCode(randomBytes(6).toString("hex"));
      cards.push({ staff: member, cardId, barcodeCode });
      await connection.query(
        "INSERT INTO staff_card_credentials (card_id,barcode_code,staff_id,valid_from,valid_until,batch_id,issued_by) VALUES (?,?,?,?,?,?,?)",
        [cardId, barcodeCode, member.id, validFrom, validUntil, batchId, user.name],
      );
      await connection.query("UPDATE staff SET current_barcode_code=? WHERE id=?", [barcodeCode, member.id]);
    }
    const bytes = output === "PDF"
      ? await makePdf(cards, { school: clean(body.school, 100) || "EduFusion Suite", validFrom, validUntil, template, layout }, customDesign)
      : null;
    await connection.commit();
    if (output === "Print") {
      return NextResponse.json({
        batchId,
        cards: cards.map((card) => ({ staffId: card.staff.id, cardId: card.cardId, barcodeCode: card.barcodeCode })),
      });
    }
    return new Response(new Uint8Array(bytes!), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="staff-id-cards-${batchId.slice(0, 8)}.pdf"`,
        "X-Card-Batch-Id": batchId,
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error("Staff card generation failed:", error);
    return NextResponse.json({ error: "Staff cards could not be generated." }, { status: 500 });
  } finally {
    connection.release();
  }
}
