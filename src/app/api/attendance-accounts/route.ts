import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  EXPIRING_SOON_DAYS,
  EXPIRY_WINDOWS,
  PERMISSIONS,
  REVOKE_REASONS,
  SCOPE_KINDS,
  credentialHint,
  effectiveStatus,
  emptyScopes,
  generateCredential,
  hashCredential,
  isExpiringSoon,
  permissionList,
  resolveExpiry,
  scopeCount,
  scopeNote,
  text,
  usability,
  type AccountRow,
  type Scopes,
} from "@/lib/attendance-accounts";

/**
 * Attendance Accounts (PRD module 13).
 *
 * Only the fields an attendance credential is allowed to carry are selected
 * here. There is no fee, results or student-record column to read, which is the
 * enforcement — not a permission check that someone can later widen.
 *
 * Scopes are read as a second query rather than a GROUP_CONCAT over a join.
 * A single grouped SELECT would either trip ONLY_FULL_GROUP_BY or rely on
 * MySQL's functional-dependency detection, and a `||` separator in a real class
 * name would silently split one scope into two.
 */

type Row = AccountRow;

const ACCOUNT_SELECT = `
  a.id, a.code, a.name, a.account_type AS accountType,
  COALESCE(a.contact, '') AS contact,
  COALESCE(a.notes, '') AS notes,
  a.credential_hint AS credentialHint,
  COALESCE(DATE_FORMAT(a.credential_issued_at, '%Y-%m-%d %H:%i'), '') AS credentialIssuedAt,
  a.can_mark AS canMark, a.can_import AS canImport, a.can_correct AS canCorrect,
  a.status,
  COALESCE(DATE_FORMAT(a.expires_at, '%Y-%m-%d %H:%i'), '') AS expiresAt,
  COALESCE(DATE_FORMAT(a.activated_at, '%Y-%m-%d %H:%i'), '') AS activatedAt,
  COALESCE(DATE_FORMAT(a.last_used_at, '%Y-%m-%d %H:%i'), '') AS lastUsedAt,
  COALESCE(a.last_used_from, '') AS lastUsedFrom,
  a.use_count AS useCount,
  COALESCE(DATE_FORMAT(a.revoked_at, '%Y-%m-%d %H:%i'), '') AS revokedAt,
  COALESCE(a.revoke_reason, '') AS revokeReason,
  COALESCE(a.created_by, '') AS createdBy,
  DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i') AS createdAt`;

/** Scopes for many accounts in one bounded read, keyed by account id. */
async function scopesFor(ids: number[]): Promise<Map<number, Scopes>> {
  const map = new Map<number, Scopes>();
  if (!ids.length) return map;
  const [rows] = await db.query(
    `SELECT account_id AS accountId, scope_kind AS scopeKind, scope_value AS scopeValue
       FROM attendance_account_scopes
      WHERE account_id IN (${ids.map(() => "?").join(",")})
      ORDER BY scope_value`,
    ids,
  );
  for (const row of rows as unknown as { accountId: number; scopeKind: string; scopeValue: string }[]) {
    const id = Number(row.accountId);
    const scopes = map.get(id) ?? emptyScopes();
    const kind = SCOPE_KINDS.find((k) => k.key === row.scopeKind);
    if (kind) scopes[kind.key].push(String(row.scopeValue));
    map.set(id, scopes);
  }
  return map;
}

function present(row: Row, scopes: Scopes) {
  const permissions = permissionList(row);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    accountType: row.accountType,
    contact: row.contact,
    notes: row.notes,
    // The secret is never in this payload — only the four characters that
    // identify which credential is live.
    credentialHint: row.credentialHint,
    credentialIssuedAt: row.credentialIssuedAt,
    permissions,
    permissionLabels: PERMISSIONS.filter((p) => permissions.includes(p.key)).map((p) => p.label),
    scopes,
    scopeCount: scopeCount(scopes),
    status: effectiveStatus(row),
    storedStatus: row.status,
    expiresAt: row.expiresAt,
    expiringSoon: isExpiringSoon(row.expiresAt),
    activatedAt: row.activatedAt,
    lastUsedAt: row.lastUsedAt,
    lastUsedFrom: row.lastUsedFrom,
    useCount: Number(row.useCount) || 0,
    revokedAt: row.revokedAt,
    revokeReason: row.revokeReason,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    usability: usability(row, scopeCount(scopes)),
  };
}

/** Reads every account plus its scope in two queries. */
async function loadAll(): Promise<{ row: Row; scopes: Scopes }[]> {
  const [rows] = await db.query(`SELECT ${ACCOUNT_SELECT} FROM attendance_accounts a ORDER BY a.id DESC`);
  const list = rows as unknown as Row[];
  const scopeMap = await scopesFor(list.map((row) => Number(row.id)));
  return list.map((row) => ({ row, scopes: scopeMap.get(Number(row.id)) ?? emptyScopes() }));
}

async function loadOne(id: number): Promise<{ row: Row; scopes: Scopes } | null> {
  const [rows] = await db.query(`SELECT ${ACCOUNT_SELECT} FROM attendance_accounts a WHERE a.id = ? LIMIT 1`, [id]);
  const list = rows as unknown as Row[];
  if (!list.length) return null;
  const scopeMap = await scopesFor([id]);
  return { row: list[0], scopes: scopeMap.get(id) ?? emptyScopes() };
}

async function loadLog(accountId: number) {
  const [rows] = await db.query(
    `SELECT action, COALESCE(detail, '') AS detail, COALESCE(actor, '') AS actor,
            DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS at
       FROM attendance_account_log WHERE account_id = ? ORDER BY id DESC LIMIT 60`,
    [accountId],
  );
  return rows;
}

function actorOf(user: { name?: string; email?: string } | null): string {
  return text(user?.name, 120) || text(user?.email, 120) || "unknown";
}

/** Days to expiry, computed from the raw driver Date. Null when never expires. */
function daysFromDate(value: Date | string | null): number | null {
  if (!value) return null;
  const target = value instanceof Date ? value.getTime() : new Date(String(value).replace(" ", "T")).getTime();
  if (Number.isNaN(target)) return null;
  return Math.ceil((target - Date.now()) / 86_400_000);
}

/**
 * GET /api/attendance-accounts
 *
 * ?summary=1   badge counters
 * ?id=          one account, with its log
 * otherwise     the full list, filter options and totals
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const url = new URL(request.url);

    if (url.searchParams.get("summary") === "1") {
      const [rows] = await db.query(`SELECT status, expires_at AS expiresAt, COUNT(*) AS n FROM attendance_accounts GROUP BY status, expires_at`);
      let total = 0;
      let active = 0;
      let expiring = 0;
      for (const row of rows as unknown as { status: string; expiresAt: Date | null; n: number }[]) {
        total += Number(row.n);
        if (row.status === "Active") {
          active += 1;
          const days = daysFromDate(row.expiresAt);
          if (days !== null && days >= 0 && days <= EXPIRING_SOON_DAYS) expiring += 1;
        }
      }
      return NextResponse.json({ total, active, expiring });
    }

    const id = url.searchParams.get("id");
    if (id) {
      const found = await loadOne(Number(id));
      if (!found) return NextResponse.json({ error: "Account not found." }, { status: 404 });
      return NextResponse.json({ account: present(found.row, found.scopes), log: await loadLog(Number(id)) });
    }

    const [entries, campuses, classes, departments] = await Promise.all([
      loadAll(),
      db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name").then(([r]) => r as { name: string }[]),
      db.query("SELECT name FROM classes WHERE status = 'Active' ORDER BY name").then(([r]) => r as { name: string }[]),
      db.query("SELECT name FROM departments WHERE status = 'Active' ORDER BY name").then(([r]) => r as { name: string }[]),
    ]);

    const accounts = entries.map((entry) => present(entry.row, entry.scopes));

    return NextResponse.json({
      accounts,
      totals: {
        total: accounts.length,
        active: accounts.filter((a) => a.status === "Active").length,
        devices: accounts.filter((a) => a.accountType !== "Operator").length,
        expiringSoon: accounts.filter((a) => a.status === "Active" && a.expiringSoon).length,
        ready: accounts.filter((a) => a.usability.usable).length,
        blocked: accounts.filter((a) => !a.usability.usable).length,
      },
      options: {
        campuses: campuses.map((row) => row.name),
        classes: classes.map((row) => row.name),
        departments: departments.map((row) => row.name),
        types: ACCOUNT_TYPES,
        statuses: ACCOUNT_STATUSES,
        scopeKinds: SCOPE_KINDS,
        permissions: PERMISSIONS,
        expiryWindows: EXPIRY_WINDOWS,
        revokeReasons: REVOKE_REASONS,
      },
      // The PRD makes this an admin screen: an account mints credentials.
      canManage: user.role === "admin",
    });
  } catch (error) {
    console.error("Attendance accounts list failed:", error);
    return NextResponse.json({ error: "Attendance accounts could not be loaded." }, { status: 500 });
  }
}

type Body = Record<string, unknown>;

function readScopes(body: Body): Scopes {
  const raw = (body.scopes && typeof body.scopes === "object" ? body.scopes : {}) as Record<string, unknown>;
  const list = (key: string) =>
    (Array.isArray(raw[key]) ? (raw[key] as unknown[]) : []).map((value) => text(value, 120)).filter(Boolean);
  const scopes = emptyScopes();
  for (const kind of SCOPE_KINDS) scopes[kind.key] = list(kind.key);
  return scopes;
}

function readPermissions(body: Body) {
  const raw = (body.permissions && typeof body.permissions === "object" ? body.permissions : {}) as Record<string, unknown>;
  // Only the three known keys are read. An unknown key in the body is ignored
  // rather than forwarded, so a request cannot invent a fourth capability.
  const value = (key: string) => (raw[key] === true || raw[key] === 1 ? 1 : 0);
  return { can_mark: value("canMark"), can_import: value("canImport"), can_correct: value("canCorrect") };
}

async function writeScopes(
  connection: { query: (sql: string, values?: unknown[]) => Promise<unknown> },
  accountId: number,
  scopes: Scopes,
) {
  await connection.query(`DELETE FROM attendance_account_scopes WHERE account_id = ?`, [accountId]);
  for (const kind of SCOPE_KINDS) {
    for (const value of scopes[kind.key]) {
      await connection.query(
        `INSERT IGNORE INTO attendance_account_scopes (account_id, scope_kind, scope_value) VALUES (?, ?, ?)`,
        [accountId, kind.key, value],
      );
    }
  }
}

/**
 * POST /api/attendance-accounts — create an account.
 *
 * The generated secret comes back in this response and nowhere else. It is
 * not written to the log, so a leaked log cannot be replayed.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can create attendance accounts." }, { status: 403 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const name = text(body.name, 120);
    if (!name) return NextResponse.json({ error: "Account name is required." }, { status: 400 });

    const accountType = ACCOUNT_TYPES.includes(body.accountType as never) ? String(body.accountType) : "Operator";
    const scopes = readScopes(body);
    const permissions = readPermissions(body);

    if (!scopeCount(scopes)) {
      return NextResponse.json(
        { error: "Assign at least one campus, class or department before creating the account." },
        { status: 400 },
      );
    }
    if (!permissions.can_mark && !permissions.can_import && !permissions.can_correct) {
      return NextResponse.json({ error: "Grant at least one attendance permission." }, { status: 400 });
    }

    const credential = generateCredential();
    const expiresAt = text(body.expiresAt, 16).replace("T", " ") || resolveExpiry(String(body.expiryWindow ?? "")) || null;
    const actor = actorOf(user);

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const next = (await connection.query(`SELECT COALESCE(MAX(id), 0) + 1 AS next FROM attendance_accounts`))[0] as unknown as {
        next: number;
      }[];
      const code = `AT-${String(Number(next[0]?.next ?? 1)).padStart(4, "0")}`;

      const result = (await connection.query(
        `INSERT INTO attendance_accounts
           (code, name, account_type, contact, notes, credential_hash, credential_hint, credential_issued_at,
            can_mark, can_import, can_correct, status, expires_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, 'Draft', ?, ?)`,
        [
          code,
          name,
          accountType,
          text(body.contact, 120) || null,
          text(body.notes, 255) || null,
          hashCredential(credential),
          credentialHint(credential),
          permissions.can_mark,
          permissions.can_import,
          permissions.can_correct,
          expiresAt,
          actor,
        ],
      ))[0] as unknown as { insertId: number };
      const id = Number(result.insertId);

      await writeScopes(connection, id, scopes);
      await connection.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, 'created', ?, ?)`, [
        id,
        `${accountType} · ${scopeCount(scopes)} scope(s)`,
        actor,
      ]);
      await connection.commit();

      const found = await loadOne(id);
      return NextResponse.json({
        account: found ? present(found.row, found.scopes) : null,
        credential,
        message: `${code} created. Copy the credential now — it is not stored in readable form.`,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error("Attendance account create failed:", error);
    return NextResponse.json({ error: "The account could not be created." }, { status: 500 });
  }
}

/**
 * PATCH /api/attendance-accounts — { id, action, ... }
 *
 *   update   change scope and permissions while the account is still usable
 *   activate Draft -> Active
 *   suspend  Active -> Suspended   (reason required)
 *   resume   Suspended -> Active
 *   rotate   mint a replacement credential (the old one stops working)
 *   extend   set or clear the expiry
 *   revoke   permanent (reason required)
 */
export async function PATCH(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can change attendance accounts." }, { status: 403 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Body;
    const id = Number(body.id);
    if (!id) return NextResponse.json({ error: "Account id is required." }, { status: 400 });

    const action = text(body.action, 24);
    const actor = actorOf(user);
    const found = await loadOne(id);
    if (!found) return NextResponse.json({ error: "Account not found." }, { status: 404 });
    const { row } = found;

    if (row.status === "Revoked") {
      // A revoked credential is terminal. Re-issuing means a new account, so
      // the old code keeps pointing at a dead secret in every log.
      return NextResponse.json(
        { error: "This account was revoked. Create a new account instead — a revoked code is never reused." },
        { status: 409 },
      );
    }

    if (action === "update") {
      const scopes = readScopes(body);
      const permissions = readPermissions(body);
      if (!scopeCount(scopes)) {
        return NextResponse.json({ error: "An account must keep at least one scope." }, { status: 400 });
      }
      if (!permissions.can_mark && !permissions.can_import && !permissions.can_correct) {
        return NextResponse.json({ error: "Keep at least one attendance permission." }, { status: 400 });
      }
      await db.query(
        `UPDATE attendance_accounts
            SET can_mark = ?, can_import = ?, can_correct = ?, notes = COALESCE(NULLIF(?, ''), notes)
          WHERE id = ?`,
        [permissions.can_mark, permissions.can_import, permissions.can_correct, text(body.notes, 255), id],
      );
      await writeScopes(db as never, id, scopes);
      for (const kind of SCOPE_KINDS) {
        await db.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, 'scope changed', ?, ?)`, [
          id,
          scopeNote(scopes, kind.key),
          actor,
        ]);
      }
      const updated = await loadOne(id);
      return NextResponse.json({ account: updated ? present(updated.row, updated.scopes) : null, message: "Account updated." });
    }

    if (action === "activate") {
      if (row.status === "Active") {
        return NextResponse.json({ error: "This account is already active." }, { status: 409 });
      }
      await db.query(`UPDATE attendance_accounts SET status = 'Active', activated_at = NOW() WHERE id = ?`, [id]);
      await db.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, 'activated', ?, ?)`, [
        id,
        `Credential ending ${row.credentialHint}`,
        actor,
      ]);
      const updated = await loadOne(id);
      return NextResponse.json({ account: updated ? present(updated.row, updated.scopes) : null, message: `${row.code} is active.` });
    }

    if (action === "suspend" || action === "resume") {
      const reason = text(body.reason, 255);
      if (action === "suspend" && !reason) {
        return NextResponse.json({ error: "Give a reason for suspending the account." }, { status: 400 });
      }
      const next = action === "suspend" ? "Suspended" : "Active";
      await db.query(`UPDATE attendance_accounts SET status = ? WHERE id = ?`, [next, id]);
      await db.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, ?, ?, ?)`, [
        id,
        action === "suspend" ? "suspended" : "resumed",
        reason || "Restored by admin",
        actor,
      ]);
      const updated = await loadOne(id);
      return NextResponse.json({
        account: updated ? present(updated.row, updated.scopes) : null,
        message: `${row.code} is now ${next.toLowerCase()}.`,
      });
    }

    if (action === "rotate") {
      const credential = generateCredential();
      await db.query(
        `UPDATE attendance_accounts
            SET credential_hash = ?, credential_hint = ?, credential_issued_at = NOW()
          WHERE id = ?`,
        [hashCredential(credential), credentialHint(credential), id],
      );
      await db.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, 'credential rotated', ?, ?)`, [
        id,
        "Previous secret no longer works",
        actor,
      ]);
      const updated = await loadOne(id);
      return NextResponse.json({
        account: updated ? present(updated.row, updated.scopes) : null,
        credential,
        message: `New credential for ${row.code}. Copy it now — the previous one is dead.`,
      });
    }

    if (action === "extend") {
      const expiresAt = text(body.expiresAt, 16).replace("T", " ") || resolveExpiry(String(body.expiryWindow ?? "")) || null;
      await db.query(`UPDATE attendance_accounts SET expires_at = ? WHERE id = ?`, [expiresAt, id]);
      await db.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, 'expiry changed', ?, ?)`, [
        id,
        expiresAt ? `Now expires ${expiresAt}` : "No expiry",
        actor,
      ]);
      const updated = await loadOne(id);
      return NextResponse.json({ account: updated ? present(updated.row, updated.scopes) : null, message: "Expiry updated." });
    }

    if (action === "revoke") {
      const reason = text(body.reason, 255);
      if (!reason) return NextResponse.json({ error: "Revoking a credential needs a reason." }, { status: 400 });
      await db.query(`UPDATE attendance_accounts SET status = 'Revoked', revoked_at = NOW(), revoke_reason = ? WHERE id = ?`, [
        reason,
        id,
      ]);
      await db.query(`INSERT INTO attendance_account_log (account_id, action, detail, actor) VALUES (?, 'revoked', ?, ?)`, [
        id,
        reason,
        actor,
      ]);
      const updated = await loadOne(id);
      return NextResponse.json({ account: updated ? present(updated.row, updated.scopes) : null, message: `${row.code} revoked.` });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error("Attendance account update failed:", error);
    return NextResponse.json({ error: "The account could not be updated." }, { status: 500 });
  }
}

/**
 * DELETE is deliberately absent. Removing the row would erase the record of
 * which credential was revoked and why; `revoke` is the only way to end access.
 */
export async function DELETE() {
  return NextResponse.json(
    { error: "Attendance accounts are revoked, not deleted — the audit trail has to survive." },
    { status: 405 },
  );
}