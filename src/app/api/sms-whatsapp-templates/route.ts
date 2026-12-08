import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { smsSegments } from "@/lib/admission-inquiries";

// Each scope lists the placeholders its sender fills in; saving rejects anything else.
const SCOPES = {
  Inquiry: {
    label: "Admission inquiry SMS",
    tokens: ["contact_name", "student_name", "class", "campus", "school", "inquiry_no", "officer"],
  },
  Birthday: {
    label: "Birthday greetings",
    tokens: ["student_name", "guardian_name", "age", "date", "class", "campus", "school"],
  },
  Defaulters: {
    label: "Fee defaulter reminders",
    tokens: ["guardian_name", "students", "amount", "invoices", "due", "aging", "school", "link"],
  },
  General: {
    label: "General (not tied to a sender)",
    tokens: ["contact_name", "student_name", "guardian_name", "class", "campus", "school", "date"],
  },
} as const;
type Scope = keyof typeof SCOPES;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const tokensIn = (body: string) => [...new Set([...body.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];

function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "template";
}

async function overview(canEdit: boolean) {
  const [rows] = await db.query(
    `SELECT id, code, name, body, scope, is_active AS active, updated_at AS updatedAt,
            wa_template_name AS waTemplateName, wa_language AS waLanguage
     FROM sms_templates ORDER BY scope, name`,
  );
  const templates = (rows as Record<string, unknown>[]).map((t) => ({
    id: Number(t.id),
    code: String(t.code),
    name: String(t.name),
    body: String(t.body),
    scope: String(t.scope) as Scope,
    active: Boolean(t.active),
    segments: smsSegments(String(t.body)),
    waTemplateName: String(t.waTemplateName ?? ""),
    waLanguage: String(t.waLanguage ?? "en"),
    updatedAt: String(t.updatedAt),
  }));
  return {
    canEdit,
    templates,
    scopes: (Object.keys(SCOPES) as Scope[]).map((key) => ({ key, label: SCOPES[key].label, tokens: [...SCOPES[key].tokens] })),
    stats: {
      total: templates.length,
      active: templates.filter((t) => t.active).length,
      inactive: templates.filter((t) => !t.active).length,
    },
  };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  try {
    return json(await overview(user.role === "admin"));
  } catch {
    return json({ error: "Templates could not be loaded." }, 500);
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return json({ error: "Sign in to continue." }, 401);
  if (user.role !== "admin") return json({ error: "Only admins can change templates." }, 403);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  try {
    if (body.action === "toggle") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) return json({ error: "Choose a valid template." }, 400);
      const [result] = await db.query("UPDATE sms_templates SET is_active = ? WHERE id = ?", [body.active ? 1 : 0, id]);
      if (!(result as { affectedRows: number }).affectedRows) return json({ error: "That template no longer exists." }, 404);
      return json({ ok: true, ...(await overview(true)) });
    }

    if (body.action === "save") {
      const id = Number(body.id) || 0;
      const name = text(body.name, 120);
      const messageBody = text(body.body, 1000);
      const scope = text(body.scope, 20) as Scope;
      // The approved template name from Meta (Cloud API). A message can only
      // go out as free text inside the 24-hour window; outside it, the
      // Cloud API needs this approved template name.
      const waTemplateName = text(body.waTemplateName, 120);
      const waLanguage = text(body.waLanguage, 12) || "en";
      if (name.length < 2) return json({ error: "Give the template a name." }, 400);
      if (!messageBody) return json({ error: "Write the message body." }, 400);
      if (!(scope in SCOPES)) return json({ error: "Choose a valid scope." }, 400);
      if (waTemplateName && !/^[a-z0-9_]{1,120}$/i.test(waTemplateName)) {
        return json({ error: "The Meta template name may only contain letters, numbers and underscores." }, 400);
      }
      if (!/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(waLanguage)) {
        return json({ error: "The template language looks like en or en_US." }, 400);
      }

      const allowed = SCOPES[scope].tokens as readonly string[];
      const unknown = tokensIn(messageBody).filter((t) => !allowed.includes(t));
      if (unknown.length) {
        return json({ error: `Remove unsupported placeholders for this scope: ${unknown.map((t) => `{${t}}`).join(", ")}.` }, 400);
      }

      if (id) {
        const [result] = await db.query(
          "UPDATE sms_templates SET name = ?, body = ?, scope = ?, wa_template_name = ?, wa_language = ? WHERE id = ?",
          [name, messageBody, scope, waTemplateName || null, waLanguage, id],
        );
        if (!(result as { affectedRows: number }).affectedRows) return json({ error: "That template no longer exists." }, 404);
      } else {
        // New codes are generated from the name; senders look templates up by code, so codes never change.
        const base = slugify(name);
        let code = base;
        for (let n = 2; ; n++) {
          const [rows] = await db.query("SELECT 1 FROM sms_templates WHERE code = ? LIMIT 1", [code]);
          if (!(rows as unknown[]).length) break;
          code = `${base.slice(0, 50)}-${n}`;
        }
        await db.query(
          "INSERT INTO sms_templates (code, wa_template_name, wa_language, name, body, scope, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
          [code, waTemplateName || null, waLanguage, name, messageBody, scope],
        );
      }
      return json({ ok: true, ...(await overview(true)) });
    }

    return json({ error: "Unknown action." }, 400);
  } catch {
    return json({ error: "The template could not be saved." }, 500);
  }
}
