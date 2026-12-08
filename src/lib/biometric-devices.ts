/**
 * Manage Biometric Devices — shared constants, types and small helpers.
 *
 * The screen and the route both read from here so a value the server
 * enforces (a status, a threshold, a required step) can never drift from
 * the value the form offers.
 */

/* ------------------------------------------------------------------ *
 * What the Add form offers
 * ------------------------------------------------------------------ */

export const DEVICE_TYPES = ["Fingerprint", "Face", "Card", "Face + fingerprint", "Palm"] as const;

export const CONNECTION_METHODS = ["Secure API", "LAN push", "USB export", "Cloud sync"] as const;

export const TIMEZONES = ["Asia/Karachi", "UTC", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore"] as const;

/** Minutes between syncs. Anything above a day is not a sync, it is a backup. */
export const SYNC_INTERVALS = [1, 5, 10, 15, 30, 60] as const;

/* ------------------------------------------------------------------ *
 * Lifecycle
 * ------------------------------------------------------------------ */

export const DEVICE_STATUSES = ["Draft", "Active", "Disabled", "Retired"] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export const CREDENTIAL_STATUSES = ["Active", "Disabled", "Revoked"] as const;

export const EVENT_STATUSES = ["Pending", "Matched", "Unmatched", "Rejected"] as const;

/**
 * A device clock more than this far from the server is flagged. Attendance
 * decisions (late, absent, half day) are made against the clock, so a
 * drifting unit quietly corrupts every punch it sends.
 */
export const CLOCK_DRIFT_FLAG_SECONDS = 60;

/** No contact for twice the configured interval means the unit is offline. */
export const OFFLINE_MULTIPLIER = 2;

/* ------------------------------------------------------------------ *
 * Reasons offered when a credential is cut off
 * ------------------------------------------------------------------ */

export const CREDENTIAL_REVOKE_REASONS = [
  "Device retired from service",
  "Credential possibly compromised",
  "Unit sent for repair",
  "Replaced by a new unit",
  "Vendor contract ended",
] as const;

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type Device = {
  id: number;
  code: string;
  name: string;
  serial: string;
  campus: string;
  location: string;
  deviceType: string;
  timezone: string;
  connectionMethod: string;
  syncIntervalMinutes: number;
  restrictedCredentials: boolean;
  status: DeviceStatus;
  firmware: string;
  vendor: string;
  clockDriftSeconds: number;
  driftFlagged: boolean;
  lastTestAt: string;
  lastTestOk: boolean | null;
  lastTestNote: string;
  lastSyncAt: string;
  offline: boolean;
  neverSynced: boolean;
  credentialStatus: string;
  credentialHint: string;
  credentialRevokedAt: string;
  credentialRevokeReason: string;
  replacedFrom: number | null;
  replacedFromCode: string;
  disableReason: string;
  createdBy: string;
  createdAt: string;
  mappedCount: number;
  activeMappingCount: number;
  pendingEvents: number;
  unmatchedEvents: number;
  rejectedEvents: number;
  totalEvents: number;
  /** Draft -> Active is allowed only when every step below is done. */
  readiness: { tested: boolean; mapped: boolean; synced: boolean; ready: boolean; missing: string[] };
};

export type Mapping = {
  id: number;
  devicePersonId: string;
  personType: "Student" | "Staff";
  personId: number;
  personCode: string;
  personName: string;
  campus: string;
  removed: boolean;
  removedAt: string;
  removedReason: string;
  createdAt: string;
};

export type DeviceEvent = {
  id: number;
  devicePersonId: string;
  personType: string;
  personName: string;
  punchAt: string;
  direction: string;
  status: string;
  isSample: boolean;
  note: string;
};

export type DeviceLog = { action: string; detail: string; actor: string; at: string };

export type PersonOption = {
  key: string;
  personType: "Student" | "Staff";
  personId: number;
  personCode: string;
  personName: string;
  campus: string;
};

/* ------------------------------------------------------------------ *
 * Derived state — one definition each, used by both sides
 * ------------------------------------------------------------------ */

export function isDriftFlagged(seconds: number): boolean {
  return Math.abs(seconds) >= CLOCK_DRIFT_FLAG_SECONDS;
}

/** Offline when the unit has not reported for twice its own sync interval. */
export function isOffline(lastSyncAt: string, syncIntervalMinutes: number, now = Date.now()): boolean {
  if (!lastSyncAt) return false; // never synced is a different state, not "offline"
  const stamp = new Date(lastSyncAt.replace(" ", "T")).getTime();
  if (Number.isNaN(stamp)) return false;
  return now - stamp > syncIntervalMinutes * OFFLINE_MULTIPLIER * 60_000;
}

/**
 * The three steps the PRD orders before a device may go live:
 *   Add > Test Connection > map device person IDs > sync sample events > activate
 *
 * Returned by the server so the button state is decided where the rule is.
 */
export function readinessOf(input: {
  lastTestAt: string;
  lastTestOk: boolean | null;
  activeMappingCount: number;
  totalEvents: number;
}): { tested: boolean; mapped: boolean; synced: boolean; ready: boolean; missing: string[] } {
  const tested = Boolean(input.lastTestAt) && input.lastTestOk === true;
  const mapped = input.activeMappingCount > 0;
  const synced = input.totalEvents > 0;
  const missing: string[] = [];
  if (!tested) missing.push("pass Test Connection");
  if (!mapped) missing.push("map at least one device person ID");
  if (!synced) missing.push("sync sample events");
  return { tested, mapped, synced, ready: tested && mapped && synced, missing };
}

/* ------------------------------------------------------------------ *
 * Transport
 * ------------------------------------------------------------------ */

/** Wraps fetch so every caller surfaces the server's error message. */
export async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}

/** "38" -> "+38 sec", "-120" -> "-120 sec". Zero reads as "in sync". */
export function driftLabel(seconds: number): string {
  if (!seconds) return "in sync";
  return `${seconds > 0 ? "+" : ""}${seconds} sec`;
}
