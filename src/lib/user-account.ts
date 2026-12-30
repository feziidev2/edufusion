/**
 * Staff accounts ("Add User" in the admin sidebar).
 *
 * A school administrator adds a colleague with a name, an email address and a
 * password. The account then signs in on the login screen and, with the
 * administrator role, sees the whole application: admissions, students, fees,
 * finance, accounting, reports and settings.
 *
 * The validated value deliberately never carries the password, so it can never
 * be logged, echoed back to the browser or written into an audit row.
 */

export type StaffRole = "admin" | "staff";

export type UserAccountValue = {
  accountType?: "staff" | "not_staff";
  staffId?: number | null;
  emailMode?: "existing" | "new";
  name: string;
  email: string;
  role: StaffRole;
  campusScope: string;
  /**
   * The access groups ticked for this account. `undefined` means nobody chose
   * a list — the account then keeps the whole application.
   */
  modules?: string[];
};

export type CreatedUser = {
  staffId?: number | null;
  id: number;
  name: string;
  email: string;
  role: StaffRole;
  campusScope: string;
};

export const ALL_CAMPUSES = "All Campuses";
export const MIN_PASSWORD_LENGTH = 8;
export const FULL_ACCESS_ROLE_NAME = "Full Access Administrator";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Check a new-account payload. Returns the cleaned values (without the
 * password) or a message the screen can show as-is.
 */
export function validateUserInput(raw: Record<string, unknown>):
  | { ok: true; value: UserAccountValue }
  | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  const accountType = raw.accountType;
  if (accountType !== undefined && accountType !== "staff" && accountType !== "not_staff") return fail("Choose Staff or Not Staff.");
  const isStaff = accountType === "staff";
  const staffId = isStaff ? Number(raw.staffId) : null;
  if (isStaff && (!Number.isSafeInteger(staffId) || !staffId || staffId < 1)) return fail("Select a staff member.");
  if (!isStaff && raw.staffId != null && raw.staffId !== "") return fail("Choose Staff before selecting a staff member.");
  const emailMode = isStaff ? raw.emailMode : undefined;
  if (isStaff && emailMode !== "existing" && emailMode !== "new") return fail("Choose Existing Email or New Email.");

  const name = text(raw.name, 100);
  if (!name && !isStaff) return fail("Enter the name of the person you are adding.");

  const email = text(raw.email, 150).toLowerCase();
  if (!isStaff || emailMode === "new") {
    if (!email) return fail("Enter an email address for the new account.");
    if (!EMAIL_PATTERN.test(email)) return fail("That email address does not look right.");
    if (isStaff && email.length > 120) return fail("Staff email must be at most 120 characters.");
  }

  const password = typeof raw.password === "string" ? raw.password : "";
  if (!password) return fail("Set a password for the new account.");
  if (password.length < MIN_PASSWORD_LENGTH) {
    return fail(`The password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
  }

  const requestedRole = text(raw.role, 20);
  if (requestedRole && requestedRole !== "admin" && requestedRole !== "staff") {
    return fail("Choose the access level for this account.");
  }
  const role: StaffRole = requestedRole === "staff" ? "staff" : "admin";

  const campusScope = text(raw.campusScope, 120) || ALL_CAMPUSES;

  // The access list: the ticked groups. Unknown keys are dropped by the
  // server when the grants are written. No list at all means "keep the whole
  // application".
  const modules = Array.isArray(raw.modules)
    ? Array.from(new Set(raw.modules.filter((key): key is string => typeof key === "string" && key.length <= 80)))
    : undefined;

  return { ok: true, value: { name, email, role, campusScope, modules,
    ...(accountType !== undefined ? { accountType, staffId, ...(isStaff ? { emailMode: emailMode as "existing" | "new" } : {}) } : {}),
  } };
}
