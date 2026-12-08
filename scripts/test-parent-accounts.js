/**
 * End-to-end check for the Parent Accounts feature. Mints a signed session
 * token from AUTH_SECRET (no login, no password change), then exercises the
 * API against a running dev server. Created accounts are deleted at the end.
 *
 * Usage: node scripts/test-parent-accounts.js [baseUrl]
 */
const { createHmac } = require("node:crypto");

const BASE = process.argv[2] || "http://localhost:3000";
const SESSION_COOKIE = "ef_session";
const SESSION_MAX_AGE = 60 * 60 * 8;

function token() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be at least 32 chars.");
  const user = { id: 1, name: "Admin User", email: "admin@edufusion.edu", role: "admin" };
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_MAX_AGE * 1000 })).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

let cookie = "";
async function call(method, path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: `${SESSION_COOKIE}=${cookie}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

let passed = 0;
let failed = 0;
function check(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label} ${detail}`);
  }
}

async function main() {
  cookie = token();

  console.log(`\nParent Accounts API checks against ${BASE}\n`);

  const students = await call("GET", "/api/students");
  check("GET /api/students returns rows", Array.isArray(students.data) && students.data.length > 0, `status ${students.status}`);
  const admissionNos = (students.data || []).slice(0, 2).map((row) => row.id);
  console.log(`        linking to admission numbers: ${admissionNos.join(", ") || "(none available)"}`);

  const empty = await call("GET", "/api/parent-accounts");
  check("GET /api/parent-accounts returns an array", Array.isArray(empty.data), `status ${empty.status}`);
  const before = empty.data.length;

  const invalid = await call("POST", "/api/parent-accounts", { fullName: "No Email" });
  check("POST rejects a missing email with 400", invalid.status === 400, `status ${invalid.status}`);

  const badEmail = await call("POST", "/api/parent-accounts", { fullName: "Bad Email", email: "not-an-email" });
  check("POST rejects a malformed email with 400", badEmail.status === 400, `status ${badEmail.status}`);

  const suffix = Date.now();
  const created = await call("POST", "/api/parent-accounts", {
    fullName: "Rajesh Sharma",
    email: `rajesh.${suffix}@example.com`,
    phone: "+92 300 1234567",
    relationship: "Father",
    status: "Active",
    admissionNos,
  });
  check("POST creates an account with 201", created.status === 201, `status ${created.status} ${JSON.stringify(created.data)}`);
  check("POST returns a temporary password", typeof created.data.temporaryPassword === "string" && created.data.temporaryPassword.length > 0);
  check("POST never returns the password hash", !JSON.stringify(created.data).includes("$2b$"));

  const parentId = created.data.id;

  const list = await call("GET", "/api/parent-accounts");
  check("GET list grew by one", list.data.length === before + 1, `before ${before}, after ${list.data.length}`);
  const mine = list.data.find((row) => row.id === parentId);
  check("Created account appears in the list", Boolean(mine));
  check("Account has no plain-text password field", mine ? !("password" in mine) : false);
  check("Linked children are returned", mine ? mine.children.length === admissionNos.length : false, mine ? `got ${mine?.children.length}, expected ${admissionNos.length}` : "account missing");

  const duplicate = await call("POST", "/api/parent-accounts", { fullName: "Duplicate", email: `rajesh.${suffix}@example.com` });
  check("POST rejects a duplicate email with 409", duplicate.status === 409, `status ${duplicate.status}`);
const patched = await call("PATCH", `/api/parent-accounts/${parentId}`, { status: "Inactive" });
  check("PATCH toggles status", patched.status === 200, `status ${patched.status}`);

  const afterToggle = await call("GET", "/api/parent-accounts");
  const toggled = afterToggle.data.find((row) => row.id === parentId);
  check("Status persisted as Inactive", toggled?.status === "Inactive", `got ${toggled?.status}`);

  const fullEdit = await call("PATCH", `/api/parent-accounts/${parentId}`, {
    fullName: "Rajesh Kumar",
    email: `rajesh.${suffix}@example.com`,
    relationship: "Guardian",
    status: "Active",
    admissionNos: [],
  });
  check("PATCH full edit succeeds", fullEdit.status === 200, `status ${fullEdit.status}`);

  const afterEdit = await call("GET", "/api/parent-accounts");
  const edited = afterEdit.data.find((row) => row.id === parentId);
  check("Name updated", edited?.fullName === "Rajesh Kumar", `got ${edited?.fullName}`);
  check("Relationship updated", edited?.relationship === "Guardian", `got ${edited?.relationship}`);
  check("Children detached when selection cleared", edited?.children.length === 0, `got ${edited?.children.length}`);

  const relink = await call("PATCH", `/api/parent-accounts/${parentId}`, {
    fullName: "Rajesh Kumar",
    email: `rajesh.${suffix}@example.com`,
    relationship: "Guardian",
    status: "Active",
    admissionNos,
  });
  check("Re-linking children succeeds", relink.status === 200, `status ${relink.status}`);

  const badId = await call("PATCH", "/api/parent-accounts/999999", { status: "Active" });
  check("PATCH on a missing id returns 404", badId.status === 404, `status ${badId.status}`);

  const invalidId = await call("PATCH", "/api/parent-accounts/abc", { status: "Active" });
  check("PATCH on a non-numeric id returns 400", invalidId.status === 400, `status ${invalidId.status}`);

  const removed = await call("DELETE", `/api/parent-accounts/${parentId}`);
  check("DELETE removes the account", removed.status === 200, `status ${removed.status}`);

  const afterDelete = await call("GET", "/api/parent-accounts");
  check("List returned to the original size", afterDelete.data.length === before, `before ${before}, after ${afterDelete.data.length}`);
  check("Deleted account is gone", !afterDelete.data.some((row) => row.id === parentId));

  const check2 = await call("GET", "/api/students");
  const stillLinked = check2.data.filter((row) => admissionNos.includes(row.id));
  check("Deleted guardian name is cleared from students", stillLinked.every((row) => row.father === "Guardian"), JSON.stringify(stillLinked.map((row) => `${row.id}=${row.father}`)));

  const removeAgain = await call("DELETE", `/api/parent-accounts/${parentId}`);
  check("DELETE on a missing id returns 404", removeAgain.status === 404, `status ${removeAgain.status}`);

  const noCookie = await fetch(`${BASE}/api/parent-accounts`);
  check("Unauthenticated request is rejected with 401", noCookie.status === 401, `status ${noCookie.status}`);

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error("Test run failed:", error.message);
  process.exit(1);
});