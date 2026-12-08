/**
 * Admission application status rules shared by the API and the browser wizard.
 *
 * Kept free of server-only imports on purpose: `lib/admissions.ts` pulls in the
 * database layer, so the wizard cannot import status rules from there.
 */
export const EDITABLE_STATUSES = ["Draft", "Changes Requested", "Pending Documents"];

/** A row may only be edited while it is still in one of these states. */
export const isEditableStatus = (status: string) => EDITABLE_STATUSES.includes(status);

/**
 * Closed for decisions. Everything else (Submitted, Under Review, Approved
 * Awaiting Payment) is still live — the officer simply acts from Step 7, so
 * those states must not be described as final.
 */
export const TERMINAL_STATUSES = ["Active", "Rejected", "Withdrawn"];

export const isTerminalStatus = (status: string) => TERMINAL_STATUSES.includes(status);
