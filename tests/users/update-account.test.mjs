/**
 * Update Accounts.
 *
 * An administrator updates an existing account: the name, the email address,
 * the access level and the campus. The modules of the account are changed
 * separately ("Edit access") and stay untouched here.
 *
 * Run: node --test tests/users/update-account.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "./helpers.mjs";

const stamp = Date.now();
const account = {
  name: `Update Target ${stamp}`,
  email: `update.target.${stamp}@edufusion.edu`,
  password: "Classroom#2026",
};

test("an administrator updates an account without touching its access", { timeout: 60_000 }, async () => {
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
      body: JSON.stringify({ ...account, modules: ["Admission Management", "Fee Payment"] }),
    });
    const createdBody = await created.json();
    assert.equal(created.status, 200, `the account could not be created: ${JSON.stringify(createdBody)}`);
    const userId = createdBody.user.id;

    const newEmail = `update.target.renamed.${stamp}@edufusion.edu`;
    const patched = await fetch(`${baseURL}/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ name: "Updated Name", email: newEmail, role: "staff", campusScope: "Main Campus" }),
    });
    const patchedBody = await patched.json();
    assert.equal(patched.status, 200, `the account could not be updated: ${JSON.stringify(patchedBody)}`);
    assert.equal(patchedBody.user.name, "Updated Name");
    assert.equal(patchedBody.user.email, newEmail);
    assert.equal(patchedBody.user.role, "staff");
    // The module access was not part of the request, so it stays as it was.
    assert.deepEqual(patchedBody.user.modules, ["Admission Management", "Fee Payment"]);

    const list = await fetch(`${baseURL}/api/users`, { headers: { cookie: admin.cookie } });
    const listBody = await list.json();
    const saved = listBody.users.find((user) => user.id === userId);
    assert.equal(saved.email, newEmail, "the account list must show the new email");
    assert.equal(saved.role, "staff");
    assert.equal(saved.campusScope, "Main Campus");

    const [rows] = await database.query("SELECT name, email, role FROM users WHERE id = ?", [userId]);
    assert.equal(rows[0].name, "Updated Name");
    assert.equal(rows[0].email, newEmail);
    assert.equal(rows[0].role, "staff");

    // The email of another account cannot be taken over.
    const duplicate = await fetch(`${baseURL}/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ email: "admin@edufusion.edu" }),
    });
    assert.equal(duplicate.status, 409, "an email that already exists must be refused");

    // A staff account cannot update other accounts.
    const staff = await signIn("ahmed@edufusion.edu", "Admin@2026");
    assert.equal(staff.response.ok, true, "the staff account could not sign in");
    const forbidden = await fetch(`${baseURL}/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: staff.cookie },
      body: JSON.stringify({ name: "Hacked" }),
    });
    assert.equal(forbidden.status, 403, "a staff account must not update an account");
  } finally {
    await database.query(
      "DELETE FROM user_module_access WHERE user_id IN (SELECT id FROM users WHERE email IN (?, ?))",
      [account.email, `update.target.renamed.${stamp}@edufusion.edu`],
    );
    await database.query("DELETE FROM admin_role_users WHERE user_id IN (SELECT id FROM users WHERE email IN (?, ?))", [
      account.email,
      `update.target.renamed.${stamp}@edufusion.edu`,
    ]);
    await database.query("DELETE FROM campus_users WHERE user_id IN (SELECT id FROM users WHERE email IN (?, ?))", [
      account.email,
      `update.target.renamed.${stamp}@edufusion.edu`,
    ]);
    await database.query("DELETE FROM users WHERE email IN (?, ?)", [
      account.email,
      `update.target.renamed.${stamp}@edufusion.edu`,
    ]);
    await database.end();
  }
});
