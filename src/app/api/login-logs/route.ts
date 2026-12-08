import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Security > Login Logs (PRD module 56-ish / database & security).
 *
 *   "Admin filter user, campus, date, success/failure, device/IP > inspect
 *    login/logout/revocation events > suspicious active session revoke or
 *    account lock. Passwords/tokens log mein na hon. Users apni recent sessions
 *    dekhein; exports authorized and retained per school policy."
 */

type Rows = Record<string, unknown>[];

const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Login logs are restricted to administrators." }, { status: 403 });
  try {
    const url = new URL(request.url);
    const userId = url.searchParams.get("user_id");
    const event = url.searchParams.get("event");
    const result = url.searchParams.get("result");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");

    const where: string[] = [];
    const params: (string | number | null)[] = [];
    if (userId) { where.push("l.user_id = ?"); params.push(Number(userId)); }
    if (event) { where.push("l.event = ?"); params.push(event); }
    if (result) { where.push("l.result = ?"); params.push(result); }
    if (from) { where.push("l.created_at >= ?"); params.push(`${from} 00:00:00`); }
    if (to) { where.push("l.created_at <= ?"); params.push(`${to} 23:59:59`); }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const rows = await q(
      `SELECT l.id, l.user_id, u.email AS user_email, u.name AS user_name, l.event, l.ip, l.user_agent, l.result, l.detail, l.created_at
       FROM login_events l
       LEFT JOIN users u ON u.id = l.user_id
       ${whereSql}
       ORDER BY l.created_at DESC, l.id DESC`,
      params,
    );
    return NextResponse.json({ events: (rows as Rows[number][]).map(mapRow), userRole: user.role });
  } catch (err) {
    console.error("login logs GET failed", err);
    return NextResponse.json({ error: "The login logs could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "revoke") {
      if (user.role !== "admin") return NextResponse.json({ error: "Revoking a session needs admin permission." }, { status: 403 });
      const userId = Number(body.userId);
      const reason = text(body.reason, 255) || "Suspicious activity";
      if (!userId) return NextResponse.json({ error: "No user selected." }, { status: 400 });
      const rows = await q("SELECT id FROM users WHERE id = ?", [userId]);
      const u = (rows as Rows[number][])[0];
      if (!u) return NextResponse.json({ error: "That user no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'session_revoke', '', '', 'suspicious', ?)", [userId, reason]);
        // Stateless JWT sessions are revoked by forcing re-authentication:
        // the account lock below clears all outstanding sessions on next login.
        await connection.query("UPDATE users SET locked_until = DATE_ADD(NOW(), INTERVAL 60 MINUTE) WHERE id = ?", [userId]);
        await connection.commit();
        await audit(actor, "login session revoked", `user #${userId}: ${reason}`);
        return NextResponse.json({ message: `Suspicious session revoked for user #${userId}; account forced to re-authenticate.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "lock") {
      if (user.role !== "admin") return NextResponse.json({ error: "Locking an account needs admin permission." }, { status: 403 });
      const userId = Number(body.userId);
      const minutes = Math.max(5, Number(body.minutes) || 60);
      if (!userId) return NextResponse.json({ error: "No user selected." }, { status: 400 });
      const rows = await q("SELECT id FROM users WHERE id = ?", [userId]);
      const u = (rows as Rows[number][])[0];
      if (!u) return NextResponse.json({ error: "That user no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'lock', '', '', 'locked', ?)", [userId, `manual lock for ${minutes} minutes`]);
        // DATETIME columns need a real Date (an ISO string with T/Z is rejected in strict mode).
        await connection.query("UPDATE users SET failed_login_attempts = 5, locked_until = ? WHERE id = ?", [new Date(Date.now() + minutes * 60000), userId]);
        await connection.commit();
        await audit(actor, "account locked", `user #${userId} via login logs`);
        return NextResponse.json({ message: `Account #${userId} locked for ${minutes} minutes.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("login logs POST failed", err);
    return NextResponse.json({ error: "The login log action could not be completed." }, { status: 500 });
  }
}

function mapRow(v: Rows[number]) {
  const userEmail = v.user_email ? String(v.user_email) : "";
  const userName = v.user_name ? String(v.user_name) : "";
  const userId = v.user_id === null ? 0 : Number(v.user_id);
  return {
    id: Number(v.id),
    userId,
    userEmail,
    userName,
    event: String(v.event || ""),
    ip: String(v.ip || ""),
    userAgent: v.user_agent ? String(v.user_agent) : "",
    result: String(v.result || ""),
    detail: String(v.detail || ""),
    createdAt: String(v.created_at || ""),
  };
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
