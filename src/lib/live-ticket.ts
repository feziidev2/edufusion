import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Live room ticket.
 *
 * A student has no school session. When the join route checks their admission
 * number it hands back a short ticket, and the room API accepts that ticket
 * instead of a session — so the class code alone never opens the room.
 */

export type LiveTicket = {
  classId: number;
  studentId: number;
  name: string;
  exp: number;
};

const LIFETIME_MS = 60 * 60 * 1000; // one hour

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET is missing or too weak.");
  return value;
}

const sign = (body: string) => createHmac("sha256", secret()).update(body).digest("base64url");

export function createLiveTicket(classId: number, studentId: number, name: string): string {
  const payload: LiveTicket = { classId, studentId, name, exp: Date.now() + LIFETIME_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyLiveTicket(token: string | null | undefined): LiveTicket | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;

  const expected = Buffer.from(sign(body));
  const received = Buffer.from(mac);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LiveTicket;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    if (!Number.isInteger(payload.classId) || !Number.isInteger(payload.studentId)) return null;
    return payload;
  } catch {
    return null;
  }
}
