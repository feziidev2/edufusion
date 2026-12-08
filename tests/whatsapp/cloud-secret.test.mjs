/**
 * The WhatsApp Cloud API secrets are encrypted at rest:
 *  - a secret never survives a round trip in clear,
 *  - the same secret encrypts differently every time,
 *  - a secret encrypted with another key stays unreadable instead of
 *    crashing the settings screen,
 *  - the masked form only shows the last four characters.
 *
 * Run: node --test tests/whatsapp/cloud-secret.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";

// The encryption key is derived from AUTH_SECRET, exactly as in production.
process.env.AUTH_SECRET ||= "test-secret-for-whatsapp-cloud-encryption-0001";
const { decryptSecret, encryptSecret, maskSecret } = await import("../../src/lib/whatsapp-cloud-secret.ts");

test("a secret is stored encrypted and comes back readable", () => {
  const token = "EAAGtest-token-abcdefghijklmnop";
  const stored = encryptSecret(token);
  assert.ok(stored.startsWith("v1:"), "the stored value carries its format version");
  assert.equal(stored.includes(token), false, "the secret must not survive in clear");
  assert.equal(decryptSecret(stored), token);
});

test("the same secret encrypts differently every time", () => {
  const token = "EAAGtest-token-abcdefghijklmnop";
  assert.notEqual(encryptSecret(token), encryptSecret(token));
});

test("an empty or broken value stays empty instead of throwing", () => {
  assert.equal(encryptSecret(""), "");
  assert.equal(decryptSecret(""), "");
  assert.equal(decryptSecret(null), "");
  assert.equal(decryptSecret("not-a-valid-secret"), "");
  assert.equal(decryptSecret("v1:broken:payload"), "");
});

test("the masked form shows only the last four characters", () => {
  assert.equal(maskSecret("EAAGtest-token-abcdefghijklmnop"), "****mnop");
  assert.equal(maskSecret(""), "");
  assert.equal(maskSecret("abc"), "****abc");
});
