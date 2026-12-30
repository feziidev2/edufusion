import { NextResponse } from "next/server";
import { compare, hashSync } from "bcryptjs";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { query } from "@/lib/db";
import { SESSION_COOKIE, SESSION_MAX_AGE, createSessionToken, type SessionUser } from "@/lib/session";
import { clientIpFrom, rateLimit, resetRateLimit } from "@/lib/rate-limit";

type UserRow = { id: number; name: string; email: string; password_hash: string; role: string; campus_id?: number | null; locked_until?: Date | null; failed_login_attempts?: number };

// Guardians live in their own table, not in `users`. They get role "parent"
// and a session with their own id, which /api/guardian-access uses to resolve
// exactly which children they may see.
type GuardianRow = {
  id: number;
  full_name: string;
  email: string;
  password_hash: string | null;
  status: string;
};

// Compared when the email is unknown, so login timing doesn't reveal which emails exist.
const DECOY_HASH = hashSync("decoy-password", 10);

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

export async function POST(request: Request) {
  return corsResponse(request, await signIn(request));
}

async function signIn(request: Request) {
  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  // Trim guards against invisible whitespace picked up when copying the password from chat/docs.
  const password = typeof body?.password === "string" ? body.password.trim() : "";

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required." }, { status: 400 });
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
  let guardian: GuardianRow | undefined;
  try {
    [user] = await query<UserRow>(
      `SELECT id, name, email, password_hash, role, campus_id, locked_until, failed_login_attempts
       FROM users
       WHERE email = :email
       LIMIT 1`,
      { email },
    );

    // Staff accounts take precedence. A guardian is only considered when no
    // staff account owns that email, so an email can never resolve to the
    // weaker of the two.
    if (!user) {
      [guardian] = await query<GuardianRow>(
        `SELECT id, full_name, email, password_hash, status
           FROM parent_accounts
          WHERE email = :email
          LIMIT 1`,
        { email },
      );
    }
  } catch (error) {
    // Never leak DB/connection details to the client; log server-side only.
    console.error("Login query failed:", error);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 503 });
  }

  const hash = user?.password_hash ?? guardian?.password_hash ?? DECOY_HASH;
  const ok = await compare(password, hash);

  // Account lockout from repeated failures (Change Password > Security posture).
  const lockedUntil = user?.locked_until ? new Date(user.locked_until).getTime() : 0;
  if (user && lockedUntil > Date.now()) {
    return NextResponse.json({ error: "Account temporarily locked after repeated failures. Try again later or use the reset flow." }, { status: 423 });
  }

  if (guardian) {
    // A correct password on a non-active account still gets the generic
    // "invalid" message for Pending/Verified so a half-set-up account cannot
    // be probed. Suspended gets its own message, because a blocked guardian
    // needs to know they must call the school rather than keep guessing.
    if (!ok) {
      await query(`INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'login', ?, ?, 'failure', 'guardian invalid')`, [guardian.id, ip, userAgent]);
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }
    if (guardian.status === "Suspended") {
      return NextResponse.json({ error: "This account is suspended. Please contact the school." }, { status: 403 });
    }
    if (guardian.status !== "Active") {
      await query(`INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'login', ?, ?, 'failure', 'guardian not active')`, [guardian.id, ip, userAgent]);
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }
  } else if (!user || !ok) {
    // Repeated failures lock the account (5 attempts -> 15 min lock).
    if (user) {
      const attempts = (user.failed_login_attempts || 0) + 1;
      const lockUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      await query(`UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?`, [attempts, lockUntil, user.id]);
    }
    await query(`INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'login', ?, ?, 'failure', 'invalid credentials')`, [user?.id ?? 0, ip, userAgent]);
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }

  // Successful sign-in is written to the security audit trail (passwords and
  // tokens themselves are never logged).
  await query(`INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'login', ?, ?, 'success', ?)`, [user?.id ?? 0, ip, userAgent, user ? String(user.email) : "guardian"]);

  const session: SessionUser = user
    ? { id: user.id, name: user.name, email: user.email, role: user.role }
    : { id: guardian!.id, name: guardian!.full_name, email: guardian!.email, role: "parent" };

  // Bind the session to the campus this account belongs to. A campus principal
  // gets their single campus; staff carry the campuses granted to them. The
  // main administrator has no campus_id and stays unrestricted.
  if (user) {
    if (user.campus_id) session.campusId = Number(user.campus_id);
    try {
      if (user.campus_id) {
        const campuses = await query<{ name: string }>(
          `SELECT name FROM campuses WHERE id = :id LIMIT 1`,
          { id: Number(user.campus_id) },
        );
        if (campuses?.[0]?.name) session.campusName = String(campuses[0].name);
      } else if (user.role === "staff") {
        const grants = await query<{ name: string }>(
          `SELECT c.name FROM campus_users cu JOIN campuses c ON c.id = cu.campus_id
            WHERE cu.user_id = :id ORDER BY c.sort_order, c.name`,
          { id: user.id },
        );
        const names = (grants ?? []).map((row) => String(row.name)).filter(Boolean);
        if (names.length) session.campusNames = names;
      }
    } catch (error) {
      console.error("Campus binding lookup failed:", error);
    }
  }

  if (guardian) {
    // Recorded so the Manage Accounts grid shows a real last-login instead of
    // "Never" forever.
    try {
      await query(`UPDATE parent_accounts SET last_login_at = NOW() WHERE id = :id`, { id: guardian.id });
    } catch (error) {
      console.error("Guardian last_login_at update failed:", error);
    }
  }

  // A proven-legit sign-in gets a clean slate: earlier typos shouldn't lock out a
  // user who just logged in, and success shouldn't consume an attempt.
  resetRateLimit(`login:${ip}`);
  if (user) {
    await query(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?`, [user.id]);
  }
  const response = NextResponse.json({ user: session });
  response.cookies.set(SESSION_COOKIE, createSessionToken(session), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
  return response;
}