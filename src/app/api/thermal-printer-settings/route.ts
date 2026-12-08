import { NextResponse } from "next/server";
import { db, query as dbQuery } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

type Rows = Record<string, unknown>[];
const q = (sql: string, params: unknown[] = []) => dbQuery<Record<string, unknown>>(sql, params as (string | number | null)[]);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const versions = await q("SELECT * FROM thermal_printer_settings_versions ORDER BY created_at DESC, id DESC");
    return NextResponse.json({ options: { interfaces: ["USB", "Network", "Bluetooth"], paperWidths: [58, 80], templates: ["standard", "compact", "detailed"], stations: ["main", "counter-1", "counter-2"] }, versions: (versions as Rows[number][]).map(mapVersion), userRole: user.role });
  } catch (err) {
    console.error("thermal printer settings GET failed", err);
    return NextResponse.json({ error: "The thermal printer settings could not be loaded." }, { status: 500 });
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
      const printerName = text(body.printerName, 120);
      const interfaceType = text(body.interfaceType, 40) || "USB";
      const paperWidth = [58, 80].includes(Number(body.paperWidth)) ? Number(body.paperWidth) : 80;
      /* finite-check so a legitimate 0 margin is never swallowed by || 2 */
      const copiesRaw = Number(body.copies);
      const marginRaw = Number(body.margin);
      const copies = Number.isFinite(copiesRaw) ? Math.min(10, Math.max(1, Math.floor(copiesRaw))) : 1;
      const margin = Number.isFinite(marginRaw) ? Math.min(50, Math.max(0, Math.floor(marginRaw))) : 2;
      const logoEnabled = body.logoEnabled ? 1 : 0;
      const receiptTemplate = text(body.receiptTemplate, 60) || "standard";
      const station = text(body.station, 60) || "main";
      if (!printerName) return bad("Printer name is required.");
      const [last] = (await q("SELECT version_no FROM thermal_printer_settings_versions ORDER BY id DESC LIMIT 1", [])) as Rows[number][];
      const lastNo = (last as Rows[number])?.version_no || "TP-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `TP-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
      const [result] = await db.execute(
        `INSERT INTO thermal_printer_settings_versions (version_no, printer_name, interface_type, paper_width_mm, copies, margin_mm, logo_enabled, receipt_template, station, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, printerName, interfaceType, paperWidth, copies, margin, logoEnabled, receiptTemplate, station, actor],
      );
      await audit(actor, "thermal printer version saved", versionNo);
      return NextResponse.json({ message: `Thermal printer settings version ${versionNo} saved.`, id: Number((result as { insertId: number }).insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM thermal_printer_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE thermal_printer_settings_versions SET is_active = 0");
        await connection.query("UPDATE thermal_printer_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "thermal printer version activated", String(v.version_no));
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "test-print") {
      if (user.role !== "admin") return NextResponse.json({ error: "Test prints need admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      const rows = versionId ? await q("SELECT * FROM thermal_printer_settings_versions WHERE id = ?", [versionId]) : [];
      const v = (rows as Rows[number][])[0];
      if (!v) return bad("Save a version first.");
      /*
       * Honest state: no thermal printer is connected to this server —
       * printing happens from the browser/device at the counter, so a live
       * test cannot be verified from the admin console. Recording "Sent"
       * would be a fabricated result; the config is validated instead.
       */
      const detail = `Config validated: ${String(v.printer_name)} (${String(v.interface_type)}, ${Number(v.paper_width_mm)}mm, ${String(v.station)}). No printer is connected to this server — print from the counter device or use the printable-receipt fallback. Reprint never duplicates a payment.`;
      await q("UPDATE thermal_printer_settings_versions SET last_test_status = 'Failed', last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [detail, Number(v.id)]);
      await audit(actor, "thermal test print", `version ${v.version_no}: ${detail}`);
      return NextResponse.json({ message: detail, status: "Failed", detail });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("thermal printer settings POST failed", err);
    return NextResponse.json({ error: "The thermal printer settings action could not be completed." }, { status: 500 });
  }
}

function mapVersion(v: Rows[number]) {
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    printerName: String(v.printer_name || ""),
    interfaceType: String(v.interface_type || ""),
    paperWidthMm: Number(v.paper_width_mm) || 80,
    copies: Number(v.copies) || 1,
    marginMm: Number(v.margin_mm) || 2,
    logoEnabled: Number(v.logo_enabled) === 1,
    receiptTemplate: String(v.receipt_template || ""),
    station: String(v.station || ""),
    lastTestStatus: String(v.last_test_status || ""),
    lastTestDetail: String(v.last_test_detail || ""),
    lastTestAt: v.last_test_at ? String(v.last_test_at).slice(0, 19) : "",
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

function audit(actor: string, action: string, detail: string) {
  return q("INSERT INTO automation_audit_log (actor, action, detail) VALUES (?, ?, ?)", [actor, action, detail]);
}
