import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getSettings } from "@/lib/admissions";
import { campusFromCookie } from "@/lib/campus-scope";
import {
  ACCOUNT_STATUSES,
  COLUMNS,
  DEFAULT_COLUMNS,
  EXPORT_ROLES,
  INVITE_STATUSES,
  MASK_LEVELS,
  REPORT_LABELS,
  SENSITIVE_COLUMNS,
  SETTINGS,
  SETTINGS_FALLBACK,
  contactIssues,
  inviteStatusOf,
  isReportType,
  maskValue,
  text,
  type MaskLevel,
} from "@/lib/parent-info-reports";

/**
 * Parent Info Reports (PRD module 05).
 *
 * The report is built in memory from two bounded, indexed reads — guardian
 * accounts and their links — rather than a query per report shape. That is a
 * deliberate choice, not laziness:
 *
 *   - Three of the five filters (campus, class, contact gap) are properties of
 *     an account's *children*, not of the account. Writing them as EXISTS
 *     subqueries is possible, but the invite status and the contact-gap badge
 *     are then computed twice — once in SQL to filter, once in JS to print —
 *     and the two copies drift. A row ends up reading "OK" while the filter
 *     that produced it disagrees. One rule, applied once, is worth more here
 *     than pushing a few hundred rows through the planner.
 *
 *   - The sibling report has to pull in *whole families* even when only one
 *     guardian matched the filter, so the complete account set is needed
 *     anyway.
 *
 * The reads are capped, and the links are fetched in one IN (...) query rather
 * than per account, so this does not degrade into N+1.
 */

type Filters = {
  campus: string;
  className: string;
  accountStatus: string;
  inviteStatus: string;
  contactGap: boolean;
};

type AccountRow = {
  accountId: number;
  familyId: string;
  fullName: string;
  relationship: string;
  accountStatus: string;
  identityVerified: number;
  email: string;
  phone: string;
  cnic: string;
  address: string;
  invitedAt: string;
  lastLoginAt: string;
  createdAt: string;
  hasInviteToken: number;
};

type LinkRow = {
  accountId: number;
  admissionNo: string;
  studentName: string;
  studentStatus: string;
  relation: string;
  isPrimary: number;
  campus: string;
  className: string;
  section: string;
};

function badRequest(message: string, statusCode = 400) {
  return NextResponse.json({ error: message }, { status: statusCode });
}

function sanitizeFilters(raw: Record<string, unknown>): Filters {
  const invite = text(raw.inviteStatus, 40);
  return {
    campus: text(raw.campus, 100),
    className: text(raw.className, 60),
    accountStatus: text(raw.accountStatus, 40),
    inviteStatus: (INVITE_STATUSES as readonly string[]).includes(invite) ? invite : "",
    contactGap: raw.contactGap === true || raw.contactGap === "1",
  };
}

/** Resolves the export permission from the parent key, then the shared one. */
function resolveExportRole(settings: Record<string, string>): string {
  const value = settings[SETTINGS.exportPermission] || settings[SETTINGS_FALLBACK.exportPermission] || "admin";
  return (EXPORT_ROLES as readonly string[]).includes(value) ? value : "admin";
}

function resolveMaskLevel(settings: Record<string, string>): MaskLevel {
  const value = settings[SETTINGS.maskLevel] || settings[SETTINGS_FALLBACK.maskLevel] || "partial";
  return (MASK_LEVELS as readonly string[]).includes(value) ? (value as MaskLevel) : "partial";
}

/** The account columns every report reads. The invite token itself never leaves. */
const ACCOUNT_SELECT = `
  p.id AS accountId,
  COALESCE(p.family_code, '') AS familyId,
  p.full_name AS fullName,
  p.relationship,
  p.status AS accountStatus,
  COALESCE(p.identity_verified, 0) AS identityVerified,
  COALESCE(p.email, '') AS email,
  COALESCE(p.phone, '') AS phone,
  COALESCE(p.cnic, '') AS cnic,
  COALESCE(p.address, '') AS address,
  COALESCE(DATE_FORMAT(p.invited_at, '%Y-%m-%d %H:%i'), '') AS invitedAt,
  COALESCE(DATE_FORMAT(p.last_login_at, '%Y-%m-%d %H:%i'), '') AS lastLoginAt,
  DATE_FORMAT(p.created_at, '%Y-%m-%d') AS createdAt,
  -- Only whether a token exists. The token value would let anyone set the
  -- guardian's password, so it is never selected.
  CASE WHEN COALESCE(p.last_invite_token, '') <> '' THEN 1 ELSE 0 END AS hasInviteToken`;

/** GET /api/parent-info-reports — filter options, columns and permissions. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const settings = await getSettings();
    const [campuses, classes] = await Promise.all([
      db
        .query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name")
        .then(([rows]) => rows as { name: string }[]),
      db
        .query("SELECT name FROM classes WHERE status = 'Active' ORDER BY name")
        .then(([rows]) => rows as { name: string }[]),
    ]);

    const exportRole = resolveExportRole(settings);

    return NextResponse.json({
      campuses: campuses.map((row) => row.name),
      classes: classes.map((row) => row.name),
      accountStatuses: ACCOUNT_STATUSES,
      inviteStatuses: INVITE_STATUSES,
      columns: COLUMNS,
      defaultColumns: DEFAULT_COLUMNS,
      // What this user may do. Reported up front so the screen hides Export
      // entirely instead of failing on click.
      canExport: exportRole === "all" || user.role === exportRole,
      exportRole,
      maskLevel: resolveMaskLevel(settings),
      isAdmin: user.role === "admin",
    });
  } catch (error) {
    console.error("Parent report options failed:", error);
    return NextResponse.json({ error: "Report options could not be loaded." }, { status: 500 });
  }
}

/**
 * POST /api/parent-info-reports
 *
 * body: { report, filters, mode?: "view" | "export" }
 *
 * Masking is applied server-side to every sensitive column before the rows are
 * returned. `mode: "export"` is the only path that can return them in clear,
 * and it is refused outright without the export permission.
 */
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return badRequest("Invalid payload.");

  const report = body.report;
  if (!isReportType(report)) return badRequest("Unknown report.");

  const mode = text(body.mode, 20) === "export" ? "export" : "view";
  const settings = await getSettings();
  const exportRole = resolveExportRole(settings);
  const canExport = exportRole === "all" || user.role === exportRole;

  // Export is a separate permission from viewing.
  if (mode === "export" && !canExport) {
    return NextResponse.json(
      {
        error:
          'You do not have permission to export parent reports. Ask an admin to change "Parent Report Export Permission".',
      },
      { status: 403 },
    );
  }

  // A permitted export is clear; a view is always masked.
  const maskLevel: MaskLevel = mode === "export" ? "none" : resolveMaskLevel(settings);
  const filters = sanitizeFilters(
    body.filters && typeof body.filters === "object" ? (body.filters as Record<string, unknown>) : {},
  );

  // The campus switcher is a display scope. The explicit filter wins when both
  // are set, so a user who narrows within the switcher is not silently widened.
  const scopeCampus = campusFromCookie(request);
  const campus = filters.campus || scopeCampus;

  try {
    const accountsQuery =
      report === "unlinked-accounts"
        ? `SELECT ${ACCOUNT_SELECT} FROM parent_accounts p WHERE NOT EXISTS (SELECT 1 FROM parent_student_links l WHERE l.parent_id = p.id) ORDER BY p.full_name LIMIT 2000`
        : `SELECT ${ACCOUNT_SELECT} FROM parent_accounts p ORDER BY p.full_name LIMIT 2000`;

    const accounts = (await db.query(accountsQuery))[0] as unknown as AccountRow[];

    const ids = accounts.map((row) => Number(row.accountId));
    const links = ids.length
      ? ((await db.query(
          `SELECT l.parent_id AS accountId, l.admission_no AS admissionNo, l.relation, l.is_primary AS isPrimary,
                  s.full_name AS studentName, s.status AS studentStatus, COALESCE(s.campus, '') AS campus,
                  COALESCE(e.class_name, s.grade, '') AS className, COALESCE(e.section_name, s.section, '') AS section
             FROM parent_student_links l
             JOIN students s ON s.admission_no = l.admission_no
             LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
            WHERE l.parent_id IN (${ids.map(() => "?").join(",")})
            ORDER BY s.full_name`,
          ids,
        ))[0] as unknown as LinkRow[])
      : [];

    const linksByAccount = new Map<number, LinkRow[]>();
    for (const link of links) {
      const key = Number(link.accountId);
      (linksByAccount.get(key) ?? linksByAccount.set(key, []).get(key)!).push({
        ...link,
        campus: String(link.campus ?? ""),
        className: String(link.className ?? ""),
        section: String(link.section ?? ""),
      });
    }

    /**
     * Children reachable through the *family* rather than through this login.
     *
     * The five filters are documented as applying to all three reports, so the
     * Unlinked list cannot simply lose the Campus and Class filters. An unlinked
     * login still belongs to a family, and the family's other guardians are
     * typically linked to the children — so the campus and class are known, just
     * not through this row. Inheriting them keeps the filter meaningful instead
     * of silently returning an empty report.
     *
     * Read as its own query because the Unlinked report's account set has no
     * links at all — the links belong to the *relatives*, who are deliberately
     * not in the selected rows.
     */
    const reportFamilyCodes = Array.from(
      new Set(accounts.map((account) => account.familyId).filter((code): code is string => Boolean(code))),
    );
    const familyLinks = new Map<string, LinkRow[]>();
    if (reportFamilyCodes.length) {
      const familyLinkRows = (await db.query(
        `SELECT pa.family_code AS familyId, l.parent_id AS accountId, l.admission_no AS admissionNo,
                l.relation, l.is_primary AS isPrimary, s.full_name AS studentName, s.status AS studentStatus,
                COALESCE(s.campus, '') AS campus, COALESCE(e.class_name, s.grade, '') AS className,
                COALESCE(e.section_name, s.section, '') AS section
           FROM parent_accounts pa
           JOIN parent_student_links l ON l.parent_id = pa.id
           JOIN students s ON s.admission_no = l.admission_no
           LEFT JOIN student_enrollments e ON e.admission_no = s.admission_no AND e.status = 'Active'
          WHERE pa.family_code IN (${reportFamilyCodes.map(() => "?").join(",")})
          ORDER BY s.full_name`,
        reportFamilyCodes,
      ))[0] as unknown as (LinkRow & { familyId: string })[];
      for (const row of familyLinkRows) {
        const code = String(row.familyId ?? "");
        if (!code) continue;
        const link: LinkRow = { ...row, campus: String(row.campus ?? ""), className: String(row.className ?? ""), section: String(row.section ?? "") };
        (familyLinks.get(code) ?? familyLinks.set(code, []).get(code)!).push(link);
      }
    }

    /**
     * Guardian logins per family. The directory prints this beside the login's
     * own child count so "accounts" and "students" are read as two different
     * numbers on every row — a guardian with two children is one account and
     * two students, and the two are never added together.
     */
    const familyAccountCount = new Map<string, number>();
    for (const account of accounts) {
      if (!account.familyId) continue;
      familyAccountCount.set(account.familyId, (familyAccountCount.get(account.familyId) ?? 0) + 1);
    }

    /** The links a filter may read for this account: its own, else its family's. */
    const scopeLinks = (account: AccountRow): LinkRow[] => {
      const own = linksByAccount.get(Number(account.accountId)) ?? [];
      if (own.length || !account.familyId) return own;
      return familyLinks.get(account.familyId) ?? [];
    };

    /**
     * The single filter rule. Campus and class read through the scoped links, so
     * a login is judged by the children it can see — its own, or its family's
     * when it holds none.
     */
    const matches = (account: AccountRow): boolean => {
      const accountLinks = scopeLinks(account);
      if (campus && !accountLinks.some((link) => link.campus === campus)) return false;
      if (filters.className && !accountLinks.some((link) => link.className === filters.className)) return false;
      if (filters.accountStatus && account.accountStatus !== filters.accountStatus) return false;
      if (filters.inviteStatus && inviteStatusOf(account) !== filters.inviteStatus) return false;
      if (filters.contactGap && contactIssues(account).length === 0) return false;
      return true;
    };

    const matched = accounts.filter(matches);

    // ---- choose the accounts this report is about -------------------------
    let universe: AccountRow[] = matched;
    if (report === "sibling-families") {
      // A family is listed when ANY of its guardians matches, and the whole
      // family is then shown — otherwise a sibling report hides half a family
      // and the student count silently drops.
      const familyCodes = new Set(matched.map((row) => row.familyId).filter(Boolean));
      const singletonIds = new Set(
        matched.filter((row) => !row.familyId).map((row) => Number(row.accountId)),
      );
      universe = accounts.filter(
        (row) => (row.familyId && familyCodes.has(row.familyId)) || singletonIds.has(Number(row.accountId)),
      );
    }

    // ---- totals ----------------------------------------------------------
    // Accounts and students are counted separately and never summed. A child
    // whose father and mother both hold a login is ONE student and TWO accounts;
    // `linkCount` is what makes that gap visible instead of hiding it.
    const studentIds = new Set<string>();
    let linkCount = 0;
    let unlinkedCount = 0;
    let contactGapCount = 0;
    // Counted over every family, so it cannot be read off a single row — the
    // first row is pushed before the later families are known.
    let siblingFamilyCount = 0;
    const familyKeys = new Set<string>();

    for (const account of universe) {
      const accountLinks = linksByAccount.get(Number(account.accountId)) ?? [];
      if (!accountLinks.length) unlinkedCount += 1;
      linkCount += accountLinks.length;
      for (const link of accountLinks) studentIds.add(String(link.admissionNo));
      if (contactIssues(account).length) contactGapCount += 1;
      familyKeys.add(account.familyId || `SINGLE:${account.accountId}`);
    }

    // ---- rows ------------------------------------------------------------
    const available = COLUMNS[report];
    // Column selector, validated against the catalog so a client cannot ask for
    // a field the report never defines.
    const requested = Array.isArray(body.columns)
      ? body.columns
          .map((column) => text(column, 40))
          .filter((key) => available.some((column) => column.key === key))
      : DEFAULT_COLUMNS[report];
    const keys = [...new Set(requested)].slice(0, available.length);
    const unique = (values: string[]) => [...new Set(values.filter(Boolean))];

    const rawRows: Record<string, unknown>[] = [];

    if (report === "sibling-families") {
      const families = new Map<string, AccountRow[]>();
      for (const account of universe) {
        const key = account.familyId || `SINGLE:${account.accountId}`;
        (families.get(key) ?? families.set(key, []).get(key)!).push(account);
      }

      for (const [key, members] of families) {
        const memberLinks = members.flatMap((account) => linksByAccount.get(Number(account.accountId)) ?? []);
        const children = new Map<string, LinkRow>();
        for (const link of memberLinks) children.set(String(link.admissionNo), link);
        if (children.size > 1) siblingFamilyCount += 1;

        const statusCounts = new Map<string, number>();
        for (const member of members) {
          statusCounts.set(member.accountStatus, (statusCounts.get(member.accountStatus) ?? 0) + 1);
        }
        const gapNames = members.filter((member) => contactIssues(member).length).map((member) => member.fullName);

        rawRows.push({
          familyId: key.startsWith("SINGLE:") ? "—" : members[0].familyId,
          // Accounts and students are printed side by side on every family row.
          guardianCount: String(members.length),
          studentCount: String(children.size),
          linkCount: String(memberLinks.length),
          hasSiblings: children.size > 1 ? `Yes (${children.size})` : "No",
          guardians: members.map((member) => member.fullName).join(", "),
          relationships: unique(members.map((member) => member.relationship)).join(", "),
          accountStatuses: [...statusCounts.entries()].map(([status, count]) => `${count} ${status}`).join(" · "),
          contactGaps: gapNames.join(", ") || "—",
          children: [...children.values()].map((link) => link.studentName).join(", ") || "—",
          classes: unique([...children.values()].map((link) => link.className)).join(", ") || "—",
          campuses: unique([...children.values()].map((link) => link.campus)).join(", ") || "—",
          // Drill-down payload, not a column — skipped by the CSV writer.
          _guardians: members.map((member) => ({
            fullName: member.fullName,
            relationship: member.relationship,
            accountStatus: member.accountStatus,
            inviteStatus: inviteStatusOf(member),
            childCount: (linksByAccount.get(Number(member.accountId)) ?? []).length,
          })),
          _children: [...children.values()].map((link) => ({
            admissionNo: link.admissionNo,
            studentName: link.studentName,
            className: link.className,
            section: link.section,
            campus: link.campus,
          })),
        });
      }
    } else {
      for (const account of matched) {
        const accountLinks = linksByAccount.get(Number(account.accountId)) ?? [];
        const issues = contactIssues(account);
        const base = {
          familyId: account.familyId || "—",
          fullName: account.fullName,
          relationship: account.relationship,
          accountStatus: account.accountStatus,
          identityVerified: Number(account.identityVerified) === 1 ? "Yes" : "No",
          inviteStatus: inviteStatusOf(account),
          invitedAt: account.invitedAt || "—",
          lastLoginAt: account.lastLoginAt || "—",
          createdAt: account.createdAt || "—",
          email: account.email,
          phone: account.phone,
          cnic: account.cnic,
          address: account.address,
          contactIssue: issues.join(", ") || "—",
          // Accounts and students, side by side and never summed.
          accountCount: account.familyId ? String(familyAccountCount.get(account.familyId) ?? 1) : "1",
          childCount: String(accountLinks.length),
          children: accountLinks.map((link) => link.studentName).join(", ") || "—",
          classes: unique(accountLinks.map((link) => link.className)).join(", ") || "—",
          campuses: unique(accountLinks.map((link) => link.campus)).join(", ") || "—",
          _links: accountLinks.map((link) => ({
            admissionNo: link.admissionNo,
            studentName: link.studentName,
            className: link.className,
            section: link.section,
            campus: link.campus,
            relation: link.relation,
            isPrimary: Number(link.isPrimary) === 1,
            studentStatus: link.studentStatus,
          })),
        };
        if (report === "unlinked-accounts" && accountLinks.length) continue;
        rawRows.push(base);
      }
    }

    // Mask sensitive columns on the server. Nothing masked leaves this block.
    const rows = rawRows.map((row) => {
      const output: Record<string, unknown> = {};
      for (const key of keys) {
        const value = row[key];
        const asText = value === null || value === undefined ? "" : String(value);
        output[key] = SENSITIVE_COLUMNS.has(key) ? maskValue(key, asText, maskLevel) : asText;
      }
      // Drill-down payload passes through untouched — it holds no sensitive field.
      // Only the directory carries per-child links: the unlinked report has
      // none by definition, and the family report carries its own two lists.
      if (report === "parent-directory" && Array.isArray(row._links)) output._links = row._links;
      if (Array.isArray(row._guardians)) output._guardians = row._guardians;
      if (Array.isArray(row._children)) output._children = row._children;
      return output;
    });

    return NextResponse.json({
      report,
      label: REPORT_LABELS[report],
      columns: keys,
      rows,
      totals: {
        accountCount: universe.length,
        studentCount: studentIds.size,
        linkCount,
        familyCount: familyKeys.size,
        unlinkedCount,
        contactGapCount,
        siblingFamilyCount,
      },
      maskLevel,
      mode,
      canExport,
      // Told to the user on screen rather than silently returning nothing.
      notice:
        report === "unlinked-accounts" && (campus || filters.className)
          ? "Campus and class are read through the family here: an unlinked login has no child of its own, so the filter matched the children linked to its family."
          : "",
    });
  } catch (error) {
    console.error("Parent report failed:", error);
    return NextResponse.json({ error: "The report could not be generated." }, { status: 500 });
  }
}
