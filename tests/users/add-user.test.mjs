/**
 * "Add User" (admin sidebar) end-to-end.
 *
 * A signed-in administrator creates a colleague, the new account can sign in,
 * and the new account gets the full admin navigation. The user is removed
 * again at the end so the register is left exactly as it was.
 *
 * Run: node --test tests/users/add-user.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "./helpers.mjs";

const stamp = Date.now();
const account = {
  name: `New Admin ${stamp}`,
  email: `new.admin.${stamp}@edufusion.edu`,
  password: "Classroom#2026",
};

function addUser(cookie, body) {
  return fetch(`${baseURL}/api/users`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

test("an administrator can add a colleague who signs in with full access", { timeout: 60_000 }, async () => {
  const database = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });

  try {
    const admin = await signIn("admin@edufusion.edu", "password123");
    assert.equal(admin.response.ok, true, "the administrator could not sign in");

    const created = await addUser(admin.cookie, account);
    const createdBody = await created.json().catch(() => ({}));
    assert.equal(created.status, 200, `the account could not be created: ${JSON.stringify(createdBody)}`);
    assert.equal(createdBody.user?.email, account.email);
    assert.equal(createdBody.user?.role, "admin", "a full-access account must be an administrator");
    assert.equal("password" in (createdBody.user ?? {}), false, "the password must never be returned");

    const [rows] = await database.query("SELECT name, email, role FROM users WHERE email = ?", [account.email]);
    assert.equal(rows.length, 1, "the account must be stored");
    assert.equal(rows[0].role, "admin");

    const newcomer = await signIn(account.email, account.password);
    assert.equal(newcomer.response.ok, true, "the new account could not sign in");

    const dashboard = await fetch(`${baseURL}/dashboard`, {
      headers: { cookie: newcomer.cookie },
      redirect: "manual",
    });
    assert.equal(dashboard.status, 200, "the new account cannot open the dashboard");
    const html = await dashboard.text();
    for (const module of ["Admission Management", "Fee Payment", "Accounting", "Reporting Area"]) {
      assert.ok(html.includes(module), `the new account is missing the ${module} menu`);
    }

    const unauthorised = await addUser("", account);
    assert.equal(unauthorised.status, 401, "a signed-out visitor must not create an account");

    const staff = await signIn("ahmed@edufusion.edu", "Admin@2026");
    assert.equal(staff.response.ok, true, "the staff account could not sign in");
    const forbidden = await addUser(staff.cookie, { ...account, email: `blocked.${stamp}@edufusion.edu` });
    assert.equal(forbidden.status, 403, "a staff account must not create an account");
  } finally {
    await database.query("DELETE FROM admin_role_users WHERE user_id IN (SELECT id FROM users WHERE email = ?)", [account.email]);
    await database.query("DELETE FROM users WHERE email = ?", [account.email]);
    await database.end();
  }
});
