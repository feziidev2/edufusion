/**
 * Encrypted secrets for the WhatsApp Cloud API settings.
 *
 * The access token and the webhook verify token have to be usable by the
 * server (the server really calls Meta), but they must never be readable from
 * the browser, from a database dump of plain text, or from a log line.
 *
 * They are encrypted with AES-256-GCM using a key derived from AUTH_SECRET
 * (scrypt), and stored as "v1:<iv>:<tag>:<ciphertext>" in base64url. The
 * settings screen still shows the masked form only.
 *
 * The key comes from the server environment, so a browser can never encrypt or
 * decrypt anything: without AUTH_SECRET the helpers refuse to work.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";

function encryptionKey(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET is missing or too weak (min 32 chars) — secrets cannot be encrypted.");
  }
  return scryptSync(secret, "edufusion:whatsapp-cloud", 32);
}

/** Encrypts a secret. Returns "" for an empty value so the column stays NULL-ish. */
export function encryptSecret(value: string): string {
  const plain = value.trim();
  if (!plain) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(":");
}

/** Decrypts a stored secret. Returns "" when the value is missing or unreadable. */
export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return "";
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) return "";
  try {
    const [, iv, tag, payload] = parts;
    const decipher = createDecipheriv(ALGORITHM, encryptionKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(payload, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // A secret encrypted with an older AUTH_SECRET stays unreadable — that is
    // reported honestly instead of crashing a settings page.
    return "";
  }
}

/** The masked form shown on screen: only the last 4 characters survive. */
export function maskSecret(value: string): string {
  const clean = value.trim();
  if (!clean) return "";
  return "****" + clean.slice(-4);
}
