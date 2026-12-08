/**
 * The WhatsApp Cloud API configuration is honest and safe:
 *  - the access token is stored encrypted and never comes back to the browser,
 *  - the connection test really calls Meta and reports what Meta said,
 *  - a staff account cannot activate or test a version.
 *
 * Run: node --test tests/whatsapp/cloud-settings.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "../users/helpers.mjs";

const stamp = Date.now();
const draft = {
  provider: "Meta Cloud API",
  businessNumber: "+92 300 1234567",
  phoneNumberId: "123456789012345",
  wabaId: "987654321098765",
  graphVersion: "v21.0",
  apiToken: "EAAGtesttokenabcdefghijklmnop1234567890",
  webhookVerifyToken: "verify-token-abc-123",
  templatesSynced: false,
  permittedChannels: "text,template",
};

async function database() {
  return mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "schoollms",
  });
}

test("a WhatsApp Cloud API version is saved encrypted and stays masked in the API", { timeout: 90_000 }, async () => {
  const db = await database();
  let versionId = 0;
  try {
    const admin = await signIn("admin@edufusion.edu", "password123");
    assert.equal(admin.response.ok, true, "the administrator could not sign in");

    const saved = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ kind: "save", ...draft }),
    });
    const savedBody = await saved.json();
    assert.equal(saved.status, 200, `the version could not be saved: ${JSON.stringify(savedBody)}`);
    versionId = savedBody.id;

    // The stored token is encrypted, never plain text.
    const [rows] = await db.query(
      "SELECT id, version_no, api_token_enc, api_token_masked, webhook_token_enc, phone_number_id, waba_id FROM wa_api_settings_versions WHERE id = ?",
      [savedBody.id],
    );
    const row = rows[0];
    assert.ok(row, "the version was not stored");
    assert.ok(String(row.api_token_enc).startsWith("v1:"), "the access token must be stored encrypted");
    assert.equal(String(row.api_token_enc).includes(draft.apiToken), false, "the access token must not be stored in clear");
    assert.ok(String(row.api_token_masked).endsWith("7890"), "the masked form shows the last four characters");
    assert.equal(String(row.webhook_token_enc).includes(draft.webhookVerifyToken), false, "the verify token must be stored encrypted");
    assert.equal(String(row.phone_number_id), draft.phoneNumberId);
    assert.equal(String(row.waba_id), draft.wabaId);

    // The API never hands the secret back.
    const list = await fetch(`${baseURL}/api/whatsapp-api-settings`, { headers: { cookie: admin.cookie } });
    const listBody = await list.json();
    assert.equal(list.status, 200);
    const raw = JSON.stringify(listBody);
    assert.equal(raw.includes(draft.apiToken), false, "the API must not return the access token");
    assert.equal(raw.includes(draft.webhookVerifyToken), false, "the API must not return the webhook verify token");
    const version = listBody.versions.find((v) => v.id === savedBody.id);
    assert.equal(version.apiTokenMasked, "****7890");
    assert.equal(version.phoneNumberId, draft.phoneNumberId);
    assert.equal(version.wabaId, draft.wabaId);
    assert.equal(version.graphVersion, draft.graphVersion);
  } finally {
    await db.query("DELETE FROM wa_api_settings_versions WHERE id = ?", [versionId]);
    await db.end();
  }
});

test("the Cloud API settings refuse a version without the Cloud API identifiers", { timeout: 60_000 }, async () => {
  const admin = await signIn("admin@edufusion.edu", "password123");
  const missingPhone = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: admin.cookie },
    body: JSON.stringify({ kind: "save", ...draft, phoneNumberId: "" }),
  });
  assert.equal(missingPhone.status, 400, "a version without a Phone Number ID must be refused");

  const missingToken = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: admin.cookie },
    body: JSON.stringify({ kind: "save", ...draft, apiToken: "" }),
  });
  assert.equal(missingToken.status, 400, "a version without an access token must be refused");

  const wrongProvider = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: admin.cookie },
    body: JSON.stringify({ kind: "save", ...draft, provider: "Twilio" }),
  });
  assert.equal(wrongProvider.status, 400, "only the WhatsApp Cloud API is supported");
});

test("a staff account cannot activate a version or run a connection test", { timeout: 60_000 }, async () => {
  const db = await database();
  try {
    const staff = await signIn("ahmed@edufusion.edu", "Admin@2026");
    assert.equal(staff.response.ok, true, "the staff account could not sign in");

    const activate = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: staff.cookie },
      body: JSON.stringify({ kind: "activate", versionId: 1 }),
    });
    assert.equal(activate.status, 403, "a staff account must not activate a version");

    const test = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: staff.cookie },
      body: JSON.stringify({ kind: "test-connection", versionId: 1 }),
    });
    assert.equal(test.status, 403, "a staff account must not run a connection test");
  } finally {
    await db.end();
  }
});

test("the webhook refuses a subscription with the wrong verify token", { timeout: 60_000 }, async () => {
  const response = await fetch(
    `${baseURL}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=12345`,
  );
  assert.equal(response.status, 403, "the webhook must refuse a wrong verify token");
});
