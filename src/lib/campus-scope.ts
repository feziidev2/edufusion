/**
 * Server-side campus scoping (PRD module 38: "Campus switch filters all screens").
 *
 * The topbar switcher writes the selected campus to the `ef_campus` cookie (see
 * src/lib/campus-context.ts), so every API route can read it without the client
 * having to thread a query parameter through each fetch call.
 *
 * An absent or empty cookie means "All Campuses", which deliberately applies no
 * filter — the agreed default, so no data is hidden until a user narrows the
 * view explicitly.
 *
 * Lives apart from campus-context.ts because that module is marked "use client";
 * API routes must not pull client-only code into the server bundle.
 *
 * NOTE (PRD module 39): the cookie value is client-controlled, so it is a display
 * scope, not an authorization boundary. Enforcing "allowed users per campus"
 * belongs to the roles module, which must check permissions server-side rather
 * than trusting this value.
 */
const COOKIE_NAME = "ef_campus";

/** Read the selected campus from the request cookie, or "" for "All Campuses". */
export function campusFromCookie(request: Request): string {
  const raw = request.headers.get("cookie") ?? "";
  const match = raw.match(new RegExp(`(?:^|\\s*;\\s*)${COOKIE_NAME}=([^;]*)`));
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return "";
  }
}

/**
 * WHERE fragment scoped to the selected campus, or an empty fragment when "All
 * Campuses" is active.
 *
 * `column` is a developer-supplied SQL identifier (e.g. "campus", "s.campus"),
 * never request input, so interpolating it is safe. The campus *value* is always
 * bound as a parameter.
 *
 *   const scope = campusScope(request, "d.campus");
 *   db.query(`SELECT ... FROM departments d ${scope.sql ? `WHERE ${scope.sql}` : ""}`, scope.values);
 *
 * For queries that already build a WHERE clause, use ` AND ${scope.sql}` instead.
 */
export function campusScope(request: Request, column: string): { sql: string; values: string[] } {
  const campus = campusFromCookie(request);
  if (!campus) return { sql: "", values: [] };
  return { sql: `${column} = ?`, values: [campus] };
}
