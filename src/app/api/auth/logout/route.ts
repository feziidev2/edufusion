import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/session";
import { getSessionUser } from "@/lib/auth";
import { query } from "@/lib/db";

export async function POST() {
  const user = await getSessionUser();
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  // Logout is part of the security audit trail; tokens/passwords are never logged.
  try {
    if (user) {
      await query(`INSERT INTO login_events (user_id, event, ip, user_agent, result, detail) VALUES (?, 'logout', '', '', 'success', ?)`, [user.id, String(user.email)]);
    }
  } catch { /* audit must never block logout */ }
  return response;
}
