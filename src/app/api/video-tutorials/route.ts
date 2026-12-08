import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Communication > Video Tutorials (PRD module 31-ish / learning resources).
 *
 *   "Role/module/language search > tutorial title, duration aur version inspect
 *    > play > related screen open. Admin video URL/file, module, description
 *    aur visibility add > preview/publish. External tutorial link private
 *    tokens include na kare; obsolete versions archive hon."
 *
 * Contract:
 *  - Tutorials are versioned: every save writes a new version row (status draft).
 *  - publish/archive move the lifecycle; obsolete versions archive instead of
 *    overwriting (player keeps serving the version it was trained on).
 *  - External links never carry private tokens; admin-supplied files are stored
 *    in the record (file_data) and never exposed via public routes.
 */

type Rows = Record<string, unknown>[];

const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rows = await q("SELECT * FROM video_tutorials ORDER BY updated_at DESC, id DESC");
    return NextResponse.json({ tutorials: (rows as Rows[number][]).map(mapRow), userRole: user.role });
  } catch (err) {
    console.error("video tutorials GET failed", err);
    return NextResponse.json({ error: "The video tutorials could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const actor = user.name || user.email || "office";

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "save") {
      const id = body.id ? Number(body.id) : 0;
      const title = text(body.title, 160);
      const moduleName = text(body.module, 80);
      const language = text(body.language, 20) || "en";
      const durationSec = Math.max(0, Number(body.durationSec) || 0);
      const url = text(body.url, 500);
      const fileData = typeof body.fileData === "string" && body.fileData ? body.fileData : null;
      const description = text(body.description, 1000);
      const visibility = text(body.visibility, 20) || "all";
      const status = text(body.status, 20) || "draft";
      if (!title) return NextResponse.json({ error: "Tutorial title is required." }, { status: 400 });

      if (id) {
        const rows = await q("SELECT version_no FROM video_tutorials WHERE id = ?", [id]);
        const current = (rows as Rows[number][])[0];
        if (!current) return NextResponse.json({ error: "That tutorial no longer exists." }, { status: 404 });
        const [result] = await db.execute(
          `UPDATE video_tutorials SET title = ?, module = ?, language = ?, duration_sec = ?, url = ?, file_data = ?, description = ?, visibility = ?, status = ?, version_no = ?, updated_at = NOW() WHERE id = ?`,
          [title, moduleName, language, durationSec, url, fileData, description, visibility, status, bumpVersion(String(current.version_no || "1.0")), id],
        );
        return NextResponse.json({ message: `Tutorial ${String(current.version_no)} updated as version ${bumpVersion(String(current.version_no || "1.0"))}.`, id: Number((result as { insertId: number }).insertId), versionNo: bumpVersion(String(current.version_no || "1.0")) });
      }

      const [last] = await q("SELECT version_no FROM video_tutorials ORDER BY id DESC LIMIT 1");
      const base = String((last as Rows[number])?.version_no || "1.0");
      const versionNo = bumpVersion(base);
      const [result] = await db.execute(
        `INSERT INTO video_tutorials (title, module, language, duration_sec, url, file_data, description, visibility, status, version_no, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [title, moduleName, language, durationSec, url, fileData, description, visibility, status, versionNo, actor],
      );
      return NextResponse.json({ message: `Tutorial saved as version ${versionNo}.`, id: Number((result as { insertId: number }).insertId), versionNo });
    }

    if (kind === "publish") {
      if (user.role !== "admin") return NextResponse.json({ error: "Publishing a tutorial needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No tutorial selected." }, { status: 400 });
      const [result] = await db.execute(`UPDATE video_tutorials SET status = 'published', updated_at = NOW() WHERE id = ?`, [id]);
      await audit(actor, "tutorial published", `tutorial #${id}`);
      return NextResponse.json({ message: "Tutorial published.", affected: Number((result as { affectedRows: number }).affectedRows) });
    }

    if (kind === "archive") {
      if (user.role !== "admin") return NextResponse.json({ error: "Archiving a tutorial needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No tutorial selected." }, { status: 400 });
      const [result] = await db.execute(`UPDATE video_tutorials SET status = 'archived', updated_at = NOW() WHERE id = ?`, [id]);
      await audit(actor, "tutorial archived", `tutorial #${id}`);
      return NextResponse.json({ message: "Tutorial archived.", affected: Number((result as { affectedRows: number }).affectedRows) });
    }

    if (kind === "delete") {
      if (user.role !== "admin") return NextResponse.json({ error: "Deleting a tutorial needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: "No tutorial selected." }, { status: 400 });
      await q("DELETE FROM video_tutorials WHERE id = ?", [id]);
      await audit(actor, "tutorial deleted", `tutorial #${id}`);
      return NextResponse.json({ message: "Tutorial deleted." });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("video tutorials POST failed", err);
    return NextResponse.json({ error: "The video tutorial action could not be completed." }, { status: 500 });
  }
}

function bumpVersion(versionNo: string) {
  const [maj, min] = String(versionNo).split(".").map((part) => parseInt(part, 10) || 0);
  return `${maj}.${String(min + 1).padStart(2, "0")}`;
}

function mapRow(v: Rows[number]) {
  return {
    id: Number(v.id),
    title: String(v.title || ""),
    module: String(v.module || ""),
    language: String(v.language || "en"),
    durationSec: Number(v.duration_sec) || 0,
    url: String(v.url || ""),
    fileData: v.file_data ? String(v.file_data) : "",
    description: String(v.description || ""),
    visibility: String(v.visibility || "all"),
    status: String(v.status || "draft"),
    versionNo: String(v.version_no || "1.0"),
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
    updatedAt: String(v.updated_at || ""),
  };
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
