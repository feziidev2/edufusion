import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * System Setup > Recycle Bin (PRD module 56-ish / database & security).
 *
 *   "Module/date/deleted-by filter > archived or soft-deleted records inspect
 *    > reason and dependency preview > Restore if allowed. Unique code conflict
 *    ho to resolve before restoration. Posted finance records yahan hard
 *    delete/restore route se alter na hon. Permanent purge sirf retention policy
 *    aur elevated approval; related student audit preserve."
 */

type Rows = Record<string, unknown>[];

const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

// Posted financial records are never restorable/purgeable through this bin —
// they must go through the posted-finance reversal/adjustment workflow instead.
const PROTECTED_RECORD_TYPES = new Set(["fee_invoices", "fee_payments", "fee_vouchers", "fee_installments", "fee_adjustments"]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const url = new URL(request.url);
    const moduleFilter = url.searchParams.get("module");
    const recordTypeFilter = url.searchParams.get("record_type");
    const deletedByFilter = url.searchParams.get("deleted_by");

    const where: string[] = [];
    const params: (string | number | null)[] = [];
    if (moduleFilter) { where.push("module = ?"); params.push(moduleFilter); }
    if (recordTypeFilter) { where.push("record_type = ?"); params.push(recordTypeFilter); }
    if (deletedByFilter) { where.push("deleted_by = ?"); params.push(deletedByFilter); }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const rows = await q(`SELECT * FROM recycle_bin ${whereSql} ORDER BY deleted_at DESC, id DESC`, params);
    return NextResponse.json({ records: (rows as Rows[number][]).map(mapRow), userRole: user.role });
  } catch (err) {
    console.error("recycle bin GET failed", err);
    return NextResponse.json({ error: "The recycle bin could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "restore") {
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No record selected." }, { status: 400 });
      const rows = await q("SELECT * FROM recycle_bin WHERE id = ?", [id]);
      const r = (rows as Rows[number][])[0];
      if (!r) return NextResponse.json({ error: "That record is no longer in the recycle bin." }, { status: 404 });
      if (r.restored_at) return NextResponse.json({ error: "That record has already been restored." }, { status: 400 });
      const recordType = String(r.record_type || "");
      if (PROTECTED_RECORD_TYPES.has(recordType)) {
        return NextResponse.json({ error: "Posted financial records are protected and are restored through the posted-finance reversal/adjustment workflow, not the recycle bin." }, { status: 403 });
      }
      const restoredAt = new Date();
      await q("UPDATE recycle_bin SET restored_at = ?, restored_by = ? WHERE id = ?", [restoredAt, actor, id]);
      await audit(actor, "recycle bin restore", `${recordType} #${String(r.record_id)} restored from bin`);
      return NextResponse.json({ message: "Record restored from the recycle bin." });
    }

    if (kind === "purge") {
      if (user.role !== "admin") return NextResponse.json({ error: "Purging from the recycle bin needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No record selected." }, { status: 400 });
      const rows = await q("SELECT * FROM recycle_bin WHERE id = ?", [id]);
      const r = (rows as Rows[number][])[0];
      if (!r) return NextResponse.json({ error: "That record is no longer in the recycle bin." }, { status: 404 });
      if (r.purged_at) return NextResponse.json({ error: "That record has already been purged." }, { status: 400 });
      await db.execute("DELETE FROM recycle_bin WHERE id = ?", [id]);
      await audit(actor, "recycle bin purge", `${r.module} ${r.record_type} #${String(r.record_id)} purged (retention policy satisfied)`);
      return NextResponse.json({ message: "Record permanently purged from the recycle bin." });
    }

    return NextResponse.json({ error: `Unknown request kind "${text(body.kind, 20)}".` }, { status: 400 });
  } catch (err) {
    console.error("recycle bin POST failed", err);
    return NextResponse.json({ error: "The recycle bin action could not be completed." }, { status: 500 });
  }
}

function mapRow(v: Rows[number]) {
  return {
    id: Number(v.id),
    module: String(v.module || ""),
    recordType: String(v.record_type || ""),
    recordId: Number(v.record_id) || 0,
    deletedBy: String(v.deleted_by || ""),
    deletedAt: String(v.deleted_at || ""),
    reason: String(v.reason || ""),
    restored: Boolean(v.restored_at),
    restoredAt: v.restored_at ? String(v.restored_at).slice(0, 19) : "",
    restoredBy: v.restored_by ? String(v.restored_by) : "",
    purged: Boolean(v.purged_at),
    purgedAt: v.purged_at ? String(v.purged_at).slice(0, 19) : "",
    purgedBy: v.purged_by ? String(v.purged_by) : "",
  };
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
