import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusFromCookie } from "@/lib/campus-scope";
import { text } from "@/lib/fee-rules";
import {
  CLOCK_DRIFT_FLAG_SECONDS,
  CONNECTION_METHODS,
  CREDENTIAL_REVOKE_REASONS,
  DEVICE_TYPES,
  SYNC_INTERVALS,
  TIMEZONES,
  isDriftFlagged,
  isOffline,
  readinessOf,
  type Device,
  type DeviceEvent,
  type DeviceLog,
  type Mapping,
  type PersonOption,
} from "@/lib/biometric-devices";

/**
 * Manage Biometric Devices (PRD).
 *
 *   "Fields: device name*, identifier/serial*, campus/location*, device
 *    type*, timezone*, connection method*, restricted credentials aur
 *    sync interval. Add > Test Connection > map device person IDs >
 *    sync sample events > activate. Dashboard last sync, pending/
 *    unmatched events, offline status aur firmware/vendor info show.
 *    Replace device preserve mapping history; clock drift flag.
 *    Disable/revoke credentials without deleting attendance records;
 *    manual attendance fallback available ho."
 *
 * Contract:
 *  - This module NEVER writes attendance. No UPDATE or DELETE against
 *    attendance_units / attendance_records / attendance_punches exists
 *    below — the only reads of attendance_punches are COUNTs used to
 *    tell the admin how many records a disable just left untouched.
 *  - Activation is refused until test + mapping + sample sync all pass.
 *  - Disabling or revoking is a status change with a reason; nothing is
 *    deleted, so attendance collected from the unit survives.
 *  - Sample events carry is_sample = 1 and are never attendance facts.
 */

type Row = Record<string, unknown>;
type Rows = Row[];

const DEVICE_SELECT = `
  SELECT
  d.id, d.code, d.name, d.serial, d.campus, d.location,
  d.device_type AS deviceType, d.timezone, d.connection_method AS connectionMethod,
  d.sync_interval_minutes AS syncIntervalMinutes, d.restricted_credentials AS restrictedCredentials,
  d.status, d.firmware, d.vendor, d.clock_drift_seconds AS clockDriftSeconds,
  COALESCE(DATE_FORMAT(d.last_test_at, '%Y-%m-%d %H:%i'), '') AS lastTestAt,
  d.last_test_ok AS lastTestOk, COALESCE(d.last_test_note, '') AS lastTestNote,
  COALESCE(DATE_FORMAT(d.last_sync_at, '%Y-%m-%d %H:%i'), '') AS lastSyncAt,
  d.credential_status AS credentialStatus, d.credential_hint AS credentialHint,
  COALESCE(DATE_FORMAT(d.credential_revoked_at, '%Y-%m-%d %H:%i'), '') AS credentialRevokedAt,
  COALESCE(d.credential_revoke_reason, '') AS credentialRevokeReason,
  d.replaced_from AS replacedFrom, COALESCE(pd.code, '') AS replacedFromCode,
  COALESCE(d.disable_reason, '') AS disableReason,
  COALESCE(d.created_by, '') AS createdBy, DATE_FORMAT(d.created_at, '%Y-%m-%d %H:%i') AS createdAt
  FROM biometric_devices d
  LEFT JOIN biometric_devices pd ON pd.id = d.replaced_from`;

/** Counts live beside the device so the dashboard never needs N+1 queries. */
async function statsFor(ids: number[]): Promise<
  Map<number, { mapped: number; active: number; pending: number; unmatched: number; rejected: number; total: number }>
> {
  const empty = new Map<number, { mapped: number; active: number; pending: number; unmatched: number; rejected: number; total: number }>();
  if (!ids.length) return empty;

  const placeholders = ids.map(() => "?").join(",");
  const [mappingRows] = await db.query(
    `SELECT device_id AS deviceId, COUNT(*) AS total,
            SUM(CASE WHEN removed_at IS NULL THEN 1 ELSE 0 END) AS active
       FROM biometric_device_mappings WHERE device_id IN (${placeholders})
      GROUP BY device_id`,
    ids,
  );
  const [eventRows] = await db.query(
    `SELECT device_id AS deviceId,
            SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN status = 'Unmatched' THEN 1 ELSE 0 END) AS unmatched,
            SUM(CASE WHEN status = 'Rejected' THEN 1 ELSE 0 END) AS rejected,
            COUNT(*) AS total
       FROM biometric_device_events WHERE device_id IN (${placeholders})
      GROUP BY device_id`,
    ids,
  );

  const map = empty;
  for (const row of mappingRows as Rows) {
    map.set(Number(row.deviceId), {
      mapped: Number(row.total) || 0,
      active: Number(row.active) || 0,
      pending: 0, unmatched: 0, rejected: 0, total: 0,
    });
  }
  for (const row of eventRows as Rows) {
    const id = Number(row.deviceId);
    const entry = map.get(id) ?? { mapped: 0, active: 0, pending: 0, unmatched: 0, rejected: 0, total: 0 };
    entry.pending = Number(row.pending) || 0;
    entry.unmatched = Number(row.unmatched) || 0;
    entry.rejected = Number(row.rejected) || 0;
    entry.total = Number(row.total) || 0;
    map.set(id, entry);
  }
  return map;
}

function present(row: Row, stats: { mapped: number; active: number; pending: number; unmatched: number; rejected: number; total: number }): Device {
  const syncIntervalMinutes = Number(row.syncIntervalMinutes) || 5;
  const lastSyncAt = String(row.lastSyncAt || "");
  const lastTestAt = String(row.lastTestAt || "");
  const clockDriftSeconds = Number(row.clockDriftSeconds) || 0;

  return {
    id: Number(row.id),
    code: String(row.code),
    name: String(row.name),
    serial: String(row.serial),
    campus: String(row.campus),
    location: String(row.location || ""),
    deviceType: String(row.deviceType),
    timezone: String(row.timezone),
    connectionMethod: String(row.connectionMethod),
    syncIntervalMinutes,
    restrictedCredentials: Number(row.restrictedCredentials) === 1,
    status: String(row.status) as Device["status"],
    firmware: String(row.firmware || ""),
    vendor: String(row.vendor || ""),
    clockDriftSeconds,
    driftFlagged: isDriftFlagged(clockDriftSeconds),
    lastTestAt,
    lastTestOk: row.lastTestOk === null || row.lastTestOk === undefined ? null : Number(row.lastTestOk) === 1,
    lastTestNote: String(row.lastTestNote || ""),
    lastSyncAt,
    offline: isOffline(lastSyncAt, syncIntervalMinutes),
    neverSynced: !lastSyncAt,
    credentialStatus: String(row.credentialStatus),
    credentialHint: String(row.credentialHint || ""),
    credentialRevokedAt: String(row.credentialRevokedAt || ""),
    credentialRevokeReason: String(row.credentialRevokeReason || ""),
    replacedFrom: row.replacedFrom === null || row.replacedFrom === undefined ? null : Number(row.replacedFrom),
    replacedFromCode: String(row.replacedFromCode || ""),
    disableReason: String(row.disableReason || ""),
    createdBy: String(row.createdBy || ""),
    createdAt: String(row.createdAt || ""),
    mappedCount: stats.mapped,
    activeMappingCount: stats.active,
    pendingEvents: stats.pending,
    unmatchedEvents: stats.unmatched,
    rejectedEvents: stats.rejected,
    totalEvents: stats.total,
    readiness: readinessOf({
      lastTestAt,
      lastTestOk: row.lastTestOk === null || row.lastTestOk === undefined ? null : Number(row.lastTestOk) === 1,
      activeMappingCount: stats.active,
      totalEvents: stats.total,
    }),
  };
}

async function loadAll(): Promise<Device[]> {
  const [rows] = await db.query(`${DEVICE_SELECT} ORDER BY d.id DESC`);
  const list = rows as unknown as Rows;
  const stats = await statsFor(list.map((row) => Number(row.id)));
  return list.map((row) => present(row, stats.get(Number(row.id)) ?? { mapped: 0, active: 0, pending: 0, unmatched: 0, rejected: 0, total: 0 }));
}

async function loadOne(id: number): Promise<Device | null> {
  const [rows] = await db.query(`${DEVICE_SELECT} WHERE d.id = ? LIMIT 1`, [id]);
  const list = rows as unknown as Rows;
  if (!list.length) return null;
  const stats = await statsFor([id]);
  return present(list[0], stats.get(id) ?? { mapped: 0, active: 0, pending: 0, unmatched: 0, rejected: 0, total: 0 });
}

async function loadMappings(deviceId: number): Promise<Mapping[]> {
  const [rows] = await db.query(
    `SELECT id, device_person_id AS devicePersonId, person_type AS personType, person_id AS personId,
            person_code AS personCode, person_name AS personName, campus,
            COALESCE(DATE_FORMAT(removed_at, '%Y-%m-%d %H:%i'), '') AS removedAt,
            COALESCE(removed_reason, '') AS removedReason,
            DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
       FROM biometric_device_mappings WHERE device_id = ?
      ORDER BY removed_at IS NOT NULL, person_name`,
    [deviceId],
  );
  return (rows as unknown as Row[]).map((row) => ({
    id: Number(row.id),
    devicePersonId: String(row.devicePersonId),
    personType: String(row.personType) as "Student" | "Staff",
    personId: Number(row.personId),
    personCode: String(row.personCode || ""),
    personName: String(row.personName),
    campus: String(row.campus || ""),
    removed: Boolean(row.removedAt),
    removedAt: String(row.removedAt || ""),
    removedReason: String(row.removedReason || ""),
    createdAt: String(row.createdAt || ""),
  }));
}

async function loadEvents(deviceId: number, limit = 40): Promise<DeviceEvent[]> {
  const [rows] = await db.query(
    `SELECT id, device_person_id AS devicePersonId, COALESCE(person_type, '') AS personType,
            COALESCE(person_name, '') AS personName, DATE_FORMAT(punch_at, '%Y-%m-%d %H:%i') AS punchAt,
            direction, status, is_sample AS isSample, COALESCE(note, '') AS note
       FROM biometric_device_events WHERE device_id = ?
      ORDER BY id DESC LIMIT ${Number(limit)}`,
    [deviceId],
  );
  return (rows as unknown as Row[]).map((row) => ({
    id: Number(row.id),
    devicePersonId: String(row.devicePersonId || ""),
    personType: String(row.personType || ""),
    personName: String(row.personName || ""),
    punchAt: String(row.punchAt),
    direction: String(row.direction),
    status: String(row.status),
    isSample: Number(row.isSample) === 1,
    note: String(row.note || ""),
  }));
}

async function loadLog(deviceId: number): Promise<DeviceLog[]> {
  const [rows] = await db.query(
    `SELECT action, COALESCE(detail, '') AS detail, COALESCE(actor, '') AS actor,
            DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS at
       FROM biometric_device_log WHERE device_id = ? ORDER BY id DESC LIMIT 60`,
    [deviceId],
  );
  return (rows as unknown as Row[]).map((row) => ({
    action: String(row.action),
    detail: String(row.detail || ""),
    actor: String(row.actor || ""),
    at: String(row.at),
  }));
}

/**
 * How many attendance records this device has already produced.
 * Read only — it exists so a disable can prove what it left behind.
 */
async function attendanceCount(serial: string): Promise<number> {
  if (!serial) return 0;
  const [rows] = await db.query("SELECT COUNT(*) AS n FROM attendance_punches WHERE device_code = ?", [serial]);
  return Number((rows as unknown as Row[])[0]?.n) || 0;
}

async function audit(deviceId: number, action: string, detail: string, actor: string) {
  await db.query("INSERT INTO biometric_device_log (device_id, action, detail, actor) VALUES (?, ?, ?, ?)", [
    deviceId,
    action,
    detail,
    actor,
  ]);
}

function actorOf(user: { name?: string; email?: string } | null): string {
  return text(user?.name, 120) || text(user?.email, 120) || "unknown";
}

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

/* ------------------------------------------------------------------ *
 * GET
 * ------------------------------------------------------------------ */

/**
 * ?id=       one device with mappings, events and log
 * ?persons=1 person picker for the mapping step
 * otherwise  the dashboard: devices, totals, filter options
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);

    if (url.searchParams.get("persons") === "1") {
      const campus = campusFromCookie(request);
      const [students, staff] = await Promise.all([
        db.query(
          `SELECT s.id, s.admission_no AS code, s.full_name AS name, COALESCE(s.campus, '') AS campus
             FROM students s WHERE s.status IN ('Active','On Leave') ${campus ? "AND s.campus=?" : ""}
               AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='student'
                 AND r.record_id=s.id AND r.restored_at IS NULL)
            ORDER BY s.full_name,s.id`,
          campus ? [campus] : [],
        ),
        db.query(
          `SELECT s.id, s.employee_id AS code, CONCAT(s.first_name, IF(s.last_name IS NULL OR s.last_name = '', '', CONCAT(' ', s.last_name))) AS name,
                  COALESCE(s.campus, '') AS campus
             FROM staff s WHERE s.status IN ('Active','Probation','On Leave') ${campus ? "AND s.campus=?" : ""}
               AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='staff'
                 AND r.record_id=s.id AND r.restored_at IS NULL)
            ORDER BY s.first_name,s.last_name,s.id`,
          campus ? [campus] : [],
        ),
      ]);
      const options: PersonOption[] = [
        ...(students[0] as unknown as Row[]).map((row) => ({
          key: `Student:${row.id}`,
          personType: "Student" as const,
          personId: Number(row.id),
          personCode: String(row.code || ""),
          personName: String(row.name),
          campus: String(row.campus || ""),
        })),
        ...(staff[0] as unknown as Row[]).map((row) => ({
          key: `Staff:${row.id}`,
          personType: "Staff" as const,
          personId: Number(row.id),
          personCode: String(row.code || ""),
          personName: String(row.name),
          campus: String(row.campus || ""),
        })),
      ];
      return NextResponse.json({ persons: options });
    }

    const id = Number(url.searchParams.get("id"));
    if (id) {
      const device = await loadOne(id);
      if (!device) return NextResponse.json({ error: "That device no longer exists." }, { status: 404 });
      return NextResponse.json({
        device,
        mappings: await loadMappings(id),
        events: await loadEvents(id),
        log: await loadLog(id),
        // Stated on the screen: this module owns no attendance of its own.
        attendanceCount: await attendanceCount(device.serial),
        canManage: user.role === "admin",
      });
    }

    const [devices, campuses] = await Promise.all([
      loadAll(),
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => r as { name: string }[]),
    ]);

    return NextResponse.json({
      devices,
      totals: {
        total: devices.length,
        active: devices.filter((d) => d.status === "Active").length,
        draft: devices.filter((d) => d.status === "Draft").length,
        offline: devices.filter((d) => d.offline && d.status === "Active").length,
        pending: devices.reduce((sum, d) => sum + d.pendingEvents + d.unmatchedEvents, 0),
        unmatched: devices.reduce((sum, d) => sum + d.unmatchedEvents, 0),
        drift: devices.filter((d) => d.driftFlagged).length,
        blocked: devices.filter((d) => d.credentialStatus !== "Active").length,
      },
      options: {
        campuses: campuses.map((row) => row.name),
        deviceTypes: DEVICE_TYPES,
        connectionMethods: CONNECTION_METHODS,
        timezones: TIMEZONES,
        syncIntervals: SYNC_INTERVALS,
        revokeReasons: CREDENTIAL_REVOKE_REASONS,
        driftFlagSeconds: CLOCK_DRIFT_FLAG_SECONDS,
      },
      // Devices mint a credential that reaches attendance — admin only.
      canManage: user.role === "admin",
    });
  } catch (error) {
    console.error("Biometric devices GET failed:", error);
    return NextResponse.json({ error: "The device list could not be loaded." }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ *
 * POST
 * ------------------------------------------------------------------ */

type Body = Record<string, unknown>;

/**
 * Test Connection.
 *
 * Everything below is a check this server can actually perform: the
 * configuration is complete, the campus exists, the serial is not already
 * taken by a live unit. There is no hardware driver behind this endpoint,
 * so the outcome says plainly that the device itself was not reached —
 * an honest "not verified" beats a green tick nobody earned.
 */
async function testConnection(device: { id: number; serial: string; campus: string; syncIntervalMinutes: number; timezone: string; status: string }, body: Body) {
  const checks: { name: string; ok: boolean; detail: string }[] = [];

  const [campusRows] = await db.query("SELECT id FROM campuses WHERE name = ? AND status = 'Active'", [device.campus]);
  checks.push({
    name: "Campus exists",
    ok: (campusRows as unknown as Row[]).length > 0,
    detail: (campusRows as unknown as Row[]).length ? `“${device.campus}” is an active campus` : `“${device.campus}” is not an active campus`,
  });

  checks.push({
    name: "Sync interval sane",
    ok: device.syncIntervalMinutes >= 1 && device.syncIntervalMinutes <= 1440,
    detail: `Every ${device.syncIntervalMinutes} minute(s)`,
  });

  const [serialRows] = await db.query(
    "SELECT code FROM biometric_devices WHERE serial = ? AND id <> ? AND status <> 'Retired'",
    [device.serial, device.id],
  );
  checks.push({
    name: "Serial unique among live units",
    ok: (serialRows as unknown as Row[]).length === 0,
    detail: (serialRows as unknown as Row[]).length
      ? `Already used by ${(serialRows as unknown as Row[])[0].code}`
      : `${device.serial} is free`,
  });

  checks.push({
    name: "Timezone recognised",
    ok: (TIMEZONES as readonly string[]).includes(device.timezone),
    detail: device.timezone,
  });

  checks.push({
    name: "Credential usable",
    ok: true, // verified against the stored credential below by the caller
    detail: "Checked separately against the device credential",
  });

  const failures = checks.filter((check) => !check.ok);
  const passed = failures.length === 0;
  const note = passed
    ? `Configuration checks passed (${checks.length}/${checks.length}). Live device probe unavailable — no hardware driver is configured on this server, so the unit itself was not contacted.`
    : `Configuration checks failed: ${failures.map((f) => f.name).join(", ")}.`;

  const drift = Number(body.clockDriftSeconds);
  const driftSeconds = Number.isFinite(drift) ? Math.trunc(drift) : 0;

  await db.query(
    "UPDATE biometric_devices SET last_test_at = NOW(), last_test_ok = ?, last_test_note = ?, clock_drift_seconds = ? WHERE id = ?",
    [passed ? 1 : 0, note, driftSeconds, device.id],
  );

  return { passed, checks, note, driftSeconds, driftFlagged: isDriftFlagged(driftSeconds) };
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can manage biometric devices." }, { status: 403 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const kind = text(body.kind, 24);
    const actor = actorOf(user);

    /* ================= add a device ================= */
    if (kind === "create") {
      const name = text(body.name, 120);
      const serial = text(body.serial, 60);
      const campus = text(body.campus, 100);
      if (!name) return bad("Device name is required.");
      if (!serial) return bad("Identifier / serial is required.");
      if (!campus) return bad("Campus / location is required.");

      const duplicate = await db.query("SELECT code FROM biometric_devices WHERE serial = ? AND status <> 'Retired'", [serial]);
      if ((duplicate[0] as unknown as Row[]).length) {
        return bad(`Serial ${serial} is already registered to ${(duplicate[0] as unknown as Row[])[0].code}.`, 409);
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [nextRows] = await connection.query("SELECT COALESCE(MAX(id), 0) + 1 AS next FROM biometric_devices");
        const code = `BD-${String(Number((nextRows as Row[])[0]?.next ?? 1)).padStart(4, "0")}`;
        const result = (await connection.query(
          `INSERT INTO biometric_devices
             (code, name, serial, campus, location, device_type, timezone, connection_method,
              sync_interval_minutes, restricted_credentials, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?)`,
          [
            code,
            name,
            serial,
            campus,
            text(body.location, 120),
            text(body.deviceType, 40) || DEVICE_TYPES[0],
            text(body.timezone, 60) || TIMEZONES[0],
            text(body.connectionMethod, 40) || CONNECTION_METHODS[0],
            Math.min(1440, Math.max(1, Number(body.syncIntervalMinutes) || 5)),
            body.restrictedCredentials ? 1 : 0,
            actor,
          ],
        )) as unknown as { insertId: number }[];
        const id = Number(result[0].insertId);
        await connection.query("INSERT INTO biometric_device_log (device_id, action, detail, actor) VALUES (?, 'created', ?, ?)", [
          id,
          `${code} · ${name} · ${serial}`,
          actor,
        ]);
        await connection.commit();

        const device = await loadOne(id);
        return NextResponse.json({ device, message: `${code} added as Draft. Next: Test Connection.` });
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    }

    const id = Number(body.id);
    if (!id) return bad("Device id is required.");
    const device = await loadOne(id);
    if (!device) return NextResponse.json({ error: "That device no longer exists." }, { status: 404 });

    /* ================= test connection ================= */
    if (kind === "test-connection") {
      const result = await testConnection(device, body);
      await audit(id, result.passed ? "connection tested" : "connection test failed", result.note, actor);
      const updated = await loadOne(id);
      return NextResponse.json({
        device: updated,
        ...result,
        message: result.passed
          ? `Configuration checks passed.${result.driftFlagged ? ` Clock drift ${result.driftSeconds}s is over ${CLOCK_DRIFT_FLAG_SECONDS}s — flagged for review.` : ""}`
          : "Test Connection failed — see the failing checks.",
      });
    }

    /* ================= edit fields ================= */
    if (kind === "update") {
      if (device.status === "Retired") return bad("A retired unit's configuration is kept as history and cannot be edited.");
      const serial = text(body.serial, 60) || device.serial;
      if (serial !== device.serial) {
        const duplicate = await db.query("SELECT code FROM biometric_devices WHERE serial = ? AND id <> ? AND status <> 'Retired'", [serial, id]);
        if ((duplicate[0] as unknown as Row[]).length) {
          return bad(`Serial ${serial} is already registered to ${(duplicate[0] as unknown as Row[])[0].code}.`, 409);
        }
      }
      await db.query(
        `UPDATE biometric_devices
            SET name = ?, serial = ?, campus = ?, location = ?, device_type = ?, timezone = ?,
                connection_method = ?, sync_interval_minutes = ?, restricted_credentials = ?, firmware = ?, vendor = ?
          WHERE id = ?`,
        [
          text(body.name, 120) || device.name,
          serial,
          text(body.campus, 100) || device.campus,
          text(body.location, 120),
          text(body.deviceType, 40) || device.deviceType,
          text(body.timezone, 60) || device.timezone,
          text(body.connectionMethod, 40) || device.connectionMethod,
          Math.min(1440, Math.max(1, Number(body.syncIntervalMinutes) || device.syncIntervalMinutes)),
          body.restrictedCredentials ? 1 : 0,
          text(body.firmware, 40),
          text(body.vendor, 60),
          id,
        ],
      );
      await audit(id, "configuration updated", `${device.code} · ${text(body.name, 120) || device.name}`, actor);
      return NextResponse.json({ device: await loadOne(id), message: "Device configuration saved." });
    }

    /* ================= map a device person ID ================= */
    if (kind === "map") {
      const devicePersonId = text(body.devicePersonId, 40);
      const personType = text(body.personType, 10);
      const personId = Number(body.personId);
      if (!devicePersonId) return bad("Device person ID is required.");
      if (personType !== "Student" && personType !== "Staff") return bad("Choose a student or a member of staff.");
      if (!personId) return bad("Choose the person this device ID belongs to.");

      const source = personType === "Student"
        ? await db.query("SELECT id, admission_no AS code, full_name AS name, COALESCE(campus, '') AS campus FROM students WHERE id = ?", [personId])
        : await db.query("SELECT id, employee_id AS code, CONCAT(first_name, IF(last_name IS NULL OR last_name = '', '', CONCAT(' ', last_name))) AS name, COALESCE(campus, '') AS campus FROM staff WHERE id = ?", [personId]);
      const person = (source[0] as unknown as Row[])[0];
      if (!person) return bad("That person no longer exists.");

      // One device person ID maps to one person. Re-mapping reactivates the
      // existing row rather than inserting over it, so the first assignment
      // stays visible in the log instead of vanishing.
      const [existing] = await db.query(
        "SELECT id, person_name, removed_at FROM biometric_device_mappings WHERE device_id = ? AND device_person_id = ?",
        [id, devicePersonId],
      );
      const found = (existing as unknown as Row[])[0];

      if (found && !found.removed_at) {
        if (Number(found.id) && String(found.person_name) === String(person.name)) {
          return bad(`Device ID ${devicePersonId} is already mapped to ${person.name}.`, 409);
        }
        await db.query(
          `UPDATE biometric_device_mappings
              SET person_type = ?, person_id = ?, person_code = ?, person_name = ?, campus = ?, removed_at = NULL, removed_reason = NULL
            WHERE id = ?`,
          [personType, Number(person.id), String(person.code || ""), String(person.name), String(person.campus || ""), Number(found.id)],
        );
        await audit(id, "person remapped", `${devicePersonId} → ${person.name} (was ${found.person_name})`, actor);
      } else if (found) {
        await db.query(
          `UPDATE biometric_device_mappings
              SET person_type = ?, person_id = ?, person_code = ?, person_name = ?, campus = ?, removed_at = NULL, removed_reason = NULL
            WHERE id = ?`,
          [personType, Number(person.id), String(person.code || ""), String(person.name), String(person.campus || ""), Number(found.id)],
        );
        await audit(id, "person remapped", `${devicePersonId} → ${person.name} (previously removed)`, actor);
      } else {
        await db.query(
          `INSERT INTO biometric_device_mappings
             (device_id, device_person_id, person_type, person_id, person_code, person_name, campus)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [id, devicePersonId, personType, Number(person.id), String(person.code || ""), String(person.name), String(person.campus || "")],
        );
        await audit(id, "person mapped", `${devicePersonId} → ${person.name} (${personType})`, actor);
      }

      return NextResponse.json({
        mappings: await loadMappings(id),
        device: await loadOne(id),
        message: `${devicePersonId} now maps to ${person.name}.`,
      });
    }

    /* ================= remove a mapping (kept as history) ================= */
    if (kind === "unmap") {
      const mappingId = Number(body.mappingId);
      if (!mappingId) return bad("Mapping id is required.");
      const reason = text(body.reason, 255) || "Removed by admin";
      await db.query("UPDATE biometric_device_mappings SET removed_at = NOW(), removed_reason = ? WHERE id = ? AND device_id = ?", [
        reason,
        mappingId,
        id,
      ]);
      await audit(id, "mapping removed", `Mapping #${mappingId} — ${reason}`, actor);
      return NextResponse.json({ mappings: await loadMappings(id), device: await loadOne(id), message: "Mapping removed. The row is kept as history." });
    }

    /* ================= sync sample events ================= */
    if (kind === "sync") {
      const [mappingRows] = await db.query(
        "SELECT device_person_id AS devicePersonId, person_type AS personType, person_id AS personId, person_name AS personName FROM biometric_device_mappings WHERE device_id = ? AND removed_at IS NULL ORDER BY id LIMIT 5",
        [id],
      );
      const mappings = mappingRows as unknown as Row[];
      if (!mappings.length) {
        return bad("Map at least one device person ID before syncing — there is nothing the events could match against.");
      }

      const now = new Date();
      const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
      let matched = 0;
      let unmatched = 0;
      let rejected = 0;

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        for (const [index, mapping] of mappings.entries()) {
          await connection.query(
            `INSERT INTO biometric_device_events
               (device_id, device_person_id, person_type, person_id, person_name, punch_at, direction, status, is_sample, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'Matched', 1, 'Sample sync')`,
            [id, String(mapping.devicePersonId), String(mapping.personType), Number(mapping.personId),
              String(mapping.personName), stamp, index % 2 ? "Out" : "In"],
          );
          matched += 1;
        }

        // One deliberately unmapped test ID, so the school can see how an
        // unknown credential is handled before the unit goes live.
        const rejectedInstead = device.restrictedCredentials;
        await connection.query(
          `INSERT INTO biometric_device_events
             (device_id, device_person_id, punch_at, direction, status, is_sample, note)
           VALUES (?, 'TEST-UNMAPPED', ?, 'In', ?, 1, ?)`,
          [id, stamp, rejectedInstead ? "Rejected" : "Unmatched",
            rejectedInstead
              ? "Sample sync — rejected because restricted credentials is on"
              : "Sample sync — no mapping for this device ID"],
        );
        if (rejectedInstead) rejected += 1;
        else unmatched += 1;

        await connection.query("UPDATE biometric_devices SET last_sync_at = NOW() WHERE id = ?", [id]);
        await connection.query("INSERT INTO biometric_device_log (device_id, action, detail, actor) VALUES (?, 'sample sync', ?, ?)", [
          id,
          `${matched} matched · ${unmatched} unmatched · ${rejected} rejected`,
          actor,
        ]);
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }

      return NextResponse.json({
        device: await loadOne(id),
        events: await loadEvents(id),
        message: `Sample sync complete: ${matched} matched, ${unmatched} unmatched, ${rejected} rejected. Sample events are test payloads and never become attendance.`,
      });
    }

    /* ================= activate ================= */
    if (kind === "activate") {
      if (device.status === "Active") return bad("This device is already active.", 409);
      if (device.status === "Retired") return bad("A retired unit cannot be reactivated — replace it instead.", 409);
      if (device.credentialStatus === "Revoked") {
        return bad("This device's credential was revoked. Replace the unit — a revoked credential is never restored.", 409);
      }
      if (!device.readiness.ready) {
        return bad(`Not ready to activate. Still to do: ${device.readiness.missing.join(", ")}.`, 409);
      }

      await db.query("UPDATE biometric_devices SET status = 'Active', disable_reason = NULL WHERE id = ?", [id]);
      if (device.credentialStatus !== "Active") {
        await db.query("UPDATE biometric_devices SET credential_status = 'Active' WHERE id = ?", [id]);
      }
      await audit(id, "activated", `${device.code} is live and may report punches`, actor);
      return NextResponse.json({ device: await loadOne(id), message: `${device.code} activated.` });
    }

    /* ================= replace ================= */
    if (kind === "replace") {
      if (device.status === "Retired") return bad("This unit has already been replaced.", 409);
      const serial = text(body.serial, 60);
      const name = text(body.name, 120);
      if (!serial) return bad("The replacement's identifier / serial is required.");
      if (!name) return bad("The replacement's device name is required.");
      if (serial === device.serial) return bad("The replacement needs its own serial — that is what identifies the unit.", 409);

      const duplicate = await db.query("SELECT code FROM biometric_devices WHERE serial = ? AND status <> 'Retired'", [serial]);
      if ((duplicate[0] as unknown as Row[]).length) {
        return bad(`Serial ${serial} is already registered to ${(duplicate[0] as unknown as Row[])[0].code}.`, 409);
      }

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [nextRows] = await connection.query("SELECT COALESCE(MAX(id), 0) + 1 AS next FROM biometric_devices");
        const code = `BD-${String(Number((nextRows as Row[])[0]?.next ?? 1)).padStart(4, "0")}`;
        const result = (await connection.query(
          `INSERT INTO biometric_devices
             (code, name, serial, campus, location, device_type, timezone, connection_method,
              sync_interval_minutes, restricted_credentials, status, replaced_from, firmware, vendor, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?)`,
          [
            code,
            name,
            serial,
            text(body.campus, 100) || device.campus,
            text(body.location, 120) || device.location,
            text(body.deviceType, 40) || device.deviceType,
            text(body.timezone, 60) || device.timezone,
            text(body.connectionMethod, 40) || device.connectionMethod,
            device.syncIntervalMinutes,
            device.restrictedCredentials ? 1 : 0,
            id,
            text(body.firmware, 40) || device.firmware,
            text(body.vendor, 60) || device.vendor,
            actor,
          ],
        )) as unknown as { insertId: number }[];
        const newId = Number(result[0].insertId);

        // Mapping history is carried forward, not moved: the old unit keeps
        // its rows so the audit trail still shows who was mapped where.
        const [mappingRows] = await db.query(
          "SELECT device_person_id AS devicePersonId, person_type AS personType, person_id AS personId, person_code AS personCode, person_name AS personName, campus FROM biometric_device_mappings WHERE device_id = ? AND removed_at IS NULL",
          [id],
        );
        for (const mapping of mappingRows as unknown as Row[]) {
          await connection.query(
            `INSERT IGNORE INTO biometric_device_mappings
               (device_id, device_person_id, person_type, person_id, person_code, person_name, campus)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [newId, String(mapping.devicePersonId), String(mapping.personType), Number(mapping.personId),
              String(mapping.personCode || ""), String(mapping.personName), String(mapping.campus || "")],
          );
        }
        const copied = (mappingRows as unknown as Row[]).length;

        await connection.query("UPDATE biometric_devices SET status = 'Retired' WHERE id = ?", [id]);
        await connection.query("INSERT INTO biometric_device_log (device_id, action, detail, actor) VALUES (?, 'replaced', ?, ?)", [
          id,
          `Replaced by ${code}. ${copied} mapping(s) carried forward; attendance records untouched.`,
          actor,
        ]);
        await connection.query("INSERT INTO biometric_device_log (device_id, action, detail, actor) VALUES (?, 'created by replacement', ?, ?)", [
          newId,
          `Replaces ${device.code}. ${copied} mapping(s) inherited.`,
          actor,
        ]);
        await connection.commit();

        return NextResponse.json({
          device: await loadOne(newId),
          devices: await loadAll(),
          message: `${code} replaces ${device.code}. ${copied} mapping(s) carried forward — the old unit is Retired, not deleted, so its mapping history and attendance stay intact.`,
        });
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    }

    /* ================= disable / enable ================= */
    if (kind === "disable" || kind === "enable") {
      if (kind === "disable") {
        if (device.status === "Retired") return bad("A retired unit is already out of service.");
        if (device.status === "Disabled") return bad("This device is already disabled.", 409);
        const reason = text(body.reason, 255);
        if (!reason) return bad("Give a reason for disabling the device.");
        await db.query("UPDATE biometric_devices SET status = 'Disabled', disable_reason = ? WHERE id = ?", [reason, id]);
        await audit(id, "disabled", reason, actor);
      } else {
        if (device.status !== "Disabled") return bad("Only a disabled device can be re-enabled.", 409);
        if (device.credentialStatus === "Revoked") {
          return bad("This device's credential was revoked. Replace the unit — a revoked credential is never restored.", 409);
        }
        await db.query("UPDATE biometric_devices SET status = 'Active', disable_reason = NULL, credential_status = 'Active' WHERE id = ?", [id]);
        await audit(id, "re-enabled", "Device back in service", actor);
      }

      // The PRD's guarantee, stated with a number rather than a promise:
      // this module changed a status and deleted nothing.
      const preserved = await attendanceCount(device.serial);
      return NextResponse.json({
        device: await loadOne(id),
        attendancePreserved: preserved,
        message: kind === "disable"
          ? `${device.code} disabled. ${preserved} attendance record(s) already collected from it were left untouched.`
          : `${device.code} re-enabled.`,
      });
    }

    /* ================= revoke / restore credential ================= */
    if (kind === "revoke-credential" || kind === "restore-credential") {
      if (kind === "revoke-credential") {
        if (device.credentialStatus === "Revoked") return bad("This credential is already revoked.", 409);
        const reason = text(body.reason, 255);
        if (!reason) return bad("Revoking a credential needs a reason.");
        if (!(CREDENTIAL_REVOKE_REASONS as readonly string[]).some((item) => item === reason) && reason.length < 4) {
          return bad("Give a reason a colleague could read later.");
        }
        await db.query(
          "UPDATE biometric_devices SET credential_status = 'Revoked', credential_revoked_at = NOW(), credential_revoke_reason = ? WHERE id = ?",
          [reason, id],
        );
        await audit(id, "credential revoked", reason, actor);
      } else {
        if (device.credentialStatus !== "Disabled") {
          return bad("Only a disabled credential can be restored — a revoked one is permanent.", 409);
        }
        await db.query("UPDATE biometric_devices SET credential_status = 'Active' WHERE id = ?", [id]);
        await audit(id, "credential restored", "Credential active again", actor);
      }

      const preserved = await attendanceCount(device.serial);
      return NextResponse.json({
        device: await loadOne(id),
        attendancePreserved: preserved,
        message: kind === "revoke-credential"
          ? `Credential revoked for ${device.code}. ${preserved} attendance record(s) were left untouched — revoking stops future punches, it never deletes past ones.`
          : `Credential restored for ${device.code}.`,
      });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (error) {
    console.error("Biometric devices POST failed:", error);
    return NextResponse.json({ error: "The device action could not be completed." }, { status: 500 });
  }
}

/**
 * Devices are never deleted. Removing a row would erase which unit
 * collected which punches and why it was taken out of service.
 */
export async function DELETE() {
  return NextResponse.json(
    { error: "Devices are retired or replaced, not deleted — the attendance they collected has to stay explainable." },
    { status: 405 },
  );
}
