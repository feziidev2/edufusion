import { menuItems } from "@/lib/data";
import { familyForSection } from "@/lib/access-modules";
import { HR_ACCESS_SECTIONS } from "@/lib/hr-navigation";

type AccessMenu = { label: string; href?: string; accessSection?: string; children?: AccessMenu[] };
const cleanPath = (path: string) => path.split("?")[0].replace(/\/+$/, "") || "/";

function pathOwner(path: string) {
  const matches: { href: string; section: string; hr: boolean }[] = [];
  function collect(items: AccessMenu[], parentSection = "", hr = false) {
    for (const item of items) {
      const section = item.accessSection || parentSection || item.label;
      const inHr = hr || item.label === "HR Management";
      if (item.href && (path === item.href || path.startsWith(item.href + "/"))) matches.push({href:item.href,section,hr:inHr});
      collect(item.children || [],section,inHr);
    }
  }
  collect(menuItems);
  return matches.sort((a,b)=>b.href.length-a.href.length)[0];
}

/** Original access keys continue to protect pages after menu regrouping. */
export function sectionForPath(path: string): string | null {
  const clean = cleanPath(path);
  if (clean === "/dashboard" || clean === "/login") return null;
  return pathOwner(clean)?.section || null;
}

export function canAccessPath(path: string, granted: string[] | null): boolean {
  if (!granted) return true;
  const clean = cleanPath(path);
  if (clean === "/dashboard" || clean === "/login") return true;
  const owner = pathOwner(clean);
  if (!owner) return true;
  if (owner.hr && granted.includes("HR Management")) return true;
  if (clean === "/hr-management" || clean === "/hr-management/overview")
    return HR_ACCESS_SECTIONS.some(section=>granted.includes(section));
  return granted.includes(owner.section);
}

/** HR contains only the child workflows the account could already access. */
export function filterMenuByAccess<T extends AccessMenu>(items: T[], granted: string[] | null): T[] {
  if (!granted) return items;
  function visit(item: AccessMenu, inherited = "", hr = false): AccessMenu | null {
    const owner = item.accessSection || inherited || item.label;
    const inHr = hr || item.label === "HR Management";
    const fullHr = inHr && granted!.includes("HR Management");
    if (item.children?.length) {
      const children = item.children.map(child=>visit(child,owner,inHr)).filter((child):child is AccessMenu=>Boolean(child));
      return children.length ? {...item,children} : null;
    }
    const overview = item.href === "/hr-management/overview" && HR_ACCESS_SECTIONS.some(section=>granted!.includes(section));
    return item.label === "Dashboard" || fullHr || overview || granted!.includes(owner) ? item : null;
  }
  return items.map(item=>visit(item)).filter((item):item is AccessMenu=>Boolean(item)) as T[];
}

export { familyForSection };
