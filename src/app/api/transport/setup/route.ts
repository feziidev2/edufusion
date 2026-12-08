import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";

const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const date = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const idOf = (value: unknown) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;

/**
 * GET /api/transport/setup
 *
 *   ?campus=&sessionName=  the active students of one campus and session, for
 *                          the rider picker.
 *   ?list=1                the transport registry: routes with their stops and
 *                          live rider counts, the active riders, plus the
 *                          campus and session lists for the filters.
 */
export async function GET(request: Request) {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const query = new URL(request.url).searchParams;
  const campus = clean(query.get("campus"), 100);
  const sessionName = clean(query.get("sessionName"), 100);

  if (query.get("list")) {
    try {
      const values: string[] = [];
      let where = "1 = 1";
      if (campus) { where += " AND r.campus = ?"; values.push(campus); }
      const [routeRows] = await db.query(
        `SELECT r.id, r.campus, r.name, r.code, r.vehicle_no AS vehicleNo, r.monthly_fee AS monthlyFee, r.status,
                (SELECT COUNT(*) FROM transport_stops s WHERE s.route_id = r.id AND s.status = 'Active') AS stopCount,
                (SELECT COUNT(*) FROM transport_assignments a WHERE a.route_id = r.id AND a.status = 'Active') AS riderCount
           FROM transport_routes r WHERE ${where} ORDER BY r.campus, r.name`,
        values,
      );
      const [stopRows] = await db.query(
        `SELECT s.id, s.route_id AS routeId, s.name, s.pickup_time AS pickupTime, s.drop_time AS dropTime
           FROM transport_stops s JOIN transport_routes r ON r.id = s.route_id
          WHERE s.status = 'Active' ${campus ? "AND r.campus = ?" : ""} ORDER BY s.route_id, s.sort_order`,
        campus ? [campus] : [],
      );
      const [riderRows] = await db.query(
        `SELECT a.id, a.admission_no AS riderId, a.student_name AS riderName, a.national_id AS nationalId,
                a.class_name AS className, a.section_name AS sectionName, a.campus, a.route_id AS routeId,
                r.name AS routeName, r.code AS routeCode, r.monthly_fee AS monthlyFee,
                a.stop_id AS stopId, s.name AS stopName, a.direction,
                DATE_FORMAT(a.effective_from, '%d %b %Y') AS effectiveFrom,
                DATE_FORMAT(a.effective_to, '%d %b %Y') AS effectiveTo
           FROM transport_assignments a
           JOIN transport_routes r ON r.id = a.route_id
           LEFT JOIN transport_stops s ON s.id = a.stop_id
          WHERE a.status = 'Active' ${campus ? "AND a.campus = ?" : ""} ORDER BY r.name, a.student_name`,
        campus ? [campus] : [],
      );
      const [campusRows] = await db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY name");
      const [sessionRows] = await db.query(
        "SELECT DISTINCT session_name FROM student_enrollments WHERE status = 'Active' ORDER BY session_name",
      );
      const routes = routeRows as Record<string, unknown>[];
      return NextResponse.json(
        {
          routes: routes.map((row) => ({
            id: Number(row.id),
            campus: String(row.campus),
            name: String(row.name),
            code: String(row.code),
            vehicleNo: row.vehicleNo ? String(row.vehicleNo) : "",
            monthlyFee: Number(row.monthlyFee),
            status: String(row.status),
            stopCount: Number(row.stopCount),
            riderCount: Number(row.riderCount),
          })),
          stops: (stopRows as Record<string, unknown>[]).map((row) => ({
            id: Number(row.id),
            routeId: Number(row.routeId),
            name: String(row.name),
            pickupTime: row.pickupTime ? String(row.pickupTime) : "",
            dropTime: row.dropTime ? String(row.dropTime) : "",
          })),
          riders: (riderRows as Record<string, unknown>[]).map((row) => ({
            id: Number(row.id),
            riderId: String(row.riderId),
            riderName: String(row.riderName),
            nationalId: row.nationalId ? String(row.nationalId) : "",
            className: row.className ? String(row.className) : "",
            sectionName: row.sectionName ? String(row.sectionName) : "",
            campus: String(row.campus),
            routeId: Number(row.routeId),
            routeName: String(row.routeName),
            routeCode: String(row.routeCode),
            monthlyFee: Number(row.monthlyFee),
            stopId: row.stopId ? Number(row.stopId) : 0,
            stopName: row.stopName ? String(row.stopName) : "",
            direction: String(row.direction),
            effectiveFrom: String(row.effectiveFrom),
            effectiveTo: row.effectiveTo ? String(row.effectiveTo) : "",
          })),
          campuses: (campusRows as Record<string, unknown>[]).map((row) => String(row.name)),
          sessions: (sessionRows as Record<string, unknown>[]).map((row) => String(row.session_name)),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error) {
      console.error("Transport registry load failed:", error);
      return NextResponse.json({ error: "The transport registry could not be loaded." }, { status: 500 });
    }
  }

  if (!campus || !sessionName) return NextResponse.json({ students: [] });
  try {
    const [rows] = await db.query(
      `SELECT s.admission_no AS admissionNo, s.full_name AS studentName,
              e.class_name AS className, COALESCE(e.section_name, '') AS sectionName
         FROM students s JOIN student_enrollments e ON e.admission_no = s.admission_no
        WHERE s.status = 'Active' AND e.status = 'Active' AND e.session_name = ?
          AND COALESCE(e.campus, s.campus) = ?
        ORDER BY s.full_name, s.admission_no`,
      [sessionName, campus],
    );
    return NextResponse.json({ students: rows });
  } catch (error) {
    console.error("Transport student lookup failed:", error);
    return NextResponse.json({ error: "Students could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid transport data." }, { status: 400 });
  const action = clean(body.action, 20);
  const campus = clean(body.campus, 100);
  try {
    if (action === "route") {
      const name = clean(body.name, 120);
      const code = clean(body.code, 30).toUpperCase();
      const vehicleNo = clean(body.vehicleNo, 40);
      const monthlyFee = Number(body.monthlyFee);
      if (!campus || !name || !/^[A-Z0-9_-]+$/.test(code) || !/^\d+(\.\d{1,2})?$/.test(String(body.monthlyFee)) || !Number.isFinite(monthlyFee) || monthlyFee > 9999999999.99)
        return NextResponse.json({ error: "Campus, route name, valid code and a nonnegative monthly fee are required." }, { status: 400 });
      const [result] = await db.query(
        "INSERT INTO transport_routes (campus, name, code, vehicle_no, monthly_fee) VALUES (?, ?, ?, ?, ?)",
        [campus, name, code, vehicleNo || null, monthlyFee],
      );
      return NextResponse.json({ id: (result as { insertId: number }).insertId, message: "Route added." }, { status: 201 });
    }
    if (action === "stop") {
      const routeId = idOf(body.routeId);
      const name = clean(body.name, 120);
      const pickupTime = clean(body.pickupTime, 8);
      const dropTime = clean(body.dropTime, 8);
      if (!campus || !routeId || !name || (pickupTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(pickupTime)) || (dropTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(dropTime)))
        return NextResponse.json({ error: "Choose a route and enter a stop name with valid times." }, { status: 400 });
      const [routeRows] = await db.query("SELECT id FROM transport_routes WHERE id = ? AND campus = ? AND status = 'Active'", [routeId, campus]);
      if (!(routeRows as unknown[]).length) return NextResponse.json({ error: "Route is not active on this campus." }, { status: 400 });
      const [result] = await db.query(
        "INSERT INTO transport_stops (route_id, name, pickup_time, drop_time, sort_order) SELECT ?, ?, ?, ?, COALESCE(MAX(sort_order), 0) + 1 FROM transport_stops WHERE route_id = ?",
        [routeId, name, pickupTime || null, dropTime || null, routeId],
      );
      return NextResponse.json({ id: (result as { insertId: number }).insertId, message: "Stop added." }, { status: 201 });
    }
    if (action === "assign-student") {
      const routeId = idOf(body.routeId);
      const stopId = idOf(body.stopId);
      const admissionNo = clean(body.admissionNo, 40);
      const effectiveFrom = clean(body.effectiveFrom, 10);
      const effectiveTo = clean(body.effectiveTo, 10);
      const direction = clean(body.direction, 20);
      if (!campus || !admissionNo || !routeId || !date(effectiveFrom) || (effectiveTo && (!date(effectiveTo) || effectiveTo < effectiveFrom)) || !["Pickup & Drop", "Pickup Only", "Drop Only"].includes(direction))
        return NextResponse.json({ error: "Choose a student, route, direction and a valid effective date." }, { status: 400 });
      const [studentRows] = await db.query(
        `SELECT s.admission_no, s.full_name, e.class_name, e.section_name
           FROM students s JOIN student_enrollments e ON e.admission_no = s.admission_no
          WHERE s.admission_no = ? AND s.status = 'Active' AND e.status = 'Active'
            AND COALESCE(e.campus, s.campus) = ?
          ORDER BY e.id DESC LIMIT 1`,
        [admissionNo, campus],
      );
      const student = (studentRows as Record<string, unknown>[])[0];
      if (!student) return NextResponse.json({ error: "No active enrollment for that student on this campus." }, { status: 400 });
      const [routes] = await db.query("SELECT id FROM transport_routes WHERE id = ? AND campus = ? AND status = 'Active'", [routeId, campus]);
      if (!(routes as unknown[]).length) return NextResponse.json({ error: "Route is not active on this campus." }, { status: 400 });
      if (stopId) {
        const [stops] = await db.query("SELECT id FROM transport_stops WHERE id = ? AND route_id = ? AND status = 'Active'", [stopId, routeId]);
        if (!(stops as unknown[]).length) return NextResponse.json({ error: "Stop does not belong to the selected route." }, { status: 400 });
      }
      const [overlaps] = await db.query(
        `SELECT id FROM transport_assignments WHERE admission_no = ? AND status = 'Active'
          AND effective_from <= COALESCE(?, '9999-12-31')
          AND COALESCE(effective_to, '9999-12-31') >= ? LIMIT 1`,
        [admissionNo, effectiveTo || null, effectiveFrom],
      );
      if ((overlaps as unknown[]).length) return NextResponse.json({ error: "This student already has an active transport assignment during those dates. End it first." }, { status: 409 });
      const [result] = await db.query(
        `INSERT INTO transport_assignments
           (admission_no, student_name, class_name, section_name, campus, route_id, stop_id, direction, effective_from, effective_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [student.admission_no, student.full_name, student.class_name, student.section_name, campus, routeId, stopId || null, direction, effectiveFrom, effectiveTo || null],
      );
      return NextResponse.json({ id: (result as { insertId: number }).insertId, message: `${String(student.full_name)} assigned to transport.` }, { status: 201 });
    }
    if (action === "rider") {
      const routeId = idOf(body.routeId);
      const stopId = idOf(body.stopId);
      const riderName = clean(body.riderName, 120);
      const enteredNationalId = clean(body.nationalId, 20);
      const nationalId = enteredNationalId.replaceAll("-", "");
      const riderId = `RID-${createHash("sha256").update(nationalId).digest("hex").slice(0, 24)}`;
      const effectiveFrom = clean(body.effectiveFrom, 10);
      const effectiveTo = clean(body.effectiveTo, 10);
      const direction = clean(body.direction, 20);
      if (!campus || !riderName || !/^(?:\d{13}|\d{5}-\d{7}-\d)$/.test(enteredNationalId) || !routeId || !date(effectiveFrom) || (effectiveTo && (!date(effectiveTo) || effectiveTo < effectiveFrom)) || !["Pickup & Drop", "Pickup Only", "Drop Only"].includes(direction))
        return NextResponse.json({ error: "Enter a rider name, a valid 13-digit national ID, route, service dates and trip direction." }, { status: 400 });
      const [routes] = await db.query("SELECT id FROM transport_routes WHERE id = ? AND campus = ? AND status = 'Active'", [routeId, campus]);
      if (!(routes as unknown[]).length) return NextResponse.json({ error: "Route is not active on this campus." }, { status: 400 });
      if (stopId) {
        const [stops] = await db.query("SELECT id FROM transport_stops WHERE id = ? AND route_id = ? AND status = 'Active'", [stopId, routeId]);
        if (!(stops as unknown[]).length) return NextResponse.json({ error: "Stop does not belong to the selected route." }, { status: 400 });
      }
      const [overlaps] = await db.query(
        `SELECT id FROM transport_assignments WHERE admission_no = ? AND status = 'Active'
          AND effective_from <= COALESCE(?, '9999-12-31')
          AND COALESCE(effective_to, '9999-12-31') >= ? LIMIT 1`,
        [riderId, effectiveTo || null, effectiveFrom],
      );
      if ((overlaps as unknown[]).length) return NextResponse.json({ error: "This rider already has a transport assignment during those dates. End it before adding another." }, { status: 409 });
      const [result] = await db.query(
        `INSERT INTO transport_assignments
           (admission_no, student_name, national_id, class_name, section_name, campus, route_id, stop_id, direction, effective_from, effective_to)
         VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
        [riderId, riderName, nationalId, campus, routeId, stopId || null, direction, effectiveFrom, effectiveTo || null],
      );
      return NextResponse.json({ id: (result as { insertId: number }).insertId, message: "Active rider added." }, { status: 201 });
    }
    return NextResponse.json({ error: "Unknown transport action." }, { status: 400 });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") return NextResponse.json({ error: "This route code already exists on the campus." }, { status: 409 });
    console.error("Transport setup failed:", error);
    return NextResponse.json({ error: "Transport record could not be saved." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const query = new URL(request.url).searchParams;
  const riderAssignmentId = idOf(query.get("id"));
  const campus = clean(query.get("campus"), 100);
  if (!riderAssignmentId || !campus) {
    return NextResponse.json({ error: "Choose an active rider assignment to delete." }, { status: 400 });
  }

  try {
    const actor = clean(user.name || user.email, 100) || "Admin";
    const [result] = await db.query(
      `UPDATE transport_assignments
          SET status = 'Cancelled', notes = CONCAT_WS(' | ', NULLIF(notes, ''), ?)
        WHERE id = ? AND campus = ? AND status = 'Active'`,
      [`Cancelled by ${actor}`, riderAssignmentId, campus],
    );
    if (!(result as { affectedRows: number }).affectedRows) {
      return NextResponse.json({ error: "This rider assignment is no longer active." }, { status: 404 });
    }
    return NextResponse.json({ message: "Rider removed from active transport. Past billing records were kept." });
  } catch (error) {
    console.error("Transport rider removal failed:", error);
    return NextResponse.json({ error: "The rider could not be removed." }, { status: 500 });
  }
}
