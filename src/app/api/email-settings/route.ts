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
    const versions = await q("SELECT * FROM email_settings_versions ORDER BY created_at DESC, id DESC");
    return NextResponse.json({
      options: { providers: ["SMTP", "SendGrid", "Mailgun", "Amazon SES", "Custom"], tlsModes: ["TLS", "STARTTLS", "None"] },
      versions: (versions as Rows[number][]).map(mapVersion),
      userRole: user.role,
    });
  } catch (err) {
    console.error("email settings GET failed", err);
    return NextResponse.json({ error: "The email settings could not be loaded." }, { status: 500 });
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
      const provider = text(body.provider, 60) || "SMTP";
      const host = text(body.host, 160);
      const port = Math.max(1, Number(body.port) || 587);
      const username = text(body.username, 160);
      const password = text(body.password, 200);
      const senderName = text(body.senderName, 120);
      const senderEmail = text(body.senderEmail, 150);
      const replyTo = text(body.replyTo, 150);
      const useTls = body.useTls ? 1 : 0;
      const testRecipient = text(body.testRecipient, 150);
      if (!host || !senderEmail) return bad("Host and sender email are required.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(senderEmail)) return bad("Enter a valid sender email address.");
      if (replyTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(replyTo)) return bad("Enter a valid reply-to email address.");
      if (testRecipient && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(testRecipient)) return bad("Enter a valid test recipient email address.");
      const mask = (v: string) => v.length <= 4 ? "****" : "****" + v.slice(-4);
      const [last] = (await q("SELECT version_no FROM email_settings_versions ORDER BY id DESC LIMIT 1", [])) as Rows[number][];
      const lastNo = (last as Rows[number])?.version_no || "EM-2026-0000";
      const num = parseInt(String(lastNo).split("-").pop() || "0", 10) + 1;
      const versionNo = `EM-${new Date().getFullYear()}-${String(num).padStart(4, "0")}`;
      const [result] = await db.execute(
        `INSERT INTO email_settings_versions (version_no, provider, host, port, username, password_masked, sender_name, sender_email, reply_to, use_tls, test_recipient, is_active, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [versionNo, provider, host, port, username, mask(password), senderName, senderEmail, replyTo, useTls, testRecipient, actor],
      );
      await audit(actor, "email version saved", versionNo);
      return NextResponse.json({ message: `Email settings version ${versionNo} saved as DRAFT.`, id: Number((result as { insertId: number }).insertId), versionNo });
    }

    if (kind === "activate") {
      if (user.role !== "admin") return NextResponse.json({ error: "Activating needs admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      if (!versionId) return bad("No version selected.");
      const rows = await q("SELECT id, version_no FROM email_settings_versions WHERE id = ?", [versionId]);
      const v = (rows as Rows[number][])[0];
      if (!v) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query("UPDATE email_settings_versions SET is_active = 0");
        await connection.query("UPDATE email_settings_versions SET is_active = 1, activated_by = ?, activated_at = NOW() WHERE id = ?", [actor, versionId]);
        await connection.commit();
        await audit(actor, "email version activated", String(v.version_no));
        return NextResponse.json({ message: `Version ${v.version_no} is now ACTIVE.` });
      } catch (err) {
        await connection.rollback().catch(() => undefined);
        throw err;
      } finally {
        connection.release();
      }
    }

    if (kind === "test-auth") {
      if (user.role !== "admin") return NextResponse.json({ error: "Auth tests need admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      const rows = versionId ? await q("SELECT * FROM email_settings_versions WHERE id = ?", [versionId]) : [];
      const v = (rows as Rows[number][])[0];
      if (!v) return bad("Save a version first.");
      /*
       * Honest state: the password is stored masked only and no email gateway
       * is wired into this deployment, so authentication cannot be verified
       * live. The test records exactly that instead of pretending to reach
       * the provider.
       */
      const detail = !v.password_masked
        ? "No password saved on this version — enter it in the configuration above, save, then test again."
        : "The password is stored masked only and no email gateway is wired into this deployment — authentication cannot be verified live. Configure an email relay to enable real dispatch.";
      await q("UPDATE email_settings_versions SET last_test_status = 'Failed', last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [detail, Number(v.id)]);
      await audit(actor, "email auth tested", `version ${v.version_no}: ${detail}`);
      return NextResponse.json({ message: `Auth test recorded: ${detail}`, status: "Failed", detail });
    }

    if (kind === "test-send") {
      if (user.role !== "admin") return NextResponse.json({ error: "Test sends need admin permission." }, { status: 403 });
      const versionId = Number(body.versionId);
      const recipient = text(body.recipient, 150);
      if (!recipient) return bad("Enter a test recipient email.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) return bad("Enter a valid test recipient email address.");
      const rows = versionId ? await q("SELECT * FROM email_settings_versions WHERE id = ?", [versionId]) : [];
      const v = (rows as Rows[number][])[0];
      if (!v) return bad("Save a version first.");
      const detail = "Email gateway not wired — no message was sent; the test is recorded as failed (honest state). Credentials are never logged.";
      await q("UPDATE email_settings_versions SET last_test_status = 'Failed', last_test_detail = ?, last_test_at = NOW() WHERE id = ?", [detail, Number(v.id)]);
      await audit(actor, "email test send", `to ${recipient}: ${detail}`);
      return NextResponse.json({ message: detail, status: "Failed" });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (err) {
    console.error("email settings POST failed", err);
    return NextResponse.json({ error: "The email settings action could not be completed." }, { status: 500 });
  }
}

function mapVersion(v: Rows[number]) {
  return {
    id: Number(v.id),
    versionNo: String(v.version_no),
    provider: String(v.provider || ""),
    host: String(v.host || ""),
    port: Number(v.port) || 587,
    username: String(v.username || ""),
    passwordMasked: String(v.password_masked || ""),
    senderName: String(v.sender_name || ""),
    senderEmail: String(v.sender_email || ""),
    replyTo: String(v.reply_to || ""),
    useTls: Number(v.use_tls) === 1,
    testRecipient: String(v.test_recipient || ""),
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


