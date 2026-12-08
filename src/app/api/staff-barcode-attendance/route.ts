import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { parseStaffBarcodeCode, parseStaffCardCode, staffCardCode } from "@/lib/staff-card-code";

const schoolTime = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
};

type EventRow = { id: number; cardId: string; barcodeCode?: string | null; personId: string; name: string; detail: string; eventType: "Arrival" | "Departure"; time: string; device: string; campus: string };
const shape = (row: EventRow) => ({ ...row, cardCode: row.barcodeCode || staffCardCode(row.cardId), personType: "Staff" as const });

export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const campus = campusFromCookie(request);
    const today = schoolTime().slice(0, 10);
    const [rows] = await db.query(
      `SELECT e.id,e.card_id AS cardId,c.barcode_code AS barcodeCode,s.employee_id AS personId,
              TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
              CONCAT(COALESCE(d.name,'Unassigned'),' · ',s.designation) AS detail,
              e.event_type AS eventType,DATE_FORMAT(e.scanned_at,'%H:%i:%s') AS time,
              e.device,e.campus
       FROM staff_barcode_attendance_events e JOIN staff s ON s.id=e.staff_id
       JOIN staff_card_credentials c ON c.card_id=e.card_id
       LEFT JOIN departments d ON d.id=s.department_id
       WHERE e.scanned_at>=? AND e.scanned_at<DATE_ADD(?, INTERVAL 1 DAY) ${campus ? "AND e.campus=?" : ""}
       ORDER BY e.scanned_at DESC,e.id DESC LIMIT 500`,
      [today, today, ...(campus ? [campus] : [])],
    );
    return NextResponse.json({ events: (rows as EventRow[]).map(shape), date: today });
  } catch (error) {
    console.error("Staff barcode events load failed:", error);
    return NextResponse.json({ error: "Attendance events could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null) as { code?: unknown; campus?: unknown; device?: unknown; session?: unknown } | null;
  const cardId = parseStaffCardCode(body?.code);
  const barcodeCode = parseStaffBarcodeCode(body?.code);
  if (!cardId && !barcodeCode) return NextResponse.json({ error: "Unknown staff card code." }, { status: 404 });
  const campus = typeof body?.campus === "string" ? body.campus.trim().slice(0, 100) : "";
  const device = typeof body?.device === "string" ? body.device.trim().slice(0, 100) : "";
  const session = typeof body?.session === "string" ? body.session.trim().slice(0, 100) : "";
  const scope = campusFromCookie(request);
  if (!campus || !device || !session || (scope && scope !== campus))
    return NextResponse.json({ error: "Select an authorized campus, device and session." }, { status: 400 });
  const now = schoolTime();
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [cards] = await connection.query(
      `SELECT c.card_id AS cardId,c.barcode_code AS barcodeCode,c.staff_id AS staffId,c.status,DATE_FORMAT(c.valid_from,'%Y-%m-%d') AS validFrom,DATE_FORMAT(c.valid_until,'%Y-%m-%d') AS validUntil,
              s.employee_id AS personId,TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
              CONCAT(COALESCE(d.name,'Unassigned'),' · ',s.designation) AS detail,
              COALESCE(d.name,'Unassigned') AS department,s.campus,s.status AS staffStatus,
              s.current_barcode_code AS currentBarcodeCode
       FROM staff_card_credentials c JOIN staff s ON s.id=c.staff_id
       LEFT JOIN departments d ON d.id=s.department_id
       WHERE ${cardId ? "c.card_id=?" : "s.current_barcode_code=? AND c.barcode_code=s.current_barcode_code"} FOR UPDATE`, [cardId || barcodeCode],
    );
    const card = (cards as (EventRow & { staffId: number; status: string; staffStatus: string; department: string; currentBarcodeCode: string | null; validFrom: string; validUntil: string })[])[0];
    if (!card) { await connection.rollback(); return NextResponse.json({ error: "Unknown staff card." }, { status: 404 }); }
    if (card.status !== "Active" || card.staffStatus !== "Active") { await connection.rollback(); return NextResponse.json({ error: "This staff card is inactive or revoked." }, { status: 403 }); }
    if (card.barcodeCode && card.barcodeCode !== card.currentBarcodeCode) { await connection.rollback(); return NextResponse.json({ error: "This staff card is no longer the current card." }, { status: 403 }); }
    const date = now.slice(0, 10);
    if (date < card.validFrom || date > card.validUntil) { await connection.rollback(); return NextResponse.json({ error: "This staff card is outside its validity period." }, { status: 403 }); }
    if (card.campus !== campus) { await connection.rollback(); return NextResponse.json({ error: "This card belongs to another campus." }, { status: 403 }); }
    const [previous] = await connection.query(
      `SELECT event_type AS eventType,TIMESTAMPDIFF(SECOND,scanned_at,?) AS secondsAgo FROM staff_barcode_attendance_events
       WHERE staff_id=? AND scanned_at>=? AND scanned_at<DATE_ADD(?, INTERVAL 1 DAY) ORDER BY scanned_at DESC,id DESC LIMIT 1`,
      [now, card.staffId, date, date],
    );
    const last = (previous as { eventType: string; secondsAgo: number }[])[0];
    if (last && last.secondsAgo < 30) {
      await connection.rollback();
      return NextResponse.json({ error: "Repeat scan ignored within 30 seconds.", code: "DUPLICATE" }, { status: 409 });
    }
    const eventType = last?.eventType === "Arrival" ? "Departure" : "Arrival";
    const [insert] = await connection.query(
      `INSERT INTO staff_barcode_attendance_events
       (staff_id,card_id,campus,device,attendance_session,event_type,scanned_at,scanned_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      [card.staffId, card.cardId, campus, device, session, eventType, now, user.name],
    );
    const [units] = await connection.query(
      "SELECT id FROM attendance_units WHERE person_type='Staff' AND person_id=? AND unit_date=? ORDER BY unit_no LIMIT 1",
      [card.staffId, date],
    );
    const unitId = (units as { id: number }[])[0]?.id || null;
    await connection.query(
      `INSERT INTO attendance_punches
       (person_type,person_id,person_name,person_code,campus,department_name,punch_at,punch_date,direction,source,device_code,quality,matched_unit_id,raw_payload)
       VALUES ('Staff',?,?,?,?,?,?,?,?,'Barcode',?,'Accepted',?,?)`,
      [card.staffId, card.name, card.personId, card.campus, card.department, now, date, eventType === "Arrival" ? "In" : "Out", device.slice(0, 60), unitId, card.barcodeCode || staffCardCode(card.cardId)],
    );
    await connection.commit();
    const id = (insert as { insertId: number }).insertId;
    return NextResponse.json({ event: shape({ id, cardId: card.cardId, barcodeCode: card.barcodeCode, personId: card.personId, name: card.name, detail: card.detail, eventType, time: now.slice(11), device, campus }) });
  } catch (error) {
    await connection.rollback();
    console.error("Staff barcode scan failed:", error);
    return NextResponse.json({ error: "Attendance could not be recorded." }, { status: 500 });
  } finally { connection.release(); }
}
