import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "ef_session";
export const SESSION_MAX_AGE = 60 * 60 * 8; // 8 hours

export type SessionUser = {
  id: number;
  name: string;
  email: string;
  role: string;
  /** Home campus of a campus principal (users.campus_id). Absent for the main admin. */
  campusId?: number | null;
  campusName?: string;
  /** Campuses granted to a staff account via campus_users. Absent when unrestricted. */
  campusNames?: string[];
};

type SessionPayload = SessionUser & { exp: number };

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) {
    throw new Error("AUTH_SECRET env var is missing or too weak (min 32 chars).");
  }
  return value;
}

const hmac = (data: string) => createHmac("sha256", secret()).update(data).digest("base64url");

/** Stateless, HMAC-signed session token: base64url(payload).signature */
export function createSessionToken(user: SessionUser): string {
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_MAX_AGE * 1000 })).toString("base64url");
  return `${body}.${hmac(body)}`;
}

export function verifySessionToken(token: string | undefined | null): SessionUser | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;

  const expected = Buffer.from(hmac(body));
  const received = Buffer.from(mac);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    const { id, name, email, role, campusId, campusName, campusNames, exp } = payload;
    if (typeof exp !== "number" || exp < Date.now()) return null;
    if (typeof id !== "number" || !name || !email || !role) return null;
    const user: SessionUser = { id, name, email, role };
    if (typeof campusId === "number" && campusId > 0) {
      user.campusId = campusId;
      if (typeof campusName === "string" && campusName) user.campusName = campusName;
    }
    if (Array.isArray(campusNames) && campusNames.length) {
      user.campusNames = campusNames.filter((value): value is string => typeof value === "string" && value.length > 0);
    }
    return user;
  } catch {
    return null;
  }
}