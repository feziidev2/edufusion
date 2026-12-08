import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { schoolReportDates } from "@/lib/report-format";

/**
 * Manage Student Behavior > Progress Tracking (PRD).
 *
 *   "Student/time range > behavior timeline > goal, assigned mentor,
 *    action plan, review date aur progress note add > follow-up >
 *    close/reopen. Improvement ko incident count ke saath context mein
 *    show karein; disputed record correction history rakhe."
 *
 * Contract:
 *  - plan = one goal/action plan per student, with mentor, review date,
 *    status (Active / Closed / Reopened / Completed).
 *  - follow-up notes + close/reopen all write behavior_progress_events.
 *  - disputed record corrections write behavior_progress_corrections
 *    (field, old/new, reason, actor) AND update the field; history
 *    is never deleted.
 *  - incident context: positive/concern counts (+ points delta) for
 *    the student within the plan window (created_at - 90 days .. review
 *    date) are returned with the detail, so improvement is visible
 *    next to the incident trend.
 *  - privacy: non-admin sees only plans they mentor or created.
 */

type Rows = Record<string, unknown>[];
const planStatuses = ["Active", "Closed", "Completed", "Reopened"];
const activeStatuses = ["Active", "Reopened"];
const campusAccess = "SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = ?";
const mentorAccess = `u.role = 'admin' OR (u.role = 'staff' AND EXISTS
  (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = u.id AND c.name = ?))`;
const validDate = (date: string) => Boolean(date && schoolReportDates(date, date));
const validPoints = (points: number) => Number.isSafeInteger(points) && points >= -1000 && points <= 1000;

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);
    const isAdmin = user.role === "admin";
    const planId = Number(url.searchParams.get("planId")) || 0;
    const actorName = user.name || user.email || "office";
    const from = text(url.searchParams.get("from"), 40);
    const to = text(url.searchParams.get("to"), 40);
    if ([from, to].some((date) => date && !validDate(date)) || (from && to && from > to)) return bad("Enter a valid date range.");

    /* ================= detail ================= */
    if (planId) {
      const rows = (await q("SELECT * FROM behavior_progress_plans WHERE id = ?", [planId])) as Rows;
      const plan = rows[0];
      if (!plan) return NextResponse.json({ error: "That plan no longer exists." }, { status: 404 });
      if (!isAdmin && Number(plan.mentor_id) !== Number(user.id) && Number(plan.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "You may view only the plans you mentor or created." }, { status: 403 });
      }

      const events = (await q(
        "SELECT event, actor, note, created_at FROM behavior_progress_events WHERE plan_id = ? ORDER BY id",
        [planId],
      )) as Rows;
      const corrections = (await q(
        "SELECT field, old_value, new_value, reason, actor, created_at FROM behavior_progress_corrections WHERE plan_id = ? ORDER BY id",
        [planId],
      )) as Rows;

      /* incident context for the student in the plan window */
      const start = new Date(fmtDate(plan.created_at) + "T00:00:00Z");
      start.setUTCDate(start.getUTCDate() - 90);
      const windowFrom = from || start.toISOString().slice(0, 10);
      const windowTo = to || fmtDate(plan.review_date) || schoolReportDates()!.toDate;
      if (windowFrom > windowTo && (from || to)) return bad("Enter a valid incident date range.");
      const incidents = (await q(
        `SELECT id, incident_no, DATE_FORMAT(incident_date, '%Y-%m-%d') AS incident_date, tone, category_name, severity, points, description,
                COUNT(*) OVER () AS total_count, SUM(tone = 'Positive') OVER () AS positive_count,
                SUM(tone = 'Concern') OVER () AS concern_count, SUM(points) OVER () AS total_points
           FROM behavior_incidents
          WHERE student_id = ? AND incident_date >= ? AND incident_date <= ?
            ${isAdmin ? "" : "AND (visibility <> 'Admin only' OR recorded_by_id = ?)"}
          ORDER BY incident_date DESC, id DESC
          LIMIT 20`,
        [Number(plan.student_id), windowFrom, windowTo, ...(isAdmin ? [] : [user.id])],
      )) as Rows;
      const counts = {
        total: Number(incidents[0]?.total_count ?? 0),
        positive: Number(incidents[0]?.positive_count ?? 0),
        concern: Number(incidents[0]?.concern_count ?? 0),
        points: Number(incidents[0]?.total_points ?? 0),
      };

      return NextResponse.json({
        plan: mapPlan(plan),
        events: events.map((e) => ({
          event: String(e.event),
          actor: String(e.actor),
          note: String(e.note || ""),
          createdAt: fmtDateTime(e.created_at),
        })),
        corrections: corrections.map((c) => ({
          field: String(c.field),
          oldValue: String(c.old_value || ""),
          newValue: String(c.new_value || ""),
          reason: String(c.reason || ""),
          actor: String(c.actor),
          createdAt: fmtDateTime(c.created_at),
        })),
        context: { windowFrom, windowTo, counts, incidents: incidents.map(mapIncidentLite) },
        userRole: user.role,
      });
    }

    /* ================= list ================= */
    const status = text(url.searchParams.get("status") || "", 20);
    const studentId = Number(url.searchParams.get("studentId")) || 0;
    const qtext = text(url.searchParams.get("q") || "", 80);
    if (status && !planStatuses.includes(status)) return bad("Choose a valid status.");

    const where: string[] = [];
    const params: unknown[] = [];
    if (!isAdmin) {
      where.push("(p.mentor_id = ? OR p.created_by_id = ?)");
      params.push(user.id, user.id);
    }
    if (from) {
      where.push("p.created_at >= ?");
      params.push(from);
    }
    if (to) {
      where.push("p.created_at < DATE_ADD(?, INTERVAL 1 DAY)");
      params.push(to);
    }
    if (status) {
      where.push("p.status = ?");
      params.push(status);
    }
    if (studentId) {
      where.push("p.student_id = ?");
      params.push(studentId);
    }
    if (qtext) {
      where.push("(p.plan_no LIKE ? OR p.student_name LIKE ? OR p.admission_no LIKE ? OR p.goal LIKE ?)");
      const like = `%${qtext}%`;
      params.push(like, like, like, like);
    }

    const plans = (await q(
      `SELECT p.*,
              (SELECT COUNT(*) FROM behavior_incidents i WHERE i.student_id = p.student_id
                ${isAdmin ? "" : "AND (i.visibility <> 'Admin only' OR i.recorded_by_id = ?)"}) AS incident_total
         FROM behavior_progress_plans p
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY p.created_at DESC
        LIMIT 300`,
      isAdmin ? params : [user.id, ...params],
    )) as Rows;
    const mapped = plans.map(mapPlan);

    const summary = {
      count: mapped.length,
      active: mapped.filter((m) => m.status === "Active").length,
      reopened: mapped.filter((m) => m.status === "Reopened").length,
      closed: mapped.filter((m) => m.status === "Closed").length,
      completed: mapped.filter((m) => m.status === "Completed").length,
      pointsDelta: mapped.reduce((acc, m) => acc + m.pointsDelta, 0),
    };

    const [students, mentors] = await Promise.all([
      q(`SELECT s.id, s.admission_no, s.full_name, s.grade, s.section, s.campus, s.status,
                ${isAdmin ? "1" : "EXISTS (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = s.campus)"} AS has_campus_access
           FROM students s WHERE (s.status = 'Active' ${isAdmin ? "" : "AND EXISTS (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = s.campus)"})
              OR EXISTS (SELECT 1 FROM behavior_progress_plans p WHERE p.student_id = s.id ${isAdmin ? "" : "AND (p.mentor_id = ? OR p.created_by_id = ?)"})
          ORDER BY s.full_name`, isAdmin ? [] : [user.id, user.id, user.id, user.id]),
      q(`SELECT u.id, u.name, u.role, c.name AS campus
           FROM users u LEFT JOIN campus_users cu ON cu.user_id = u.id
           LEFT JOIN campuses c ON c.id = cu.campus_id
          WHERE u.role IN ('admin', 'staff') ORDER BY u.role, u.name, c.name`),
    ]);

    return NextResponse.json({
      plans: mapped,
      summary,
      options: {
        students: students.map((s) => ({
          id: Number(s.id),
          admissionNo: String(s.admission_no || ""),
          name: String(s.full_name || ""),
          grade: String(s.grade || ""),
          section: String(s.section || ""),
          campus: String(s.campus || ""),
          active: s.status === "Active" && Number(s.has_campus_access) === 1,
        })),
        mentors: mentors.map((m) => ({
          id: Number(m.id),
          name: String(m.name),
          role: String(m.role),
          campus: String(m.campus || ""),
        })),
      },
      userRole: user.role,
      actorName,
    });
  } catch (err) {
    console.error("progress-tracking GET failed", err);
    return NextResponse.json({ error: "Progress plans could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";
    const today = schoolReportDates()!.toDate;

    /* ============ create-plan ============ */
    if (kind === "create-plan") {
      const studentId = Number(body.studentId) || 0;
      const goal = text(body.goal, 255).trim();
      const actionPlan = text(body.actionPlan, 4000).trim();
      const mentorId = Number(body.mentorId) || 0;
      const reviewDate = text(body.reviewDate, 40).trim();
      const progressNote = text(body.progressNote, 4000).trim();
      const pointsDelta = Number(body.pointsDelta ?? 0);
      const followupNote = text(body.followupNote, 500).trim();

      if (!Number.isSafeInteger(studentId) || studentId < 1) return bad("Select the student.");
      if (!Number.isSafeInteger(mentorId) || mentorId < 0) return bad("Choose an eligible mentor.");
      if (!goal) return bad("Goal is required.");
      if (!actionPlan) return bad("Action plan is required.");
      if (reviewDate && (!validDate(reviewDate) || reviewDate < today)) return bad("Choose a valid review date on or after today.");
      if (!validPoints(pointsDelta)) return bad("Enter whole points from -1000 to 1000.");

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const [studentRows] = (await connection.query(
          "SELECT id, admission_no, full_name, grade, section, campus FROM students WHERE id = ? AND status = 'Active'",
          [studentId],
        )) as unknown as [Rows];
        const student = studentRows[0];
        if (!student) {
          await connection.rollback();
          return bad("Choose an active student.");
        }
        if (!isAdmin) {
          const [allowed] = await connection.query(campusAccess, [user.id, student.campus]);
          if (!(allowed as Rows).length) {
            await connection.rollback();
            return NextResponse.json({ error: "This student is outside your assigned campuses." }, { status: 403 });
          }
        }

        let mentorName = "";
        if (mentorId) {
          const [mentorRows] = (await connection.query(`SELECT u.name FROM users u WHERE u.id = ? AND (${mentorAccess})`, [mentorId, student.campus])) as unknown as [Rows];
          if (!mentorRows[0]) {
            await connection.rollback();
            return bad("Choose an eligible mentor for the student's campus.");
          }
          mentorName = String(mentorRows[0].name);
        } else if (!isAdmin) {
          /* staff apne aap ko mentor bana sakte hain by default */
          mentorName = actor;
        }

        const [seqRows] = (await connection.query(
          "SELECT plan_no FROM behavior_progress_plans WHERE plan_no LIKE ? ORDER BY id DESC LIMIT 1",
          [`PT-${today.slice(0, 4)}-%`],
        )) as unknown as [Rows];
        const lastNo = String(seqRows[0]?.plan_no ?? "").match(/(\d+)$/)?.[1];
        const planNo = `PT-${today.slice(0, 4)}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;

        const [insResult] = (await connection.query(
          `INSERT INTO behavior_progress_plans
             (plan_no, student_id, admission_no, student_name, grade, section, campus,
              goal, mentor_id, mentor_name, action_plan, review_date, progress_note,
              points_delta, status, created_by, created_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`,
          [
            planNo,
            studentId,
            String(student.admission_no || ""),
            String(student.full_name || ""),
            String(student.grade || ""),
            String(student.section || ""),
            String(student.campus || ""),
            goal,
            mentorId || (isAdmin ? null : user.id),
            mentorName || (isAdmin ? "" : actor),
            actionPlan,
            reviewDate || null,
            progressNote,
            pointsDelta,
            actor,
            user.id,
          ],
        )) as unknown as [{ insertId: number }];
        const planId = Number(insResult.insertId);

        await connection.query(
          "INSERT INTO behavior_progress_events (plan_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [planId, "Created", actor, followupNote || "Plan created"],
        );
        await connection.commit();
        return NextResponse.json({
          message: `${planNo} created for ${String(student.full_name)} (mentor: ${mentorName || "unassigned"}).`,
          planId,
          planNo,
        });
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    }

    const planId = Number(body.planId);
    if (!Number.isSafeInteger(planId) || planId < 1) return bad("No plan selected.");

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [plans] = await connection.query("SELECT * FROM behavior_progress_plans WHERE id = ? FOR UPDATE", [planId]);
      const plan = (plans as Rows)[0];
      if (!plan) return NextResponse.json({ error: "That plan no longer exists." }, { status: 404 });
      if (!isAdmin && Number(plan.mentor_id) !== Number(user.id) && Number(plan.created_by_id) !== Number(user.id)) {
        return NextResponse.json({ error: "Only the mentor, plan creator or an administrator may act on this plan." }, { status: 403 });
      }

      let event = "";
      let note = text(body.note, 500).trim();
      let message = "";
      if (kind === "add-note") {
        const fullNote = text(body.note, 1000).trim();
        if (!fullNote) return bad("Follow-up note is required.");
        const points = Number(body.pointsDelta ?? 0);
        if (!validPoints(points)) return bad("Enter whole points from -1000 to 1000.");
        await connection.query(
          "UPDATE behavior_progress_plans SET progress_note = ?, points_delta = points_delta + ?, updated_at = NOW() WHERE id = ?",
          [[String(plan.progress_note || ""), "[" + today + "] " + fullNote].filter(Boolean).join("\n\n"), points, planId],
        );
        event = "Follow-up";
        message = "Follow-up note added.";
      } else if (kind === "close" || kind === "complete") {
        if (!activeStatuses.includes(String(plan.status))) return bad("Reopen this plan before changing its status.");
        const status = kind === "close" ? "Closed" : "Completed";
        await connection.query(
          "UPDATE behavior_progress_plans SET status = ?, closed_at = NOW(), closed_by = ?, updated_at = NOW() WHERE id = ?",
          [status, actor, planId],
        );
        event = status;
        note ||= "Plan marked " + status.toLowerCase();
        message = "Plan " + status.toLowerCase() + ".";
      } else if (kind === "reopen") {
        if (!["Closed", "Completed"].includes(String(plan.status))) return bad("Only closed or completed plans can be reopened.");
        if (!note) return bad("Enter a reason for reopening.");
        await connection.query(
          "UPDATE behavior_progress_plans SET status = 'Reopened', reopen_count = reopen_count + 1, closed_at = NULL, closed_by = '', updated_at = NOW() WHERE id = ?",
          [planId],
        );
        event = "Reopened";
        message = "Plan reopened.";
      } else if (kind === "correct") {
        const field = text(body.field, 40).trim();
        const maxLength: Record<string, number> = { goal: 255, action_plan: 4000, progress_note: 4000, review_date: 40, points_delta: 40, mentor_name: 120 };
        if (!Object.hasOwn(maxLength, field)) return bad("Choose a field to correct.");
        const newValue = text(body.newValue, maxLength[field]).trim();
        const reason = text(body.reason, 255).trim();
        if (!newValue || !reason) return bad("Enter a corrected value and reason.");
        if (field === "review_date" && !validDate(newValue)) return bad("Choose a valid review date.");
        if (field === "points_delta" && !validPoints(Number(newValue))) return bad("Enter whole points from -1000 to 1000.");
        const oldValue = field === "review_date" ? fmtDate(plan[field]) : String(plan[field] ?? "");
        const value = field === "points_delta" ? Number(newValue) : newValue;
        if (oldValue === String(value)) return bad("Enter a different value for the correction.");
        await connection.query(`UPDATE behavior_progress_plans SET ${field} = ?, updated_at = NOW() WHERE id = ?`, [value, planId]);
        await connection.query(
          "INSERT INTO behavior_progress_corrections (plan_id, field, old_value, new_value, reason, actor) VALUES (?, ?, ?, ?, ?, ?)",
          [planId, field, oldValue, String(value), reason, actor],
        );
        event = "Corrected";
        note = field + ": " + reason;
        message = "Correction saved to history.";
      } else {
        return bad("Unknown plan action.");
      }

      await connection.query("INSERT INTO behavior_progress_events (plan_id, event, actor, note) VALUES (?, ?, ?, ?)", [planId, event, actor, note]);
      await connection.commit();
      return NextResponse.json({ message });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }

  } catch (err) {
    console.error("progress-tracking POST failed", err);
    return NextResponse.json({ error: "The progress plan could not be saved." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function fmtDate(v: unknown): string {
  if (!v) return "";
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

function fmtDateTime(v: unknown): string {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(String(v).replace(" ", "T"));
  if (isNaN(d.getTime())) return String(v).replace("T", " ").slice(0, 19);
  const date = fmtDate(d);
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  return `${date} ${h}:${m}:${s}`;
}

function mapPlan(p: Record<string, unknown>) {
  return {
    id: Number(p.id),
    planNo: String(p.plan_no),
    studentId: Number(p.student_id),
    admissionNo: String(p.admission_no || ""),
    studentName: String(p.student_name || ""),
    grade: String(p.grade || ""),
    section: String(p.section || ""),
    campus: String(p.campus || ""),
    goal: String(p.goal || ""),
    mentorId: p.mentor_id ? Number(p.mentor_id) : null,
    mentorName: String(p.mentor_name || ""),
    actionPlan: String(p.action_plan || ""),
    reviewDate: p.review_date ? fmtDate(p.review_date) : "",
    progressNote: String(p.progress_note || ""),
    pointsDelta: Number(p.points_delta) || 0,
    status: String(p.status),
    reopenCount: Number(p.reopen_count) || 0,
    createdBy: String(p.created_by || ""),
    createdById: p.created_by_id ? Number(p.created_by_id) : 0,
    createdAt: fmtDateTime(p.created_at),
    updatedAt: p.updated_at ? fmtDateTime(p.updated_at) : "",
    closedAt: p.closed_at ? fmtDateTime(p.closed_at) : "",
    closedBy: String(p.closed_by || ""),
    incidentTotal: Number(p.incident_total) || 0,
  };
}

function mapIncidentLite(i: Record<string, unknown>) {
  return {
    incidentNo: String(i.incident_no),
    incidentDate: fmtDate(i.incident_date),
    tone: String(i.tone),
    categoryName: String(i.category_name || ""),
    severity: String(i.severity),
    points: Number(i.points) || 0,
    description: String(i.description || "").slice(0, 120),
  };
}
