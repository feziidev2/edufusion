/**
 * The WhatsApp Cloud API client behaves honestly:
 *  - a message is only "Sent" when Meta returns a message id,
 *  - Meta's real error is reported instead of a fake success,
 *  - a wrong number never leaves the server.
 *
 * Run: node --test tests/whatsapp/cloud-client.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { normaliseMobile } from "../../src/lib/whatsapp-cloud-api.ts";

/** A minimal stand-in for the Graph API. */
function mockGraph(responder) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const result = responder(String(url), init);
    return {
      ok: result.ok ?? true,
      status: result.status ?? 200,
      text: async () => JSON.stringify(result.body ?? {}),
    };
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const config = {
  versionNo: "WA-2026-0001",
  provider: "Meta Cloud API",
  businessNumber: "+92 300 1234567",
  phoneNumberId: "123456789012345",
  wabaId: "987654321098765",
  graphVersion: "v21.0",
  apiToken: "EAAGtest-token",
  webhookVerifyToken: "verify",
  permittedChannels: ["text", "template"],
  templatesSynced: false,
  templateCount: 0,
};

test("a phone number is normalised to the international form Meta expects", () => {
  assert.equal(normaliseMobile("+92 300 1234567"), "923001234567");
  assert.equal(normaliseMobile("0092-300-1234567"), "923001234567");
  assert.equal(normaliseMobile("923001234567"), "923001234567");
  assert.equal(normaliseMobile("123"), "");
  assert.equal(normaliseMobile(""), "");
  assert.equal(normaliseMobile("923001234567890123"), "");
});

test("the Graph URL is built from the phone number id and the graph version", async () => {
  const mock = mockGraph(() => ({ body: { display_phone_number: "+92 300 1234567", quality_rating: "GREEN" } }));
  try {
    const { cloudHealthCheck } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const health = await cloudHealthCheck(config);
    assert.equal(mock.calls[0].url, "https://graph.facebook.com/v21.0/123456789012345");
    assert.equal(mock.calls[0].init.headers.Authorization, "Bearer EAAGtest-token");
    assert.equal(health.ok, true);
    assert.equal(health.qualityRating, "GREEN");
  } finally {
    mock.restore();
  }
});

test("a rejected credential is reported with Meta's own message", async () => {
  const mock = mockGraph(() => ({
    ok: false,
    status: 401,
    body: { error: { message: "Invalid OAuth access token.", code: 190 } },
  }));
  try {
    const { cloudHealthCheck } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const health = await cloudHealthCheck(config);
    assert.equal(health.ok, false);
    assert.match(health.detail, /Invalid OAuth access token/);
    assert.equal(health.code, "190");
  } finally {
    mock.restore();
  }
});

test("a text message is only sent when Meta returns a message id", async () => {
  const mock = mockGraph(() => ({ body: { messages: [{ id: "wamid.CLOUD_001" }] } }));
  try {
    const { cloudSendText } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const result = await cloudSendText(config, "+92 300 1234567", "Assalam-o-Alaikum");
    assert.equal(result.ok, true);
    assert.equal(result.providerRef, "wamid.CLOUD_001");
    const payload = JSON.parse(mock.calls[0].init.body);
    assert.equal(payload.messaging_product, "whatsapp");
    assert.equal(payload.type, "text");
    assert.equal(payload.to, "923001234567", "the number must be international digits");
    assert.equal(payload.text.body, "Assalam-o-Alaikum");
  } finally {
    mock.restore();
  }
});

test("a Meta answer without a message id is not treated as sent", async () => {
  const mock = mockGraph(() => ({ body: { messaging_product: "whatsapp" } }));
  try {
    const { cloudSendText } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const result = await cloudSendText(config, "+92 300 1234567", "Hello");
    assert.equal(result.ok, false);
    assert.match(result.error, /no message id/i);
  } finally {
    mock.restore();
  }
});

test("a wrong number never leaves the server", async () => {
  const mock = mockGraph(() => ({ body: { messages: [{ id: "wamid.X" }] } }));
  try {
    const { cloudSendText } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const result = await cloudSendText(config, "123", "Hello");
    assert.equal(result.ok, false);
    assert.equal(mock.calls.length, 0, "no request may be made for an invalid number");
  } finally {
    mock.restore();
  }
});

test("the approved templates of the WABA are read from Meta", async () => {
  const mock = mockGraph(() => ({
    body: { data: [{ name: "fee_reminder", status: "APPROVED", category: "UTILITY", language: "en" }] },
  }));
  try {
    const { cloudTemplates } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const result = await cloudTemplates(config);
    assert.equal(result.ok, true);
    assert.equal(result.templates.length, 1);
    assert.equal(result.templates[0].name, "fee_reminder");
    assert.equal(result.templates[0].status, "APPROVED");
    assert.match(mock.calls[0].url, /987654321098765\/message_templates/);
  } finally {
    mock.restore();
  }
});

test("a template message carries the approved template name and language", async () => {
  const mock = mockGraph(() => ({ body: { messages: [{ id: "wamid.TPL_001" }] } }));
  try {
    const { cloudSendTemplate } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const result = await cloudSendTemplate(config, "+92 300 1234567", "fee_reminder", "en", "Your fee is due");
    assert.equal(result.ok, true);
    assert.equal(result.providerRef, "wamid.TPL_001");
    const payload = JSON.parse(mock.calls[0].init.body);
    assert.equal(payload.type, "template");
    assert.equal(payload.template.name, "fee_reminder");
    assert.equal(payload.template.language.code, "en");
    assert.equal(payload.template.components[0].parameters[0].text, "Your fee is due");
  } finally {
    mock.restore();
  }
});

test("a template that is not permitted on the active version is refused", async () => {
  const mock = mockGraph(() => ({ body: { messages: [{ id: "wamid.X" }] } }));
  try {
    const { cloudSendTemplate } = await import("../../src/lib/whatsapp-cloud-api.ts");
    const result = await cloudSendTemplate({ ...config, permittedChannels: ["text"] }, "+92 300 1234567", "fee_reminder", "en", "x");
    assert.equal(result.ok, false);
    assert.match(result.error, /not permitted/i);
    assert.equal(mock.calls.length, 0, "no request may be made when the channel is closed");
  } finally {
    mock.restore();
  }
});
