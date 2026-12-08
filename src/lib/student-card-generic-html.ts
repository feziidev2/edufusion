import { CARD_HEIGHT, CARD_WIDTH, defaultCardDesign, normalizeCardDesign, type CardDesignLayout } from "@/lib/student-card-design";
import html2canvas from "@html2canvas/html2canvas";

const MAX_SIDE = 1600;

function safeSource(content: string) {
  return content
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<\/?(?:iframe|object|embed|form|video|audio)\b[^>]*>/gi, "")
    .replace(/<link\b[^>]*>/gi, "")
    .replace(/<img\b[^>]*>/gi, (tag) => /\bsrc\s*=\s*["']?data:image\/(?:png|jpeg);base64,/i.test(tag) ? tag : "<span data-card-image-placeholder></span>");
}

function sanitizeTree(root: Element) {
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (/^on/i.test(name) || name.endsWith("href") || ["srcset", "formaction"].includes(name)) element.removeAttribute(attribute.name);
      if (name === "style") element.setAttribute("style", attribute.value.replace(/url\s*\([^)]*\)/gi, "none"));
      if (name === "src" && (element.tagName !== "IMG" || !/^data:image\/(?:png|jpeg);base64,/i.test(attribute.value))) element.removeAttribute(attribute.name);
    }
    if (["SCRIPT", "IFRAME", "OBJECT", "EMBED", "FORM", "LINK", "BASE", "META", "VIDEO", "AUDIO", "SOURCE", "PICTURE"].includes(element.tagName)) element.remove();
  }
}

function sizeFromCss(css: string) {
  const rule = css.match(/\.id-card\s*\{([^}]*)\}/i)?.[1] || "";
  const width = Number(rule.match(/(?:^|;)\s*width\s*:\s*(\d+)px/i)?.[1]);
  const height = Number(rule.match(/(?:^|;)\s*height\s*:\s*(\d+)px/i)?.[1]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 200 || height < 200 || width > MAX_SIDE || height > MAX_SIDE)
    throw new Error("Could not read card size. Define .id-card width and height in px.");
  return { width, height };
}

async function rasterize(card: HTMLElement, outputWidth: number, outputHeight: number, filename: string) {
  try {
    const artwork = await html2canvas(card, { backgroundColor: "#ffffff", allowTaint: false, useCORS: false, foreignObjectRendering: false, logging: false, imageTimeout: 1000, scale: 1 });
    const canvas = document.createElement("canvas");
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable.");
    context.drawImage(artwork, 0, 0, outputWidth, outputHeight);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Card artwork could not be converted to PNG.");
    return new File([blob], filename, { type: "image/png" });
  } catch (cause) {
    throw new Error(`This HTML artwork could not be rendered: ${cause instanceof Error ? cause.message : "unknown image error"}`);
  }
}

export async function convertGenericCardHtml(file: File, content: string) {
  const source = new DOMParser().parseFromString(safeSource(content), "text/html");
  sanitizeTree(source.documentElement);
  const sourceCards = Array.from(source.querySelectorAll(".id-card"));
  if (!sourceCards.length || sourceCards.length > 2)
    throw new Error("HTML must contain one front .id-card and optionally one back .id-card.");
  const css = Array.from(source.querySelectorAll("style")).map((element) => element.textContent || "").join("\n")
    .replace(/@import[^;]+;/gi, "")
    .replace(/url\s*\([^)]*\)/gi, "none");
  const { width, height } = sizeFromCss(css);
  for (const element of Array.from(source.querySelectorAll("style"))) element.textContent = css;
  const portrait = height > width;
  const canvasWidth = portrait ? CARD_HEIGHT : CARD_WIDTH;
  const canvasHeight = portrait ? CARD_WIDTH : CARD_HEIGHT;
  const iframe = document.createElement("iframe");
  iframe.sandbox.add("allow-same-origin");
  iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${Math.max(900, width * 3)}px;height:${Math.max(900, height * 2)}px;border:0;pointer-events:none`;
  const loaded = new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("HTML preview timed out.")), 8000);
    iframe.onload = () => { window.clearTimeout(timer); resolve(); };
    iframe.onerror = () => { window.clearTimeout(timer); reject(new Error("HTML preview could not load.")); };
  });
  iframe.srcdoc = `<!doctype html>${source.documentElement.outerHTML}`;
  document.body.appendChild(iframe);
  try {
    await loaded;
    const cards = Array.from(iframe.contentDocument?.querySelectorAll<HTMLElement>(".id-card") || []);
    if (cards.length !== sourceCards.length) throw new Error("HTML card artwork could not be loaded.");
    const front = cards[0];
    for (const row of Array.from(front.querySelectorAll(".detail-row"))) {
      if (/date of birth/i.test(row.querySelector(".detail-label")?.textContent || "")) row.remove();
      if (/student\s*(?:id|number)/i.test(row.querySelector(".detail-label")?.textContent || "")) {
        const label = row.querySelector(".detail-label");
        if (label) label.textContent = "";
      }
    }
    for (const selector of [".student-name", ".detail-value", ".profile-container img", "[data-card-image-placeholder]"]) {
      for (const element of Array.from(front.querySelectorAll(selector))) {
        if (selector.includes("img") || selector.includes("placeholder")) element.remove();
        else element.textContent = "";
      }
    }
    const background = await rasterize(front, canvasWidth, canvasHeight, "imported-html-front.png");
    const backBackground = cards[1] ? await rasterize(cards[1], canvasWidth, canvasHeight, "imported-html-back.png") : null;
    const fields: CardDesignLayout["fields"] = portrait ? {
      school: { x: 30, y: 55, size: 28, visible: false },
      name: { x: 95, y: 320, size: 27, visible: true },
      admission: { x: 250, y: 405, size: 17, visible: true },
      className: { x: 250, y: 455, size: 17, visible: true },
      campus: { x: 30, y: 680, size: 18, visible: false },
      session: { x: 30, y: 710, size: 18, visible: false },
      expiry: { x: 30, y: 740, size: 18, visible: false },
      photo: { x: 190, y: 140, size: 160, visible: true },
      qr: { x: 390, y: 550, size: 100, visible: true },
    } : defaultCardDesign.fields;
    return {
      name: file.name.replace(/\.html?$/i, "").slice(0, 100) || "Imported HTML design",
      campus: "",
      layout: normalizeCardDesign({ canvasWidth, canvasHeight, photoShape: portrait ? "circle" : "rect", backgroundColor: "#ffffff", accentColor: "#e60000", textColor: "#111111", fields }),
      background,
      backBackground,
      notice: backBackground ? "Front and back artwork imported. Review sample text on the back before printing." : "HTML artwork imported. Adjust the live fields before saving.",
    };
  } finally {
    iframe.remove();
  }
}
