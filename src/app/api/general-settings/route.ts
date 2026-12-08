import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Settings > General Settings (PRD module 49).
 *
 *   "School profile/logo, timezone*, currency*, session/terms*, language,
 *    date format, admission numbering, roll numbering, working week,
 *    document requirements aur activation policy configure > preview >
 *    Save Version. Active session close/open permission-based. Currency
 *    change historical invoices ko re-denominate na kare."
 *
 * Contract:
 *  - Versioned (mirror salary settings): every configuration is a version;
 *    only one ACTIVE at a time; activating deactivates the others (admin only).
 *  - Currency is a DISPLAY setting: historical invoices keep their original
 *    currency; changing it never re-denominates past invoices.
 *  - Preview shows the resulting admission/roll number + working-week + a
 *    sample formatted date so the operator can verify before saving.
 */

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const versions = await dbQuery<Record<string, unknown>>("SELECT * FROM general_settings_versions ORDER BY created_at DESC, id DESC");
    return NextResponse.json({
      options: {
        timezones: ["Asia/Karachi", "Asia/Dubai", "Asia/Kolkata", "Europe/London", "America/New_York", "UTC"],
        currencies: ["PKR", "USD", "EUR", "GBP", "AED", "INR", "SAR"],
        languages: ["en", "ur", "ar"],
        dateFormats: ["DD MMM YYYY", "YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"],
        workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        documentRequirements: ["Birth certificate", "Transfer certificate", "Immunization record", "CNIC copy", "Passport photo"],
        activationPolicies: ["Payment before activation", "Documents before activation", "Admin approval only", "Auto-activate on admission"],
      },
      versions: (versions as Rows[number][]).map(mapVersion),
      userRole: user.role,
    });
  } catch (err) {
    console.error("general settings GET failed", err);
    return NextResponse.json({ error: "The general settings could not be loaded." }, { status: 500 });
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
      const schoolName = text(body.schoolName, 160) || "EduFusion School";
      const logo = typeof body.logo === "string" && body.logo.startsWith("data:") && body.logo.length <= 2_700_000 ? body.logo : null;
      const address = text(body.address, 255);
      const phone = text(body.phone, 40);
      const email = text(body.email, 150);
      const website = text(body.website, 160);
      const timezone = text(body.timezone, 60) || "Asia/Karachi";
      const currency = text(body.currency, 12) || "PKR";
      const sessionName = text(body.sessionName, 60);
      const termName = text(body.termName, 60);
      const language = text(body.language, 20) || "en";
      const dateFormat = text(body.dateFormat, 20) || "DD MMM YYYY";
      const admissionPrefix = text(body.admissionPrefix, 20) || "ADM";
      const admissionNextNo = Math.max(1, Number(body.admissionNextNo) || 1);
      const rollPrefix = text(body.rollPrefix, 20) || "R";
      const rollNextNo = Math.max(1, Number(body.rollNextNo) || 1);
      const workingWeek = text(body.workingWeek, 40) || "Mon,Tue,Wed,Thu,Fri";
      const documentRequirements = JSON.stringify(Array.isArray(body.documentRequirements) ? body.documentRequirements : []);
      const activationPolicy = JSON.stringify(Array.isArray(body.activationPolicy) ? body.activationPolicy : []);

      const lastRows = await q("SELECT version_no FROM general_settings_versions ORDER BY id DESC LIMIT 1");
      const lastNo = (lastRows as unknown as Rows[number][])[0]?.version_no || "GS-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `GS-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;

      const result = await dbQuery<Record<string, unknown>>(
        `INSERT INTO general_settings_versions
           (version_no, school_name, logo, address, phone, email, website, timezone, currency, session_name, term_name,
            language, date_format, admission_prefix, admission_next_no, roll_prefix, roll_next_no, working_week,
            document_requirements, activation_policy, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, schoolName, logo, address, phone, email, website, timezone, currency, sessionName, termName, language, dateFormat, admissionPrefix, admissionNextNo, rollPrefix, rollNextNo, workingWeek, documentRequirements, activationPolicy, actor] as (string | number | null)[],
      );
      return NextResponse.json({ message: `General settings version ${versionNo} saved as DRAFT. Activate it to make it the approved configuration.`, id: Number((result as unknown as { insertId: number }).insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating a settings version needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM general_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE general_settings_versions SET is_active = 0");
        await connection.query("UPDATE general_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "preview") {
      const admissionPrefix = text(body.admissionPrefix, 20) || "ADM";
      const admissionNextNo = Math.max(1, Number(body.admissionNextNo) || 1);
      const rollPrefix = text(body.rollPrefix, 20) || "R";
      const rollNextNo = Math.max(1, Number(body.rollNextNo) || 1);
      const dateFormat = text(body.dateFormat, 20) || "DD MMM YYYY";
      const sampleDate = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const formattedDate = dateFormat === "YYYY-MM-DD" ? `${sampleDate.getFullYear()}-${pad(sampleDate.getMonth() + 1)}-${pad(sampleDate.getDate())}`
        : dateFormat === "DD/MM/YYYY" ? `${pad(sampleDate.getDate())}/${pad(sampleDate.getMonth() + 1)}/${sampleDate.getFullYear()}`
        : dateFormat === "MM/DD/YYYY" ? `${pad(sampleDate.getMonth() + 1)}/${pad(sampleDate.getDate())}/${sampleDate.getFullYear()}`
        : `${pad(sampleDate.getDate())} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][sampleDate.getMonth()]} ${sampleDate.getFullYear()}`;
      return NextResponse.json({
        preview: {
          admissionNumber: `${admissionPrefix}-${String(admissionNextNo).padStart(5, "0")}`,
          rollNumber: `${rollPrefix}-${String(rollNextNo).padStart(3, "0")}`,
          formattedDate,
          workingWeek: text(body.workingWeek, 40) || "Mon,Tue,Wed,Thu,Fri",
          currencyNote: "Currency change only affects display; historical invoices keep their original currency (no re-denomination).",
        },
      });
    }

    return NextResponse.json({ error: `Unknown request kind "${kind}".` }, { status: 400 });
  } catch (err) {
    console.error("general settings POST failed", err);
    return NextResponse.json({ error: "The general settings action could not be completed." }, { status: 500 });
  }
}

function mapVersion(v: Rows[number]) {
  let documentRequirements: string[] = [];
  let activationPolicy: string[] = [];
  try { documentRequirements = v.document_requirements ? JSON.parse(String(v.document_requirements)) : []; } catch { /* */ }
  try { activationPolicy = v.activation_policy ? JSON.parse(String(v.activation_policy)) : []; } catch { /* */ }
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    schoolName: String(v.school_name || ""),
    logo: v.logo ? String(v.logo) : "",
    address: String(v.address || ""),
    phone: String(v.phone || ""),
    email: String(v.email || ""),
    website: String(v.website || ""),
    timezone: String(v.timezone || ""),
    currency: String(v.currency || ""),
    sessionName: String(v.session_name || ""),
    termName: String(v.term_name || ""),
    language: String(v.language || ""),
    dateFormat: String(v.date_format || ""),
    admissionPrefix: String(v.admission_prefix || ""),
    admissionNextNo: Number(v.admission_next_no) || 1,
    rollPrefix: String(v.roll_prefix || ""),
    rollNextNo: Number(v.roll_next_no) || 1,
    workingWeek: String(v.working_week || ""),
    documentRequirements,
    activationPolicy,
    isActive: Number(v.is_active) === 1,
    activatedBy: v.activated_by ? String(v.activated_by) : "",
    activatedAt: v.activated_at ? String(v.activated_at).slice(0, 19) : "",
    createdBy: String(v.created_by || ""),
    createdAt: String(v.created_at || ""),
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
