import { NextResponse } from "next/server";
import { compare, hashSync } from "bcryptjs";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { query } from "@/lib/db";
import { clientIpFrom, rateLimit, resetRateLimit } from "@/lib/rate-limit";
import { createSessionToken, type SessionUser } from "@/lib/session";
import { POST as schoolSignIn } from "../login/route";

/**
 * Sign-in for the mobile app.
 *
 * The console signs in with a cookie, and a browser keeps that cookie on its
 * own. A phone app keeps no cookies at all, and a browser will not even show
 * the cookie to a script — so the app asks for the session itself and holds
 * it in the secure store of the phone, sending it back with every later call.
 *
 * The rules of the sign-in are exactly the rules of the console: the same
 * password check, the same lock after five tries, the same rate limit and the
 * same entries in the login log.
 */

type UserRow = {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: string;
  campus_id?: number | null;
  locked_until?: Date | null;
  failed_login_attempts?: number;
};

// Compared when the email is unknown, so the timing never reveals which
// emails exist.
const DECOY_HASH = hashSync("decoy-password", 10);

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function POST(request: Request) {
  return corsResponse(request, await signIn(request));
}

async function signIn(request: Request) {
  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown; role?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password.trim() : "";

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required." }, { status: 400 });
  }

  if (body?.role === "parent") {
    // Reuse the web guardian login, including active/suspended status checks,
    // staff-email precedence, rate limits and the authentication audit trail.
    const result = await schoolSignIn(new Request(request.url, {
      method: "POST", headers: request.headers, body: JSON.stringify({ email, password }),
    }));
    const data = await result.json() as { user?: SessionUser; error?: string };
    if (!result.ok) return NextResponse.json(data, { status: result.status, headers: result.headers.get("Retry-After") ? { "Retry-After": result.headers.get("Retry-After")! } : {} });
    if (data.user?.role !== "parent") return NextResponse.json({ error: "Choose Staff to sign in with this account." }, { status: 403 });
    return NextResponse.json({ user: data.user, session: createSessionToken(data.user) }, { headers: { "Cache-Control": "private, no-store" } });
  }

  const ip = clientIpFrom(request);
  const userAgent = request.headers.get("user-agent") || "";
  const limit = rateLimit(`login:${ip}`);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  let user: UserRow | undefined;
  try {
    [user] = await query<UserRow>(
      `SELECT id, name, email, password_hash, role, campus_id, locked_until, failed_login_attempts
         FROM users WHERE email = :email LIMIT 1`,
      { email },
    );
  } catch (error) {
    console.error("Mobile login query failed:", error);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 503 });
  }

  const hash = user?.password_hash ?? DECOY_HASH;
  const ok = await compare(password, hash);

  const lockedUntil = user?.locked_until ? new Date(user.locked_until).getTime() : 0;
  if (user && lockedUntil > Date.now()) {
    return NextResponse.json(
      { error: "Account temporarily locked after repeated failures. Try again later or use the reset flow." },
      { status: 423 },
    );
  }

  if (!user || !ok) {
    if (user) {
      const attempts = (user.failed_login_attempts || 0) + 1;
      const lockUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      await query(`UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?`, [attempts, lockUntil, user.id]);
    }
    await query(
      `INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'login', ?, ?, 'failure', 'invalid credentials')`,
      [user?.id ?? 0, ip, userAgent],
    );
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }

  await query(
    `INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'login', ?, ?, 'success', ?)`,
    [user.id, ip, userAgent, user.email],
  );

  resetRateLimit(`login:${ip}`);
  await query(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?`, [user.id]);

  const session: SessionUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };

  // Same campus binding as the web sign-in: a principal is tied to one campus,
  // staff carry their granted campuses, the main admin stays unrestricted.
  try {
    if (user.campus_id) {
      const [campus] = await query<{ name: string }>(
        `SELECT name FROM campuses WHERE id = :id LIMIT 1`,
        { id: Number(user.campus_id) },
      );
      session.campusId = Number(user.campus_id);
      if (campus?.name) session.campusName = String(campus.name);
    } else if (user.role === "staff") {
      const grants = await query<{ name: string }>(
        `SELECT c.name FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id
          WHERE cu.user_id = :id ORDER BY c.sort_order, c.name`,
        { id: user.id },
      );
      const names = grants.map((row) => String(row.name)).filter(Boolean);
      if (names.length) session.campusNames = names;
    }
  } catch (error) {
    console.error("Campus binding lookup failed:", error);
  }

  // The session travels in the body for the app, and in a cookie as well so
  // the very same answer can open the console.
  const response = NextResponse.json({
    user: session,
    session: createSessionToken(session),
  });
  return corsResponse(request, response);
}
