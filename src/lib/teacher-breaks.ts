import type { Pool, PoolConnection } from "mysql2/promise";
type Row = Record<string, unknown>;
export class BreakConflict extends Error {}
export async function breakSummary(connection: Pool | PoolConnection, staffId: number, date: string) {
  const [result] = await connection.query("SELECT id,DATE_FORMAT(started_at,'%Y-%m-%dT%H:%i:%sZ') AS startedAt,DATE_FORMAT(ended_at,'%Y-%m-%dT%H:%i:%sZ') AS endedAt,GREATEST(0,TIMESTAMPDIFF(SECOND,started_at,COALESCE(ended_at,UTC_TIMESTAMP()))) AS seconds FROM staff_break_sessions WHERE staff_id=? AND attendance_date=? ORDER BY id", [staffId,date]);
  const breaks = (result as Row[]).map((r) => ({ id:Number(r.id),startedAt:String(r.startedAt),endedAt:r.endedAt ? String(r.endedAt) : null,seconds:Number(r.seconds) }));
  return { breaks, activeBreak:breaks.find((b) => !b.endedAt) || null };
}

/** Caller holds the staff row lock in a transaction, shared with manual attendance edits. */
export async function changeBreak(connection: PoolConnection, staffId: number, date: string, action: "break-start" | "break-end", actor: string) {
  const [logs] = await connection.query("SELECT id,check_in,check_out,break_minutes FROM staff_manual_attendance_log WHERE staff_id=? AND attendance_date=? ORDER BY id DESC LIMIT 1 FOR UPDATE",[staffId,date]);
  const log = (logs as Row[])[0];
  if (!log?.check_in || log.check_out) throw new BreakConflict("Breaks are available only after check-in and before check-out.");
  const [openRows] = await connection.query("SELECT id,DATE_FORMAT(attendance_date,'%Y-%m-%d') AS day FROM staff_break_sessions WHERE staff_id=? AND ended_at IS NULL FOR UPDATE",[staffId]);
  const active = (openRows as Row[])[0];
  if (active && active.day !== date) throw new BreakConflict("An earlier day's break is still open. Please ask the office to review it.");
  if (action === "break-start") {
    if (active) throw new BreakConflict("Your break is already running.");
    await connection.query("INSERT INTO staff_break_sessions(staff_id,attendance_date,started_at,started_by) VALUES(?,?,UTC_TIMESTAMP(),?)",[staffId,date,actor]);
  } else {
    if (!active) {
      throw new BreakConflict("There is no running break to end.");
    }
    const before = await breakSummary(connection,staffId,date);
    const previousSeconds = before.breaks.filter((b) => b.endedAt).reduce((sum,b) => sum+b.seconds,0);
    const manualMinutes = Math.max(0,Number(log.break_minutes)-Math.floor(previousSeconds/60));
    await connection.query("UPDATE staff_break_sessions SET ended_at=UTC_TIMESTAMP(),ended_by=? WHERE id=?",[actor,active.id]);
    const after = await breakSummary(connection,staffId,date);
    const minutes = manualMinutes+Math.floor(after.breaks.reduce((sum,b)=>sum+b.seconds,0)/60);
    await connection.query("UPDATE staff_manual_attendance_log SET break_minutes=? WHERE id=?",[minutes,log.id]);
  }
}
