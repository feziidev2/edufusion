import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const versions = await q("SELECT * FROM biometric_settings_versions ORDER BY created_at DESC, id DESC");
    return NextResponse.json({ options: { timezones: ["Asia/Karachi", "UTC"], shifts: ["Morning", "Evening", "Night"], checkinMappings: ["first-in", "last-in"], checkoutMappings: ["last-out", "first-out"], approvalRules: ["admin", "hr", "auto"] }, versions: (versions as Rows[number][]).map(mapVersion), userRole: user.role });
  } catch (err) {
    console.error("biometric settings GET failed", err);
    return NextResponse.json({ error: "The biometric attendance settings could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "save") {
      const deviceTimezone = text(body.deviceTimezone, 60) || "Asia/Karachi";
      const shiftName = text(body.shiftName, 60) || "Morning";
      const lateThreshold = Math.max(0, Number(body.lateThresholdMinutes) || 10);
      const dupWindow = Math.max(1, Number(body.duplicatePunchWindowSec) || 60);
      const checkinMapping = text(body.checkinMapping, 40) || "first-in";
      const checkoutMapping = text(body.checkoutMapping, 40) || "last-out";
      const offlineGrace = Math.max(0, Number(body.offlineGraceMinutes) || 30);
      const approvalRule = text(body.approvalRule, 40) || "admin";
      const rawEventsPreserved = body.rawEventsPreserved ? 1 : 0;
      const samplePunchResult = JSON.stringify(body.samplePunchResult || {});
      const [last] = (await q("SELECT version_no FROM biometric_settings_versions ORDER BY id DESC LIMIT 1", [])) as Rows[number][];
      const lastNo = (last as Rows[number])?.version_no || "BA-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `BA-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
      const [result] = await db.execute(
        `INSERT INTO biometric_settings_versions (version_no, device_timezone, shift_name, late_threshold_minutes, duplicate_punch_window_sec, checkin_mapping, checkout_mapping, offline_grace_minutes, approval_rule, raw_events_preserved, sample_punch_result, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, deviceTimezone, shiftName, lateThreshold, dupWindow, checkinMapping, checkoutMapping, offlineGrace, approvalRule, rawEventsPreserved, samplePunchResult, actor],
      );
      await audit(actor, "biometric version saved", versionNo);
      return NextResponse.json({ message: `Biometric settings version ${versionNo} saved as DRAFT.`, id: Number((result as { insertId: number }).insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM biometric_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE biometric_settings_versions SET is_active = 0");
        await connection.query("UPDATE biometric_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "biometric version activated", String(v.version_no));
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "simulate") {
      const punchTime = text(body.punchTime, 8) || "08:05";
      const threshold = Math.max(0, Number(body.lateThresholdMinutes) || 10);
      const shiftStart = text(body.shiftStart, 8) || "08:00";
      // compute late minutes
      const [sh, sm] = shiftStart.split(":").map(Number);
      const [ph, pm] = punchTime.split(":").map(Number);
      const late = (ph * 60 + pm) - (sh * 60 + sm);
      const lateMinutes = Math.max(0, late);
      const isLate = lateMinutes > threshold;
      const isDuplicate = Number(body.duplicateWindowSec) > 0 && Number(body.secondsSinceLastPunch) < Number(body.duplicateWindowSec);
      const result = { punchTime, shiftStart, lateMinutes, isLate, isDuplicate, verdict: isDuplicate ? "Duplicate punch — ignored" : isLate ? "Late" : "On time", rawEventPreserved: true };
      await audit(actor, "biometric simulate", JSON.stringify(result));
      return NextResponse.json({ preview: result });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("biometric settings POST failed", err);
    return NextResponse.json({ error: "The biometric attendance settings action could not be completed." }, { status: 500 });
  }
}

function mapVersion(v: Rows[number]) {
  let samplePunchResult: unknown = null;
  try { samplePunchResult = v.sample_punch_result ? JSON.parse(String(v.sample_punch_result)) : null; } catch { /* */ }
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    deviceTimezone: String(v.device_timezone || ""),
    shiftName: String(v.shift_name || ""),
    lateThresholdMinutes: Number(v.late_threshold_minutes) || 0,
    duplicatePunchWindowSec: Number(v.duplicate_punch_window_sec) || 0,
    checkinMapping: String(v.checkin_mapping || ""),
    checkoutMapping: String(v.checkout_mapping || ""),
    offlineGraceMinutes: Number(v.offline_grace_minutes) || 0,
    approvalRule: String(v.approval_rule || ""),
    rawEventsPreserved: Number(v.raw_events_preserved) === 1,
    samplePunchResult,
    isActive: Number(v.is_active) === 1,
    activatedBy: v.activated_by ? String(v.activated_by) : "",
    activatedAt: v.activated_at ? String(v.activated_at).slice(0, 19) : "",
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
