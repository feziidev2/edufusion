/**
 * The WhatsApp Cloud API webhook:
 *  - the subscription handshake only passes with the right verify token,
 *  - a delivery receipt is stored on the message row that carries the Meta id,
 *  - an inbound parent message lands in the hand-over queue.
 *
 * Run: node --test tests/whatsapp/webhook.test.mjs   (needs the dev server up)
 */
import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { baseURL, signIn } from "../users/helpers.mjs";

const version = {
  provider: "Meta Cloud API",
  businessNumber: "+92 300 1234567",
  phoneNumberId: "123456789012345",
  wabaId: "987654321098765",
  graphVersion: "v21.0",
  apiToken: "EAAGwebhook-test-token-1234567890",
  webhookVerifyToken: "webhook-verify-token-xyz",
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

test("the webhook accepts the right verify token and stores the receipts", { timeout: 120_000 }, async () => {
  const db = await database();
  let versionId = 0;
  try {
    const admin = await signIn("admin@edufusion.edu", "password123");
    const saved = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ kind: "save", ...version }),
    });
    const savedBody = await saved.json();
    assert.equal(saved.status, 200, `the version could not be saved: ${JSON.stringify(savedBody)}`);
    versionId = savedBody.id;

    const activated = await fetch(`${baseURL}/api/whatsapp-api-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: admin.cookie },
      body: JSON.stringify({ kind: "activate", versionId }),
    });
    assert.equal(activated.status, 200);

    // The handshake only passes with the stored verify token.
    // The handshake only passes with the stored verify token.
    const handshake = await fetch(
      `${baseURL}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=webhook-verify-token-xyz&hub.challenge=98765`,
    );
    assert.equal(handshake.status, 200, "the right verify token must pass the handshake");
    assert.equal(await handshake.text(), "98765", "the challenge must be echoed back");

    const wrongToken = await fetch(
      `${baseURL}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`,
    );
    assert.equal(wrongToken.status, 403, "a wrong verify token must be refused");

    // A delivery receipt is stored on the row that carries the Meta message id.
    const [batch] = await db.query(
      "INSERT INTO wa_parent_batches (batch_no, body, provider, created_by) VALUES ('WAP-WEBHOOK-TEST-1', 'test', 'Meta Cloud API', 'test') ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)",
    );
    const batchId = batch.insertId;
    const [message] = await db.query(
      "INSERT INTO wa_parent_messages (batch_id, guardian_name, guardian_mobile, rendered_body, status, provider_ref) VALUES (?, 'Test', '923001234567', 'hello', 'Sent', 'wamid.WEBHOOK_001')",
      [batchId],
    );

    const receipt = await fetch(`${baseURL}/api/whatsapp/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ changes: [{ value: { statuses: [{ id: "wamid.WEBHOOK_001", status: "delivered", timestamp: "1" }] } }] }],
      }),
    });
    assert.equal(receipt.status, 200, `the webhook refused the receipt: ${await receipt.text()}`);

    const [rows] = await db.query("SELECT status, delivery_status FROM wa_parent_messages WHERE id = ?", [message.insertId]);
    assert.equal(rows[0].delivery_status, "delivered", "the delivery receipt must land on the row");
    assert.equal(rows[0].status, "Sent", "the sent status stays");

    // An inbound parent message lands in the hand-over queue.
    const inbound = await fetch(`${baseURL}/api/whatsapp/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ changes: [{ value: { messages: [{ id: "wamid.IN_001", from: "92300987654", text: { body: "What is my fee due?" } }] } }] }],
      }),
    });
    assert.equal(inbound.status, 200);

    const [inboundRows] = await db.query(
      "SELECT phone, body FROM wa_inbound_messages WHERE phone = '92300987654' ORDER BY id DESC LIMIT 1",
    );
    assert.ok(inboundRows.length, "the inbound message must be stored");
    assert.equal(inboundRows[0].body, "What is my fee due?");

    await db.query("DELETE FROM wa_parent_messages WHERE id = ?", [message.insertId]);
    await db.query("DELETE FROM wa_parent_batches WHERE id = ?", [batchId]);
    await db.query("DELETE FROM wa_inbound_messages WHERE phone = '92300987654'");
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
