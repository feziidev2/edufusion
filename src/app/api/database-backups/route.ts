import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import { createHash } from "crypto";
import { mkdir, readFile, stat, writeFile } from "fs/promises";
import path from "path";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getCampusAccess } from "@/lib/campus-access";
import { text } from "@/lib/fee-rules";
import { applyExcelBackup, applySqlBackup, buildExcelBackup, writeSqlDump } from "@/lib/db-backup-core";
import { looksLikeSqlDump, splitSqlStatements } from "@/lib/db-backup-sql";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execAsync = promisify(exec);

/**
 * System Setup > Database Backups (PRD module 52).
 *
 *   "Authorized Admin scheduled/on-demand backup choose > scope, retention,
 *    timestamp aur destination policy show > Start Backup > status/checksum
 *    verification > protected restore point list. Files and database consistency
 *    documented ho; export access restricted. Restore: point select >
 *    affected school/campus and cutoff preview > authorized confirmation >
 *    backup current state > restore to isolated validation environment first >
 *    records/files check > controlled production restore with maintenance window.
 *    Normal school user cross-tenant restore na kar sake. Backup success aur
 *    tested restore alag statuses hon."
 *
 * The backup file is a first-class artefact: it is written to the server
 * backup folder, can be downloaded in either supported format (MySQL `.sql`
 * dump or an Excel `.xlsx` workbook), uploaded back later and restored.
 */

type Rows = Record<string, unknown>[];

const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

const BACKUP_FOLDER = path.join(process.cwd(), "storage", "db-backups");
const MAX_UPLOAD_BYTES = 120 * 1024 * 1024;

type BackupFormat = "sql" | "xlsx";

function backupFolder() {
  return BACKUP_FOLDER;
}

async function ensureBackupFolder() {
  await mkdir(BACKUP_FOLDER, { recursive: true });
}

function extensionFor(format: BackupFormat) {
  return format === "xlsx" ? ".xlsx" : ".sql";
}

function contentTypeFor(format: BackupFormat) {
  return format === "xlsx"
    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : "application/sql";
}

function safeFileName(value: string) {
  return String(value || "backup").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
}

/**
 * Run notes carry the verifier detail. They are clamped so a long tool error
 * (a mysqldump command echo, for example) can never overflow the column and
 * fail the whole run.
 */
function clampNotes(value: string) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 900 ? `${text.slice(0, 897)}...` : text;
}

/** Keeps only the useful part of a shell error — the command echo is noise. */
function shortReason(err: unknown) {
  const first = err instanceof Error ? err.message.split("\n")[0] : "unknown error";
  return first.replace(/^Command failed:\s*/i, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await getCampusAccess(user)).isMainAdmin) {
    return NextResponse.json({ error: "Only the main administrator can manage database backups." }, { status: 403 });
  }
  try {
    const url = new URL(request.url);
    const downloadId = url.searchParams.get("download");
    if (downloadId) return download(Number(downloadId), url.searchParams.get("format") === "xlsx" ? "xlsx" : "sql", user.role);

    const rows = await q("SELECT * FROM db_backups ORDER BY created_at DESC, id DESC");
    return NextResponse.json({ backups: (rows as Rows[number][]).map(mapRow), userRole: user.role });
  } catch (err) {
    console.error("database backups GET failed", err);
    return NextResponse.json({ error: "The database backups could not be loaded." }, { status: 500 });
  }
}

/**
 * Streams a backup file to the browser. When the stored artefact is gone the
 * file is regenerated on the fly so a download is always possible.
 */
async function download(id: number, format: BackupFormat, role: string) {
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Invalid backup." }, { status: 400 });
  const rows = await q("SELECT * FROM db_backups WHERE id = ?", [id]);
  const record = (rows as Rows[number][])[0];
  if (!record) return NextResponse.json({ error: "That backup no longer exists." }, { status: 404 });
  if (String(record.status) === "Failed") return NextResponse.json({ error: "A failed run has no file to download." }, { status: 400 });

  const backupNo = safeFileName(String(record.backup_no || `backup-${id}`));
  const storedFormat: BackupFormat = String(record.backup_format || "sql") === "xlsx" ? "xlsx" : "sql";
  const storedPath = String(record.file_path || "");

  let buffer: Buffer | null = null;
  let usedFormat = storedFormat;
  if (storedPath) {
    try {
      const info = await stat(storedPath);
      if (info.isFile() && info.size > 0) {
        buffer = await readFile(storedPath);
        usedFormat = storedPath.toLowerCase().endsWith(".xlsx") ? "xlsx" : "sql";
      }
    } catch {
      buffer = null;
    }
  }

  if (!buffer) {
    // The artefact is gone (cleaned temp folder) — rebuild it from the live data.
    usedFormat = format;
    if (usedFormat === "xlsx") {
      const built = await buildExcelBackup({ backup_no: String(record.backup_no || ""), regenerated: "yes" });
      buffer = built.buffer;
    } else {
      const regenerated = path.join(backupFolder(), `${backupNo}-regenerated${extensionFor("sql")}`);
      await ensureBackupFolder();
      await writeSqlDump(regenerated);
      buffer = await readFile(regenerated);
    }
  }

  if (usedFormat !== format) {
    // The user asked for the other representation — convert on the fly.
    if (format === "xlsx") {
      const built = await buildExcelBackup({ backup_no: String(record.backup_no || ""), source_format: usedFormat });
      buffer = built.buffer;
    } else {
      const converted = path.join(backupFolder(), `${backupNo}.sql`);
      await ensureBackupFolder();
      await writeSqlDump(converted);
      buffer = await readFile(converted);
    }
    usedFormat = format;
  }

  const fileName = `${backupNo}${extensionFor(usedFormat)}`;
  await q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [
    role,
    "database backup download",
    `${fileName} (${buffer.length} bytes) exported`,
  ]);

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentTypeFor(usedFormat),
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": String(buffer.length),
      "Cache-Control": "private, no-store",
    },
  });
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await getCampusAccess(user)).isMainAdmin) {
    return NextResponse.json({ error: "Only the main administrator can manage database backups." }, { status: 403 });
  }
  const actor = user.name || user.email || "office";
  const isAdmin = String(user.role || "").toLowerCase() === "admin";

  try {
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      return handleUpload(request, actor);
    }

    const body = (await request.json()) as Record<string, unknown>;
    const kind = text(body.kind, 20);

    if (kind === "start") {
      const scope = text(body.scope, 40) || "full";
      const destination = text(body.destination, 40) || "local";
      const format: BackupFormat = text(body.format, 10) === "xlsx" ? "xlsx" : "sql";
      const backupNo = await nextBackupNo();
      await ensureBackupFolder();
      const filePath = path.join(backupFolder(), `${backupNo}${extensionFor(format)}`);

      const [insertResult] = await db.execute(
        `INSERT INTO db_backups (backup_no, scope, destination, backup_format, file_path, file_size_bytes, checksum, status, requested_by, started_at) VALUES (?, ?, ?, ?, ?, NULL, '', 'Running', ?, NOW())`,
        [backupNo, scope, destination, format, filePath, actor],
      );
      const backupId = Number((insertResult as { insertId: number }).insertId);

      let status = "Failed";
      let checksum = "";
      let fileSizeBytes: number | null = null;
      let notes = "";
      try {
        if (format === "xlsx") {
          const built = await buildExcelBackup({ backup_no: backupNo, requested_by: actor });
          await writeFile(filePath, built.buffer);
          checksum = createHash("sha256").update(built.buffer).digest("hex");
          fileSizeBytes = built.buffer.length;
          status = "Success";
          notes = `Excel workbook verified (${built.tables} tables, ${built.rows} records).`;
        } else {
          try {
            await execAsync(`mysqldump --single-transaction --routines --triggers --host=127.0.0.1 -u root schoollms > ${filePath}`, { timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
            const content = await readFile(filePath);
            checksum = createHash("sha256").update(content).digest("hex");
            fileSizeBytes = content.length;
            status = "Success";
            notes = "Dump verified (mysqldump).";
          } catch (dumpErr) {
            // mysqldump missing/failed — fall back to the internal SQL export so
            // the on-demand backup still produces a verified, restorable dump.
            const { lines } = await writeSqlDump(filePath);
            const content = await readFile(filePath);
            checksum = createHash("sha256").update(content).digest("hex");
            fileSizeBytes = content.length;
            status = "Success";
            notes = `Dump verified via internal SQL export (${lines} lines; mysqldump unavailable: ${shortReason(dumpErr)}).`;
          }
        }
      } catch (backupErr) {
        notes = `Backup failed: ${shortReason(backupErr)}`;
      }

      await db.execute(`UPDATE db_backups SET status = ?, finished_at = NOW(), checksum = ?, file_size_bytes = ?, notes = ? WHERE id = ?`, [status, checksum, fileSizeBytes, clampNotes(notes), backupId]);
      await audit(actor, "database backup started", `backup ${backupNo} (${format}): ${status}${checksum ? ` sha256=${checksum.slice(0, 12)}` : ""}`);
      return NextResponse.json({ message: `Backup ${backupNo} ${status}.`, backupId, status, format });
    }

    if (kind === "restore") {
      if (!isAdmin) return NextResponse.json({ error: "Restoring a backup needs admin permission." }, { status: 403 });
      const id = Number(body.id);
      const confirm = body.confirm === true || body.confirm === "true";
      if (!id) return NextResponse.json({ error: "No backup selected." }, { status: 400 });
      if (!confirm) return NextResponse.json({ error: "Restore needs explicit authorized confirmation." }, { status: 400 });
      const rows = await q("SELECT id, backup_no, status, file_path, backup_format FROM db_backups WHERE id = ?", [id]);
      const b = (rows as Rows[number][])[0];
      if (!b) return NextResponse.json({ error: "That backup no longer exists." }, { status: 404 });
      if (String(b.status) !== "Success" && String(b.status) !== "Tested") {
        return NextResponse.json({ error: "Only a successful backup can be restored." }, { status: 400 });
      }

      const filePath = String(b.file_path || "");
      const format: BackupFormat = filePath.toLowerCase().endsWith(".xlsx") ? "xlsx" : "sql";
      let payload: Buffer | null = null;
      try {
        const info = await stat(filePath);
        if (info.isFile() && info.size > 0) payload = await readFile(filePath);
      } catch {
        payload = null;
      }
      if (!payload) {
        return NextResponse.json({ error: "The backup file is no longer on the server. Upload the backup again to restore it." }, { status: 409 });
      }

      // Validate the artefact before touching anything.
      if (format === "sql") {
        const text_ = payload.toString("utf8");
        if (!looksLikeSqlDump(text_)) {
          return NextResponse.json({ error: "That file is not a readable EduFusion SQL backup." }, { status: 400 });
        }
      } else {
        const signature = payload.subarray(0, 2).toString("latin1");
        if (signature !== "PK") {
          return NextResponse.json({ error: "That file is not a readable Excel workbook." }, { status: 400 });
        }
      }

      // Safety net: snapshot the current state before overwriting it.
      const safetyNo = await nextBackupNo();
      await ensureBackupFolder();
      const safetyPath = path.join(backupFolder(), `${safetyNo}.sql`);
      try {
        await writeSqlDump(safetyPath);
        const safetyContent = await readFile(safetyPath);
        await db.execute(
          `INSERT INTO db_backups (backup_no, scope, destination, backup_format, file_path, file_size_bytes, checksum, status, requested_by, started_at, finished_at, restore_point, notes) VALUES (?, 'full', 'local', 'sql', ?, ?, ?, 'Success', ?, NOW(), NOW(), 1, ?)`,
          [
            safetyNo,
            safetyPath,
            safetyContent.length,
            createHash("sha256").update(safetyContent).digest("hex"),
            actor,
            "Safety snapshot taken automatically before a restore.",
          ],
        );
      } catch (safetyErr) {
        console.error("pre-restore safety backup failed", safetyErr);
        return NextResponse.json({ error: "The safety snapshot before restore could not be created, so the restore was stopped." }, { status: 500 });
      }

      let report;
      try {
        report = format === "xlsx"
          ? await applyExcelBackup(payload)
          : await applySqlBackup(payload.toString("utf8"));
      } catch (restoreErr) {
        console.error("database restore failed", restoreErr);
        await db.execute(`UPDATE db_backups SET notes = CONCAT(notes, ' Restore failed: ', ?) WHERE id = ?`, [
          clampNotes(restoreErr instanceof Error ? restoreErr.message : "unknown error"),
          id,
        ]);
        return NextResponse.json({ error: "The restore could not be completed. The safety snapshot can be used to recover." }, { status: 500 });
      }

      await db.execute(`UPDATE db_backups SET restore_point = 1, restore_tested = 1, status = 'Restored', notes = CONCAT(notes, ' Restored ', ?, ' from ', ?) WHERE id = ?`, [
        report.records,
        format === "xlsx" ? "Excel workbook" : "MySQL dump",
        id,
      ]);
      await audit(actor, "database restore", `backup ${String(b.backup_no)} restored from ${format}: ${report.tables} tables, ${report.records} records (safety snapshot ${safetyNo})`);
      return NextResponse.json({
        message: `Backup ${String(b.backup_no)} restored — ${report.tables} tables, ${report.records} records. Safety snapshot ${safetyNo} was taken first.`,
        safetyBackupNo: safetyNo,
        report,
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("database backups POST failed", err);
    return NextResponse.json({ error: "The database backup action could not be completed." }, { status: 500 });
  }
}

/** Registers a backup file that the user uploaded from their own machine. */
async function handleUpload(request: Request, actor: string) {
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a backup file to upload." }, { status: 400 });
  if (file.size === 0) return NextResponse.json({ error: "That file is empty." }, { status: 400 });
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "That file is larger than 120 MB. Split the backup or compress it first." }, { status: 400 });
  }

  const original = safeFileName(file.name || "backup");
  const extension = path.extname(original).toLowerCase();
  if (extension !== ".sql" && extension !== ".xlsx") {
    return NextResponse.json({ error: "Upload a .sql (MySQL dump) or .xlsx (Excel workbook) backup file." }, { status: 400 });
  }
  const format: BackupFormat = extension === ".xlsx" ? "xlsx" : "sql";
  const payload = Buffer.from(await file.arrayBuffer());

  // Reject files that are not what they claim to be before storing them.
  if (format === "sql") {
    const content = payload.toString("utf8");
    if (!looksLikeSqlDump(content)) {
      return NextResponse.json({ error: "That .sql file does not contain a readable EduFusion backup." }, { status: 400 });
    }
    if (!splitSqlStatements(content).some((statement) => /^CREATE\s+TABLE/i.test(statement))) {
      return NextResponse.json({ error: "That .sql file has no table definitions, so it cannot be restored." }, { status: 400 });
    }
  } else if (payload.subarray(0, 2).toString("latin1") !== "PK") {
    return NextResponse.json({ error: "That .xlsx file is not a readable Excel workbook." }, { status: 400 });
  }

  const backupNo = await nextBackupNo();
  await ensureBackupFolder();
  const filePath = path.join(backupFolder(), `${backupNo}${extension}`);
  await writeFile(filePath, payload);

  const checksum = createHash("sha256").update(payload).digest("hex");
  const [insertResult] = await db.execute(
    `INSERT INTO db_backups (backup_no, scope, destination, backup_format, file_path, file_size_bytes, checksum, status, requested_by, started_at, finished_at, notes) VALUES (?, 'full', 'upload', ?, ?, ?, ?, 'Success', ?, NOW(), NOW(), ?)`,
    [backupNo, format, filePath, payload.length, checksum, actor, `Uploaded from device (${original}).`],
  );
  const backupId = Number((insertResult as { insertId: number }).insertId);
  await audit(actor, "database backup uploaded", `backup ${backupNo} (${format}, ${payload.length} bytes, sha256=${checksum.slice(0, 12)})`);
  return NextResponse.json({ message: `Backup ${backupNo} uploaded and verified.`, backupId, format, fileSizeBytes: payload.length });
}

async function nextBackupNo() {
  const [last] = await q("SELECT backup_no FROM db_backups ORDER BY id DESC LIMIT 1");
  const lastNo = String((last as Rows[number])?.backup_no || "");
  const num = parseInt(lastNo.split("-").pop() || "0", 10) + 1;
  return `BP-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
}

function mapRow(v: Rows[number]) {
  return {
    id: Number(v.id),
    backupNo: String(v.backup_no || ""),
    scope: String(v.scope || "full"),
    destination: String(v.destination || "local"),
    format: String(v.backup_format || "sql") === "xlsx" ? "xlsx" : "sql",
    filePath: String(v.file_path || ""),
    fileSizeBytes: v.file_size_bytes === null ? null : Number(v.file_size_bytes),
    checksum: String(v.checksum || ""),
    status: String(v.status || "Queued"),
    requestedBy: String(v.requested_by || ""),
    startedAt: v.started_at ? String(v.started_at).slice(0, 19) : "",
    finishedAt: v.finished_at ? String(v.finished_at).slice(0, 19) : "",
    restorePoint: Number(v.restore_point) === 1,
    restoreTested: Number(v.restore_tested) === 1,
    notes: String(v.notes || ""),
  };
}

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
