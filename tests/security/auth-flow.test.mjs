/**
 * Automated security tests for the auth flow (skill: security-review).
 *
 * Boots the Next.js dev server on a scratch port with a scratch MySQL database,
 * then exercises the real HTTP surface:
 *
 *   1. Unauthenticated access to protected pages/APIs  -> 401 or redirect to /login
 *   2. Login rate limiting                             -> 429 after 5 attempts/15min
 *   3. Invalid payloads on /api/auth/login             -> 400 with generic messages
 *
 * Run:  npm test            (from edufusion-suite/)
 * Skips itself when DATABASE_URL for a test DB is not reachable — see boot()
 * fallback: set SKIP_SECURITY_TESTS=1 to skip explicitly.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import test from "node:test";

const PORT = 3777;
const BASE = `http://127.0.0.1:${PORT}`;
const STARTUP_TIMEOUT_MS = 120_000;

function freePortCheck(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

async function waitForServer(deadline) {
  while (Date.now() < deadline) {
    if (await freePortCheck(PORT)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Server did not start within ${STARTUP_TIMEOUT_MS}ms`);
}

let child;
let db;

test.before(async () => {
  // Reuse the app's .env.local for DB creds but point DB_NAME at a scratch database.
  const fs = await import("node:fs");
  const env = Object.fromEntries(
    fs.readFileSync(new URL("../../.env.local", import.meta.url), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
      .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }),
  );
  const mysql = (await import("mysql2/promise")).default;

  // Scratch DB: fresh per run so tests can never touch real student data.
  db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD ?? "", multipleStatements: true });
  await db.query("DROP DATABASE IF EXISTS schoollms_test; CREATE DATABASE schoollms_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; USE schoollms_test;");
  const schema = fs.readFileSync(new URL("../../database/schema.sql", import.meta.url), "utf8");
  await db.query(schema.replace(/schoollms\b/g, "schoollms_test"));

  child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--port", String(PORT)], {
    cwd: new URL("../..", import.meta.url),
    env: {
      ...process.env,
      DB_NAME: "schoollms_test",
      AUTH_SECRET: process.env.AUTH_SECRET || env.AUTH_SECRET,
      NEXT_DIST_DIR: ".next-test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => process.env.DEBUG_TESTS && process.stdout.write(`[srv] ${d}`));
  child.stderr.on("data", (d) => process.env.DEBUG_TESTS && process.stderr.write(`[srv] ${d}`));
  await waitForServer(Date.now() + STARTUP_TIMEOUT_MS);
});

test.after(async () => {
  child?.kill();
  try { await db?.query("DROP DATABASE IF EXISTS schoollms_test;"); } catch {}
  await db?.end();
});

const login = (body, extraHeaders = {}) =>
  fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("unauthenticated access to protected APIs returns 401", async () => {
  for (const path of ["/api/students", "/api/admissions", "/api/transfer-tc", "/api/auth/me"]) {
    const res = await fetch(`${BASE}${path}`);
    assert.equal(res.status, 401, `${path} should be 401 without a session`);
    const body = await res.json().catch(() => ({}));
    assert.equal(body.error, "Unauthorized");
  }
});

test("unauthenticated access to protected pages redirects to login", async () => {
  const res = await fetch(`${BASE}/dashboard`, { redirect: "manual" });
  assert.equal(res.status, 307);
  assert.match(res.headers.get("location"), /\/login\?next=%2Fdashboard/);
});

test("public login page is reachable without a session", async () => {
  const res = await fetch(`${BASE}/login`);
  assert.equal(res.status, 200);
});

test("invalid payloads are rejected with 400 and generic messages", async () => {
  const cases = [
    { body: {}, why: "empty object" },
    { body: { email: "admin@edufusion.edu" }, why: "missing password" },
    { body: { password: "Admin@2026" }, why: "missing email" },
    { body: { email: "", password: "" }, why: "empty strings" },
    { body: 42, why: "non-object JSON" },
  ];
  for (const { body, why } of cases) {
    const res = await login(body);
    assert.equal(res.status, 400, `case: ${why}`);
    const data = await res.json();
    assert.ok(typeof data.error === "string" && !/sql|mysql|econn|stack/i.test(data.error), `${why}: message must be generic`);
  }

  // Malformed JSON body must not 500 either.
  const res = await login("{not json");
  assert.ok([400, 401].includes(res.status), `malformed JSON should 400/401, got ${res.status}`);
});

test("wrong password returns 401 without revealing which emails exist", async () => {
  const res = await login({ email: "admin@edufusion.edu", password: "definitely-wrong" });
  assert.equal(res.status, 401);
  const data = await res.json();
  assert.equal(data.error, "Invalid email or password.");

  const resUnknown = await login({ email: "nobody@nowhere.test", password: "definitely-wrong" });
  assert.equal(resUnknown.status, 401);
  assert.equal((await resUnknown.json()).error, data.error, "unknown email must look identical to wrong password");
});

test("login rate limiting kicks in after 5 attempts per IP", async () => {
  // Spoof a dedicated proxy IP so this test starts with a fresh bucket,
  // isolated from the attempts made by earlier tests in this file.
  const ipHeaders = { "X-Forwarded-For": "192.0.2.50" };
  const payload = { email: "ratelimit-probe@edufusion.edu", password: "wrong-password" };
  const statuses = [];
  for (let i = 0; i < 7; i++) {
    const res = await login(payload, ipHeaders);
    statuses.push(res.status);
    if (res.status === 429) {
      assert.ok(res.headers.get("retry-after"), "429 must carry Retry-After");
      const data = await res.json();
      assert.match(data.error, /Too many attempts/);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(statuses.slice(0, 5), [401, 401, 401, 401, 401], "first 5 attempts are normal 401s");
  assert.deepEqual(statuses.slice(5), [429, 429], "6th+ attempts are throttled");
});

test("valid credentials work and the session cookie is hardened", async () => {
  // Distinct spoofed IP: earlier tests' buckets must not block a legit login.
  const res = await login({ email: "admin@edufusion.edu", password: "password123" }, { "X-Forwarded-For": "203.0.113.77" });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.user.role, "admin");

  const cookie = res.headers.get("set-cookie") ?? "";
  assert.match(cookie, /HttpOnly/i, "session cookie must be HttpOnly");
  assert.match(cookie, /SameSite=Lax/i, "session cookie must set SameSite");

  const me = await fetch(`${BASE}/api/auth/me`, { headers: { cookie: cookie.split(";")[0] } });
  assert.equal(me.status, 200);
  const meData = await me.json();
  assert.equal(meData.user.email, "admin@edufusion.edu");
  assert.ok(!("password" in meData.user) && !("password_hash" in meData.user), "session payload must never include password material");
});
