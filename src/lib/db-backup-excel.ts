import { zipSync, strToU8 } from "fflate";

/**
 * Excel (.xlsx) backup format for System Setup > Database Backups.
 *
 * A workbook is self-contained: it carries the DDL of every table plus one
 * sheet of records per table, so it can be opened in Excel for inspection and
 * uploaded back to restore the database without any other file.
 *
 *   _meta    key / value ......... backup id, format version, generated at
 *   _schema  sheet_name / table_name / create_table_sql
 *   <table>  header row of column names, then one row per record
 *
 * Binary (BLOB) columns are stored base64 encoded and split across
 * `column`, `column__2`, `column__3` ... cells because a single spreadsheet
 * cell cannot hold more than 32 767 characters.
 */

export type CellValue = string | number | boolean | null;

export type SheetSpec = {
  name: string;
  rows: CellValue[][];
};

export type WorkbookSheet = {
  name: string;
  rows: CellValue[][];
};

export const META_SHEET = "_meta";
export const SCHEMA_SHEET = "_schema";
export const BACKUP_FORMAT_VERSION = "edu-fusion-backup/1";

const MAX_CELL_CHARS = 32000;
const INVALID_SHEET_CHARS = /[\\/*?:[\]]/g;

export function sanitizeSheetName(raw: string, taken: Set<string>) {
  let name = String(raw || "sheet").replace(INVALID_SHEET_CHARS, "_").slice(0, 31);
  if (!name) name = "sheet";
  const base = name;
  let counter = 2;
  while (taken.has(name.toLowerCase())) {
    const suffix = `_${counter}`;
    name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    counter += 1;
  }
  taken.add(name.toLowerCase());
  return name;
}

function escapeXml(value: string) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Control characters are not allowed in XML 1.0 — drop them.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function columnName(index: number) {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellXml(ref: string, value: CellValue) {
  if (value === null || value === undefined || value === "") return `<c r="${ref}"/>`;
  if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
}

function sheetXml(sheet: SheetSpec) {
  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
  parts.push('<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>');
  parts.push('<sheetFormatPr defaultRowHeight="15"/>');

  let widest = 12;
  for (const row of sheet.rows.slice(0, 40)) {
    for (const cell of row) {
      const length = cell === null || cell === undefined ? 0 : String(cell).length;
      if (length > widest) widest = length;
    }
  }
  const width = Math.min(40, widest + 2);
  parts.push(`<cols><col min="1" max="${Math.max(1, sheet.rows[0]?.length || 1)}" width="${width}" customWidth="1"/></cols>`);

  parts.push("<sheetData>");
  sheet.rows.forEach((row, rowIndex) => {
    const cells = row
      .map((value, colIndex) => cellXml(`${columnName(colIndex)}${rowIndex + 1}`, value))
      .join("");
    parts.push(`<row r="${rowIndex + 1}">${cells}</row>`);
  });
  parts.push("</sheetData></worksheet>");
  return parts.join("");
}

const CONTENT_TYPES_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
  + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';

const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + "</Relationships>";

const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
  + '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>'
  + '<borders count="1"><border/></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
  + "</styleSheet>";

/** Builds a valid .xlsx (zip) package from the given sheets. */
export function buildXlsx(sheets: SheetSpec[]) {
  const taken = new Set<string>();
  const named = sheets.map((sheet) => ({ ...sheet, name: sanitizeSheetName(sheet.name, taken) }));

  const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + "<sheets>"
    + named.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")
    + "</sheets></workbook>";

  const workbookRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + named.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")
    + `<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + "</Relationships>";

  const contentTypes = CONTENT_TYPES_HEAD
    + named.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
    + "</Types>";

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(ROOT_RELS),
    "xl/workbook.xml": strToU8(workbook),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRels),
    "xl/styles.xml": strToU8(STYLES_XML),
  };
  named.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(sheetXml(sheet));
  });

  return Buffer.from(zipSync(files, { level: 6 }));
}

/** Reads every sheet of an .xlsx package back into rows of primitive values. */
export async function readXlsx(buffer: Buffer): Promise<WorkbookSheet[]> {
  const { default: readXlsxFile } = await import("read-excel-file/node");
  const sheets = (await readXlsxFile(buffer)) as unknown as { sheet: string; data: CellValue[][] }[];
  return sheets.map((sheet) => ({
    name: sheet.sheet,
    rows: (sheet.data || []).map((row) => row.map((cell) => (cell === undefined ? null : (cell as CellValue)))),
  }));
}

/** Splits a long base64 payload into spreadsheet-safe chunks. */
export function chunkValue(value: string) {
  if (value.length <= MAX_CELL_CHARS) return [value];
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += MAX_CELL_CHARS) chunks.push(value.slice(i, i + MAX_CELL_CHARS));
  return chunks;
}
