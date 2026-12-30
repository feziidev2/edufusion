import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";
import { schoolReportDates } from "@/lib/report-format";
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { readStoredFile, writeCampusFile } from "@/lib/campus-storage";

/**
 * Manage Student Behavior > Behavior Recording (PRD).
 *
 *   "Teacher student/date select > category*, positive/concern*,
 *    factual description*, severity, location, points if used,
 *    action, attachment aur visibility enter > submit. Serious
 *    incident designated reviewer ko jaye; sensitive evidence
 *    restricted ho. Parent notification approval se; other
 *    students ki identities reveal na hon."
 *
 * Contract:
 *  - category / tone / factual description (>= 10 chars) / severity /
 *    visibility are REQUIRED; location, points, action, attachment
 *    are optional ("enter" fields).
 *  - tone stays consistent with the category master: mismatch = 400.
 *  - Serious incident (High / Critical severity) is FORWARDED to the
 *    designated reviewer: status 'Sent for review', review pending.
 *  - Sensitive evidence (attachment) is returned only to the admin
 *    and the recording teacher; nobody else ever sees the filename.
 *  - Parent notification starts as 'Pending approval' and an admin
 *    must approve it (APPROVE-NOTIFY) before it becomes 'Notified'.
 *    For serious incidents, approval first requires the reviewer's
 *    approval.
 *  - Staff can see their own records and reviews assigned to them.
 *    Admin-only records can be reviewed only by an administrator.
 *  - Recording is append-only: every state change writes an
 *    behavior_incident_events audit row; no delete endpoint.
 */

type Rows = Record<string, unknown>[];

const SEVERITIES = ["Low", "Medium", "High", "Critical"] as const;
type Severity = (typeof SEVERITIES)[number];

const VISIBILITIES = ["All teachers", "Class teachers", "Admin only"] as const;
type Visibility = (typeof VISIBILITIES)[number];
const evidenceKey = /^[0-9a-f-]{36}\.(pdf|png|jpe?g)$/i;
const evidenceLimit = 5 * 1024 * 1024;
const defaultRoles = (value: unknown) => String(value || "admin,staff").split(",").map((role) => role.trim());

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const url = new URL(request.url);
    const q = (sql: string, execParams: unknown[] = []) => db.query(sql, execParams).then(([r]) => r as Rows);

    const isAdmin = user.role === "admin";
    const incidentId = Number(url.searchParams.get("incidentId")) || 0;
    const actorName = user.name || user.email || "office";

    /* ================= detail mode ================= */
    if (incidentId) {
      const rows = await q("SELECT *, DATE_FORMAT(incident_date, '%Y-%m-%d') AS incident_day FROM behavior_incidents WHERE id = ?", [incidentId]);
      const inc = rows[0];
      if (!inc) return NextResponse.json({ error: "That incident no longer exists." }, { status: 404 });
      const recorder = Number(inc.recorded_by_id) === user.id;
      const reviewer = Number(inc.reviewer_id) === user.id && inc.visibility !== "Admin only";
      if (!isAdmin && !recorder && !reviewer) {
        return NextResponse.json({ error: "This incident is outside your access." }, { status: 403 });
      }
      if (url.searchParams.get("evidence") === "1") {
        if (!isAdmin && !recorder) return NextResponse.json({ error: "Evidence access is restricted." }, { status: 403 });
        const key = String(inc.attachment_path || "");
        if (!evidenceKey.test(key)) return NextResponse.json({ error: "No evidence file is available." }, { status: 404 });
        const bytes = await readStoredFile(["behavior-evidence"], key, String(inc.campus || "")).catch(() => null);
        if (!bytes) return NextResponse.json({ error: "Evidence file not found." }, { status: 404 });
        const filename = encodeURIComponent(String(inc.attachment_name || "Evidence")).replace(/[!'()*]/g, (value) => "%" + value.charCodeAt(0).toString(16));
        return new NextResponse(new Uint8Array(bytes), { headers: {
          "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''" + filename,
          "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        } });
      }
      const events = (await q(
        "SELECT event, actor, note, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS created_at FROM behavior_incident_events WHERE incident_id = ? ORDER BY id",
        [incidentId],
      )) as Rows;
      return NextResponse.json({
        incident: mapIncident(inc, isAdmin, Number(user.id)),
        events: events.map((e) => ({
          event: String(e.event),
          actor: String(e.actor),
          note: String(e.note || ""),
          createdAt: String(e.created_at).slice(0, 19).replace("T", " "),
        })),
        userRole: user.role,
        canReview: isAdmin || reviewer,
      });
    }

    /* ================= list mode ================= */
    const from = text(url.searchParams.get("from"), 40);
    const to = text(url.searchParams.get("to"), 40);
    const tone = text(url.searchParams.get("tone") || "", 10);
    const severity = text(url.searchParams.get("severity") || "", 10);
    const status = text(url.searchParams.get("status") || "", 20);
    const categoryId = Number(url.searchParams.get("categoryId")) || 0;
    const studentId = Number(url.searchParams.get("studentId")) || 0;
    const qtext = text(url.searchParams.get("q") || "", 80);

    if ([from, to].some((date) => date && !schoolReportDates(date, date)) || (from && to && from > to)) {
      return bad("Enter a valid date range.");
    }

    const where: string[] = [];
    const params: unknown[] = [];
    if (!isAdmin) {
      where.push("(i.recorded_by_id = ? OR (i.reviewer_id = ? AND i.visibility <> 'Admin only'))");
      params.push(user.id, user.id);
    } else if (url.searchParams.get("mine") === "1") {
      where.push("i.recorded_by_id = ?");
      params.push(user.id);
    }
    if (from) {
      where.push("i.incident_date >= ?");
      params.push(from);
    }
    if (to) {
      where.push("i.incident_date <= ?");
      params.push(to);
    }
    if (tone) {
      where.push("i.tone = ?");
      params.push(tone);
    }
    if (severity) {
      where.push("i.severity = ?");
      params.push(severity);
    }
    if (status) {
      where.push("i.status = ?");
      params.push(status);
    }
    if (categoryId) {
      where.push("i.category_id = ?");
      params.push(categoryId);
    }
    if (studentId) {
      where.push("i.student_id = ?");
      params.push(studentId);
    }
    if (qtext) {
      where.push("(i.incident_no LIKE ? OR i.student_name LIKE ? OR i.admission_no LIKE ? OR i.description LIKE ?)");
      const like = `%${qtext}%`;
      params.push(like, like, like, like);
    }

    const incidents = (await q(
      `SELECT i.*, DATE_FORMAT(i.incident_date, '%Y-%m-%d') AS incident_day
         FROM behavior_incidents i
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY i.incident_date DESC, i.id DESC
        LIMIT 300`,
      params,
    )) as Rows;
    const mapped = incidents.map((inc) => mapIncident(inc, false, 0));

    const active = mapped.filter((m) => m.status !== "Closed" && m.reviewStatus !== "Rejected");
    const summary = {
      count: mapped.length,
      positive: mapped.filter((m) => m.tone === "Positive").length,
      concern: mapped.filter((m) => m.tone === "Concern").length,
      seriousPendingReview: mapped.filter((m) => m.isSerious && m.reviewStatus === "Pending").length,
      pendingNotifyApproval: mapped.filter((m) => m.parentNotify === "Pending approval" && m.reviewStatus !== "Rejected").length,
      points: active.reduce((acc, m) => acc + (m.tone === "Positive" ? m.points : -m.points), 0),
    };

    const [students, categories, reviewers] = await Promise.all([
      q(`SELECT s.id, s.admission_no, s.full_name, s.grade, s.section, s.campus FROM students s WHERE s.status = 'Active'
        ${isAdmin ? "" : "AND EXISTS (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = s.campus)"}
        ORDER BY s.full_name`, isAdmin ? [] : [user.id]),
      q("SELECT id, name, tone, description, default_severity, default_points, followup_required, allowed_roles, is_active FROM behavior_categories ORDER BY tone, name"),
      q(`SELECT u.id, u.name, u.role, c.name AS campus FROM users u LEFT JOIN campus_users cu ON cu.user_id = u.id
        LEFT JOIN campuses c ON c.id = cu.campus_id WHERE u.role IN ('admin', 'staff') ORDER BY u.role, u.name, c.name`),
    ]);

    return NextResponse.json({
      incidents: mapped,
      summary,
      options: {
        students: (students as { id: number | string; admission_no: string; full_name: string; grade: string; section: string; campus: string }[]).map((s) => ({
          id: Number(s.id),
          admissionNo: String(s.admission_no || ""),
          name: String(s.full_name || ""),
          grade: String(s.grade || ""),
          section: String(s.section || ""),
          campus: String(s.campus || ""),
        })),
        categories: categories.map((c) => ({
          id: Number(c.id),
          name: String(c.name),
          tone: String(c.tone),
          description: String(c.description || ""),
          defaultSeverity: String(c.default_severity || "Low"),
          defaultPoints: Number(c.default_points) || 0,
          followUp: Number(c.followup_required) === 1,
          recordable: Number(c.is_active) === 1 && defaultRoles(c.allowed_roles).includes(user.role),
        })),
        reviewers: reviewers.map((r) => ({
          id: Number(r.id),
          name: String(r.name),
          role: String(r.role),
          campus: String(r.campus || ""),
        })),
      },
      userRole: user.role,
      actorName,
    });
  } catch (err) {
    console.error("behavior-recording GET failed", err);
    return NextResponse.json({ error: "Behavior records could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "staff"].includes(user.role)) return NextResponse.json({ error: "Staff access required." }, { status: 403 });

  try {
    const multipart = request.headers.get("content-type")?.includes("multipart/form-data") ? await request.formData() : null;
    const body = (multipart ? JSON.parse(String(multipart.get("record"))) : await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);
    const actor = user.name || user.email || "office";
    const isAdmin = user.role === "admin";

    /* ============ record ============ */
    if (kind === "record") {
      const studentId = Number(body.studentId) || 0;
      const incidentDate = text(body.incidentDate, 40);
      const categoryId = Number(body.categoryId) || 0;
      const tone = text(body.tone, 10).trim();
      const description = text(body.description, 4000).trim();
      const severity = text(body.severity, 10).trim();
      const location = text(body.location, 120).trim();
      const pointsRaw = Number(body.points ?? 0);
      const actionTaken = text(body.actionTaken, 255).trim();
      const file = multipart?.get("evidence");
      let attachmentName = text(body.attachmentName, 180);
      let attachmentPath = "";
      const visibility = text(body.visibility, 20).trim();
      const reviewerId = Number(body.reviewerId) || 0;
      const parentNotifyRequested = body.parentNotifyRequested === true;

      if (!Number.isSafeInteger(studentId) || studentId < 1) return bad("Select the student.");
      const today = schoolReportDates()?.toDate ?? "";
      if (!incidentDate || !schoolReportDates(incidentDate, incidentDate)) return bad("A valid incident date is required.");
      if (incidentDate > today) return bad("The incident date cannot be in the future.");
      if (!Number.isSafeInteger(categoryId) || categoryId < 1) return bad("Behavior category is required.");
      if (!["Positive", "Concern"].includes(tone)) return bad("Positive ya Concern tone choose karein.");
      if (description.length < 10) return bad("Factual description likhna zaroori hai (>= 10 characters).");
      /* severity/points optional: category ke defaults istemal hote hain */
      if (severity && !SEVERITIES.includes(severity as Severity)) return bad("Severity Low, Medium, High ya Critical honi chahiye.");
      if (!VISIBILITIES.includes(visibility as Visibility)) return bad("Visibility select karein.");
      if (!Number.isInteger(pointsRaw) || pointsRaw < -100 || pointsRaw > 100) return bad("Points must be a whole number between -100 and 100.");
      let evidence: Buffer | undefined;
      if (file instanceof File) {
        const ext = file.name.match(/\.(pdf|png|jpe?g)$/i)?.[1]?.toLowerCase();
        if (!ext || !file.size || file.size > evidenceLimit) return bad("Choose a PDF, PNG or JPEG file up to 5 MB.");
        evidence = Buffer.from(await file.arrayBuffer());
        const valid = ext === "pdf" ? evidence.subarray(0, 5).toString() === "%PDF-"
          : ext === "png" ? evidence.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
          : evidence.subarray(0, 3).toString("hex") === "ffd8ff";
        if (!valid) return bad("The contents do not match the evidence file type.");
        attachmentName = text(file.name, 180);
        attachmentPath = randomUUID() + "." + ext;
      }

      const connection = await db.getConnection();
      let written = false;
      let writtenPath = "";
      try {
        await connection.beginTransaction();

        const [studentRows] = (await connection.query(
          "SELECT id, admission_no, full_name, grade, section, campus, status FROM students WHERE id = ?",
          [studentId],
        )) as unknown as [Rows];
        const student = studentRows[0];
        if (!student || student.status !== "Active") {
          await connection.rollback();
          return bad("Choose an active student.");
        }
        if (!isAdmin) {
          const [access] = await connection.query(
            "SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = ? AND c.name = ?",
            [user.id, student.campus],
          );
          if (!(access as Rows).length) {
            await connection.rollback();
            return NextResponse.json({ error: "This student is outside your assigned campuses." }, { status: 403 });
          }
        }

        const [catRows] = (await connection.query(
          `SELECT id, name, tone, is_active, default_severity, default_points, allowed_roles, followup_required
             FROM behavior_categories WHERE id = ? FOR SHARE`,
          [categoryId],
        )) as unknown as [Rows];
        const category = catRows[0];
        if (!category || !Number(category.is_active)) {
          await connection.rollback();
          return bad("Behavior category active nahi hai (archived category record nahi hoti).");
        }
        if (String(category.tone) !== tone) {
          await connection.rollback();
          return bad(`Category "${String(category.name)}" is a ${String(category.tone)} category - tone mismatch.`);
        }
        /* allowed roles: category kis kis role ke liye hai */
        const allowedRoles = defaultRoles(category.allowed_roles);
        if (!allowedRoles.includes(String(user.role))) {
          await connection.rollback();
          return NextResponse.json(
            { error: `Is category ki recording aapke role (${user.role}) ke liye allowed nahi - allowed roles: ${allowedRoles.join(", ")}.` },
            { status: 403 },
          );
        }
        /* defaults: severity/points ki jagah category ka default use hota hai */
        const catDefaultSeverity = String(category.default_severity || "Low");
        const catDefaultPoints = Number(category.default_points) || 0;
        const effSeverity = severity || catDefaultSeverity;
        const hasExplicitPoints = body.points !== undefined && body.points !== "" && body.points !== null;
        const effPoints = hasExplicitPoints ? pointsRaw : catDefaultPoints;
        /* follow-up requirement: category aise mangti ho to action likhna zaroori */
        if (Number(category.followup_required) === 1 && !actionTaken) {
          await connection.rollback();
          return bad(`Category "${String(category.name)}" follow-up requirement rakhti hai - action taken zaroori hai.`);
        }

        const isSerious = effSeverity === "High" || effSeverity === "Critical";
        let reviewer: { id: number; name: string; role: string } | undefined;
        if (isSerious) {
          const [reviewerRows] = await connection.query(reviewerId
            ? `SELECT u.id, u.name, u.role FROM users u WHERE u.id = ? AND (u.role = 'admin' OR
                 (? <> 'Admin only' AND u.role = 'staff' AND EXISTS (SELECT 1 FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id WHERE cu.user_id = u.id AND c.name = ?)))`
            : "SELECT id, name, role FROM users WHERE role = 'admin' ORDER BY id LIMIT 1",
          reviewerId ? [reviewerId, visibility, student.campus] : []);
          reviewer = (reviewerRows as { id: number; name: string; role: string }[])[0];
          if (!reviewer) {
            await connection.rollback();
            return bad("Choose an eligible reviewer for the student’s campus and visibility.");
          }
        }

        const year = today.slice(0, 4);
        const [seqRows] = (await connection.query(
          "SELECT incident_no FROM behavior_incidents WHERE incident_no LIKE ? ORDER BY id DESC LIMIT 1",
          [`BR-${year}-%`],
        )) as unknown as [Rows];
        const lastNo = String(seqRows[0]?.incident_no ?? "").match(/(\d+)$/)?.[1];
        const incidentNo = `BR-${year}-${String(Number(lastNo ?? 0) + 1).padStart(6, "0")}`;
        if (evidence) {
          // Evidence follows the student's campus folder.
          writtenPath = await writeCampusFile(
            String(student.campus || "Main Campus"),
            ["behavior-evidence"],
            attachmentPath,
            evidence,
            { flag: "wx" },
          );
          written = true;
        }

        const [insResult] = (await connection.query(
          `INSERT INTO behavior_incidents
             (incident_no, student_id, admission_no, student_name, grade, section, campus,
              incident_date, category_id, category_name, tone, severity, description,
              location, points, action_taken, attachment_name, attachment_path,
              visibility, status, is_serious, reviewer_id, reviewer_name, review_status,
              parent_notify, recorded_by, recorded_by_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            incidentNo,
            studentId,
            String(student.admission_no || ""),
            String(student.full_name || ""),
            String(student.grade || ""),
            String(student.section || ""),
            String(student.campus || ""),
            incidentDate,
            categoryId,
            String(category.name),
            tone,
            effSeverity,
            description,
            location,
            effPoints,
            actionTaken,
            attachmentName,
            attachmentPath,
            visibility,
            isSerious ? "Sent for review" : "Recorded",
            isSerious ? 1 : 0,
            reviewer?.id ?? null,
            reviewer?.name ?? "",
            isSerious ? "Pending" : "None",
            parentNotifyRequested ? "Pending approval" : "Not requested",
            actor,
            user.id,
          ],
        )) as unknown as [{ insertId: number }];
        const incidentId = Number(insResult.insertId);

        await connection.query(
          "INSERT INTO behavior_incident_events (incident_id, event, actor, note) VALUES (?, ?, ?, ?)",
          [
            incidentId,
            isSerious ? "Sent for review" : "Recorded",
            actor,
            isSerious
              ? `Designated reviewer: ${reviewer?.name}`
              : parentNotifyRequested
                ? "Parent notification requested - admin approval pending"
                : "Behavior incident recorded",
          ],
        );
        if (reviewer) {
          await connection.query(
            "INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES (?, ?, 'Behavior', ?, ?, ?)",
            [reviewer.role, reviewer.id, "Behavior review assigned", "A behavior incident needs your review.", "/manage-student-behavior/behavior-recording?incidentId=" + incidentId],
          );
        }
        await connection.commit();

        return NextResponse.json({
          message: isSerious
            ? `${incidentNo} recorded and assigned to ${reviewer?.name} for review.`
            : `${incidentNo} recorded (${tone.toLowerCase()} - ${effSeverity.toLowerCase()}, ${effPoints} pts).`,
          incidentNo,
          incidentId,
        });
      } catch (err) {
        await connection.rollback();
        if (written) await unlink(writtenPath).catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (!["review", "approve-notify", "close"].includes(kind)) return bad("Unknown action.");
    if (!isAdmin && kind !== "review") {
      return NextResponse.json({ error: "Only an administrator may take this action." }, { status: 403 });
    }
    const incidentId = Number(body.incidentId);
    if (!Number.isSafeInteger(incidentId) || incidentId < 1) return bad("No incident selected.");
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query("SELECT * FROM behavior_incidents WHERE id = ? FOR UPDATE", [incidentId]);
      const incident = (rows as Rows)[0];
      if (!incident) return NextResponse.json({ error: "Incident not found." }, { status: 404 });
      if (!isAdmin && (Number(incident.reviewer_id) !== user.id || incident.visibility === "Admin only")) {
        return NextResponse.json({ error: "Only the designated reviewer or an administrator may save this review." }, { status: 403 });
      }

      let event = "";
      let note = text(body.note, 255);
      let message = "";
      if (kind === "review") {
        if (incident.review_status !== "Pending" || incident.status !== "Sent for review") return bad("This incident has no pending review.");
        const decision = text(body.decision, 10);
        note = text(body.notes, 255);
        if (!["Approved", "Rejected"].includes(decision)) return bad("Choose a review decision.");
        if (decision === "Rejected" && !note) return bad("Enter notes explaining the rejection.");
        await connection.query(
          "UPDATE behavior_incidents SET review_status = ?, review_notes = ?, reviewed_by = ?, reviewed_at = NOW(), status = ? WHERE id = ?",
          [decision, note, actor, decision === "Approved" ? "Reviewed" : "Recorded", incidentId],
        );
        event = "Review " + decision.toLowerCase();
        message = event + ".";
      } else if (kind === "approve-notify") {
        if (incident.parent_notify !== "Pending approval") return bad("This incident has no pending parent notification.");
        if (Number(incident.is_serious) && incident.review_status !== "Approved") return bad("Approve the serious-incident review first.");
        const [parents] = await connection.query(
          "SELECT DISTINCT p.id FROM parent_student_links l JOIN parent_accounts p ON p.id = l.parent_id WHERE l.admission_no = ? AND p.status = 'Active'",
          [incident.admission_no],
        );
        const recipients = parents as { id: number }[];
        if (!recipients.length) return NextResponse.json({ error: "No active linked parent account was found. The request is still pending." }, { status: 409 });
        await connection.query(
          "INSERT INTO notifications (recipient_role, recipient_id, event_type, title, body, link) VALUES ?",
          [recipients.map(({ id }) => ["parent", id, "Behavior", "School behavior update", "Please contact the school office about a behavior update for your child.", ""])],
        );
        await connection.query(
          "UPDATE behavior_incidents SET parent_notify = 'Notified', parent_notify_approved_by = ?, parent_notify_at = NOW() WHERE id = ?",
          [actor, incidentId],
        );
        event = "Parent notification approved";
        note = note || "In-app notice sent to " + recipients.length + " linked parent account(s).";
        message = "Parent notification posted to the linked parent inbox.";
      } else {
        if (incident.status === "Sent for review") return bad("Save the outstanding review before closing this incident.");
        if (incident.status === "Closed") return bad("This incident is already closed.");
        await connection.query("UPDATE behavior_incidents SET status = 'Closed' WHERE id = ?", [incidentId]);
        event = "Closed";
        message = "Incident " + incident.incident_no + " closed.";
      }
      await connection.query(
        "INSERT INTO behavior_incident_events (incident_id, event, actor, note) VALUES (?, ?, ?, ?)",
        [incidentId, event, actor, note],
      );
      await connection.commit();
      return NextResponse.json({ message });
    } finally {
      await connection.rollback().catch(() => undefined);
      connection.release();
    }
  } catch (err) {
    console.error("behavior-recording POST failed", err);
    return NextResponse.json({ error: "The behavior record could not be saved." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/* evidence restricted: attachment sirf admin ya recorder ko */
function mapIncident(inc: Record<string, unknown>, isAdmin: boolean, viewerId = 0) {
  const canSeeEvidence = isAdmin || (viewerId > 0 && Number(inc.recorded_by_id) === viewerId);
  return {
    id: Number(inc.id),
    incidentNo: String(inc.incident_no),
    studentId: Number(inc.student_id),
    admissionNo: String(inc.admission_no || ""),
    studentName: String(inc.student_name || ""),
    grade: String(inc.grade || ""),
    section: String(inc.section || ""),
    campus: String(inc.campus || ""),
    incidentDate: String(inc.incident_day || ""),
    categoryId: Number(inc.category_id),
    categoryName: String(inc.category_name || ""),
    tone: String(inc.tone),
    severity: String(inc.severity),
    description: String(inc.description || ""),
    location: String(inc.location || ""),
    points: Number(inc.points) || 0,
    actionTaken: String(inc.action_taken || ""),
    /* sensitive evidence: admin ya recorder ko hi pata ho */
    attachmentName: canSeeEvidence ? String(inc.attachment_name || "") : "",
    canDownloadEvidence: canSeeEvidence && evidenceKey.test(String(inc.attachment_path || "")),
    hasAttachment: Boolean(inc.attachment_name || inc.attachment_path),
    visibility: String(inc.visibility),
    status: String(inc.status),
    isSerious: Boolean(inc.is_serious),
    reviewerName: String(inc.reviewer_name || ""),
    reviewStatus: String(inc.review_status),
    reviewNotes: String(inc.review_notes || ""),
    reviewedBy: String(inc.reviewed_by || ""),
    reviewedAt: inc.reviewed_at ? String(inc.reviewed_at).slice(0, 19).replace("T", " ") : "",
    parentNotify: String(inc.parent_notify),
    parentNotifyApprovedBy: String(inc.parent_notify_approved_by || ""),
    parentNotifyAt: inc.parent_notify_at ? String(inc.parent_notify_at).slice(0, 19).replace("T", " ") : "",
    recordedBy: String(inc.recorded_by || ""),
    recordedById: Number(inc.recorded_by_id) || 0,
    createdAt: String(inc.created_at).slice(0, 19).replace("T", " "),
  };
}
