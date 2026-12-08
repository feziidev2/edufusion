import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Student portal pass.
 *
 * The student portal is a separate door into the school: a student signs in
 * with their admission number and a PIN, and gets one pass that names them
 * and their own courses. The pass is what every later call carries — the
 * course list, the lesson content and the asset download — so the portal
 * never needs a school session.
 *
 * The pass is scoped to the student, not to one course: a student usually
 * has more than one course, and the portal shows all of them.
 */

export type PortalPass = {
  studentId: number;
  name: string;
  admissionNo: string;
  exp: number;
};

const LIFETIME_MS = 12 * 60 * 60 * 1000; // a school day

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET is missing or too weak.");
  return value;
}

const sign = (body: string) => createHmac("sha256", secret()).update(body).digest("base64url");

export function createPortalPass(studentId: number, name: string, admissionNo: string): string {
  const payload: PortalPass = { studentId, name, admissionNo, exp: Date.now() + LIFETIME_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyPortalPass(token: string | null | undefined): PortalPass | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;

  const expected = Buffer.from(sign(body));
  const received = Buffer.from(mac);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PortalPass;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    if (!Number.isInteger(payload.studentId) || payload.studentId <= 0) return null;
    return payload;
  } catch {
    return null;
  }
}
