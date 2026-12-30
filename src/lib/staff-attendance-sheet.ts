import type { Pool, PoolConnection } from "mysql2/promise";
import type { SessionUser } from "@/lib/session";
import type { StaffRow } from "@/lib/staff-attendance-review";
export async function staffSheet(connection: Pool | PoolConnection, date: string, user: SessionUser, campus: string): Promise<StaffRow[]> {
    const [rows] = await connection.query(`SELECT s.id AS staffId,s.campus,s.shift,s.employee_id AS id,
      TRIM(CONCAT(s.first_name,' ',COALESCE(s.last_name,''))) AS name,
      COALESCE(d.name,'Unassigned') AS department,s.designation AS role,
      CASE WHEN ml.id IS NOT NULL THEN DATE_FORMAT(ml.check_in,'%H:%i:%s')
        ELSE COALESCE(LEAST(scans.checkIn,bio.checkIn),scans.checkIn,bio.checkIn) END AS checkIn,
      CASE WHEN ml.id IS NOT NULL THEN DATE_FORMAT(ml.check_out,'%H:%i:%s')
        ELSE COALESCE(GREATEST(scans.checkOut,bio.checkOut),scans.checkOut,bio.checkOut) END AS checkOut,
      COALESCE(scans.scanCount,0)+COALESCE(bio.scanCount,0) AS scanCount,
      CASE WHEN bio.scanCount>0 AND scans.scanCount>0 THEN 'Barcode / Biometric'
        WHEN bio.scanCount>0 THEN 'Biometric' WHEN scans.scanCount>0 THEN 'Barcode' ELSE '' END AS scanSource,
      ml.status AS manualStatus,ml.reason AS manualReason,ml.break_minutes AS breakMinutes,
      (?='admin' OR s.email=?) AS canMark
      FROM staff s LEFT JOIN departments d ON d.id=s.department_id
      LEFT JOIN (SELECT e.staff_id,e.campus,
        MIN(CASE WHEN e.event_type='Arrival' THEN DATE_FORMAT(e.scanned_at,'%H:%i:%s') END) AS checkIn,
        MAX(CASE WHEN e.event_type='Departure' THEN DATE_FORMAT(e.scanned_at,'%H:%i:%s') END) AS checkOut,
        COUNT(e.id) AS scanCount FROM staff_barcode_attendance_events e
        WHERE e.scanned_at>=? AND e.scanned_at<DATE_ADD(?,INTERVAL 1 DAY)
        GROUP BY e.staff_id,e.campus) scans ON scans.staff_id=s.id AND scans.campus=s.campus
      LEFT JOIN (SELECT p.person_id,p.campus,
        MIN(CASE WHEN p.direction='In' THEN DATE_FORMAT(p.punch_at,'%H:%i:%s') END) AS checkIn,
        MAX(CASE WHEN p.direction='Out' THEN DATE_FORMAT(p.punch_at,'%H:%i:%s') END) AS checkOut,
        COUNT(p.id) AS scanCount FROM attendance_punches p
        WHERE p.person_type='Staff' AND p.source='Biometric' AND p.quality='Accepted'
          AND p.punch_date=? GROUP BY p.person_id,p.campus) bio ON bio.person_id=s.id AND bio.campus=s.campus
      LEFT JOIN staff_manual_attendance_log ml ON ml.id=(
        SELECT MAX(entry.id) FROM staff_manual_attendance_log entry
        WHERE entry.staff_id=s.id AND entry.attendance_date=?)
      WHERE s.status IN ('Active','Probation','On Leave') ${campus ? "AND s.campus=?" : ""}
        AND NOT EXISTS (SELECT 1 FROM recycle_bin r WHERE r.record_type='staff'
          AND r.record_id=s.id AND r.restored_at IS NULL)
      ORDER BY s.first_name,s.last_name,s.id`,
    [user.role, user.email, date, date, date, date, ...(campus ? [campus] : [])]);

return (rows as StaffRow[]).map(row=>({...row,checkIn:row.checkIn || "",checkOut:row.checkOut || "",scanCount:Number(row.scanCount),breakMinutes:Number(row.breakMinutes)||0,exception:"Normal",note:row.manualReason||"",canMark:Boolean(row.canMark)}));
}
