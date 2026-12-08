import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";
import { db } from "@/lib/db";

/**
 * GET /api/transport/reports
 *
 * Filters: month (YYYY-MM), routeId, campus (cookie scope applies on top).
 *
 * Sections:
 *   roster    active riders per route with stop and effective dates.
 *   finance   per route for the month: expected fee (route fee × riders riding
 *             during the month), billed transport charges (fee_charges) and the
 *             invoice state behind them. Expected ≠ billed is a reconciliation
 *             gap, not an error: billing runs are issued separately.
 *   history   every assignment including Ended and Cancelled.
 *   documents drivers and vehicle documents are NOT stored in this schema, so
 *             that section reports the gap instead of pretending.
 */

type Row = Record<string, unknown>;

export async function GET(request: Request) {
  if (!(await getSessionUser())) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }

  const url = new URL(request.url);
  const monthParam = (url.searchParams.get("month") ?? "").trim();
  const month = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : new Date().toISOString().slice(0, 7);
  const routeId = Number(url.searchParams.get("routeId")) || 0;
  const scope = campusScope(request, "r.campus");

  try {
    // ---------------------------------------------------------------- routes
    let routeWhere = "1 = 1";
    const routeValues: (string | number)[] = [];
    if (routeId) { routeWhere += " AND r.id = ?"; routeValues.push(routeId); }
    if (scope.sql) { routeWhere += ` AND ${scope.sql}`; routeValues.push(...scope.values); }

    const [routeRows] = await db.query(
      `SELECT r.id, r.campus, r.name, r.code, r.vehicle_no AS vehicleNo, r.monthly_fee AS monthlyFee, r.status,
              (SELECT COUNT(*) FROM transport_stops s WHERE s.route_id = r.id AND s.status = 'Active') AS stopCount
         FROM transport_routes r WHERE ${routeWhere} ORDER BY r.campus, r.name`,
      routeValues,
    );
    const routes = routeRows as Row[];
    const routeIds = routes.map((row) => Number(row.id));
    const routeFilter = routeIds.length ? routeIds : [0];

    // --------------------------------------------------------------- roster
    const [rosterRows] = await db.query(
      `SELECT a.route_id AS routeId, a.id, a.admission_no AS riderId, a.student_name AS riderName,
              a.national_id AS nationalId, a.class_name AS className, a.section_name AS sectionName,
              a.direction, DATE_FORMAT(a.effective_from, '%d %b %Y') AS effectiveFrom,
              DATE_FORMAT(a.effective_to, '%d %b %Y') AS effectiveTo, s.name AS stopName
         FROM transport_assignments a
         LEFT JOIN transport_stops s ON s.id = a.stop_id
        WHERE a.status = 'Active' AND a.route_id IN (${routeIds.map(() => "?").join(", ")})
          AND a.effective_from <= LAST_DAY(CONCAT(?, '-01'))
          AND (a.effective_to IS NULL OR a.effective_to >= CONCAT(?, '-01'))
        ORDER BY a.route_id, a.student_name`,
      [...routeFilter, month, month],
    );

    // ------------------------------------------------- billed for the month
    const [billedRows] = await db.query(
      `SELECT a.route_id AS routeId, c.admission_no AS riderId, c.student_name AS riderName,
              c.amount, c.net_amount AS netAmount, i.invoice_no AS invoiceNo,
              i.status AS invoiceStatus, i.paid_amount AS paidAmount
         FROM fee_charges c
         JOIN fee_invoices i ON i.id = c.invoice_id
         /* The fee tables are utf8mb4_unicode_ci while the transport tables
            default to utf8mb4_0900_ai_ci; pinning the join keeps the comparison
            valid without changing stored data. Assignments of every status are
            accepted here: a rider billed under a route and later cancelled
            still owns that charge, so billed reflects what is on record. */
         JOIN transport_assignments a ON a.admission_no = c.admission_no COLLATE utf8mb4_unicode_ci
        WHERE c.charge_type = 'Transport' AND c.service_month = ? AND i.status <> 'Voided'
          AND a.route_id IN (${routeIds.map(() => "?").join(", ")})
        ORDER BY a.route_id, c.student_name`,
      [month, ...routeFilter],
    );

    // The billed rows may include riders whose assignment started before the
    // month; group them per route by what the charge says, not what we expect.
    const billedByRoute = new Map<number, Row[]>();
    for (const row of billedRows as Row[]) {
      const key = Number(row.routeId);
      const list = billedByRoute.get(key) ?? [];
      list.push(row);
      billedByRoute.set(key, list);
    }

    const rosterByRoute = new Map<number, Row[]>();
    for (const row of rosterRows as Row[]) {
      const key = Number(row.routeId);
      const list = rosterByRoute.get(key) ?? [];
      list.push(row);
      rosterByRoute.set(key, list);
    }

    const sections = routes.map((route) => {
      const id = Number(route.id);
      const riders = (rosterByRoute.get(id) ?? []) as Row[];
      const billed = (billedByRoute.get(id) ?? []) as Row[];
      const expected = riders.length * Number(route.monthlyFee);
      const billedTotal = billed.reduce((sum, row) => sum + Number(row.netAmount ?? row.amount ?? 0), 0);
      const collected = billed.reduce((sum, row) => sum + Number(row.paidAmount ?? 0), 0);
      return {
        route: {
          id,
          campus: String(route.campus),
          name: String(route.name),
          code: String(route.code),
          vehicleNo: route.vehicle_no ? String(route.vehicle_no) : "",
          monthlyFee: Number(route.monthlyFee),
          status: String(route.status),
          stopCount: Number(route.stopCount),
        },
        riders: riders.map((rider) => ({
          riderId: String(rider.riderId),
          riderName: String(rider.riderName),
          nationalId: rider.nationalId ? String(rider.nationalId) : "",
          className: rider.className ? String(rider.className) : "",
          sectionName: rider.sectionName ? String(rider.sectionName) : "",
          direction: String(rider.direction),
          effectiveFrom: String(rider.effectiveFrom),
          effectiveTo: rider.effectiveTo ? String(rider.effectiveTo) : "",
          stopName: rider.stopName ? String(rider.stopName) : "",
        })),
        finance: {
          expected,
          billed: billedTotal,
          collected,
          gap: expected - billedTotal,
          charges: billed.map((charge) => ({
            riderName: String(charge.riderName),
            riderId: String(charge.riderId),
            amount: Number(charge.netAmount ?? charge.amount ?? 0),
            invoiceNo: String(charge.invoiceNo ?? ""),
            invoiceStatus: String(charge.invoiceStatus ?? ""),
            paid: Number(charge.paidAmount ?? 0),
          })),
        },
      };
    });

    // -------------------------------------------------------------- history
    let historyWhere = `${routeIds.length ? `a.route_id IN (${routeIds.map(() => "?").join(", ")})` : "1 = 0"}`;
    const historyValues: (string | number)[] = [...routeFilter];
    if (scope.sql) {
      historyWhere += ` AND a.campus = ?`;
      historyValues.push(scope.values[0] ?? "");
    }
    const [historyRows] = await db.query(
      `SELECT a.id, a.admission_no AS riderId, a.student_name AS riderName,
              a.national_id AS nationalId, a.campus, a.route_id AS routeId,
              r.name AS routeName, r.code AS routeCode, s.name AS stopName,
              a.direction, a.status,
              DATE_FORMAT(a.effective_from, '%d %b %Y') AS effectiveFrom,
              DATE_FORMAT(a.effective_to, '%d %b %Y') AS effectiveTo,
              a.notes
         FROM transport_assignments a
         JOIN transport_routes r ON r.id = a.route_id
         LEFT JOIN transport_stops s ON s.id = a.stop_id
        WHERE ${historyWhere}
        ORDER BY a.status, a.effective_from DESC
        LIMIT 200`,
      historyValues,
    );

    return NextResponse.json(
      {
        month,
        sections,
        history: (historyRows as Row[]).map((row) => ({
          id: Number(row.id),
          riderId: String(row.riderId),
          riderName: String(row.riderName),
          nationalId: row.national_id ? String(row.national_id) : "",
          campus: String(row.campus),
          routeName: String(row.routeName),
          routeCode: String(row.routeCode),
          stopName: row.stopName ? String(row.stopName) : "",
          direction: String(row.direction),
          status: String(row.status),
          effectiveFrom: String(row.effectiveFrom),
          effectiveTo: row.effective_to ? String(row.effective_to) : "",
          notes: row.notes ? String(row.notes) : "",
        })),
        documents: {
          available: false,
          note: "Driver and vehicle documents are not stored in this schema yet, so expiry tracking is not available.",
        },
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Transport reports failed:", error);
    return NextResponse.json({ error: "Transport reports could not be loaded." }, { status: 500 });
  }
}


