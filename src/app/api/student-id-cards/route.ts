import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { PDFDocument, StandardFonts, appendBezierCurve, clip, closePath, endPath, moveTo, popGraphicsState, pushGraphicsState, rgb, type PDFFont, type PDFImage } from "pdf-lib";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { CARD_FIELDS, cardFieldText, normalizeCardDesign, type CardDesignLayout, type CardField } from "@/lib/student-card-design";

const text = (v: unknown, max = 255) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
const date = (v: unknown) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text(v, 10)) ? text(v, 10) : "";
type CardStudent = {
  admissionNo: string;
  name: string;
  photo: string;
  className: string;
  section: string;
  campus: string;
  status: string;
};
const usablePhoto = (value: string) => /^data:image\/(?:png|jpe?g);base64,[a-z0-9+/=]+$/i.test(value);
type CustomDesign = { id: string; name: string; campus: string; layout: CardDesignLayout; frontAssetId: string | null; backAssetId: string | null; background?: Uint8Array; backgroundMime?: string; back?: Uint8Array; backMime?: string };

async function loadCustomDesign(id: string): Promise<CustomDesign | null> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  const [rows] = await db.query(
    "SELECT d.id,d.name,d.campus,d.layout_json AS layout,d.front_asset_id AS frontAssetId,d.back_asset_id AS backAssetId,a.filename,a.mime_type AS backgroundMime,b.filename AS backFilename,b.mime_type AS backMime FROM student_card_designs d LEFT JOIN student_card_design_assets a ON a.id=d.front_asset_id LEFT JOIN student_card_design_assets b ON b.id=d.back_asset_id WHERE d.id=?",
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

const color = (value: string) => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const pdfText = (value: string) => value.replace(/[^\x20-\x7e]/g, "?");
async function drawCustomCard(pdf: PDFDocument, page: ReturnType<PDFDocument["addPage"]>, item: { student: CardStudent; cardId: string }, design: CustomDesign, settings: { school: string; session: string; expiry: string }, x: number, y: number, w: number, h: number, backgroundImage: PDFImage | null, bold: PDFFont, regular: PDFFont) {
  const { layout } = design;
  const scaleX = w / layout.canvasWidth, scaleY = h / layout.canvasHeight;
  page.drawRectangle({ x, y, width: w, height: h, color: color(layout.backgroundColor) });
  if (backgroundImage) {
    const ratio = Math.min(w / backgroundImage.width, h / backgroundImage.height);
    const iw = backgroundImage.width * ratio, ih = backgroundImage.height * ratio;
    page.drawImage(backgroundImage, { x: x + (w - iw) / 2, y: y + (h - ih) / 2, width: iw, height: ih });
  } else {
    page.drawRectangle({ x, y: y + h - 35, width: w, height: 35, color: color(layout.accentColor) });
  }
  const values: Record<Exclude<CardField, "photo" | "qr">, string> = {
    school: settings.school,
    name: item.student.name,
    admission: `Admission: ${item.student.admissionNo}`,
    className: `${item.student.className} / ${item.student.section}`,
    campus: item.student.campus,
    session: settings.session,
    expiry: `Valid until ${settings.expiry}`,
  };
  for (const key of CARD_FIELDS) {
    const field = layout.fields[key];
    if (!field.visible) continue;
    const fx = x + field.x * scaleX, fy = y + h - field.y * scaleY;
    if (key === "photo") {
      const circle = layout.photoShape === "circle";
      const pw = field.size * scaleX, ph = field.size * (circle ? 1 : 1.2) * scaleY;
      const match = item.student.photo.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/);
      if (match) {
        try {
          const image = match[1] === "png" ? await pdf.embedPng(Buffer.from(match[2], "base64")) : await pdf.embedJpg(Buffer.from(match[2], "base64"));
          if (circle) {
            const radius = Math.min(pw, ph) / 2, cx = fx + pw / 2, cy = fy - ph / 2, k = radius * 0.5522847498;
            page.pushOperators(pushGraphicsState(), moveTo(cx + radius, cy),
              appendBezierCurve(cx + radius, cy + k, cx + k, cy + radius, cx, cy + radius),
              appendBezierCurve(cx - k, cy + radius, cx - radius, cy + k, cx - radius, cy),
              appendBezierCurve(cx - radius, cy - k, cx - k, cy - radius, cx, cy - radius),
              appendBezierCurve(cx + k, cy - radius, cx + radius, cy - k, cx + radius, cy), closePath(), clip(), endPath());
            try { page.drawImage(image, { x: fx, y: fy - ph, width: pw, height: ph }); }
            finally { page.pushOperators(popGraphicsState()); }
          } else page.drawImage(image, { x: fx, y: fy - ph, width: pw, height: ph });
          continue;
        } catch {}
      }
      if (circle) page.drawCircle({ x: fx + pw / 2, y: fy - ph / 2, size: Math.min(pw, ph) / 2, color: rgb(0.9, 0.94, 0.95) });
      else page.drawRectangle({ x: fx, y: fy - ph, width: pw, height: ph, color: rgb(0.9, 0.94, 0.95) });
      page.drawText(pdfText(item.student.name.slice(0, 2).toUpperCase()), { x: fx + 9, y: fy - ph / 2, size: 16, font: bold, color: color(layout.textColor) });
    } else if (key === "qr") {
      const qr = await QRCode.toDataURL(`EFCARD:${item.cardId}`, { width: 180, margin: 0 });
      const image = await pdf.embedPng(Buffer.from(qr.split(",")[1], "base64"));
      const size = field.size * scaleX;
      page.drawImage(image, { x: fx, y: fy - size, width: size, height: size });
    } else {
      const size = field.size * scaleX;
      page.drawText(pdfText(cardFieldText(values[key], field, layout.canvasWidth)), { x: fx, y: fy, size, font: key === "name" || key === "school" ? bold : regular, color: color(key === "school" && !design.background ? "#ffffff" : layout.textColor) });
    }
  }
}

async function listStudents(request: Request, campus: string) {
  const p = new URL(request.url).searchParams,
    conditions = ["s.status IN ('Active','On Leave')"],
    values: (string | number)[] = [];
  if (campus !== "All") { conditions.push("s.campus=?"); values.push(campus); }
  for (const [param, column] of [
    ["session", "e.session_name"],
    ["class", "COALESCE(e.class_name,s.grade)"],
    ["section", "COALESCE(e.section_name,s.section)"],
  ] as const) {
    const v = text(p.get(param), 100);
    if (v) {
      conditions.push(`${column}=?`);
      values.push(v);
    }
  }
  const [rows] = await db.query(
    `SELECT s.admission_no AS admissionNo,s.full_name AS name,COALESCE(s.profile_photo,'') AS photo,COALESCE(e.class_name,s.grade,'') AS className,COALESCE(e.section_name,s.section,'') AS section,COALESCE(e.session_name,'2026 - 2027') AS sessionName,s.campus,s.status FROM students s LEFT JOIN student_enrollments e ON e.id=(SELECT latest.id FROM student_enrollments latest WHERE latest.admission_no=s.admission_no AND latest.status='Active' ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1) WHERE ${conditions.join(" AND ")} ORDER BY className,section,name`,
    values,
  );
  return (rows as CardStudent[]).map((student) => ({ ...student, photo: usablePhoto(student.photo) ? student.photo : "" }));
}

export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only an Admin / Principal can update student photos." }, { status: 403 });
  const form = await request.formData().catch(() => null);
  const admissionNo = text(form?.get("admissionNo"), 32);
  const file = form?.get("photo");
  if (!admissionNo || !(file instanceof File) || !file.size || file.size > 5 * 1024 * 1024)
    return NextResponse.json({ error: "Choose a PNG or JPG photo up to 5 MB." }, { status: 400 });
  const bytes = Buffer.from(await file.arrayBuffer());
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!png && !jpg) return NextResponse.json({ error: "Photo content must be PNG or JPG." }, { status: 400 });
  let imageWidth = 0, imageHeight = 0;
  try {
    const pdf = await PDFDocument.create();
    const image = png ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    imageWidth = image.width;
    imageHeight = image.height;
    if (image.width < 100 || image.height < 100 || image.width * image.height > 20_000_000)
      return NextResponse.json({ error: "Photo must be at least 100 × 100 pixels and no more than 20 megapixels." }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "Photo could not be read. Choose a valid PNG or JPG." }, { status: 400 });
  }
  const photo = `data:image/${png ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query("SELECT profile_photo AS photo FROM students WHERE admission_no=? FOR UPDATE", [admissionNo]);
    const student = (rows as { photo: string | null }[])[0];
    if (!student) {
      await connection.rollback();
      return NextResponse.json({ error: "Student not found." }, { status: 404 });
    }
    await connection.query("UPDATE students SET profile_photo=? WHERE admission_no=?", [photo, admissionNo]);
    await connection.query("UPDATE admissions SET photo=? WHERE admission_no=?", [photo, admissionNo]);
    await connection.query(
      "INSERT INTO student_activity_log (admission_no,category,event,old_value,new_value,reason,actor) VALUES (?,'Personal','Photo updated',?,?,?,?)",
      [admissionNo, student.photo ? "Previous photo" : "No photo", `${png ? "PNG" : "JPG"} ${imageWidth}x${imageHeight}`, "ID card photo upload", user.name],
    );
    await connection.commit();
    return NextResponse.json({ admissionNo, photo });
  } catch (error) {
    await connection.rollback();
    console.error("Student card photo update failed:", error);
    return NextResponse.json({ error: "Student photo could not be saved." }, { status: 500 });
  } finally { connection.release(); }
}

export async function GET(request: Request) {
  if (!(await getSessionUser()))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const [campusRows] = await db.query("SELECT name FROM campuses WHERE status='Active' ORDER BY sort_order,name");
    const campuses = (campusRows as { name: string }[]).map((row) => row.name);
    const requestedCampus = text(new URL(request.url).searchParams.get("campus"), 100);
    const cookieCampus = campusFromCookie(request);
    const defaultCampus = campuses.includes(cookieCampus) ? cookieCampus
      : campuses.includes("Main Campus") ? "Main Campus" : campuses[0] || "All";
    const campus = requestedCampus === "All" || campuses.includes(requestedCampus)
      ? requestedCampus : defaultCampus;
    const metadataConditions = ["s.status IN ('Active','On Leave')"];
    const metadataValues: string[] = [];
    if (campus !== "All") { metadataConditions.push("s.campus=?"); metadataValues.push(campus); }
    const [students, [classRows], [history], [studentOptions], [schoolSettings]] = await Promise.all([
      listStudents(request, campus),
      db.query("SELECT name FROM classes WHERE status='Active' ORDER BY id"),
      db.query(
        `SELECT b.id,b.session_name AS sessionName,b.template_name AS templateName,b.print_layout AS printLayout,b.output_type AS outputType,b.card_count AS cardCount,b.printed_by AS printedBy,DATE_FORMAT(b.printed_at,'%Y-%m-%d %H:%i') AS printedAt,SUM(c.status='Active') AS activeCards,SUM(c.status='Revoked') AS revokedCards FROM student_card_print_batches b JOIN student_card_credentials c ON c.batch_id=b.id GROUP BY b.id ORDER BY b.printed_at DESC LIMIT 100`,
      ),
      db.query(
        `SELECT DISTINCT COALESCE(e.session_name,'2026 - 2027') AS sessionName,
                COALESCE(e.section_name,s.section,'') AS sectionName
         FROM students s LEFT JOIN student_enrollments e ON e.admission_no=s.admission_no AND e.status='Active'
         WHERE ${metadataConditions.join(" AND ")}`,
        metadataValues,
      ),
      db.query("SELECT school_name AS schoolName,session_name AS sessionName FROM general_settings_versions WHERE is_active=1 ORDER BY id DESC LIMIT 1"),
    ]);
    const classes = (classRows as { name: string }[]).map((row) => row.name);
    const choices = studentOptions as { sessionName: string; sectionName: string }[];
    const sessions = [...new Set(choices.map((row) => row.sessionName).filter(Boolean))].sort();
    const sections = [...new Set(choices.map((row) => row.sectionName).filter(Boolean))].sort();
    const school = (schoolSettings as { schoolName: string; sessionName: string }[])[0];
    return NextResponse.json({ students, classes, campuses, sessions, sections, campus, schoolName: school?.schoolName || "EduFusion Suite", cardSession: school?.sessionName || "2026 - 2027", history });
  } catch (e) {
    console.error("ID card query failed:", e);
    return NextResponse.json(
      { error: "Student ID cards could not be loaded." },
      { status: 500 },
    );
  }
}

async function makePdf(
  cards: { student: CardStudent; cardId: string }[],
  settings: {
    school: string;
    session: string;
    expiry: string;
    template: string;
    layout: string;
  },
  customDesign?: CustomDesign | null,
) {
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Helvetica),
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const customBackground = customDesign?.background
    ? customDesign.backgroundMime === "image/png" ? await pdf.embedPng(customDesign.background) : await pdf.embedJpg(customDesign.background)
    : null;
  const customBack = customDesign?.back
    ? customDesign.backMime === "image/png" ? await pdf.embedPng(customDesign.back) : await pdf.embedJpg(customDesign.back)
    : null;
  const portrait = Boolean(customDesign && customDesign.layout.canvasHeight > customDesign.layout.canvasWidth);
  const isLetter = settings.layout.startsWith("Letter"),
    single = settings.layout === "Single Card";
  const pageSize: [number, number] = single
    ? portrait ? [180, 270] : [270, 180]
    : isLetter
      ? [612, 792]
      : [595.28, 841.89];
  const slots = single ? 1 : portrait ? 6 : 8;
  const customWidth = (portrait ? 54 : 85.6) * 72 / 25.4;
  const customHeight = (portrait ? 85.6 : 54) * 72 / 25.4;
  const placement = (index: number) => {
    if (single) return { x: customDesign ? (pageSize[0] - customWidth) / 2 : 10, y: customDesign ? (pageSize[1] - customHeight) / 2 : pageSize[1] - 170 };
    if (portrait) return { x: 36 + index % 3 * 180, y: pageSize[1] - (48 + (Math.floor(index / 3) + 1) * 260) };
    const col = index % 2, row = Math.floor(index / 2);
    return { x: 28 + col * 270, y: pageSize[1] - (customDesign ? 25 + (row + 1) * 180 : 25 + (row + 1) * 195) };
  };
  for (let offset = 0; offset < cards.length; offset += slots) {
    const page = pdf.addPage(pageSize);
    for (let i = 0; i < Math.min(slots, cards.length - offset); i++) {
      const item = cards[offset + i],
        w = customDesign ? customWidth : single ? 250 : 255,
        h = customDesign ? customHeight : single ? 160 : 175,
        { x, y } = placement(i);
      if (customDesign) {
        await drawCustomCard(pdf, page, item, customDesign, settings, x, y, w, h, customBackground, bold, font);
        continue;
      }
      const accent =
        settings.template === "Modern"
          ? rgb(0.04, 0.29, 0.27)
          : settings.template === "Minimal"
            ? rgb(0.12, 0.16, 0.22)
            : rgb(0.02, 0.58, 0.56);
      page.drawRectangle({
        x,
        y,
        width: w,
        height: h,
        borderColor: rgb(0.75, 0.8, 0.85),
        borderWidth: 1,
        color: rgb(1, 1, 1),
      });
      page.drawRectangle({
        x,
        y: y + h - 38,
        width: w,
        height: 38,
        color: accent,
      });
      page.drawText(settings.school.slice(0, 32), {
        x: x + 12,
        y: y + h - 23,
        size: 13,
        font: bold,
        color: rgb(1, 1, 1),
      });
      page.drawText("STUDENT ID CARD", {
        x: x + w - 92,
        y: y + h - 22,
        size: 7,
        font,
        color: rgb(1, 1, 1),
      });
      let photoDrawn = false;
      const match = item.student.photo.match(
        /^data:image\/(png|jpeg|jpg);base64,(.+)$/,
      );
      if (match) {
        try {
          const image =
            match[1] === "png"
              ? await pdf.embedPng(Buffer.from(match[2], "base64"))
              : await pdf.embedJpg(Buffer.from(match[2], "base64"));
          page.drawImage(image, {
            x: x + 12,
            y: y + 52,
            width: 62,
            height: 75,
          });
          photoDrawn = true;
        } catch {}
      }
      if (!photoDrawn) {
        page.drawRectangle({
          x: x + 12,
          y: y + 52,
          width: 62,
          height: 75,
          color: rgb(0.92, 0.94, 0.96),
        });
        page.drawText(
          item.student.name
            .split(/\s+/)
            .map((v) => v[0])
            .join("")
            .slice(0, 2)
            .toUpperCase(),
          {
            x: x + 29,
            y: y + 82,
            size: 19,
            font: bold,
            color: rgb(0.35, 0.4, 0.48),
          },
        );
      }
      page.drawText(item.student.name.slice(0, 28), {
        x: x + 84,
        y: y + 111,
        size: 12,
        font: bold,
        color: rgb(0.06, 0.09, 0.16),
      });
      page.drawText(`Admission: ${item.student.admissionNo}`, {
        x: x + 84,
        y: y + 92,
        size: 8,
        font,
      });
      page.drawText(
        `Class: ${item.student.className}  Section: ${item.student.section}`,
        { x: x + 84, y: y + 76, size: 8, font },
      );
      page.drawText(`Campus: ${item.student.campus.slice(0, 24)}`, {
        x: x + 84,
        y: y + 60,
        size: 8,
        font,
      });
      page.drawText(`Expires: ${settings.expiry}`, {
        x: x + 84,
        y: y + 44,
        size: 8,
        font,
      });
      const qr = await QRCode.toDataURL(`EFCARD:${item.cardId}`, {
        width: 140,
        margin: 0,
        errorCorrectionLevel: "M",
      });
      const qrImg = await pdf.embedPng(Buffer.from(qr.split(",")[1], "base64"));
      page.drawImage(qrImg, { x: x + w - 49, y: y + 4, width: 42, height: 42 });
      page.drawText(item.cardId.slice(0, 8).toUpperCase(), {
        x: x + 10,
        y: y + 14,
        size: 6,
        font,
        color: rgb(0.35, 0.4, 0.48),
      });
    }
    if (customBack) {
      const backPage = pdf.addPage(pageSize);
      for (let i = 0; i < Math.min(slots, cards.length - offset); i++) {
        const { x, y } = placement(i);
        backPage.drawRectangle({ x, y, width: customWidth, height: customHeight, color: rgb(1, 1, 1) });
        const ratio = Math.min(customWidth / customBack.width, customHeight / customBack.height);
        backPage.drawImage(customBack, { x: x + (customWidth - customBack.width * ratio) / 2, y: y + (customHeight - customBack.height * ratio) / 2, width: customBack.width * ratio, height: customBack.height * ratio });
      }
    }
  }
  return pdf.save();
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body)
    return NextResponse.json(
      { error: "Invalid card request." },
      { status: 400 },
    );
  const ids = Array.isArray(body.admissionNos)
    ? body.admissionNos
        .map((value) => text(value, 32))
        .filter(Boolean)
        .slice(0, 200)
    : [];
  const expiry = date(body.expiry),
    session = text(body.session, 32),
    output = body.output === "Print" ? "Print" : "PDF";
  if (!ids.length || !expiry || !session)
    return NextResponse.json(
      { error: "Select students, session and expiry date." },
      { status: 400 },
    );
  const placeholders = ids.map(() => "?").join(",");
  const [studentRows] = await db.query(
    `SELECT s.admission_no AS admissionNo,s.full_name AS name,COALESCE(s.profile_photo,'') AS photo,
            COALESCE(e.class_name,s.grade,'') AS className,COALESCE(e.section_name,s.section,'') AS section,
            s.campus,s.status
       FROM students s LEFT JOIN student_enrollments e ON e.id=(SELECT latest.id FROM student_enrollments latest WHERE latest.admission_no=s.admission_no AND latest.status='Active' ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
      WHERE s.admission_no IN (${placeholders})`,
    ids,
  );
  const students = studentRows as CardStudent[];
  if (students.length !== ids.length)
    return NextResponse.json(
      { error: "One or more students were not found." },
      { status: 404 },
    );
  const designId = text(body.designId, 36);
  let customDesign: CustomDesign | null = null;
  if (designId) {
    try { customDesign = await loadCustomDesign(designId); }
    catch { return NextResponse.json({ error: "Custom design image could not be loaded." }, { status: 400 }); }
    if (!customDesign) return NextResponse.json({ error: "Custom design was not found." }, { status: 404 });
    if (students.some((student) => student.campus !== customDesign!.campus))
      return NextResponse.json({ error: `This design belongs to ${customDesign.campus}. Select students from that campus.` }, { status: 400 });
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [active] = await connection.query(
      `SELECT admission_no FROM student_card_credentials WHERE admission_no IN (${placeholders}) AND session_name=? AND status='Active' FOR UPDATE`,
      [...ids, session],
    );
    if ((active as unknown[]).length && !body.reissue) {
      await connection.rollback();
      return NextResponse.json(
        {
          error:
            "Active cards already exist for some selected students. Confirm reissue to revoke them.",
          code: "REISSUE_REQUIRED",
        },
        { status: 409 },
      );
    }
    const batchId = randomUUID(),
      template = customDesign ? `Custom: ${customDesign.name}`.slice(0, 40) : text(body.template, 40) || "Classic",
      layout = text(body.layout, 40) || "A4 - 8 cards";
    await connection.query(
      "INSERT INTO student_card_print_batches (id,session_name,template_name,print_layout,output_type,card_count,printed_by,design_id,design_snapshot) VALUES (?,?,?,?,?,?,?,?,?)",
      [batchId, session, template, layout, output, students.length, user.name, customDesign?.id || null, customDesign ? JSON.stringify({ layout: customDesign.layout, frontAssetId: customDesign.frontAssetId, backAssetId: customDesign.backAssetId }) : null],
    );
    if ((active as unknown[]).length)
      await connection.query(
        `UPDATE student_card_credentials SET status='Revoked',revoked_at=NOW(),revoked_by=?,revoke_reason='Reissued' WHERE admission_no IN (${placeholders}) AND session_name=? AND status='Active'`,
        [user.name, ...ids, session],
      );
    const cards: { student: CardStudent; cardId: string }[] = [];
    for (const student of students) {
      const cardId = randomUUID();
      cards.push({ student, cardId });
      await connection.query(
        "INSERT INTO student_card_credentials (card_id,admission_no,session_name,expires_on,batch_id,issued_by) VALUES (?,?,?,?,?,?)",
        [cardId, student.admissionNo, session, expiry, batchId, user.name],
      );
    }
    const bytes =
      output === "PDF"
        ? await makePdf(cards, {
            school: text(body.school, 100) || "EduFusion Suite",
            session,
            expiry,
            template,
            layout,
          }, customDesign)
        : null;
    await connection.commit();
    if (output === "Print")
      return NextResponse.json({
        batchId,
        cards: cards.map((card) => ({
          admissionNo: card.student.admissionNo,
          cardId: card.cardId,
        })),
      });
    return new Response(new Uint8Array(bytes!), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="student-id-cards-${batchId.slice(0, 8)}.pdf"`,
        "X-Card-Batch-Id": batchId,
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error("ID card generation failed:", error);
    return NextResponse.json(
      { error: "Student ID cards could not be generated." },
      { status: 500 },
    );
  } finally {
    connection.release();
  }
}
