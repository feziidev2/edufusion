import { menuItems } from "@/lib/data";
import { familyForSection } from "@/lib/access-modules";

/**
 * The sidebar seen through the access list.
 *
 * A page belongs to the sidebar section it lives under, so a section that was
 * not ticked keeps its pages away from the account and stays out of the menu.
 */

/** The sections that are never hidden: the dashboard is the way in. */
const ALWAYS_VISIBLE = new Set(["Dashboard"]);

/**
 * The sidebar section that owns a page. `null` means the page is always open
 * (the dashboard) or that it does not belong to a section.
 */
export function sectionForPath(path: string): string | null {
  const clean = path.split("?")[0].replace(/\/+$/, "") || "/";
  if (clean === "/dashboard" || clean === "/login") return null;

  const exact = menuItems.find((item) => {
    if (item.href === clean) return true;
    return (item.children ?? []).some((child) => child.href === clean);
  });
  const section = exact ?? menuItems.find((item) => {
    // A screen that lives under a section (for example a report inside the
    // reporting section) belongs to that section as well.
    if (!item.children?.length) return false;
    return clean.startsWith(`${item.href}/`);
  });
  if (!section) return null;
  if (ALWAYS_VISIBLE.has(section.label)) return null;
  return section.label;
}

/** Keep only the sections that were granted. */
export function filterMenuByAccess<T extends { label: string }>(items: T[], granted: string[] | null): T[] {
  if (!granted) return items;
  const allowed = new Set(granted);
  return items.filter((item) => {
    if (ALWAYS_VISIBLE.has(item.label)) return true;
    return allowed.has(item.label);
  });
}

/** The family a section belongs to, for the screens that group the list. */
export { familyForSection };
