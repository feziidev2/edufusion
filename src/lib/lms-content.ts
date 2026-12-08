import type { LmsLessonType } from "@/lib/lms";

/**
 * Lesson content helpers.
 *
 * A lesson carries exactly one kind of payload depending on its type: rich
 * text for a document lesson, an uploaded asset for a file or a video, a web
 * link for a link lesson. These helpers recognise each shape so the teacher
 * preview and the student surface render the same lesson the same way.
 */

/** `/api/lms/assets/<uuid>.<ext>` — an asset the school uploaded. */
const ASSET_REF = /^\/api\/lms\/assets\/([a-f0-9-]{36}\.[a-z0-9]{2,5})$/i;

export const isAssetRef = (value: string) => ASSET_REF.test(String(value || "").trim());

export const isHttpLink = (value: string) => /^https?:\/\//i.test(String(value || "").trim());

/** The stored file name of an asset reference, empty when it is not one. */
export const assetFileName = (value: string) => {
  const match = ASSET_REF.exec(String(value || "").trim());
  return match ? match[1] : "";
};

export const assetExtension = (fileName: string) => (fileName.split(".").pop() ?? "").toLowerCase();

export const isImageAsset = (fileName: string) => ["png", "jpg", "jpeg", "webp", "gif"].includes(assetExtension(fileName));

export const isVideoAsset = (fileName: string) => ["mp4", "webm", "mov", "mkv", "avi"].includes(assetExtension(fileName));

export const isPdfAsset = (fileName: string) => assetExtension(fileName) === "pdf";

/** A readable name for a lesson payload — the file name or the link itself. */
export const lessonContentLabel = (lessonType: LmsLessonType, content: string) => {
  const value = String(content || "").trim();
  if (!value) return "No content yet";
  if (isAssetRef(value)) return assetFileName(value);
  // A document lesson is stored as rich text: show a plain excerpt of it,
  // never the raw markup.
  const text = lessonType === "Text" ? lessonPlainText(value) : value;
  if (!text) return "No content yet";
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
};

/**
 * A link that can be played in place. Video hosts are embedded, anything else
 * is an ordinary link that opens in a new tab.
 */
export const embedUrl = (value: string): string | null => {
  const url = String(value || "").trim();
  if (!isHttpLink(url)) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
      const id = host === "youtu.be" ? parsed.pathname.slice(1) : parsed.searchParams.get("v");
      return id ? `https://www.youtube.com/embed/${id}` : null;
    }
    if (host === "youtube-nocookie.com") {
      const id = parsed.pathname.split("/").filter(Boolean).pop();
      return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (host === "vimeo.com") {
      const id = parsed.pathname.split("/").filter(Boolean).pop();
      return id && /^\d+$/.test(id) ? `https://player.vimeo.com/video/${id}` : null;
    }
    return null;
  } catch {
    return null;
  }
};

/* ------------------------------------------------------------ html safety */

const ALLOWED_TAGS = new Set([
  "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "b", "strong", "i", "em",
  "u", "s", "span", "div", "a", "img", "blockquote", "pre", "code", "figure", "figcaption",
  "sup", "sub", "table", "thead", "tbody", "tr", "th", "td", "small", "mark",
]);

const ALLOWED_ATTRS = new Set(["href", "src", "alt", "title", "target", "rel", "colspan", "rowspan", "class"]);

const DANGEROUS_BLOCKS = /<\s*(script|style|iframe|object|embed|form|noscript|template)\b[\s\S]*?<\s*\/\s*\1\s*>/gi;
const DANGEROUS_TAGS = /<\s*\/?\s*(script|style|iframe|object|embed|form|noscript|template|link|meta|base)\b[^>]*>/gi;

/**
 * Lesson documents are written by staff in the rich text editor, but they are
 * stored as HTML and later rendered in the teacher's preview and on the
 * student surface. The markup is therefore reduced to a known safe set:
 * unknown elements are dropped, event handlers never survive and a link may
 * only point at the web or at a file on this server.
 */
export function sanitizeLessonHtml(html: string): string {
  let out = String(html || "");
  out = out.replace(DANGEROUS_BLOCKS, "").replace(DANGEROUS_TAGS, "");
  out = out.replace(/<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)\s*>/g,
    (_full, close: string, tag: string, rawAttrs: string, selfClose: string) => {
      const name = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(name)) return "";
      if (close) return `</${name}>`;
      const kept: string[] = [];
      for (const match of rawAttrs.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/g)) {
        const attr = match[1].toLowerCase();
        if (!ALLOWED_ATTRS.has(attr)) continue;
        const value = match[2].replace(/^["']|["']$/g, "").trim();
        if (attr === "href" || attr === "src") {
          if (/^\s*(javascript|data|vbscript):/i.test(value)) continue;
          if (attr === "href" && !/^https?:\/\//i.test(value) && !value.startsWith("/")) continue;
        }
        kept.push(`${attr}="${value.replace(/"/g, "&quot;")}"`);
      }
      if (kept.includes('target="_blank"') && !kept.some((item) => item.startsWith("rel="))) {
        kept.push('rel="noopener noreferrer"');
      }
      return `<${name}${kept.length ? ` ${kept.join(" ")}` : ""}${selfClose ? " /" : ""}>`;
    });
  return out;
}

/** The plain reading of a document lesson — used for previews and summaries. */
export const lessonPlainText = (html: string) =>
  String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
