/**
 * The access list ("who is getting access").
 *
 * An administrator ticks the modules a colleague may open. The colleague's
 * menu then carries exactly those sections, and the access can be re-edited
 * afterwards without touching the account itself.
 *
 * Run: node --test tests/users/access-list.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "./helpers.mjs";

const stamp = Date.now();
const account = {
  name: `Access Tester ${stamp}`,
  email: `access.tester.${stamp}@edufusion.edu`,
  password: "Classroom#2026",
};

/** The sidebar of a page, without the rest of the screen. */
function sidebarOf(html) {
  const start = html.indexOf('id="primary-sidebar-nav"');
  if (start < 0) return "";
  const end = html.indexOf("</nav>", start);
  return html.slice(start, end);
}

function hasSection(html, label) {
  return sidebarOf(html).includes(`nav-label">${label}`);
}

test("the ticked sections decide the menu of the new account and can be re-edited", { timeout: 60_000 }, async () => {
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
    assert.deepEqual(createdBody.user.modules, ["Admission Management", "Fee Payment"], "only the ticked sections are stored");

    const newcomer = await signIn(account.email, account.password);
    assert.equal(newcomer.response.ok, true, "the new account could not sign in");

    const dashboard = await fetch(`${baseURL}/dashboard`, { headers: { cookie: newcomer.cookie } });
    const html = await dashboard.text();
    assert.ok(hasSection(html, "Admission Management"), "a ticked module must be in the menu");
    assert.ok(hasSection(html, "Fee Payment"), "a ticked module must be in the menu");
    assert.ok(!hasSection(html, "Accounting"), "an unticked module must stay out of the menu");
    assert.ok(!hasSection(html, "Reporting Area"), "an unticked module must stay out of the menu");
    assert.ok(hasSection(html, "Dashboard"), "the dashboard is always open");

    // A page of a module that was not granted sends the account back home.
    const blocked = await fetch(`${baseURL}/accounting`, { headers: { cookie: newcomer.cookie }, redirect: "manual" });
    assert.ok([307, 308].includes(blocked.status), `the blocked page answered ${blocked.status}`);
    assert.match(blocked.headers.get("location") ?? "", /\/dashboard$/);

    // The access is re-edited: the account keeps its sign-in, the menu changes.
    const patched = await fetch(`${baseURL}/api/users/${createdBody.user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ modules: ["Reporting Area"] }),
    });
    const patchedBody = await patched.json();
    assert.equal(patched.status, 200, `the access could not be re-edited: ${JSON.stringify(patchedBody)}`);
    assert.deepEqual(patchedBody.user.modules, ["Reporting Area"]);

    const after = await fetch(`${baseURL}/dashboard`, { headers: { cookie: newcomer.cookie } });
    const afterHtml = await after.text();
    assert.ok(hasSection(afterHtml, "Reporting Area"), "the re-edited module must be in the menu");
    assert.ok(!hasSection(afterHtml, "Grades & Reports"), "only the ticked section may be in the menu");
    assert.ok(!hasSection(afterHtml, "Admission Management"), "the removed module must leave the menu");

    const stillBlocked = await fetch(`${baseURL}/admissions/new`, { headers: { cookie: newcomer.cookie }, redirect: "manual" });
    assert.ok([307, 308].includes(stillBlocked.status), "the removed module must be closed again");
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

test("a staff account sees only the sections that were ticked for it", { timeout: 60_000 }, async () => {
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
      body: JSON.stringify({
        ...account,
        role: "staff",
        modules: ["LMS Online", "Academics & Courses", "Video Tutorials"],
      }),
    });
    const createdBody = await created.json();
    assert.equal(created.status, 200, `the staff account could not be created: ${JSON.stringify(createdBody)}`);
    assert.equal(createdBody.user.role, "staff");

    const colleague = await signIn(account.email, account.password);
    assert.equal(colleague.response.ok, true, "the staff account could not sign in");

    const dashboard = await fetch(`${baseURL}/dashboard`, { headers: { cookie: colleague.cookie } });
    const html = await dashboard.text();
    assert.ok(hasSection(html, "LMS Online"), "the ticked section must be in the menu");
    assert.ok(!hasSection(html, "Accounting"), "an unticked section must stay out of the menu");
    assert.ok(!hasSection(html, "Reporting Area"), "an unticked section must stay out of the menu");
    assert.ok(!hasSection(html, "Admission Management"), "an unticked section must stay out of the menu");
    assert.ok(hasSection(html, "Dashboard"), "the dashboard is always open");

    const deepLink = await fetch(`${baseURL}/reports/class-wise-basic-reports`, { headers: { cookie: colleague.cookie }, redirect: "manual" });
    assert.ok([307, 308].includes(deepLink.status), "a screen inside a closed section must be closed as well");

    const blocked = await fetch(`${baseURL}/reports`, { headers: { cookie: colleague.cookie }, redirect: "manual" });
    assert.ok([307, 308].includes(blocked.status), `the blocked page answered ${blocked.status}`);
    assert.match(blocked.headers.get("location") ?? "", /\/dashboard$/);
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
