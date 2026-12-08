import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { text } from "@/lib/fee-rules";

/**
 * Website Management — public site content registry.
 *
 * GET  -> settings, gallery items, class cards, class/campus picker options.
 * POST kinds:
 *   save-settings    upsert the singleton profile row
 *   save-gallery     create/update a gallery item (Draft by default)
 *   gallery-status   Draft -> Review -> Published (publish needs consent + caption)
 *   save-card        create/update a public class card
 *   card-status      Draft -> Review -> Published
 *
 * Public content never reads or writes student records: class cards store
 * only a class name + campus label, gallery items store only the photo
 * reference and its consent state.
 */

type Row = Record<string, unknown>;

const STATUSES = ["Draft", "Review", "Published"] as const;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

async function loadAll() {
  const [[settingsRows], [galleryRows], [cardRows], [classRows], [campusRows]] = await Promise.all([
    db.query("SELECT * FROM website_settings ORDER BY id LIMIT 1"),
    db.query("SELECT * FROM website_gallery_items ORDER BY sort_order, id"),
    db.query("SELECT * FROM website_class_cards ORDER BY sort_order, id"),
    db.query("SELECT name FROM classes ORDER BY name"),
    db.query("SELECT name FROM campuses WHERE status = 'Active' ORDER BY sort_order, name"),
  ]);

  const settings = ((settingsRows as Row[])[0] ?? {}) as Row;
  return {
    settings: {
      publicName: String(settings.public_name ?? ""),
      contactLine: String(settings.contact_line ?? ""),
      address: String(settings.address ?? ""),
      admissionLink: String(settings.admission_link ?? ""),
      bannerText: String(settings.banner_text ?? ""),
      updatedBy: String(settings.updated_by ?? ""),
      updatedAt: String(settings.updated_at ?? ""),
    },
    gallery: (galleryRows as Row[]).map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      caption: String(row.caption ?? ""),
      sortOrder: Number(row.sort_order ?? 0),
      status: String(row.status),
      consent: Number(row.consent_confirmed) === 1,
      imageUrl: String(row.image_url ?? ""),
      imageMeta: String(row.image_meta ?? ""),
      createdAt: String(row.created_at ?? ""),
    })),
    cards: (cardRows as Row[]).map((row) => ({
      id: Number(row.id),
      className: String(row.class_name),
      campus: String(row.campus),
      ageGuidance: String(row.age_guidance ?? ""),
      description: String(row.description ?? ""),
      sortOrder: Number(row.sort_order ?? 0),
      status: String(row.status),
    })),
    options: {
      classes: (classRows as Row[]).map((row) => String(row.name)),
      campuses: (campusRows as Row[]).map((row) => String(row.name)),
    },
  };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  try {
    return NextResponse.json({ ...(await loadAll()), canManage: user.role === "admin" });
  } catch (error) {
    console.error("Website management GET failed:", error);
    return NextResponse.json({ error: "Website content could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Only admins can change public website content." }, { status: 403 });

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = text(body.kind, 32);
    const actor = text(user.name, 120) || text(user.email, 120) || "unknown";

    if (kind === "save-settings") {
      const publicName = text(body.publicName, 160);
      if (!publicName) return bad("Public school name is required.");
      const link = text(body.admissionLink, 255);
      if (link && !/^(\/|https?:\/\/)/.test(link)) return bad("The admission link must be a path (e.g. /apply) or a full https:// address.");
      const [existing] = await db.query("SELECT id FROM website_settings ORDER BY id LIMIT 1");
      if ((existing as Row[]).length) {
        await db.query(
          "UPDATE website_settings SET public_name=?, contact_line=?, address=?, admission_link=?, banner_text=?, updated_by=? WHERE id=?",
          [publicName, text(body.contactLine, 160), text(body.address, 255), link, text(body.bannerText, 2000), actor, Number((existing as Row[])[0].id)],
        );
      } else {
        await db.query(
          "INSERT INTO website_settings (public_name, contact_line, address, admission_link, banner_text, updated_by) VALUES (?, ?, ?, ?, ?, ?)",
          [publicName, text(body.contactLine, 160), text(body.address, 255), link, text(body.bannerText, 2000), actor],
        );
      }
      return NextResponse.json({ ...(await loadAll()), message: "Public profile saved." });
    }

    if (kind === "save-gallery") {
      const name = text(body.name, 160);
      if (!name) return bad("Gallery item name is required.");
      const id = Number(body.id) || 0;
      const values = [
        name, text(body.caption, 255), Number(body.sortOrder) || 0,
        body.consent ? 1 : 0, text(body.imageUrl, 255), text(body.imageMeta, 120), actor,
      ];
      if (id) {
        await db.query(
          "UPDATE website_gallery_items SET name=?, caption=?, sort_order=?, consent_confirmed=?, image_url=?, image_meta=? WHERE id=?",
          [...values.slice(0, 6), id],
        );
        return NextResponse.json({ ...(await loadAll()), message: `${name} updated.` });
      }
      await db.query(
        "INSERT INTO website_gallery_items (name, caption, sort_order, consent_confirmed, image_url, image_meta, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
        values,
      );
      return NextResponse.json({ ...(await loadAll()), message: `${name} added as Draft. Confirm consent and a caption before publishing.` });
    }

    if (kind === "gallery-status") {
      const id = Number(body.id);
      const status = text(body.status, 20);
      if (!id || !STATUSES.includes(status as (typeof STATUSES)[number])) return bad("Choose an item and a valid status.");
      if (status === "Published") {
        const [rows] = await db.query("SELECT consent_confirmed, caption FROM website_gallery_items WHERE id = ?", [id]);
        const row = (rows as Row[])[0];
        if (!row) return NextResponse.json({ error: "That gallery item no longer exists." }, { status: 404 });
        if (Number(row.consent_confirmed) !== 1) return bad("Photo consent must be confirmed before publishing.", 409);
        if (!String(row.caption ?? "").trim()) return bad("An accessible caption is required before publishing.", 409);
      }
      await db.query("UPDATE website_gallery_items SET status = ? WHERE id = ?", [status, id]);
      return NextResponse.json({ ...(await loadAll()), message: `Gallery item moved to ${status}.` });
    }

    if (kind === "save-card") {
      const className = text(body.className, 120);
      const campus = text(body.campus, 100);
      if (!className) return bad("Choose a class for the public card.");
      if (!campus) return bad("Choose the campus this card belongs to.");
      const id = Number(body.id) || 0;
      if (id) {
        await db.query(
          "UPDATE website_class_cards SET class_name=?, campus=?, age_guidance=?, description=?, sort_order=? WHERE id=?",
          [className, campus, text(body.ageGuidance, 160), text(body.description, 2000), Number(body.sortOrder) || 0, id],
        );
        return NextResponse.json({ ...(await loadAll()), message: `${className} card updated.` });
      }
      await db.query(
        "INSERT INTO website_class_cards (class_name, campus, age_guidance, description, sort_order, created_by) VALUES (?, ?, ?, ?, ?, ?)",
        [className, campus, text(body.ageGuidance, 160), text(body.description, 2000), Number(body.sortOrder) || 0, actor],
      );
      return NextResponse.json({ ...(await loadAll()), message: `${className} card added as Draft.` });
    }

    if (kind === "card-status") {
      const id = Number(body.id);
      const status = text(body.status, 20);
      if (!id || !STATUSES.includes(status as (typeof STATUSES)[number])) return bad("Choose a card and a valid status.");
      await db.query("UPDATE website_class_cards SET status = ? WHERE id = ?", [status, id]);
      return NextResponse.json({ ...(await loadAll()), message: `Class card moved to ${status}.` });
    }

    return bad(`Unknown request kind "${kind}".`);
  } catch (error) {
    console.error("Website management POST failed:", error);
    return NextResponse.json({ error: "Website content could not be saved." }, { status: 500 });
  }
}
