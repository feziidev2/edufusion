import { NextResponse, type NextRequest } from "next/server";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { SESSION_COOKIE, verifySessionToken, type SessionUser } from "@/lib/session";

const CAMPUS_COOKIE = "ef_campus";

function decodeCookieValue(raw: string) {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

/**
 * A campus principal always works inside their own campus, and staff only
 * inside the campuses granted to them. Rewriting the campus scope cookie here
 * means every API route that reads it is scoped even when the browser sends a
 * different campus. The main administrator has no binding and is untouched.
 */
function forcedCampusName(session: SessionUser, current: string): string | null {
  if (session.role === "admin" && session.campusId && session.campusName) return session.campusName;
  if (session.campusNames?.length) {
    const selected = decodeCookieValue(current);
    if (selected && session.campusNames.includes(selected)) return null;
    return session.campusNames[0];
  }
  return null;
}

const PUBLIC_PATHS = new Set([
  "/login",
  "/apply",
  "/api/auth/login",
  // The mobile app asks for its session itself: a phone keeps no cookies,
  // so the session travels in the answer of the sign-in.
  "/api/auth/mobile-login",
  "/api/auth/logout",
  "/api/admission-requests/public",
  // Parents have no session before they are given one. This endpoint only
  // creates a Pending request row; it grants no access to anything. The
  // staff-facing list and review live on the same route but are guarded by
  // getSessionUser() inside the handler, which the proxy cannot see.
  "/api/parent-account-requests",
  // A student has no school login: they join a live class with the class code
  // and their admission number. The join route checks both against the
  // register, and the room itself needs no session.
  "/api/lms/live-classes/join",
  // The room and the join request are opened with the ticket the student
  // received after their admission number was checked. Both routes verify
  // that ticket before they return anything.
  "/api/lms/live-classes/room",
  "/api/lms/live-classes/join-request",
  "/api/lms/live-classes/search",
  // The student course surface follows the same rule as the live class: the
  // student opens the course with the course code and their admission
  // number, and the route checks both against the register and the
  // enrolment before it hands over a ticket.
  "/api/lms/learn",
  "/lms/learn",
  // The student portal is the same idea: a student signs in with their
  // admission number and PIN, and every later call carries the pass the
  // sign-in hands back. The route checks the PIN against the register and
  // the portal account before it hands anything over.
  "/api/lms/portal",
  "/portal",
  // Meta calls the WhatsApp Cloud API webhook without a session. The route
  // verifies the handshake with the stored webhook verify token and checks
  // the payload signature when an app secret is configured.
  "/api/whatsapp/webhook",
  "/live/join",
  // Parent learning-material files: a <video> or <img> element cannot send
  // the session header, so the route accepts either the session or the
  // short-lived material ticket the sections API embeds in media URLs. The
  // route checks the ticket, the child link, and the document permission.
  "/api/guardian-access/materials/asset",
]);

// Invite acceptance is public: the recipient has no session yet, and the token
// is single-purpose — it only lets that one guardian set their own password on
// their own account. Prefix match so the token itself is not enumerated here.
// The portal has more than one door now: the quizzes, the recordings and the
// certificates of the student live under it. Each route checks the pass
// itself, so the prefix only lets the request reach the route that will
// judge it.
const PUBLIC_PREFIXES = [
  "/api/parent-invite/",
  "/parent-invite/",
  "/live/join/",
  "/lms/learn/",
  "/api/lms/portal/",
];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  /**
   * The browser asks before it sends a request that needs a header of its
   * own. The question is answered here, because the answer must not depend
   * on a session — the session is not sent by the question.
   */
  if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
    const preflight = corsPreflight(request);
    if (preflight) return preflight;
  }

  if (PUBLIC_PATHS.has(pathname)) return NextResponse.next();

  // Quiz access is validated by its per-student token in the POST body.
  if ((request.method === "GET" && ["/quiz/attempt", "/certification/verify"].includes(pathname))
    || (request.method === "POST" && ["/api/quiz-attempt", "/api/certification/verify"].includes(pathname))) {
    const response = NextResponse.next();
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  if (request.method === "GET" && (/^\/results\/(?:test|combined)\/[0-9a-f]{32}$/i.test(pathname)
    || (/^\/api\/test-management\/send-marks-to-parents\/(?:for-particular-test|for-combined-result)$/.test(pathname)
      && request.nextUrl.searchParams.has("token"))
    || (/^\/api\/exam-management\/send-marksheets-via-wa\/(?:for-particular-exam|for-final-result)$/.test(pathname)
      && request.nextUrl.searchParams.has("token")))) {
    return NextResponse.next();
  }
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return NextResponse.next();

  const cookieSession = verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (cookieSession) {
    const forced = forcedCampusName(cookieSession, request.cookies.get(CAMPUS_COOKIE)?.value ?? "");
    if (!forced) return NextResponse.next();
    const headers = new Headers(request.headers);
    const forwarded = request.cookies
      .getAll()
      .filter((cookie) => cookie.name !== CAMPUS_COOKIE)
      .map((cookie) => `${cookie.name}=${cookie.value}`);
    forwarded.push(`${CAMPUS_COOKIE}=${encodeURIComponent(forced)}`);
    headers.set("cookie", forwarded.join("; "));
    return NextResponse.next({ request: { headers } });
  }

  /**
   * The mobile app carries its session in a header, because a phone keeps no
   * cookies and a browser will not let a script set one. A session that comes
   * in that way is written onto the request as the cookie every route
   * already reads, so the rest of the school never has to know about it.
   */
  const headerSession = request.headers.get("x-ef-session");
  const headerSessionUser = verifySessionToken(headerSession);
  if (headerSession && headerSessionUser) {
    const headers = new Headers(request.headers);
    const forced = forcedCampusName(headerSessionUser, "");
    headers.set(
      "cookie",
      forced
        ? `${SESSION_COOKIE}=${headerSession}; ${CAMPUS_COOKIE}=${encodeURIComponent(forced)}`
        : `${SESSION_COOKIE}=${headerSession}`,
    );
    return NextResponse.next({ request: { headers } });
  }

  if (pathname.startsWith("/api/")) {
    return corsResponse(request, NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
  }

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("next", pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Lesson asset uploads and live class recordings are excluded from the
  // proxy on purpose: the proxy clones and buffers the request body, which
  // caps every upload at 10MB. Those routes authenticate the session
  // themselves and stream the body straight to disk, so a lesson video or a
  // class recording of any size can be uploaded.
  matcher: ["/((?!_next|favicon.ico|.*\\..*|api/lms/assets|api/lms/live-classes/recordings).*)"],
};
