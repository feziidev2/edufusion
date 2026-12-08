/**
 * Shared helpers for the account tests.
 *
 * The login route rate-limits by IP (5 attempts per 15 minutes). The account
 * tests run in parallel and each opens its own session, so a sign-in that is
 * refused with 429 is retried until the bucket is free again.
 */

export const baseURL = process.env.APP_URL || "http://localhost:3000";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function signIn(email, password, attempts = 12) {
  let last = null;
  for (let round = 0; round < attempts; round += 1) {
    const response = await fetch(`${baseURL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    last = response;
    if (response.status !== 429) {
      const cookie = (response.headers.getSetCookie?.() ?? [])
        .map((entry) => entry.split(";")[0])
        .join("; ");
      return { response, cookie };
    }
    await wait(700);
  }
  return { response: last, cookie: "" };
}

/** The session cookie of a signed-in account, ready for a browser context. */
export async function sessionCookie(email, password) {
  const { response, cookie } = await signIn(email, password);
  if (!response.ok) throw new Error(`the sign-in of ${email} failed with ${response.status}`);
  const [name, ...rest] = cookie.split("=");
  return { name, value: rest.join("="), domain: "localhost", path: "/" };
}
