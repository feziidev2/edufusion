import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { Pool, PoolConnection } from "mysql2/promise";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/session";
import { campusFromCookie } from "@/lib/campus-scope";
import { calculate, type StaffRow } from "@/lib/staff-attendance-review";
import { staffSheet } from "@/lib/staff-attendance-sheet";

const policies = ["Morning (08:00 - 16:00)", "Afternoon (12:00 - 20:00)"];
export const attendanceFingerprint = (row: StaffRow, policy: string) => createHash("sha256")
  .update(JSON.stringify([row.staffId,row.campus,row.shift,row.checkIn,row.checkOut,row.breakMinutes,row.manualStatus,row.manualReason,row.scanCount,policy])).digest("hex");

export async function reviewSheet(connection: Pool | PoolConnection, rows: StaffRow[], date: string, policy: string) {
  const [saved] = await connection.query(`SELECT staff_id, fingerprint,
    DATE_FORMAT(finalized_at,'%Y-%m-%dT%H:%i:%sZ') AS finalizedAt,
    DATE_FORMAT(approved_at,'%Y-%m-%dT%H:%i:%sZ') AS approvedAt, approved_by AS approvedBy
    FROM staff_attendance_reviews WHERE attendance_date=? AND policy=?`, [date,policy]);
  const map=new Map((saved as {staff_id:number;fingerprint:string;finalizedAt:string;approvedAt:string|null;approvedBy:string|null}[]).map(r=>[r.staff_id,r]));
  return rows.map(row=>{
    const state=map.get(row.staffId!);
    const valid=state?.fingerprint===attendanceFingerprint(row,policy);
    return {...row,finalizedAt:valid?state.finalizedAt:null,approvedAt:valid?state.approvedAt:null,approvedBy:valid?state.approvedBy:null};
  });
}

export async function transitionReview(request: Request, user: SessionUser) {
  const body=await request.json().catch(()=>null);
  if(!body || !["finalize","approve"].includes(body.action) || !policies.includes(body.policy) ||
    typeof body.department!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date || "") ||
    Number.isNaN(Date.parse(body.date+"T00:00:00Z")))
    return NextResponse.json({error:"Choose a valid attendance date, department and shift policy."},{status:400});
  const connection=await db.getConnection();
  try {
    await connection.beginTransaction();
    const campus=campusFromCookie(request);
    // Serialize manual edits and HR transitions for the selected staff.
    await connection.query(`SELECT s.id FROM staff s LEFT JOIN departments d ON d.id=s.department_id
      WHERE s.status IN ('Active','Probation','On Leave') ${campus?"AND s.campus=?":""}
      ${body.department!=="All Departments"?"AND COALESCE(d.name,'Unassigned')=?":""} ORDER BY s.id FOR UPDATE`,
      [...(campus?[campus]:[]),...(body.department!=="All Departments"?[body.department]:[])]);
    const sheet=await staffSheet(connection,body.date,user,campus);
    const rows=(await reviewSheet(connection,sheet,body.date,body.policy))
      .filter(r=>body.department==="All Departments"||r.department===body.department);
    if(!rows.length) {
      await connection.rollback();
      return NextResponse.json({error:"Load staff attendance before finalizing."},{status:400});
    }
    const unresolved=rows.filter(r=>calculate(r,body.policy,body.date).needsReview);
    if(unresolved.length) {
      await connection.rollback();
      return NextResponse.json({error:`${unresolved.length} staff record(s) still need review. Complete attendance or correct missing punches.`,pending:unresolved.map(r=>r.name)},{status:409});
    }
    if(body.action==="approve"&&rows.some(r=>!r.finalizedAt)) {
      await connection.rollback();
      return NextResponse.json({error:"Attendance has changed or is not finalized. Finalize the current sheet first."},{status:409});
    }
    for(const row of rows) {
      const fingerprint=attendanceFingerprint(row,body.policy);
      if(body.action==="finalize") {
        // Repeated finalization preserves any approval of an unchanged record.
        if(row.finalizedAt) continue;
        await connection.query(`INSERT INTO staff_attendance_reviews
          (staff_id,attendance_date,policy,fingerprint,finalized_at,finalized_by)
          VALUES (?,?,?,?,UTC_TIMESTAMP(),?) ON DUPLICATE KEY UPDATE fingerprint=VALUES(fingerprint),
          finalized_at=UTC_TIMESTAMP(),finalized_by=VALUES(finalized_by),approved_at=NULL,approved_by=NULL`,
          [row.staffId,body.date,body.policy,fingerprint,user.name]);
      } else {
        if(row.approvedAt) continue;
        const result=calculate(row,body.policy,body.date);
        const start=body.policy===policies[1]?"12:00:00":"08:00:00";
        const end=body.policy===policies[1]?"20:00:00":"16:00:00";
        await connection.query(`INSERT INTO attendance_units
          (person_type,person_id,person_name,person_code,campus,department_name,unit_date,unit_no,unit_label,start_time,end_time,planned_minutes)
          SELECT 'Staff',?,?,?,?,?,?,1,'Daily',?,?,480 WHERE NOT EXISTS
          (SELECT 1 FROM attendance_units WHERE person_type='Staff' AND person_id=? AND unit_date=? AND unit_no=1)`,
          [row.staffId,row.name,row.id,row.campus,row.department,body.date,start,end,row.staffId,body.date]);
        const [units]=await connection.query(`SELECT id FROM attendance_units WHERE person_type='Staff'
          AND person_id=? AND unit_date=? AND unit_no=1 ORDER BY id LIMIT 1`,[row.staffId,body.date]);
        const unitId=(units as {id:number}[])[0].id;
        const source=row.manualStatus?"Manual":row.scanSource?.includes("Biometric")?"Biometric":"Barcode";
        await connection.query(`INSERT INTO attendance_records
          (unit_id,person_type,person_id,person_name,person_code,campus,department_name,unit_date,unit_no,unit_label,
          status,source,source_detail,late_minutes,worked_minutes,remark,is_finalized,finalized_at,finalized_by,marked_by)
          VALUES (?,'Staff',?,?,?,?,?,?,1,'Daily',?,?, 'HR approved staff attendance',?,?,?,1,NOW(),?,?)
          ON DUPLICATE KEY UPDATE status=VALUES(status),source=VALUES(source),late_minutes=VALUES(late_minutes),
          worked_minutes=VALUES(worked_minutes),remark=VALUES(remark),is_finalized=1,finalized_at=NOW(),finalized_by=VALUES(finalized_by)`,
          [unitId,row.staffId,row.name,row.id,row.campus,row.department,body.date,result.status,source,
            result.lateMinutes,result.workedMinutes,(row.manualReason||"").slice(0,255),user.name,user.name]);
        await connection.query(`UPDATE staff_attendance_reviews SET approved_at=UTC_TIMESTAMP(),approved_by=?
          WHERE staff_id=? AND attendance_date=? AND policy=?`,[user.name,row.staffId,body.date,body.policy]);
      }
      await connection.query(`INSERT INTO staff_attendance_review_events
        (staff_id,attendance_date,policy,action,actor,fingerprint) VALUES (?,?,?,?,?,?)`,
        [row.staffId,body.date,body.policy,body.action,user.name,fingerprint]);
    }
    await connection.commit();
    return NextResponse.json({ok:true});
  } catch(error) {
    await connection.rollback();
    console.error("Staff attendance review failed:",error);
    return NextResponse.json({error:"Staff attendance review could not be saved. Please retry."},{status:500});
  } finally { connection.release(); }
}
