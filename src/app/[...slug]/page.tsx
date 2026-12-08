import { redirect } from "next/navigation";
import EduFusionApp from "@/components/edufusion-app";
import { getSessionUser } from "@/lib/auth";
import { pageForPath } from "@/lib/data";
import { sectionForPath } from "@/lib/access-menu";
import { readUserAccess } from "@/lib/user-access-store";

type PageProps = {
  params: Promise<{ slug?: string[] }>;
};

export default async function RoutedPage({ params }: PageProps) {
  const { slug = [] } = await params;
  const path = `/${slug.join("/")}`;
  const page = pageForPath(path);
  // The sidebar follows the signed-in user's role, not the page spec's role:
  // a parent-facing page must not collapse an admin into the portal nav.
  const user = await getSessionUser();
  const sessionRole =
    user?.role === "admin" ? "admin" :
    user?.role === "teacher" ? "teacher" :
    user?.role === "student" ? "student" :
    user?.role === "parent" ? "parent" :
    page.role;

  // The access list of the account decides which menu sections are open to it.
  // An account without stored grants keeps everything. The list counts for
  // every staff account, not only for the administrator: a colleague with
  // only the LMS ticked must see only the LMS sections.
  let modules: string[] | null = null;
  if (user?.role === "admin" || user?.role === "staff") {
    const access = await readUserAccess(user.id);
    modules = access.restricted ? access.modules : null;
  }

  // A page of a section that was not granted sends the account back to the
  // dashboard instead of showing the screen.
  if (modules) {
    const needed = sectionForPath(path);
    if (needed && !modules.includes(needed)) redirect("/dashboard");
  }

  return <EduFusionApp page={page} sessionRole={sessionRole} sessionUser={user ?? undefined} modules={modules} />;
}
