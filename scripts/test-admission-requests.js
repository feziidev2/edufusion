/**
 * End-to-end check for the Admission Requests feature (PRD module 03).
 * Mints a signed session token from AUTH_SECRET (no login needed), exercises
 * the API against a running dev server, then cleans up everything it created
 * (request + events + the draft application approval creates) directly in MySQL.
 *
 * Usage: node scripts/test-admission-requests.js [baseUrl]
 */
const { createHmac } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

const BASE = process.argv[2] || "http://localhost:3000";
const SESSION_COOKIE = "ef_session";
const SESSION_MAX_AGE = 60 * 60 * 8;

// Plain node does not read .env.local — load AUTH_SECRET + DB creds from it.
const env = {};
try {
  const raw = fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0 && !line.trim().startsWith("#")) env[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
} catch { /* rely on process.env below */ }
Object.entries(env).forEach(([key, value]) => { if (!(key in process.env)) process.env[key] = value; });

function token() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be at least 32 chars.");
  const user = { id: 1, name: "Admin User", email: "admin@edufusion.edu", role: "admin" };
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_MAX_AGE * 1000 })).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

let cookie = "";
async function call(method, apiPath, body) {
  const response = await fetch(`${BASE}${apiPath}`, {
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

const suffix = Date.now();
const testPayload = {
  studentName: `Test Student ${suffix}`,
  dateOfBirth: "2018-04-12",
  gender: "Male",
  desiredClass: "Grade 3",
  campus: "Main Campus",
  previousSchool: "Sunrise Montessori",
  guardianName: `Test Guardian ${suffix}`,
  guardianRelation: "Father",
  guardianMobile: "+92 300 1112223",
  guardianEmail: `guardian.${suffix}@example.com`,
  address: "12 Test Lane, Lahore",
  source: "Public Form",
};

async function main() {
  cookie = token();
  console.log(`\nAdmission Requests API checks against ${BASE}\n`);

  const noAuth = await fetch(`${BASE}/api/admission-requests`);
  check("Unauthenticated request is rejected with 401", noAuth.status === 401, `status ${noAuth.status}`);

  const list = await call("GET", "/api/admission-requests");
  check("GET returns an array", Array.isArray(list.data), `status ${list.status}`);

  const summary = await call("GET", "/api/admission-requests?summary=1");
  check("GET summary returns numeric counts", summary.status === 200 && typeof summary.data.pendingCount === "number" && typeof summary.data.total === "number", JSON.stringify(summary.data));
  const pendingBefore = summary.data.pendingCount;

  const invalid = await call("POST", "/api/admission-requests", { studentName: "" });
  check("POST rejects a missing student with 400", invalid.status === 400, `status ${invalid.status}`);

  const created = await call("POST", "/api/admission-requests", testPayload);
  check("POST creates a request", created.status === 201 && created.data.id > 0, JSON.stringify(created.data));
  const id = created.data.id;
  check("Request number follows REQ-<year>-<seq>", /^REQ-\d{4}-\d{4}$/.test(created.data.requestNo || ""), created.data.requestNo);
  check("New request starts as New", created.data.status === "New", created.data.status);

  const summaryAfter = await call("GET", "/api/admission-requests?summary=1");
  check("Pending badge count increased", summaryAfter.data.pendingCount === pendingBefore + 1, `${pendingBefore} -> ${summaryAfter.data.pendingCount}`);

  const filtered = await call("GET", `/api/admission-requests?status=New&q=${encodeURIComponent(`Test Student ${suffix}`)}`);
  check("Filters find the created request", Array.isArray(filtered.data) && filtered.data.some((row) => row.id === id), `rows ${filtered.data.length}`);

  const detail = await call("GET", `/api/admission-requests/${id}`);
  check("GET detail returns request + events", detail.status === 200 && detail.data.request?.id === id && Array.isArray(detail.data.events) && detail.data.events.length === 1, `status ${detail.status}`);

  const noChangesNote = await call("PATCH", `/api/admission-requests/${id}`, { action: "request-changes" });
  check("request-changes requires a parent-visible note", noChangesNote.status === 400, `status ${noChangesNote.status}`);
  const noAssessment = await call("PATCH", `/api/admission-requests/${id}`, { action: "schedule-assessment" });
  check("schedule-assessment requires a date", noAssessment.status === 400, `status ${noAssessment.status}`);
  const noRejectReason = await call("PATCH", `/api/admission-requests/${id}`, { action: "reject" });
  check("reject requires an internal reason", noRejectReason.status === 400, `status ${noRejectReason.status}`);

  const review = await call("PATCH", `/api/admission-requests/${id}`, { action: "start-review" });
  check("start-review moves to Under Review", review.status === 200 && review.data.request?.status === "Under Review", JSON.stringify(review.data.request?.status));
  check("start-review assigns the actor as reviewer", Boolean(review.data.request?.reviewer), review.data.request?.reviewer);

  // PRD step 2: assigned reviewer can be set explicitly.
  const reviewerAssign = await call("PATCH", `/api/admission-requests/${id}`, { reviewer: `Officer ${suffix}` });
  check("reviewer can be assigned explicitly", reviewerAssign.status === 200 && reviewerAssign.data.request?.reviewer === `Officer ${suffix}`, reviewerAssign.data.request?.reviewer);

  // PRD step 2: details/documents verify — upload then verify.
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const upload = await call("PATCH", `/api/admission-requests/${id}`, {
    action: "upload-document",
    docType: "Birth Certificate / B-Form",
    fileName: `birth-${suffix}.png`,
    fileType: "image/png",
    fileSize: 100,
    fileData: png,
  });
  check("document uploads", upload.status === 200 && Array.isArray(upload.data.documents) && upload.data.documents.length === 1, JSON.stringify(upload.data.error ?? upload.data.documents?.length));
  const docId = upload.data.documents?.[0]?.id;
  check("uploaded document starts Pending", upload.data.documents?.[0]?.verification === "Pending", upload.data.documents?.[0]?.verification);

  const rejectedType = await call("PATCH", `/api/admission-requests/${id}`, {
    action: "upload-document", docType: "Birth Certificate", fileName: "x.exe", fileType: "application/x-msdownload", fileSize: 10, fileData: "data:",
  });
  check("non image/PDF uploads are rejected", rejectedType.status === 400, `status ${rejectedType.status}`);

  const badDocReject = await call("PATCH", `/api/admission-requests/${id}`, { action: "verify-document", docId, verification: "Rejected" });
  check("rejecting a document requires a note", badDocReject.status === 400, `status ${badDocReject.status}`);

  const verifiedDoc = await call("PATCH", `/api/admission-requests/${id}`, { action: "verify-document", docId, verification: "Verified" });
  check("document verifies", verifiedDoc.status === 200 && verifiedDoc.data.documents?.[0]?.verification === "Verified", JSON.stringify(verifiedDoc.data.documents?.[0]));
  check("verification records the reviewer", verifiedDoc.data.documents?.[0]?.reviewedBy === "Admin User", verifiedDoc.data.documents?.[0]?.reviewedBy);

  const scheduled = await call("PATCH", `/api/admission-requests/${id}`, { action: "schedule-assessment", assessmentDate: "2026-10-20T10:00" });
  check("schedule-assessment moves to Assessment Scheduled", scheduled.status === 200 && scheduled.data.request?.status === "Assessment Scheduled", JSON.stringify(scheduled.data.request?.status));

  const approved = await call("PATCH", `/api/admission-requests/${id}`, { action: "approve" });
  check("approve moves to Approved", approved.status === 200 && approved.data.request?.status === "Approved", JSON.stringify(approved.data));
  const applicationId = approved.data.applicationId;
  check("approve creates a draft application", Number(applicationId) > 0, String(applicationId));
  check("draft application number follows APP-", /^APP-\d{4}-\d{4}$/.test(approved.data.applicationNo || ""), approved.data.applicationNo);

  const retry = await call("PATCH", `/api/admission-requests/${id}`, { action: "approve" });
  check("approve retry is idempotent (same application, no duplicate)", retry.status === 200 && Number(retry.data.applicationId) === Number(applicationId), `status ${retry.status} id ${retry.data.applicationId}`);

  const app = await call("GET", `/api/admission-applications/${applicationId}`);
  const application = app.data.application || {};
  check("wizard can load the draft application", app.status === 200 && application.status === "Draft", `status ${app.status} ${application.status}`);
  check("draft is prefilled with the student", String(application.fullName || "").includes(`Test Student ${suffix}`), application.fullName);
  check("draft is prefilled with guardian + class", application.guardianMobile === testPayload.guardianMobile && application.className === testPayload.desiredClass, `${application.guardianMobile} / ${application.className}`);

  const editTerminal = await call("PATCH", `/api/admission-requests/${id}`, { studentName: "Should Not Work" });
  check("editing an approved request is blocked with 409", editTerminal.status === 409, `status ${editTerminal.status}`);

  const detailFinal = await call("GET", `/api/admission-requests/${id}`);
  const eventNames = (detailFinal.data.events || []).map((item) => item.event);
  check(
    "audit timeline records every step in order",
    eventNames[0] === "created"
      && eventNames[eventNames.length - 1] === "approved"
      && ["review-started", "document-uploaded", "document-verified", "assessment-scheduled"].every((name) => eventNames.includes(name)),
    JSON.stringify(eventNames),
  );
  check("detail still exposes the verified document", detailFinal.data.documents?.[0]?.verification === "Verified", JSON.stringify(detailFinal.data.documents?.length));

  const page = await fetch(`${BASE}/admissions/requests`, { headers: { Cookie: `${SESSION_COOKIE}=${cookie}` } });
  const html = await page.text();
  check("GET /admissions/requests renders the screen (200)", page.status === 200 && html.includes("Admission Requests"), `status ${page.status}`);

  // ---- cleanup: remove the draft application + request + events ----
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME || "schoollms",
  });
  try {
    if (applicationId) await db.query("DELETE FROM admissions WHERE id = ? AND status = 'Draft'", [applicationId]);
    await db.query("DELETE FROM admission_requests WHERE id = ?", [id]);
    const [rows] = await db.query("SELECT id FROM admission_requests WHERE id = ?", [id]);
    check("cleanup removed the test request", rows.length === 0);
  } finally {
    await db.end();
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error("Test run failed:", error.message);
  process.exit(1);
});
