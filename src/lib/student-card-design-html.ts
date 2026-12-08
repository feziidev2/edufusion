import {
  CARD_FIELDS, CARD_HEIGHT, CARD_WIDTH, MAX_CARD_IMAGE_BYTES,
  defaultCardDesign, normalizeCardDesign, type CardDesignLayout, type CardField,
} from "@/lib/student-card-design";
import { convertGenericCardHtml } from "@/lib/student-card-generic-html";

export const MAX_CARD_HTML_BYTES = Math.ceil(MAX_CARD_IMAGE_BYTES * 4 / 3) + 1024 * 1024;

export type ImportedCardHtml = {
  name: string;
  campus: string;
  layout: CardDesignLayout;
  background: File | null;
  backBackground: File | null;
  notice: string;
};

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const allowedKeys = new Set<string>(CARD_FIELDS);
const hex = /^#[0-9a-fA-F]{6}$/;
const previewCss = `body{margin:0;min-height:100vh;display:grid;place-items:center;background:#e8f1f2;font-family:Arial,sans-serif}
[data-student-card-design]{position:relative;overflow:hidden;border-radius:18px;box-shadow:0 18px 45px #12253b33}
[data-card-field]{position:absolute;z-index:1;line-height:1.15;font-weight:700;white-space:nowrap}
[data-card-field="school"]{color:var(--card-accent)}
[data-card-field="photo"],[data-card-field="qr"]{color:transparent;background:#e3edf1;border:4px solid white;border-radius:12px;box-sizing:border-box;width:1em;height:1.2em}
[data-card-field="qr"]{height:1em;border-radius:5px;background:#fff}
[data-card-field="photo"]::after,[data-card-field="qr"]::after{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#5d7484;font-size:16px;content:"PHOTO"}
[data-card-field="qr"]::after{content:"QR"}
[data-card-background]{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0}
[data-card-back]{display:none}`;
const placeholders: Record<CardField, string> = {
  school: "EduFusion Suite", name: "Student Name", admission: "Admission: EF-2026-0001",
  className: "Grade 1 / A", campus: "Main Campus", session: "2026 - 2027",
  expiry: "Valid until 2027-11-18", photo: "Photo", qr: "QR",
};

function requireAttributes(element: Element, allowed: readonly string[]) {
  for (const attribute of Array.from(element.attributes)) {
    if (!allowed.includes(attribute.name)) throw new Error(`Unsupported HTML attribute: ${attribute.name}.`);
  }
}

function readStyles(element: Element, allowed: readonly string[]) {
  const values: Record<string, string> = {};
  for (const declaration of (element.getAttribute("style") || "").split(";").filter((part) => part.trim())) {
    const match = /^\s*([a-z-]+)\s*:\s*([^;]+?)\s*$/.exec(declaration);
    if (!match || !allowed.includes(match[1]) || match[1] in values)
      throw new Error("HTML contains an unsupported or repeated card style.");
    values[match[1]] = match[2].trim();
  }
  return values;
}

function pixels(value: string) {
  const match = /^(0|[1-9]\d*)px$/.exec(value.trim());
  return match ? Number(match[1]) : NaN;
}

function fieldPosition(element: HTMLElement, key: CardField, canvasWidth: number, canvasHeight: number) {
  requireAttributes(element, ["data-card-field", "style"]);
  const style = readStyles(element, ["left", "top", "font-size", "display"]);
  if (element.children.length) throw new Error(`Nested HTML is not supported in ${key}.`);
  const x = pixels(style.left || "");
  const y = pixels(style.top || "");
  const size = pixels(style["font-size"] || "");
  const visible = style.display;
  const maxSize = key === "photo" || key === "qr" ? 300 : 72;
  if (!Number.isInteger(x) || x < 0 || x > canvasWidth || !Number.isInteger(y) || y < 0 || y > canvasHeight ||
      !Number.isInteger(size) || size < 14 || size > maxSize || !["block", "none"].includes(visible))
    throw new Error(`Invalid position, size or display for ${key}.`);
  return { x, y, size, visible: visible === "block" };
}

function backgroundFile(element: Element, marker: string) {
  requireAttributes(element, [marker, "src", "alt"]);
  if (element.tagName !== "IMG") throw new Error("Background must be an <img> element.");
  const src = element.getAttribute("src") || "";
  const match = /^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(src.replace(/\s/g, ""));
  if (!match || match[2].length > Math.ceil(MAX_CARD_IMAGE_BYTES * 4 / 3) + 4)
    throw new Error("Background must be an embedded PNG/JPG up to 21 MB.");
  let binary: string;
  try { binary = atob(match[2]); }
  catch { throw new Error("Background image base64 is invalid."); }
  if (binary.length > MAX_CARD_IMAGE_BYTES) throw new Error("Background image exceeds 21 MB.");
  const mime = match[1];
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new File([bytes], mime === "image/png" ? "html-background.png" : "html-background.jpg", { type: mime });
}

export async function parseCardDesignHtml(file: File, content: string): Promise<ImportedCardHtml> {
  if (!/\.html?$/i.test(file.name) || file.size > MAX_CARD_HTML_BYTES)
    throw new Error("Choose an HTML design file up to 29 MB.");
  if (!content.includes("data-student-card-design")) return convertGenericCardHtml(file, content);
  if (/<\s*(?:script|iframe|link|object|embed|video|audio|source|picture|svg|math)\b|\b(?:srcset|href)\s*=|@import|url\s*\(/i.test(content))
    throw new Error("Scripts and external resources are not supported in card HTML.");
  for (const match of content.matchAll(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    if (!/^data:image\/(?:png|jpeg);base64,/i.test(match[1] || match[2] || match[3] || ""))
      throw new Error("Only an embedded PNG/JPG background is supported.");
  }
  const document = new DOMParser().parseFromString(content, "text/html");
  requireAttributes(document.documentElement, ["lang"]);
  requireAttributes(document.head, []);
  requireAttributes(document.body, []);
  if (Array.from(document.head.children).some((element) => !["META", "TITLE", "STYLE"].includes(element.tagName)) ||
      document.body.children.length !== 1)
    throw new Error("Use a single student card design in the HTML file.");
  for (const element of Array.from(document.head.children)) {
    if (element.tagName === "META") {
      requireAttributes(element, ["charset"]);
      if (element.getAttribute("charset")?.toLowerCase() !== "utf-8") throw new Error("Use UTF-8 HTML.");
    } else if (element.tagName === "TITLE") {
      requireAttributes(element, []);
    } else {
      requireAttributes(element, ["data-card-preview"]);
      if (element.getAttribute("data-card-preview") !== "1" || element.textContent !== previewCss)
        throw new Error("Keep the HTML preview stylesheet unchanged; edit the card's inline styles.");
    }
  }
  const root = document.body.firstElementChild as HTMLElement;
  if (root.tagName !== "DIV" || root.getAttribute("data-student-card-design") !== "1")
    throw new Error("Use a <div data-student-card-design=\"1\"> HTML design.");
  requireAttributes(root, ["data-student-card-design", "data-name", "data-campus", "data-photo-shape", "style"]);
  const style = readStyles(root, ["width", "height", "background-color", "color", "--card-accent"]);
  const canvasWidth = pixels(style.width || "");
  const canvasHeight = pixels(style.height || "");
  if (!((canvasWidth === CARD_WIDTH && canvasHeight === CARD_HEIGHT) || (canvasWidth === CARD_HEIGHT && canvasHeight === CARD_WIDTH)))
    throw new Error("HTML card size must be 856 × 540 or 540 × 856 pixels.");
  const backgroundColor = style["background-color"] || "";
  const accentColor = style["--card-accent"] || "";
  const textColor = style.color || "";
  if (![backgroundColor, accentColor, textColor].every((value) => hex.test(value)))
    throw new Error("Use six-digit HEX colors such as #078f87.");
  const children = Array.from(root.children);
  const fields = children.filter((element) => element.hasAttribute("data-card-field"));
  const backgrounds = children.filter((element) => element.hasAttribute("data-card-background"));
  const backs = children.filter((element) => element.hasAttribute("data-card-back"));
  if (children.length !== fields.length + backgrounds.length + backs.length || fields.length !== CARD_FIELDS.length || backgrounds.length > 1 || backs.length > 1)
    throw new Error("HTML must contain all nine card fields and at most one image for each side.");
  const positions = {} as CardDesignLayout["fields"];
  for (const element of fields) {
    if (element.tagName !== "SPAN") throw new Error("Each card field must be a <span>.");
    const key = element.getAttribute("data-card-field") || "";
    if (!allowedKeys.has(key) || key in positions) throw new Error(`Unknown or duplicate card field: ${key}.`);
    positions[key as CardField] = fieldPosition(element as HTMLElement, key as CardField, canvasWidth, canvasHeight);
  }
  const background = backgrounds[0] ? backgroundFile(backgrounds[0], "data-card-background") : null;
  const backBackground = backs[0] ? backgroundFile(backs[0], "data-card-back") : null;
  return {
    name: (root.getAttribute("data-name") || "Imported card design").trim().slice(0, 100) || "Imported card design",
    campus: (root.getAttribute("data-campus") || "").trim().slice(0, 100),
    layout: normalizeCardDesign({ canvasWidth, canvasHeight, photoShape: root.getAttribute("data-photo-shape"), backgroundColor, accentColor, textColor, fields: positions }),
    background,
    backBackground,
    notice: "HTML design applied to preview. Save it before printing.",
  };
}

export function serializeCardDesignHtml({ name, campus, layout, background, backBackground, cardType = "student" }: {
  name: string;
  campus: string;
  layout: CardDesignLayout;
  background?: { mime: "image/png" | "image/jpeg"; base64: string } | null;
  backBackground?: { mime: "image/png" | "image/jpeg"; base64: string } | null;
  cardType?: "student" | "staff";
}) {
  const safe = normalizeCardDesign(layout);
  const fieldHtml = CARD_FIELDS.map((key) => {
    const field = safe.fields[key];
    const staffValue: Partial<Record<CardField, string>> = { name: "Staff Name", admission: "Employee ID: EF-ST-001", className: "Teacher", session: "Academic Department" };
    return `    <span data-card-field="${key}" style="left:${field.x}px;top:${field.y}px;font-size:${field.size}px;display:${field.visible ? "block" : "none"}">${cardType === "staff" ? staffValue[key] || placeholders[key] : placeholders[key]}</span>`;
  }).join("\n");
  const imageHtml = background ? `\n    <img data-card-background src="data:${background.mime};base64,${background.base64}" alt="Card background">` : "";
  const backHtml = backBackground ? `\n    <img data-card-back src="data:${backBackground.mime};base64,${backBackground.base64}" alt="Card back">` : "";
  return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${cardType === "staff" ? "Staff" : "Student"} card design</title><style data-card-preview="1">${previewCss}</style></head>\n<body>\n  <div data-student-card-design="1" data-name="${escapeAttribute(name)}" data-campus="${escapeAttribute(campus)}" data-photo-shape="${safe.photoShape}" style="width:${safe.canvasWidth}px;height:${safe.canvasHeight}px;background-color:${safe.backgroundColor};color:${safe.textColor};--card-accent:${safe.accentColor}">\n${fieldHtml}${imageHtml}${backHtml}\n  </div>\n</body>\n</html>\n`;
}

export const cardHtmlTemplate = (campus = "Main Campus", cardType: "student" | "staff" = "student") => serializeCardDesignHtml({
  name: `New ${cardType} card`, campus, layout: defaultCardDesign, cardType,
});
