/**
 * Reading query parameters.
 *
 * WHY THIS EXISTS
 *
 * Two separate defects in the Next 16.3.5 dev server on this machine make the
 * normal approaches unreliable inside a route handler:
 *
 *   1. `new URL(request.url).searchParams.get(name)` returns null and
 *      `.has(name)` returns false for a parameter that is demonstrably there.
 *      On the same object, entries(), keys(), String() and JSON.stringify() all
 *      report it correctly. A fresh `new URLSearchParams(search)` fails the
 *      same way, so it is not a stale URL.
 *
 *   2. An object returned across a module boundary does not reliably expose its
 *      own properties: the key is visible in JSON.stringify(), yet reading it
 *      by name evaluates to undefined.
 *
 * Both failures are silent. A handler that reads parameters this way runs to
 * completion, returns 200, and simply does not apply the filter the user asked
 * for — which is worse than an error.
 *
 * So nothing is delegated. This module exports the raw query STRING, and the
 * caller parses it with its own string operations. Strings and arrays built
 * locally are the one thing that has behaved correctly throughout.
 */

/** The raw query portion of a request URL, without the leading "?". */
export function rawQuery(request: Request): string {
  const url = request.url;
  const mark = url.indexOf("?");
  if (mark === -1) return "";
  const rest = url.slice(mark + 1);
  const hash = rest.indexOf("#");
  return hash === -1 ? rest : rest.slice(0, hash);
}

/**
 * Reads one parameter out of a raw query string.
 *
 * Pure String operations: split, indexOf, slice, startsWith. No URL, no
 * URLSearchParams, no objects crossing a module boundary.
 */
export function pickQuery(query: string, name: string): string {
  if (!query) return "";
  const prefix = `${name}=`;

  let start = 0;
  while (start <= query.length) {
    let end = query.indexOf("&", start);
    if (end === -1) end = query.length;
    const pair = query.slice(start, end);
    start = end + 1;
    if (!pair) continue;

    if (pair.startsWith(prefix)) {
      return decode(pair.slice(prefix.length));
    }
    // A bare `name` with no '=' is present with an empty value.
    if (pair === name) return "";
  }
  return "";
}

/** True when the parameter is present at all, even with an empty value. */
export function hasQuery(query: string, name: string): boolean {
  if (!query) return false;
  const prefix = `${name}=`;
  let start = 0;
  while (start <= query.length) {
    let end = query.indexOf("&", start);
    if (end === -1) end = query.length;
    const pair = query.slice(start, end);
    start = end + 1;
    if (pair.startsWith(prefix) || pair === name) return true;
  }
  return false;
}

function decode(value: string): string {
  const spaced = value.replace(/\+/g, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}