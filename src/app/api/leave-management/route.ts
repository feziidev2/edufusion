import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { campusScope } from "@/lib/campus-scope";

const applicantTypes = ["Student", "Staff", "Parent"];
const leaveTypes = ["Sick", "Casual", "Annual", "Emergency", "Other"];
const dayParts = ["Full Day", "Half Day"];
const clean = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const idOf = (value: unknown) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const staffOnly = new URL(request.url).searchParams.get("applicantType") === "Staff";
    const scope = campusScope(request, "campus");
    const [rows] = await db.query(
      `SELECT id,applicant_type AS applicantType,applicant_name AS applicantName,applicant_ref AS applicantRef,campus,leave_type AS leaveType,
              day_part AS dayPart,DATE_FORMAT(from_date,'%Y-%m-%d') AS fromDate,DATE_FORMAT(to_date,'%Y-%m-%d') AS toDate,reason,status,
              decision_note AS decisionNote,decided_by AS decidedBy,created_by AS createdBy,
              DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s') AS createdAt,DATE_FORMAT(decided_at,'%Y-%m-%dT%H:%i:%s') AS decidedAt
       FROM leave_applications WHERE 1=1 ${scope.sql ? `AND ${scope.sql}` : ""} ${staffOnly ? "AND applicant_type='Staff'" : ""}
       ORDER BY FIELD(status,'Pending','Approved','Rejected','Cancelled'), from_date DESC, id DESC LIMIT 300`,
      scope.values,
    );
    const leaves = rows as { status: string; dayPart: string; fromDate: string; toDate: string }[];
    const today = new Date().toISOString().slice(0, 10);
    const stats = {
      total: leaves.length,
      pending: leaves.filter((row) => row.status === "Pending").length,
      approved: leaves.filter((row) => row.status === "Approved").length,
      rejected: leaves.filter((row) => row.status === "Rejected").length,
      onLeaveToday: leaves.filter((row) => row.status === "Approved" && row.fromDate <= today && row.toDate >= today).length,
    };
    const campusSql = campusScope(request, "name");
    const [campuses] = await db.query(`SELECT name FROM campuses WHERE status='Active' ${campusSql.sql ? `AND ${campusSql.sql}` : ""} ORDER BY name`, campusSql.values);
    return NextResponse.json({ leaves, stats, campuses: (campuses as { name: string }[]).map((row) => row.name), canManage: user.role === "admin", userName: user.name ?? user.email ?? "User" });
  } catch (error) {
    console.error("Leave management load failed:", error);
    return NextResponse.json({ error: "Leave applications could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  const action = clean(body.action, 30);
  const staffOnly = new URL(request.url).searchParams.get("applicantType") === "Staff";
  const actor = user.name ?? user.email ?? "User";
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    if (action === "create") {
      const applicantType = clean(body.applicantType, 20), applicantName = clean(body.applicantName, 160), applicantRef = clean(body.applicantRef, 60);
      if (staffOnly && applicantType !== "Staff") throw new Error("Choose Staff as the applicant type for this HR queue.");
      const campus = clean(body.campus, 100), leaveType = clean(body.leaveType, 20), dayPart = clean(body.dayPart, 20);
      const fromDate = clean(body.fromDate, 10), toDate = clean(body.toDate, 10), reason = clean(body.reason, 1000);
      if (!applicantTypes.includes(applicantType) || !applicantName || !campus || !leaveTypes.includes(leaveType) || !dayParts.includes(dayPart) || !reason)
        throw new Error("Complete every required field: applicant, campus, leave type, day part and reason.");
      if (!isDate(fromDate) || !isDate(toDate) || toDate < fromDate) throw new Error("Choose a valid from and to date (to date cannot be before from date).");
      if (dayPart === "Half Day" && fromDate !== toDate) throw new Error("A half-day leave must start and end on the same date.");
      const [campuses] = await connection.query("SELECT id FROM campuses WHERE name=? AND status='Active'", [campus]);
      if (!(campuses as unknown[]).length) throw new Error("Choose an active campus.");
      if (applicantRef) {
        const [overlap] = await connection.query(
          "SELECT id FROM leave_applications WHERE applicant_ref=? AND status IN ('Pending','Approved') AND from_date<=? AND to_date>=? LIMIT 1",
          [applicantRef, toDate, fromDate],
        );
        if ((overlap as unknown[]).length) throw new Error("This applicant already has a pending or approved leave in these dates.");
      }
      const [result] = await connection.query(
        "INSERT INTO leave_applications (applicant_type,applicant_name,applicant_ref,campus,leave_type,day_part,from_date,to_date,reason,status,created_by) VALUES (?,?,?,?,?,?,?,?,?,'Pending',?)",
        [applicantType, applicantName, applicantRef || null, campus, leaveType, dayPart, fromDate, toDate, reason, actor],
      );
      await connection.commit();
      return NextResponse.json({ ok: true, id: (result as { insertId: number }).insertId, days: dayCount(fromDate, toDate) });
    }

    const id = idOf(body.id);
    if (!id) throw new Error("Choose a leave application.");
    const scope = campusScope(request, "campus");
    const [rows] = await connection.query(`SELECT id,status,created_by AS createdBy FROM leave_applications WHERE id=? ${scope.sql ? `AND ${scope.sql}` : ""} ${staffOnly ? "AND applicant_type='Staff'" : ""} FOR UPDATE`, [id, ...scope.values]);
    const row = (rows as { id: number; status: string; createdBy: string }[])[0];
    if (!row) throw new Error("Leave application not found.");

    if (action === "decide") {
      if (user.role !== "admin") throw new Error("Only an administrator can approve or reject leave.");
      const decision = clean(body.decision, 20), note = clean(body.note, 500);
      if (!["Approved", "Rejected"].includes(decision)) throw new Error("Choose Approve or Reject.");
      if (row.status !== "Pending") throw new Error(`This leave is already ${row.status.toLowerCase()}.`);
      await connection.query("UPDATE leave_applications SET status=?,decision_note=?,decided_by=?,decided_at=NOW() WHERE id=?", [decision, note || null, actor, id]);
    } else if (action === "cancel") {
      if (user.role !== "admin" && row.createdBy !== actor) throw new Error("You can only cancel leave you applied for.");
      if (!["Pending", "Approved"].includes(row.status)) throw new Error("Only pending or approved leave can be cancelled.");
      await connection.query("UPDATE leave_applications SET status='Cancelled',decided_by=?,decided_at=NOW() WHERE id=?", [actor, id]);
    } else {
      throw new Error("Unknown action.");
    }
    await connection.commit();
    return NextResponse.json({ ok: true });
  } catch (error) {
    await connection.rollback();
    const message = error instanceof Error ? error.message : "Leave request could not be saved.";
    const known = /^(Complete|Choose|A half|This applicant|Leave application|Only|You can|This leave|Unknown)/.test(message);
    if (!known) console.error("Leave management save failed:", error);
    return NextResponse.json({ error: known ? message : "Leave request could not be saved." }, { status: known ? 400 : 500 });
  } finally {
    connection.release();
  }
}
