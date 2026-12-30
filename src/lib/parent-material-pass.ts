import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived ticket for a parent's learning-material files.
 *
 * Parents sign in with a session token that the mobile app sends as a
 * header. A <video> or <img> element in the browser cannot send headers, so
 * the materials response hands out a scoped ticket that opens only the
 * files of the child's enrolled courses. It expires after a few hours.
 */

export type MaterialPass = {
  parentId: number;
  admissionNo: string;
  exp: number;
};

const LIFETIME_MS = 4 * 60 * 60 * 1000;

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET is missing or too weak.");
  return value;
}

const sign = (body: string) => createHmac("sha256", secret()).update(body).digest("base64url");

export function createMaterialPass(parentId: number, admissionNo: string): string {
  const payload: MaterialPass = { parentId, admissionNo, exp: Date.now() + LIFETIME_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyMaterialPass(token: string | null | undefined): MaterialPass | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;

  const expected = Buffer.from(sign(body));
  const received = Buffer.from(mac);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as MaterialPass;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    if (!Number.isInteger(payload.parentId) || payload.parentId <= 0) return null;
    if (typeof payload.admissionNo !== "string" || !payload.admissionNo) return null;
    return payload;
  } catch {
    return null;
  }
}
