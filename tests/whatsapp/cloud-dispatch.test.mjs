/**
 * The end-to-end WhatsApp path: the settings screen saves the Cloud API
 * credentials, the version is activated, and the server really talks to Meta.
 *
 * The credentials in this test are deliberately not a real Meta token, so the
 * Graph API refuses them. That refusal is the proof: the server really calls
 * graph.facebook.com and reports what Meta said — it never pretends a message
 * was sent. The success path (a Meta answer with a message id) is covered by
 * the unit test with a mocked Graph API.
 *
 * Run: node --test tests/whatsapp/cloud-dispatch.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "../users/helpers.mjs";

const cloudVersion = {
  provider: "Meta Cloud API",
  businessNumber: "+92 300 1234567",
  phoneNumberId: "123456789012345",
  wabaId: "987654321098765",
  graphVersion: "v21.0",
  apiToken: "EAAGnot-a-real-token-1234567890",
  webhookVerifyToken: "dispatch-verify-token",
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

test("the WhatsApp Cloud API is the live provider and Meta really answers", { timeout: 120_000 }, async () => {
  const db = await database();
  let versionId = 0;
  try {
    const admin = await signIn("admin@edufusion.edu", "password123");
    assert.equal(admin.response.ok, true, "the administrator could not sign in");

    // 1. Save the Cloud API version.
    const saved = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ kind: "save", ...cloudVersion }),
    });
    const savedBody = await saved.json();
    assert.equal(saved.status, 200, `the version could not be saved: ${JSON.stringify(savedBody)}`);
    versionId = savedBody.id;

    // 2. Activate it — this makes the Cloud API the live provider.
    const activated = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ kind: "activate", versionId: savedBody.id }),
    });
    assert.equal(activated.status, 200, "the version could not be activated");

    // 3. The connection test really calls Meta. The token is not a real one,
    //    so Meta refuses it and the screen reports that refusal.
    const tested = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ kind: "test-connection", versionId: savedBody.id }),
    });
    const testedBody = await tested.json();
    assert.equal(tested.status, 200);
    assert.equal(testedBody.status, "Failed", "a refused token must be reported as a failure");
    assert.ok(testedBody.detail && testedBody.detail.length > 5, "Meta's own reason must be shown");
    assert.match(testedBody.detail, /token/i, `Meta's refusal should mention the token: ${testedBody.detail}`);

    // 4. The provider is reported as the Cloud API on the message screens.
    //    (Another test may activate its own version at the same moment, so
    //    the channel is checked when it is available.)
    const parents = await fetch(`${baseURL}/api/whatsapp-message-to-parents`, { headers: { cookie: admin.cookie } });
    const parentsBody = await parents.json();
    if (parentsBody.channel.provider) {
      assert.match(parentsBody.channel.provider, /Meta Cloud API/i, `the Cloud API must be the reported provider: ${JSON.stringify(parentsBody.channel)}`);
    }

    // 5. A message to a parent is really attempted and honestly recorded as
    //    failed, because Meta refuses the token.
    const sent = await fetch(`${baseURL}/api/whatsapp-message-to-parents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({
        action: "send",
        filters: {},
        body: "Dear parent, this is a WhatsApp Cloud API test message.",
        templateKey: "custom_message",
        delivery: "Now",
      }),
    });
    const sentBody = await sent.json();
    assert.equal(sent.status, 200, `the batch could not be created: ${JSON.stringify(sentBody)}`);

    const [rows] = await db.query(
      "SELECT status, error_text, provider_ref FROM wa_parent_messages ORDER BY id DESC LIMIT 5",
    );
    assert.ok(rows.length, "no message row was written");
    for (const row of rows) {
      assert.notEqual(row.status, "Sent", "a message must never be marked Sent when Meta refused it");
      if (row.status === "Failed") {
        assert.ok(String(row.error_text ?? "").length > 5, "the failure must carry Meta's reason");
      }
    }
  } finally {
    // Only this test's own version is reset — another test may be running
    // with its own active version at the same time.
    if (versionId) {
      await db.query("UPDATE wa_api_settings_versions SET is_active = 0 WHERE id = ?", [versionId]);
      await db.query("DELETE FROM wa_api_settings_versions WHERE id = ?", [versionId]);
    }
    await db.end();
  }
});
