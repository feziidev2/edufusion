import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Course ticket for the student surface.
 *
 * A student has no school login. When the student API checks their admission
 * number against the register it hands back a short ticket, and every later
 * call — the lesson list, the progress write and the asset download — accepts
 * that ticket instead of a session. The ticket names one course and one
 * student, so it never opens more than the course it was issued for.
 */

export type LmsTicket = {
  courseId: number;
  studentId: number;
  name: string;
  exp: number;
};

const LIFETIME_MS = 2 * 60 * 60 * 1000; // two hours

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET is missing or too weak.");
  return value;
}

const sign = (body: string) => createHmac("sha256", secret()).update(body).digest("base64url");

export function createLmsTicket(courseId: number, studentId: number, name: string): string {
  const payload: LmsTicket = { courseId, studentId, name, exp: Date.now() + LIFETIME_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyLmsTicket(token: string | null | undefined): LmsTicket | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;

  const expected = Buffer.from(sign(body));
  const received = Buffer.from(mac);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LmsTicket;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    if (!Number.isInteger(payload.courseId) || !Number.isInteger(payload.studentId)) return null;
    return payload;
  } catch {
    return null;
  }
}
