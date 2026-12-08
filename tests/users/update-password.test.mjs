/**
 * Update the password of an account.
 *
 * The administrator sets a new password for a colleague. The password is
 * stored hashed, the colleague signs in with it, and the old password stops
 * working.
 *
 * Run: node --test tests/users/update-password.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "./helpers.mjs";

const stamp = Date.now();
const account = {
  name: `Password Target ${stamp}`,
  email: `password.target.${stamp}@edufusion.edu`,
  password: "Classroom#2026",
};

test("the administrator sets a new password for an account", { timeout: 60_000 }, async () => {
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

    const created = await fetch(`${baseURL}/api/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify(account),
    });
    const createdBody = await created.json();
    assert.equal(created.status, 200, `the account could not be created: ${JSON.stringify(createdBody)}`);
    const userId = createdBody.user.id;

    // The first password works.
    const before = await signIn(account.email, account.password);
    assert.equal(before.response.ok, true, "the new account could not sign in with its first password");

    // A password that is too short is refused.
    const short = await fetch(`${baseURL}/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ password: "short" }),
    });
    assert.equal(short.status, 400, "a short password must be refused");

    // The administrator sets a new password.
    const newPassword = "NewPass#2026";
    const patched = await fetch(`${baseURL}/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ password: newPassword }),
    });
    const patchedBody = await patched.json();
    assert.equal(patched.status, 200, `the password could not be changed: ${JSON.stringify(patchedBody)}`);
    assert.match(patchedBody.message ?? "", /password/i);
    assert.equal("password" in (patchedBody.user ?? {}), false, "the password must never be returned");

    // The old password stops working, the new one works.
    const oldPassword = await signIn(account.email, account.password);
    assert.equal(oldPassword.response.ok, false, "the old password must not work any more");
    const after = await signIn(account.email, newPassword);
    assert.equal(after.response.ok, true, "the new password must work");

    // The password is stored hashed.
    const [rows] = await database.query("SELECT password_hash FROM users WHERE id = ?", [userId]);
    assert.notEqual(rows[0].password_hash, newPassword, "the password must not be stored in clear");
    assert.match(String(rows[0].password_hash), /^\$2[aby]\$/, "the password must be a bcrypt hash");

    // A staff account cannot change the password of another account.
    const staff = await signIn("ahmed@edufusion.edu", "Admin@2026");
    assert.equal(staff.response.ok, true, "the staff account could not sign in");
    const forbidden = await fetch(`${baseURL}/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: staff.cookie },
      body: JSON.stringify({ password: "Hacked#2026" }),
    });
    assert.equal(forbidden.status, 403, "a staff account must not change a password");
  } finally {
    await database.query(
      "DELETE FROM user_module_access WHERE user_id IN (SELECT id FROM users WHERE email = ?)",
      [account.email],
    );
    await database.query("DELETE FROM admin_role_users WHERE user_id IN (SELECT id FROM users WHERE email = ?)", [account.email]);
    await database.query("DELETE FROM campus_users WHERE user_id IN (SELECT id FROM users WHERE email = ?)", [account.email]);
    await database.query("DELETE FROM users WHERE email = ?", [account.email]);
    await database.end();
  }
});
