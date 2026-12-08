/**
 * Seeds the sample transport network the Generate Transport Fee screen
 * bills against: two routes, their stops, and the run's rider.
 *
 * Usage: node scripts/seed-transport-demo.js
 *
 * The rider is the school's one enrolled student, assigned to Route A for
 * the whole month. Everything is flagged is_demo = 1 and is removed by:
 *
 *   node scripts/cleanup-transport-demo.js
 */
const mysql = require("mysql2/promise");

const ROUTES = [
  { campus: "Main Campus", name: "Gulshan Iqbal", code: "R-01", vehicle: "LEA-4521", fee: "9000.00",
    stops: [
      { name: "Naseernagar Chowrangi", pickup: "07:20", drop: "14:10" },
      { name: "Gulshan Block 5", pickup: "07:35", drop: "13:55" },
    ] },
  { campus: "Main Campus", name: "Nazimabad", code: "R-02", vehicle: "LEA-7788", fee: "7500.00",
    stops: [
      { name: "Nazimabad No. 2", pickup: "07:15", drop: "14:20" },
      { name: "Ancholi", pickup: "07:30", drop: "14:05" },
    ] },
];

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  /* routes and stops */
  await conn.query(
    `DELETE s FROM transport_stops s
       JOIN transport_routes r ON r.id = s.route_id WHERE r.is_demo = 1`,
  );
  await conn.query(
    `DELETE a FROM transport_assignments a
       LEFT JOIN transport_routes r ON r.id = a.route_id WHERE r.is_demo = 1 OR a.is_demo = 1`,
  );
  await conn.query("DELETE FROM transport_routes WHERE is_demo = 1");

  const routeIds = {};
  for (const route of ROUTES) {
    const [result] = await conn.query(
      `INSERT INTO transport_routes (campus, name, code, vehicle_no, monthly_fee, status, is_demo)
       VALUES (?, ?, ?, ?, ?, 'Active', 1)`,
      [route.campus, route.name, route.code, route.vehicle, route.fee],
    );
    routeIds[route.code] = Number(result.insertId);
    for (let i = 0; i < route.stops.length; i += 1) {
      await conn.query(
        `INSERT INTO transport_stops (route_id, name, pickup_time, drop_time, sort_order, status, is_demo)
         VALUES (?, ?, ?, ?, ?, 'Active', 1)`,
        [routeIds[route.code], route.stops[i].name, route.stops[i].pickup, route.stops[i].drop, i + 1],
      );
    }
  }

  /* the rider: the school's one enrolled student, on Route A all month */
  const [students] = await conn.query(
    "SELECT admission_no, full_name, grade, section, campus FROM students WHERE status = 'Active' ORDER BY id LIMIT 1",
  );
  const student = students[0];
  if (!student) {
    console.log("no active student found - only routes and stops were seeded.");
    await conn.end();
    return;
  }

  const [stops] = await conn.query(
    "SELECT id, name FROM transport_stops WHERE route_id = ? ORDER BY sort_order LIMIT 1",
    [routeIds["R-01"]],
  );
  const firstStop = stops[0];

  await conn.query(
    `INSERT INTO transport_assignments
       (admission_no, student_name, class_name, section_name, campus, route_id, stop_id,
        direction, effective_from, effective_to, status, is_demo)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Pickup & Drop', '2026-10-01', NULL, 'Active', 1)`,
    [
      student.admission_no,
      student.full_name,
      student.grade,
      student.section,
      student.campus,
      routeIds["R-01"],
      firstStop ? firstStop.id : null,
    ],
  );

  const [routesNow] = await conn.query("SELECT name, code, monthly_fee FROM transport_routes WHERE is_demo = 1 ORDER BY code");
  const [assignmentsNow] = await conn.query(
    "SELECT a.admission_no, r.name AS route FROM transport_assignments a JOIN transport_routes r ON r.id = a.route_id WHERE a.is_demo = 1",
  );
  console.log("routes:", routesNow);
  console.log("assignments:", assignmentsNow);

  await conn.end();
  console.log("transport demo data seeded.");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
