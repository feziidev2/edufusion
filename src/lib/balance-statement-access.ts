import { query } from "@/lib/db";
import type { SessionUser } from "@/lib/session";

export async function statementCampuses(user: SessionUser) {
  if (user.role === "admin") return null;
  if (user.role !== "staff") return [];
  const rows = await query<{ name: string }>(
    "SELECT c.name FROM campus_users a JOIN campuses c ON c.id = a.campus_id WHERE a.user_id = ? ORDER BY c.name",
    [user.id],
  );
  return rows.map(({ name }) => name);
}
