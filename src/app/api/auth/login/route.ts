import { NextResponse } from "next/server";
import { compare, hashSync } from "bcryptjs";
import { query } from "@/lib/db";
import { SESSION_COOKIE, SESSION_MAX_AGE, createSessionToken, type SessionUser } from "@/lib/session";
import { clientIpFrom, rateLimit } from "@/lib/rate-limit";

type UserRow = { id: number; name: string; email: string; password_hash: string; role: string };

// Compared when the email is unknown, so login timing doesn't reveal which emails exist.
const DECOY_HASH = hashSync("decoy-password", 10);

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  // Trim guards against invisible whitespace picked up when copying the password from chat/docs.
  const password = typeof body?.password === "string" ? body.password.trim() : "";

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required." }, { status: 400 });
  }

  const ip = clientIpFrom(request);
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
      `SELECT id, name, email, password_hash, role
       FROM users
       WHERE email = :email
       LIMIT 1`,
      { email },
    );
  } catch (error) {
    // Never leak DB/connection details to the client; log server-side only.
    console.error("Login query failed:", error);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 503 });
  }

  const ok = await compare(password, user?.password_hash ?? DECOY_HASH);
  if (!user || !ok) {
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }

  const session: SessionUser = { id: user.id, name: user.name, email: user.email, role: user.role };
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