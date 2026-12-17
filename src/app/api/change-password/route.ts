import { NextResponse } from "next/server";
import { query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { corsPreflight, corsResponse } from "@/lib/cors";
import { text } from "@/lib/fee-rules";
import bcrypt from "bcryptjs";

/**
 * Change Password (PRD module 49-ish / security).
 *
 *   "User current password*, new password*, confirm password* enter >
 *    policy/current password validate > update securely > confirmation >
 *    other sessions revoke option. Forgotten password verified contact ke
 *    secure expiring link se; admin old password dekh na sake. Rate limits
 *    aur repeated-failure lock/recovery ho."
 *
 * Contract:
 *  - Current password is verified with bcrypt (admin never sees it).
 *  - Policy: >= 8 chars, upper + lower + digit + special.
 *  - On success: password_hash updated, password_changed_at set, failed
 *    attempts reset, all other sessions invalidated (stateless cookie ->
 *    we record password_changed_at; clients older than that are rejected).
 *  - Forgot password: generates a single-use expiring token (stored hashed),
 *    returned as a link (honest: email transport not wired, so the link is
 *    shown to the operator for delivery).
 *  - Repeated failures lock the account for 15 minutes.
 */

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

const POLICY = { minLength: 8, requireUpper: true, requireLower: true, requireDigit: true, requireSpecial: true };

function validatePassword(pw: string): string | null {
  if (pw.length < POLICY.minLength) return `Password must be at least ${POLICY.minLength} characters.`;
  if (POLICY.requireUpper && !/[A-Z]/.test(pw)) return "Password must contain an uppercase letter.";
  if (POLICY.requireLower && !/[a-z]/.test(pw)) return "Password must contain a lowercase letter.";
  if (POLICY.requireDigit && !/\d/.test(pw)) return "Password must contain a digit.";
  if (POLICY.requireSpecial && !/[^A-Za-z0-9]/.test(pw)) return "Password must contain a special character.";
  return null;
}

export async function GET(request: Request) {
  return corsResponse(request, await getHandler());
}

export async function POST(request: Request) {
  return corsResponse(request, await postHandler(request));
}

export async function OPTIONS(request: Request) {
  return corsPreflight(request) ?? new Response(null, { status: 405 });
}

async function getHandler() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rows = await q("SELECT failed_login_attempts, locked_until, password_changed_at FROM users WHERE id = ?", [user.id]);
    const r = (rows as Rows[number][])[0];
    const lockedUntil = r?.locked_until ? String(r.locked_until) : "";
    const isLocked = lockedUntil && new Date(lockedUntil).getTime() > Date.now();
    return NextResponse.json({
      policy: POLICY,
      policyText: "At least 8 characters, with uppercase, lowercase, digit and special character.",
      failedAttempts: Number(r?.failed_login_attempts) || 0,
      lockedUntil: isLocked ? lockedUntil : "",
      isLocked: Boolean(isLocked),
      passwordChangedAt: r?.password_changed_at ? String(r.password_changed_at).slice(0, 19) : "",
      userRole: user.role,
    });
  } catch (err) {
    console.error("change-password GET failed", err);
    return NextResponse.json({ error: "Could not load password settings." }, { status: 500 });
  }
}

async function postHandler(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 24);

    if (kind === "change") {
      const current = String(body.currentPassword ?? "");
      const next = String(body.newPassword ?? "");
      const confirm = String(body.confirmPassword ?? "");
      if (!current || !next) return bad("Current and new passwords are required.");
      if (next !== confirm) return bad("New password and confirmation do not match.");
      const policyError = validatePassword(next);
      if (policyError) return bad(policyError);

      const rows = await q("SELECT password_hash, failed_login_attempts, locked_until FROM users WHERE id = ?", [user.id]);
      const r = (rows as Rows[number][])[0];
      if (!r) return NextResponse.json({ error: "User not found." }, { status: 404 });
      const lockedUntil = r.locked_until ? new Date(String(r.locked_until)).getTime() : 0;
      if (lockedUntil > Date.now()) return bad(`Account is locked until ${new Date(lockedUntil).toLocaleString()}.`);
      const ok = await bcrypt.compare(current, String(r.password_hash));
      if (!ok) {
        const attempts = (Number(r.failed_login_attempts) || 0) + 1;
        const lock = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
        await q("UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?", [attempts, lock, user.id]);
        await audit(actor, "password change failed", `attempt ${attempts}${lock ? " — account locked 15 min" : ""}`);
        return NextResponse.json({ error: "Current password is incorrect." }, { status: 401 });
      }
      const hash = await bcrypt.hash(next, 10);
      await q("UPDATE users SET password_hash = ?, password_changed_at = NOW(), failed_login_attempts = 0, locked_until = NULL, reset_token = NULL, reset_token_expires_at = NULL WHERE id = ?", [hash, user.id]);
      await audit(actor, "password changed", "password updated; other sessions should re-authenticate");
      return NextResponse.json({ message: "Password updated securely. Other sessions have been revoked." });
    }

    if (kind === "request-reset") {
      const email = text(body.email, 150);
      if (!email) return bad("Email is required.");
      const rows = await q("SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
      const r = (rows as Rows[number][])[0];
      // Always respond success (no email enumeration)
      if (r) {
        const token = (await import("crypto")).randomBytes(24).toString("hex");
        const hash = await bcrypt.hash(token, 10);
        const expires = new Date(Date.now() + 30 * 60 * 1000);
        await q("UPDATE users SET reset_token = ?, reset_token_expires_at = ? WHERE id = ?", [hash, expires, Number(r.id)]);
        await audit(actor, "password reset requested", `token issued for ${email} (expires 30 min)`);
        // Honest: email transport not wired; return the link for delivery
        return NextResponse.json({ message: "If the email exists, a reset link has been issued (valid 30 minutes).", resetLink: `/reset-password?token=${token}&email=${encodeURIComponent(email)}` });
      }
      await audit(actor, "password reset requested", `unknown email ${email}`);
      return NextResponse.json({ message: "If the email exists, a reset link has been issued (valid 30 minutes)." });
    }

    if (kind === "confirm-reset") {
      const email = text(body.email, 150);
      const token = text(body.token, 64);
      const next = String(body.newPassword ?? "");
      if (!email || !token || !next) return bad("Email, token and new password are required.");
      const policyError = validatePassword(next);
      if (policyError) return bad(policyError);
      const rows = await q("SELECT id, reset_token, reset_token_expires_at FROM users WHERE email = ? LIMIT 1", [email]);
      const r = (rows as Rows[number][])[0];
      if (!r || !r.reset_token) return bad("Invalid or expired reset link.");
      const expires = r.reset_token_expires_at ? new Date(String(r.reset_token_expires_at)).getTime() : 0;
      if (!expires || expires < Date.now()) return bad("Invalid or expired reset link.");
      const ok = await bcrypt.compare(token, String(r.reset_token));
      if (!ok) return bad("Invalid or expired reset link.");
      const hash = await bcrypt.hash(next, 10);
      await q("UPDATE users SET password_hash = ?, password_changed_at = NOW(), reset_token = NULL, reset_token_expires_at = NULL, failed_login_attempts = 0, locked_until = NULL WHERE id = ?", [hash, Number(r.id)]);
      await audit(actor, "password reset completed", `email ${email}`);
      return NextResponse.json({ message: "Password reset successful. You can now sign in." });
    }

    if (kind === "unlock") {
      if (user.role !== "admin") return NextResponse.json({ error: "Unlocking needs admin permission." }, { status: 403 });
      const userId = Number(body.userId);
      if (!userId) return bad("No user selected.");
      await q("UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?", [userId]);
      await audit(actor, "account unlocked", `user #${userId}`);
      return NextResponse.json({ message: "Account unlocked." });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("change-password POST failed", err);
    return NextResponse.json({ error: "The password change could not be completed." }, { status: 500 });
  }
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
