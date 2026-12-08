import "server-only";
import { db } from "@/lib/db";

type Gateway = { url: string; token: string; senderId: string; dailyLimit: number; monthlyLimit: number };

export const resultSmsClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export const resultSmsDispatchLock = () => `${process.env.DB_NAME?.slice(0, 42)}:result-sms-send`;

export async function resultSmsUsage(
  query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>,
  workflow: "particular" | "combined",
) {
  const today = resultSmsClock.format(new Date()).slice(0, 10);
  const month = today.slice(0, 7) + "-01";
  const total = { daily: 0, monthly: 0 };
  const tables = { particular: "test_mark_sms_messages", combined: "combined_result_sms_messages" } as const;
  for (const key of ["particular", "combined"] as const) {
    try {
      const [usage] = await query(
        `SELECT SUM(sent_at >= ?) AS daily, COUNT(*) AS monthly FROM ${tables[key]} WHERE status = 'Sent' AND sent_at >= ?`,
        [today, month],
      );
      total.daily += Number(usage.daily);
      total.monthly += Number(usage.monthly);
    } catch (error) {
      // Some installations have provisioned only one result SMS workflow.
      if (key === workflow || (error as { code?: string }).code !== "ER_NO_SUCH_TABLE") throw error;
    }
  }
  return total;
}

function safeHttpUrl(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return null;
    if (url.protocol === "https:") return url;
    if (process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url;
    return null;
  } catch {
    return null;
  }
}

export function publicResultOrigin(request: Request) {
  const configured = process.env.APP_PUBLIC_URL;
  if (configured) return safeHttpUrl(configured)?.origin ?? null;
  return process.env.NODE_ENV === "production" ? null : safeHttpUrl(request.url)?.origin ?? null;
}

export async function resultSmsGateway() {
  const [rows] = await db.query("SELECT provider, api_url, sender_id, daily_limit, monthly_limit FROM sms_settings_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1");
  const active = (rows as { provider: string; api_url: string; sender_id: string; daily_limit: number; monthly_limit: number }[])[0];
  const provider = active?.provider ?? "";
  const url = safeHttpUrl(process.env.RESULT_SMS_GATEWAY_URL);
  const activeUrl = safeHttpUrl(active?.api_url);
  const token = process.env.RESULT_SMS_GATEWAY_TOKEN?.trim();
  const gateway: Gateway | null = provider === "Custom HTTP" && url && activeUrl?.href === url.href && token && active.sender_id
    ? { url: url.href, token, senderId: active.sender_id, dailyLimit: Number(active.daily_limit), monthlyLimit: Number(active.monthly_limit) }
    : null;
  const providerNote = gateway ? "Gateway ready" : provider ? `${provider} is active in SMS Settings. Result SMS requires a connected Custom HTTP gateway.` : "No active SMS settings.";
  return { provider, gateway, providerNote };
}

export async function dispatchResultSms(gateway: Gateway, to: string, body: string, idempotencyKey: string) {
  try {
    const response = await fetch(gateway.url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${gateway.token}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ to, body, senderId: gateway.senderId }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return `Gateway rejected the request (HTTP ${response.status}).`;
    const data = await response.json().catch(() => null);
    return data?.accepted === true ? "" : "Gateway did not confirm acceptance.";
  } catch {
    return "Gateway could not be reached or timed out.";
  }
}
