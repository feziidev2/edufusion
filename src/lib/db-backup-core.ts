import "server-only";
import { createWriteStream } from "fs";
import { readFile } from "fs/promises";
import type { PoolConnection } from "mysql2/promise";
import { db } from "@/lib/db";
import { splitSqlStatements } from "@/lib/db-backup-sql";
import {
  BACKUP_FORMAT_VERSION,
  META_SHEET,
  SCHEMA_SHEET,
  buildXlsx,
  chunkValue,
  readXlsx,
  sanitizeSheetName,
  type CellValue,
  type SheetSpec,
} from "@/lib/db-backup-excel";

/**
 * Backup engine for System Setup > Database Backups.
 *
 * Two interchangeable formats are produced:
 *   sql   a MySQL dump (schema + records) — the canonical restore format
 *   xlsx  an Excel workbook carrying the same information, one sheet per table
 *
 * Both are self-contained: a file downloaded from the app can be uploaded
 * back later and restored without any other artefact.
 */

const BINARY_TYPES = new Set(["blob", "tinyblob", "mediumblob", "longblob", "binary", "varbinary"]);
const DEFAULT_KEYWORD = /^(current_timestamp|current_date|current_time|now\s*\(\s*\)|uuid\s*\(\s*\))$/i;

/**
 * The backup registry is live operational state, not school data. Restoring it
 * would erase the very restore point that is being used and leave phantom
 * "Running" rows behind, so it is deliberately left untouched.
 */
const RESTORE_SKIP_TABLES = new Set(["db_backups"]);

function isSkippedTableStatement(sql: string) {
  return /^(DROP\s+TABLE\s+IF\s+EXISTS|CREATE\s+TABLE|INSERT\s+INTO)\s+`?db_backups`?\b/i.test(sql.trim());
}

type ColumnMeta = {
  nullable: boolean;
  hasDefault: boolean;
  defaultValue: string | null;
  defaultIsKeyword: boolean;
  binary: boolean;
};

type TableInfo = { name: string; createSql: string; binaryColumns: string[] };

async function listTables(connection: PoolConnection) {
  const [rows] = await connection.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
  );
  return (rows as { name: string }[]).map((row) => row.name);
}

async function describeTable(connection: PoolConnection, name: string): Promise<TableInfo | null> {
  const id = connection.escapeId(name);
  const [createRows] = await connection.query(`SHOW CREATE TABLE ${id}`);
  const createSql = String((createRows as Record<string, unknown>[])[0]?.["Create Table"] || "");
  if (!createSql) return null;
  const [columnRows] = await connection.query(
    "SELECT COLUMN_NAME AS name, DATA_TYPE AS type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  const binaryColumns = (columnRows as { name: string; type: string }[])
    .filter((column) => BINARY_TYPES.has(String(column.type).toLowerCase()))
    .map((column) => column.name);
  return { name, createSql, binaryColumns };
}

function toCell(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Builds the Excel backup workbook: _meta, _schema and one sheet per table. */
export async function buildExcelBackup(meta: Record<string, string> = {}) {
  const connection = await db.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");

    const tables = await listTables(connection);
    const schemaRows: CellValue[][] = [];
    const dataSheets: SheetSpec[] = [];
    let totalRows = 0;
    // Sheet names are limited to 31 characters by the Excel format, so the
    // final name is resolved first and the schema points at that exact name.
    const taken = new Set<string>([META_SHEET.toLowerCase(), SCHEMA_SHEET.toLowerCase()]);

    for (const table of tables) {
      const info = await describeTable(connection, table);
      if (!info) continue;
      const [columnRows] = await connection.query(`SHOW COLUMNS FROM ${connection.escapeId(table)}`);
      const columns = (columnRows as Record<string, unknown>[]).map((column) => String(column.Field));
      const binarySet = new Set(info.binaryColumns);

      const sheetName = sanitizeSheetName(table, taken);
      const baseRows: CellValue[][] = [];
      // Binary columns are split into several cells; the extra cells are kept
      // aside and appended after the base columns so header and rows stay
      // aligned for every single row of the sheet.
      const chunkStore = new Map<string, string[][]>();

      let lastId = "";
      const keyColumn = await detectKeyColumn(connection, table);
      for (;;) {
        const where = lastId && keyColumn ? ` WHERE ${connection.escapeId(keyColumn)} > ${connection.escape(lastId)}` : "";
        const order = keyColumn ? ` ORDER BY ${connection.escapeId(keyColumn)}` : "";
        const [batch] = await connection.query(`SELECT * FROM ${connection.escapeId(table)}${where}${order} LIMIT 500`);
        const records = batch as Record<string, unknown>[];
        if (!records.length) break;

        for (const record of records) {
          const row: CellValue[] = [];
          for (const column of columns) {
            const raw = record[column];
            if (binarySet.has(column)) {
              const chunks = Buffer.isBuffer(raw) ? chunkValue(raw.toString("base64")) : [];
              let bucket = chunkStore.get(column);
              if (!bucket) { bucket = []; chunkStore.set(column, bucket); }
              bucket.push(chunks);
              row.push(chunks[0] ?? null);
            } else {
              row.push(toCell(raw));
            }
          }
          baseRows.push(row);
        }

        if (keyColumn) {
          const tail = records[records.length - 1];
          lastId = String(tail[keyColumn] ?? "");
          if (records.length < 500) break;
        } else if (records.length < 500) {
          break;
        }
      }

      // Extra chunk columns, appended after every base column.
      const extraHeaders: { column: string; index: number }[] = [];
      for (const column of columns) {
        const bucket = chunkStore.get(column);
        if (!bucket) continue;
        const maxChunks = bucket.reduce((max, chunks) => Math.max(max, chunks.length), 1);
        for (let index = 1; index < maxChunks; index += 1) extraHeaders.push({ column, index });
      }
      const finalHeader: CellValue[] = [
        ...columns,
        ...extraHeaders.map((entry) => `${entry.column}__${entry.index + 1}`),
      ];
      const finalRows: CellValue[][] = baseRows.map((row, rowIndex) => [
        ...row,
        ...extraHeaders.map((entry) => {
          const bucket = chunkStore.get(entry.column) || [];
          const chunks = bucket[rowIndex] || [];
          return chunks[entry.index] ?? "";
        }),
      ]);

      dataSheets.push({ name: sheetName, rows: [finalHeader, ...finalRows] });
      totalRows += finalRows.length;
      schemaRows.push([sheetName, table, info.createSql, info.binaryColumns.join(",")]);
    }

    await connection.commit();

    const metaRows: CellValue[][] = [
      ["key", "value"],
      ["format", BACKUP_FORMAT_VERSION],
      ["generated_at", new Date().toISOString()],
      ["table_count", String(schemaRows.length)],
      ["row_count", String(totalRows)],
      ...Object.entries(meta).map(([key, value]) => [key, value] as CellValue[]),
    ];

    const sheets: SheetSpec[] = [
      { name: META_SHEET, rows: metaRows },
      { name: SCHEMA_SHEET, rows: [["sheet_name", "table_name", "create_table_sql", "binary_columns"], ...schemaRows] },
      ...dataSheets,
    ];
    const buffer = buildXlsx(sheets);
    return { buffer, tables: schemaRows.length, rows: totalRows };
  } catch (err) {
    await connection.rollback().catch(() => undefined);
    throw err;
  } finally {
    connection.release();
  }
}

/**
 * Streaming MySQL dump: schema + data for every base table, written with
 * backpressure handling so even large blob columns do not build up in RAM.
 */
export async function writeSqlDump(filePath: string) {
  const connection = await db.getConnection();
  const stream = createWriteStream(filePath);
  let lines = 0;

  const write = (chunk: string) => new Promise<void>((resolve) => {
    const ok = stream.write(chunk);
    lines += chunk.split("\n").length;
    if (ok) resolve(); else stream.once("drain", () => resolve());
  });

  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");

    await write(`-- EduFusion Suite internal SQL export\n-- Generated ${new Date().toISOString()}\nSET FOREIGN_KEY_CHECKS=0;\n\n`);

    const tables = await listTables(connection);
    for (const table of tables) {
      const info = await describeTable(connection, table);
      if (!info) continue;
      const id = connection.escapeId(table);
      await write(`DROP TABLE IF EXISTS ${id};\n${info.createSql};\n\n`);

      let lastId = "";
      const keyColumn = await detectKeyColumn(connection, table);
      for (;;) {
        const where = lastId && keyColumn ? ` WHERE ${connection.escapeId(keyColumn)} > ${connection.escape(lastId)}` : "";
        const order = keyColumn ? ` ORDER BY ${connection.escapeId(keyColumn)}` : "";
        const [rows] = await connection.query(`SELECT * FROM ${id}${where}${order} LIMIT 500`);
        const batch = rows as Record<string, unknown>[];
        if (!batch.length) break;
        const cols = Object.keys(batch[0]).map((c) => connection.escapeId(c)).join(", ");
        for (let i = 0; i < batch.length; i += 100) {
          const slice = batch.slice(i, i + 100);
          const values = slice.map((row) => `(${Object.values(row).map((v) => dumpEscape(connection, v)).join(", ")})`).join(",\n");
          await write(`INSERT INTO ${id} (${cols}) VALUES\n${values};\n`);
        }
        if (keyColumn) {
          const tail = batch[batch.length - 1];
          lastId = String(tail[keyColumn] ?? "");
          if (batch.length < 500) break;
        } else if (batch.length < 500) {
          break;
        }
      }
      await write("\n");
    }

    await write("SET FOREIGN_KEY_CHECKS=1;\n");
    await connection.commit();
  } catch (err) {
    await connection.rollback().catch(() => undefined);
    throw err;
  } finally {
    stream.end();
    connection.release();
    await new Promise<void>((resolve) => stream.close(() => resolve()));
  }
  return { lines };
}

/** mysql2 escapes [] to nothing and mangles some driver objects — normalise first. */
function dumpEscape(connection: PoolConnection, v: unknown) {
  if (Array.isArray(v)) return connection.escape(JSON.stringify(v));
  if (v && typeof v === "object" && !(v instanceof Date) && !Buffer.isBuffer(v) && typeof (v as { toSqlString?: unknown }).toSqlString !== "function") {
    return connection.escape(JSON.stringify(v));
  }
  return connection.escape(v);
}

async function detectKeyColumn(connection: PoolConnection, table: string) {
  const [cols] = await connection.query(`SHOW COLUMNS FROM ${connection.escapeId(table)}`);
  const list = cols as Record<string, unknown>[];
  const pk = list.find((c) => String(c.Key) === "PRI");
  return pk ? String(pk.Field) : null;
}

export type RestoreReport = { tables: number; records: number; statements: number; format: "sql" | "xlsx" };

/** Replays a MySQL dump into the live database. */
export async function applySqlBackup(sqlText: string): Promise<RestoreReport> {
  const statements = splitSqlStatements(sqlText);
  const connection = await db.getConnection();
  let tables = 0;
  let records = 0;
  let executed = 0;
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const statement of statements) {
      const sql = statement.trim();
      if (!sql) continue;
      if (isSkippedTableStatement(sql)) continue;
      if (/^CREATE\s+TABLE/i.test(sql)) tables += 1;
      if (/^INSERT\s+INTO/i.test(sql)) {
        const match = /VALUES/i.test(sql);
        if (match) records += countValueTuples(sql);
      }
      await connection.query(sql);
      executed += 1;
    }
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    return { tables, records, statements: executed, format: "sql" };
  } finally {
    connection.release();
  }
}

/** Counts `(...)` tuples in an INSERT statement — a cheap record counter. */
function countValueTuples(sql: string) {
  const valuesIndex = sql.search(/VALUES/i);
  if (valuesIndex < 0) return 0;
  let depth = 0;
  let tuples = 0;
  let inString = false;
  let quote = "";
  for (let i = valuesIndex; i < sql.length; i += 1) {
    const char = sql[i];
    if (inString) {
      if (char === "\\") { i += 1; continue; }
      if (char === quote) inString = false;
      continue;
    }
    if (char === "'" || char === '"') { inString = true; quote = char; continue; }
    if (char === "(") { depth += 1; if (depth === 1) tuples += 1; continue; }
    if (char === ")") { depth -= 1; continue; }
    if (char === ";" && depth === 0) break;
  }
  return tuples;
}

/** Rebuilds the database from an Excel backup workbook. */
export async function applyExcelBackup(buffer: Buffer): Promise<RestoreReport> {
  const sheets = await readXlsx(buffer);
  const schemaSheet = sheets.find((sheet) => sheet.name === SCHEMA_SHEET);
  if (!schemaSheet) throw new Error("This workbook is not an EduFusion backup — the _schema sheet is missing.");

  const schemaRows = schemaSheet.rows.slice(1).filter((row) => row && row.length >= 3 && row[1] && !RESTORE_SKIP_TABLES.has(String(row[1])));
  const connection = await db.getConnection();
  let records = 0;
  let statements = 0;
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");

    // Phase 1 — recreate every table.
    for (const row of schemaRows) {
      const table = String(row[1]);
      const createSql = String(row[2] || "");
      if (!createSql) continue;
      await connection.query(`DROP TABLE IF EXISTS ${connection.escapeId(table)}`);
      await connection.query(createSql);
      statements += 2;
    }

    // Column metadata for the freshly created tables (nullability + defaults),
    // looked up by column name so the workbook order cannot drift.
    const columnMeta = new Map<string, Map<string, ColumnMeta>>();
    for (const row of schemaRows) {
      const table = String(row[1]);
      const binary = new Set(String(row[3] || "").split(",").map((c) => c.trim()).filter(Boolean));
      const [cols] = await connection.query(
        "SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def, DATA_TYPE AS type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
        [table],
      );
      const byName = new Map<string, ColumnMeta>();
      for (const col of cols as { name: string; nullable: string; def: unknown; type: string }[]) {
        byName.set(col.name, {
          nullable: String(col.nullable).toUpperCase() === "YES",
          hasDefault: col.def !== null && col.def !== undefined,
          defaultValue: col.def === null || col.def === undefined ? null : String(col.def),
          defaultIsKeyword: DEFAULT_KEYWORD.test(String(col.def ?? "")),
          binary: binary.has(col.name),
        });
      }
      columnMeta.set(table, byName);
    }

    // Phase 2 — load every record.
    for (const row of schemaRows) {
      const sheetName = String(row[0]);
      const table = String(row[1]);
      const dataSheet = sheets.find((sheet) => sheet.name === sheetName);
      if (!dataSheet || dataSheet.rows.length < 2) continue;

      // The reader pads short rows with empty cells, so trailing empty header
      // names are dropped while keeping every remaining index aligned.
      const rawHeader = dataSheet.rows[0].map((cell) => String(cell ?? ""));
      let headerLength = rawHeader.length;
      while (headerLength > 0 && rawHeader[headerLength - 1] === "") headerLength -= 1;
      const header = rawHeader.slice(0, headerLength);
      // Chunked binary columns are stored as `column`, `column__2`, ...
      const baseColumns: string[] = [];
      for (const name of header) {
        const base = name.replace(/__\d+$/, "");
        if (!baseColumns.includes(base)) baseColumns.push(base);
      }
      const meta = columnMeta.get(table) || new Map<string, ColumnMeta>();

      const valueRows: string[][] = [];
      for (const dataRow of dataSheet.rows.slice(1)) {
        // Chunked binary columns arrive as `column`, `column__2`, ... — group
        // them back together before the value is rebuilt.
        const groups = new Map<string, CellValue[]>();
        header.forEach((name, index) => {
          const base = name.replace(/__\d+$/, "");
          const bucket = groups.get(base);
          const cell = dataRow[index] ?? null;
          if (bucket) bucket.push(cell);
          else groups.set(base, [cell]);
        });

        valueRows.push(baseColumns.map((column) => {
          const chunks = (groups.get(column) || []).filter((chunk) => chunk !== null && chunk !== undefined && chunk !== "");
          const columnMetaRow = meta.get(column);
          if (!chunks.length) {
            // An empty cell means "no value". A NOT NULL column still needs
            // something, so its default (or an empty string) is used.
            if (!columnMetaRow || columnMetaRow.nullable) return "NULL";
            if (columnMetaRow.defaultIsKeyword) return "DEFAULT";
            if (columnMetaRow.hasDefault) return dumpEscape(connection, columnMetaRow.defaultValue);
            return "''";
          }
          const joined = chunks.map((chunk) => String(chunk)).join("");
          if (columnMetaRow?.binary) return dumpEscape(connection, Buffer.from(joined, "base64"));
          return chunks.length === 1 ? dumpEscape(connection, chunks[0]) : dumpEscape(connection, joined);
        }));
        records += 1;
      }

      if (!valueRows.length) continue;
      const columnList = baseColumns.map((column) => connection.escapeId(column)).join(", ");
      for (let i = 0; i < valueRows.length; i += 100) {
        const slice = valueRows.slice(i, i + 100);
        const values = slice.map((row) => `(${row.join(", ")})`).join(",\n");
        await connection.query(`INSERT INTO ${connection.escapeId(table)} (${columnList}) VALUES\n${values}`);
        statements += 1;
      }
    }

    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    return { tables: schemaRows.length, records, statements, format: "xlsx" };
  } finally {
    connection.release();
  }
}

/** Reads a stored backup file from disk. */
export async function readBackupFile(filePath: string) {
  return readFile(filePath);
}
