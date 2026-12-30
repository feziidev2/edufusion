import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionToken, type SessionUser } from "@/lib/session";

/** Reads the signed session cookie in route handlers / server components. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  return verifySessionToken(store.get(SESSION_COOKIE)?.value);
}

/**
 * The session of a request, cookie first, X-Ef-Session header second.
 *
 * The proxy already rewrites the header onto the cookie for most routes,
 * but routes excluded from the proxy (recordings are streamed, not
 * buffered) never pass through it — and a phone keeps no cookies anyway,
 * so the routes the mobile app drives fall back to the header themselves.
 */
export async function getSessionUserFrom(request: Request): Promise<SessionUser | null> {
  const byCookie = await getSessionUser().catch(() => null);
  if (byCookie) return byCookie;
  return verifySessionToken(request.headers.get("x-ef-session") ?? undefined);
}