/**
 * Cross-origin rules for the mobile app.
 *
 * The phone app lives in its own folder and has its own origin, so the
 * school server has to answer it. On a device this never comes up — a
 * native app sends no origin at all — but the app also runs in a browser,
 * and there the rules of the web apply.
 *
 * Only a loopback origin is let in: the developer machine of the school.
 * Anything else on the internet is answered as if the app were not there.
 * The `Vary` header keeps caches honest about it.
 */

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The headers to put on an answer the mobile app asked for. */
export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin) return {};

  let hostname = "";
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (!LOOPBACK.has(hostname)) return {};

  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Accept,X-Ef-Session,X-Portal-Pass",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

/** Whether a preflight answer is allowed at all. */
export function corsPreflight(request: Request): Response | null {
  if (request.method !== "OPTIONS") return null;
  const headers = corsHeaders(request);
  if (!Object.keys(headers).length) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, { status: 204, headers });
}

/**
 * Put the rules on an answer.
 *
 * The answer is not touched when the caller is not a browser, so the
 * ordinary path of the console stays exactly as it was.
 */
export function corsResponse(request: Request, response: Response): Response {
  const cors = corsHeaders(request);
  if (!Object.keys(cors).length) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
