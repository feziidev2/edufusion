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
    const versions = await q("SELECT * FROM payment_settings_versions ORDER BY created_at DESC, id DESC");
    return NextResponse.json({ options: { methods: ["cash", "bank", "gateway"], gateways: ["JazzCash", "EasyPaisa", "Stripe", "Custom"], overpaymentPolicies: ["credit", "refund", "reject"], refundApprovals: ["admin", "finance", "principal"] }, versions: (versions as Rows[number][]).map(mapVersion), userRole: user.role });
  } catch (err) {
    console.error("payment settings GET failed", err);
    return NextResponse.json({ error: "The payment settings could not be loaded." }, { status: 500 });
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
      const currency = text(body.currency, 12) || "PKR";
      const enabledMethods = Array.isArray(body.enabledMethods) ? (body.enabledMethods as string[]).join(",") : text(body.enabledMethods, 120) || "cash,bank";
      const bankInstructions = text(body.bankInstructions, 1000);
      const sandboxMode = body.sandboxMode ? 1 : 0;
      const gatewayProvider = text(body.gatewayProvider, 60);
      const gatewayKey = text(body.gatewayKey, 200);
      const gatewaySecret = text(body.gatewaySecret, 200);
      const webhookVerifyToken = text(body.webhookVerifyToken, 80);
      const partialPaymentsAllowed = body.partialPaymentsAllowed ? 1 : 0;
      const overpaymentPolicy = text(body.overpaymentPolicy, 40) || "credit";
      const refundApproval = text(body.refundApproval, 40) || "admin";
      const mask = (v: string) => v.length <= 4 ? "****" : "****" + v.slice(-4);
      const [last] = (await q("SELECT version_no FROM payment_settings_versions ORDER BY id DESC LIMIT 1", [])) as Rows[number][];
      const lastNo = (last as Rows[number])?.version_no || "PS-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `PS-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
      const [result] = await db.execute(
        `INSERT INTO payment_settings_versions (version_no, currency, enabled_methods, bank_instructions, sandbox_mode, gateway_provider, gateway_key_masked, gateway_secret_masked, webhook_verify_token, partial_payments_allowed, overpayment_policy, refund_approval, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, currency, enabledMethods, bankInstructions, sandboxMode, gatewayProvider, mask(gatewayKey), mask(gatewaySecret), mask(webhookVerifyToken), partialPaymentsAllowed, overpaymentPolicy, refundApproval, actor],
      );
      await audit(actor, "payment version saved", versionNo);
      return NextResponse.json({ message: `Payment settings version ${versionNo} saved as DRAFT.`, id: Number((result as { insertId: number }).insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM payment_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE payment_settings_versions SET is_active = 0");
        await connection.query("UPDATE payment_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "payment version activated", String(v.version_no));
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "test-transaction") {
      if (user.role !== "admin") return NextResponse.json({ error: "Transaction tests need admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      const rows = versionId ? await q("SELECT * FROM payment_settings_versions WHERE id = ?", [versionId]) : [];
      const v = (rows as Rows[number][])[0];
      if (!v) return bad("Save a version first.");
      /*
       * Honest state: no payment gateway is wired into this deployment, so no
       * transaction can be initiated or verified. The test records exactly
       * that — and nothing is posted to the live ledger either way.
       */
      const detail = !v.gateway_key_masked
        ? "Gateway mode is on but no gateway key is saved on this version — enter a key above, save, then test again. Nothing was posted to the live ledger."
        : "Gateway credentials are stored masked only and no payment gateway is wired into this deployment — a transaction cannot be initiated or verified live. Nothing was posted to the live ledger.";
      await q("UPDATE payment_settings_versions SET last_test_status = 'Failed', last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [detail, Number(v.id)]);
      await audit(actor, "payment test transaction", `version ${v.version_no}: ${detail}`);
      return NextResponse.json({ message: detail, status: "Failed", detail });
    }

    if (kind === "reconcile") {
      if (user.role !== "admin") return NextResponse.json({ error: "Reconciliation needs admin permission." }, { status: 403 });
      /*
       * Real reconciliation summary over the live ledger — counts, not claims:
       * payments pending verification, posted, rejected and demo rows. It
       * mutates nothing; pending items still need manual or gateway review.
       */
      const pending = await q("SELECT COUNT(*) n FROM fee_direct_payments WHERE status = 'Pending Verification'", []);
      const posted = await q("SELECT COUNT(*) n, COALESCE(SUM(amount), 0) total FROM fee_direct_payments WHERE status IN ('Posted','Approved','Completed')", []);
      const rejected = await q("SELECT COUNT(*) n FROM fee_direct_payments WHERE status IN ('Rejected','Reversed')", []);
      const demo = await q("SELECT COUNT(*) n FROM fee_direct_payments WHERE is_demo = 1", []);
      const pN = Number((pending[0] as { n: number }).n);
      const poN = Number((posted[0] as { n: number }).n);
      const poT = Number((posted[0] as { total: number }).total);
      const rN = Number((rejected[0] as { n: number }).n);
      const dN = Number((demo[0] as { n: number }).n);
      const detail = `Ledger reviewed live: ${poN} posted (total ${poT.toFixed(2)}), ${pN} pending verification, ${rN} rejected/reversed, ${dN} demo rows. Pending items still need review before posting.`;
      await audit(actor, "payment reconcile", `${detail} (pending=${pN}, posted=${poN}, rejected=${rN}, demo=${dN})`);
      return NextResponse.json({ message: detail, stats: { pending: pN, posted: poN, postedTotal: poT, rejected: rN, demo: dN } });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("payment settings POST failed", err);
    return NextResponse.json({ error: "The payment settings action could not be completed." }, { status: 500 });
  }
}

function mapVersion(v: Rows[number]) {
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    currency: String(v.currency || ""),
    enabledMethods: String(v.enabled_methods || ""),
    bankInstructions: String(v.bank_instructions || ""),
    sandboxMode: Number(v.sandbox_mode) === 1,
    gatewayProvider: String(v.gateway_provider || ""),
    gatewayKeyMasked: String(v.gateway_key_masked || ""),
    gatewaySecretMasked: String(v.gateway_secret_masked || ""),
    /* the verify token is a credential too — never leave the API unmasked */
    webhookVerifyTokenMasked: v.webhook_verify_token ? "****" + String(v.webhook_verify_token).slice(-4) : "",
    partialPaymentsAllowed: Number(v.partial_payments_allowed) === 1,
    overpaymentPolicy: String(v.overpayment_policy || ""),
    refundApproval: String(v.refund_approval || ""),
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
