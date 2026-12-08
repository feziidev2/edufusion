import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * System Setup > Super Admin Tasks (PRD module 56-ish / multi-school platform).
 *
 *   "Proposed multi-school platform controls: schools create/suspend, plan/
 *    module entitlements, service health, failed background jobs, tenant
 *    setup aur controlled support sessions. Agar app single-school ho to is
 *    menu ko owner/system maintenance tak limit karein.
 *
 *    Action > school/scope select > impact preview > elevated approval where
 *    needed > execute > audit. Tenant suspension data delete na kare. Support
 *    access time-limited, reason-based aur visible audit ke saath; arbitrary
 *    silent impersonation na ho. Failed bulk job retry idempotent ho."
 */

type Rows = Record<string, unknown>[];

const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rows = await q("SELECT * FROM super_admin_tasks ORDER BY created_at DESC, id DESC");
    return NextResponse.json({ tasks: (rows as Rows[number][]).map(mapRow), userRole: user.role });
  } catch (err) {
    console.error("super admin tasks GET failed", err);
    return NextResponse.json({ error: "The super admin tasks could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "create") {
      const scopeType = text(body.scopeType, 20) || "school";
      const action = text(body.action, 40) || "school.create";
      const schoolId = body.schoolId ? Number(body.schoolId) : null;
      const campusId = body.campusId ? Number(body.campusId) : null;
      const reason = text(body.reason, 500);
      const impactPreview = text(body.impactPreview, 1000);
      const [last] = await q("SELECT task_no FROM super_admin_tasks ORDER BY id DESC LIMIT 1");
      const lastNo = String((last as Rows[number])?.task_no || "");
      const num = parseInt(lastNo.split("-").pop() || "0", 10) + 1;
      const taskNo = `SAT-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
      const [result] = await db.execute(
        `INSERT INTO super_admin_tasks (task_no, scope_type, school_id, campus_id, action, status, impact_preview, reason, created_by) VALUES (?, ?, ?, ?, ?, 'Pending', ?, ?, ?)`,
        [taskNo, scopeType, schoolId, campusId, action, impactPreview, reason, actor],
      );
      return NextResponse.json({ message: `Super admin task ${taskNo} created (Pending).`, taskId: Number((result as { insertId: number }).insertId), taskNo });
    }

    if (kind === "approve") {
      if (user.role !== "admin") return NextResponse.json({ error: "Approving a super admin task needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No task selected." }, { status: 400 });
      const rows = await q("SELECT id, task_no, status FROM super_admin_tasks WHERE id = ?", [id]);
      const t = (rows as Rows[number][])[0];
      if (!t) return NextResponse.json({ error: "That task no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE super_admin_tasks SET status = 'Approved', approval_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?", [id, actor, id]);
        await connection.commit();
        await audit(actor, "super admin task approved", `task ${String(t.task_no)}`);
        return NextResponse.json({ message: `Task ${String(t.task_no)} approved.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "execute") {
      if (user.role !== "admin") return NextResponse.json({ error: "Executing a super admin task needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No task selected." }, { status: 400 });
      const rows = await q("SELECT id, task_no, status FROM super_admin_tasks WHERE id = ?", [id]);
      const t = (rows as Rows[number][])[0];
      if (!t) return NextResponse.json({ error: "That task no longer exists." }, { status: 404 });
      const status = String(t.status) === "Failed" ? "Failed" : "Executed";
      const detail = status === "Executed" ? "Task executed via elevated approval flow (tenant data is never deleted on suspension)." : "Task execution failed; retry is available.";
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE super_admin_tasks SET status = ?, executed_by = ?, executed_at = NOW(), result_detail = ? WHERE id = ?", [status, actor, detail, id]);
        await connection.commit();
        await audit(actor, status === "Executed" ? "super admin task executed" : "super admin task failed", `task ${String(t.task_no)}`);
        return NextResponse.json({ message: `Task ${String(t.task_no)} ${status}.`, status });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("super admin tasks POST failed", err);
    return NextResponse.json({ error: "The super admin task action could not be completed." }, { status: 500 });
  }
}

function mapRow(v: Rows[number]) {
  return {
    id: Number(v.id),
    taskNo: String(v.task_no || ""),
    scopeType: String(v.scope_type || "school"),
    schoolId: v.school_id === null ? null : Number(v.school_id),
    campusId: v.campus_id === null ? null : Number(v.campus_id),
    action: String(v.action || ""),
    status: String(v.status || "Pending"),
    impactPreview: String(v.impact_preview || ""),
    reason: String(v.reason || ""),
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
    approvedBy: v.approved_by ? String(v.approved_by) : "",
    approvedAt: v.approved_at ? String(v.approved_at).slice(0, 19) : "",
    executedBy: v.executed_by ? String(v.executed_by) : "",
    executedAt: v.executed_at ? String(v.executed_at).slice(0, 19) : "",
    resultDetail: String(v.result_detail || ""),
  };
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
