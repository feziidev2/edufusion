import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { nextApplicationNo } from "@/lib/admissions";

const MAX_ROWS = 500;
const GENDERS = new Set(["Male", "Female", "Other"]);
type Issue = { level: "error" | "warning"; field: string; message: string };
type InputRow = Record<string, unknown>;
type StoredRow = {
  id: number; row_no: number; external_reference: string | null; first_name: string | null; last_name: string | null;
  dob: string | null; gender: string | null; class_name: string | null; section_name: string | null;
  admission_date: string | null; guardian_name: string | null; guardian_relation: string | null;
  guardian_mobile: string | null; address: string | null; family_reference: string | null; fee_structure_code: string | null;
  row_status: "Valid" | "Warning" | "Error"; issues: Issue[] | string | null;
};

const text = (value: unknown, max = 255) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
async function validate(row: InputRow, rowNumber: number, seenReferences: Set<string>) {
  const value = {
    externalReference: text(row.externalReference, 64), firstName: text(row.firstName, 80), lastName: text(row.lastName, 80),
    dob: text(row.dob, 10), gender: text(row.gender, 20), className: text(row.className, 60), section: text(row.section, 32),
    admissionDate: text(row.admissionDate, 10), guardianName: text(row.guardianName, 160), guardianRelation: text(row.guardianRelation, 40),
    guardianMobile: text(row.guardianMobile, 30), address: text(row.address, 255), familyReference: text(row.familyReference, 20), feeStructureCode: text(row.feeStructureCode, 64),
  };
  const rowIssues: Issue[] = [];
  const required: [keyof typeof value, string][] = [["firstName", "First Name"], ["gender", "Gender"], ["className", "Class"], ["section", "Section"], ["admissionDate", "Admission Date"], ["guardianName", "Guardian Name"], ["guardianMobile", "Guardian Mobile"]];
  for (const [key, label] of required) if (!value[key]) rowIssues.push({ level: "error", field: key, message: `${label} is required.` });
  if (value.gender && !GENDERS.has(value.gender)) rowIssues.push({ level: "error", field: "gender", message: "Gender must be Male, Female, or Other." });
  if (value.dob && !date(value.dob)) rowIssues.push({ level: "error", field: "dob", message: "Date of Birth must use YYYY-MM-DD." });
  if (value.admissionDate && !date(value.admissionDate)) rowIssues.push({ level: "error", field: "admissionDate", message: "Admission Date must use YYYY-MM-DD." });
  if (value.externalReference) {
    const key = value.externalReference.toLowerCase();
    if (seenReferences.has(key)) rowIssues.push({ level: "error", field: "externalReference", message: "External Reference is duplicated in this file." });
    seenReferences.add(key);
  }
  const status = rowIssues.some((issue) => issue.level === "error") ? "Error" as const : "Valid" as const;
  return { rowNumber, value, issues: rowIssues, status };
}

export async function GET() {
  if (!(await getSessionUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const [rows] = await db.query(
      `SELECT id, import_reference AS importReference, campus, status, total_rows, valid_rows, warning_rows, error_rows, imported_rows,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS createdAt
         FROM admission_imports ORDER BY id DESC LIMIT 12`,
    );
    return NextResponse.json(rows);
  } catch (error) {
    console.error("Bulk admission audit failed:", error);
    return NextResponse.json({ error: "Bulk admission tables are not installed. Run database/admissions-bulk-schema.sql first." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid bulk admission request." }, { status: 400 });
  if (body.action === "dry-run") return dryRun(body);
  if (body.action === "import") return confirmImport(body, user.name);
  return NextResponse.json({ error: "Unknown bulk admission action." }, { status: 400 });
}

async function dryRun(body: Record<string, unknown>) {
  const rawRows = Array.isArray(body.rows) ? body.rows.slice(0, MAX_ROWS) as InputRow[] : [];
  if (!rawRows.length) return NextResponse.json({ error: "Upload at least one student row." }, { status: 400 });
  if (Array.isArray(body.rows) && body.rows.length > MAX_ROWS) return NextResponse.json({ error: `A file can contain at most ${MAX_ROWS} rows.` }, { status: 400 });
  const campus = text(body.campus, 100) || "Main Campus";
  const defaultClass = text(body.defaultClass, 60) || null;
  const seen = new Set<string>();
  const validated = await Promise.all(rawRows.map((row, index) => validate(row, index + 2, seen)));
  const summary = {
    total: validated.length,
    valid: validated.filter((row) => row.status === "Valid").length,
    warning: 0,
    error: validated.filter((row) => row.status === "Error").length,
  };
  const reference = `BULK-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.query(
      `INSERT INTO admission_imports (import_reference, campus, default_class, status, total_rows, valid_rows, warning_rows, error_rows)
       VALUES (:reference, :campus, :defaultClass, 'Dry Run', :total, :valid, :warning, :error)`,
      { reference, campus, defaultClass, ...summary },
    ) as unknown as [{ insertId: number }];
    for (const row of validated) {
      const { value } = row;
      await connection.query(
        `INSERT INTO admission_import_rows
          (import_id, row_no, external_reference, first_name, last_name, dob, gender, class_name, section_name, admission_date, guardian_name, guardian_relation, guardian_mobile, address, family_reference, fee_structure_code, row_status, issues)
         VALUES (:importId, :rowNo, :externalReference, :firstName, :lastName, :dob, :gender, :className, :section, :admissionDate, :guardianName, :guardianRelation, :guardianMobile, :address, :familyReference, :feeStructureCode, :status, :issues)`,
        { importId: result.insertId, rowNo: row.rowNumber, ...value, status: row.status, dob: value.dob || null, admissionDate: value.admissionDate || null, gender: GENDERS.has(value.gender) ? value.gender : null, issues: JSON.stringify(row.issues) },
      );
    }
    await connection.commit();
    return NextResponse.json({ importId: result.insertId, importReference: reference, summary, rows: validated.map((row) => ({ rowNumber: row.rowNumber, status: row.status, issues: row.issues, ...row.value })) });
  } catch (error) {
    await connection.rollback();
    console.error("Bulk admission dry run failed:", error);
    return NextResponse.json({ error: "Could not save the validation run. Ensure the bulk admission database schema is installed." }, { status: 500 });
  } finally { connection.release(); }
}

async function confirmImport(body: Record<string, unknown>, actor: string) {
  const importId = Number(body.importId);
  const mode = body.mode === "All Or Nothing" ? "All Or Nothing" : "Valid Only";
  if (!Number.isInteger(importId) || importId <= 0) return NextResponse.json({ error: "Invalid import reference." }, { status: 400 });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [imports] = await connection.query("SELECT id, status, campus FROM admission_imports WHERE id = :importId FOR UPDATE", { importId }) as unknown as [[{ id: number; status: string; campus: string }]];
    if (!imports[0]) throw new Error("Import not found.");
    if (imports[0].status !== "Dry Run") throw new Error("This import has already been confirmed and cannot be posted twice.");
    const [rows] = await connection.query("SELECT * FROM admission_import_rows WHERE import_id = :importId ORDER BY row_no FOR UPDATE", { importId }) as unknown as [StoredRow[]];
    const errors = rows.filter((row) => row.row_status === "Error");
    if (mode === "All Or Nothing" && errors.length) {
      await connection.rollback();
      return NextResponse.json({ error: "All-or-nothing import is blocked until every error is fixed." }, { status: 409 });
    }
    const results: { rowNumber: number; admissionNo: string; status: string }[] = [];
    for (const row of rows.filter((item) => item.row_status !== "Error")) {
      const applicationNo = await nextApplicationNo(connection);
      const fullName = [row.first_name, row.last_name].filter(Boolean).join(" ");
      await connection.query(
        `INSERT INTO admissions
          (application_no, status, first_name, last_name, full_name, gender, date_of_birth, guardian_name, guardian_relationship, guardian_mobile, residential_address, family_code, campus, admission_date, class_name, section_name, admission_source, created_by)
         VALUES (:applicationNo, 'Draft', :firstName, :lastName, :fullName, :gender, :dob, :guardianName, :guardianRelation, :guardianMobile, :address, :familyReference, :campus, :admissionDate, :className, :sectionName, 'Bulk Import', :actor)`,
        { applicationNo, firstName: row.first_name, lastName: row.last_name, fullName, gender: row.gender, dob: row.dob, guardianName: row.guardian_name, guardianRelation: row.guardian_relation || "Guardian", guardianMobile: row.guardian_mobile, address: row.address, familyReference: row.family_reference, campus: imports[0].campus, admissionDate: row.admission_date, className: row.class_name, sectionName: row.section_name, actor },
      );
      await connection.query("UPDATE admission_import_rows SET application_no = :applicationNo, processed_at = NOW() WHERE id = :rowId", { applicationNo, rowId: row.id });
      results.push({ rowNumber: row.row_no, admissionNo: applicationNo, status: "Draft" });
    }
    await connection.query(
      `UPDATE admission_imports SET status = :status, import_mode = :mode, imported_rows = :importedRows WHERE id = :importId`,
      { status: errors.length ? "Completed With Errors" : "Completed", mode, importedRows: results.length, importId },
    );
    await connection.commit();
    return NextResponse.json({ completed: true, importReference: `#${importId}`, imported: results.length, results });
  } catch (error) {
    await connection.rollback();
    const message = error instanceof Error ? error.message : "Bulk import failed.";
    console.error("Bulk admission import failed:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally { connection.release(); }
}
