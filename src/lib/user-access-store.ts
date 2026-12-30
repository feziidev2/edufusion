import { db } from "@/lib/db";
import { ACCESS_SECTION_KEYS, expandAccessKeys, normaliseModuleKeys } from "@/lib/access-modules";

/**
 * The stored access of every account.
 *
 * An account with no rows keeps the whole application (the legacy behaviour).
 * As soon as one row exists the account is restricted to the groups that are
 * ticked, so an unticked group really keeps that part of the school away.
 */

export type UserAccess = { restricted: boolean; modules: string[] };

/** Replace the access of one account with the ticked groups. */
export async function saveUserAccess(userId: number, keys: string[], connection: Pick<typeof db, "query"> = db) {
  const wanted = new Set(normaliseModuleKeys(keys));
  await connection.query("DELETE FROM user_module_access WHERE user_id = ?", [userId]);
  for (const key of ACCESS_SECTION_KEYS) {
    await connection.query("INSERT INTO user_module_access (user_id, module_key, granted) VALUES (?, ?, ?)", [
      userId,
      key,
      wanted.has(key) ? 1 : 0,
    ]);
  }
}

/** The access of one account. */
export async function readUserAccess(userId: number): Promise<UserAccess> {
  const [rows] = await db.query("SELECT module_key, granted FROM user_module_access WHERE user_id = ?", [userId]);
  const records = rows as { module_key: string; granted: number }[];
  if (!records.length) return { restricted: false, modules: [] };
  return {
    restricted: true,
    // Grants that were stored per family are expanded to their sections.
    modules: expandAccessKeys(records.filter((row) => Number(row.granted) === 1).map((row) => row.module_key)),
  };
}

/** The access of every account that has one, keyed by user id. */
export async function readAllUserAccess(): Promise<Map<number, UserAccess>> {
  const [rows] = await db.query("SELECT user_id, module_key, granted FROM user_module_access");
  const map = new Map<number, UserAccess>();
  for (const row of rows as { user_id: number; module_key: string; granted: number }[]) {
    const id = Number(row.user_id);
    const entry = map.get(id) ?? { restricted: true, modules: [] };
    if (Number(row.granted) === 1) entry.modules.push(row.module_key);
    map.set(id, entry);
  }
  for (const [id, entry] of map) {
    entry.modules = expandAccessKeys(entry.modules);
    map.set(id, entry);
  }
  return map;
}

/** The accounts whose access is restricted, keyed by user id. */
export async function readRestrictedUserIds(): Promise<Set<number>> {
  const [rows] = await db.query("SELECT DISTINCT user_id FROM user_module_access");
  return new Set((rows as { user_id: number }[]).map((row) => Number(row.user_id)));
}
