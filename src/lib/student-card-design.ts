export const CARD_WIDTH = 856;
export const CARD_HEIGHT = 540;
export const MAX_CARD_IMAGE_BYTES = 21 * 1024 * 1024;

export const CARD_FIELDS = ["school", "name", "admission", "className", "campus", "session", "expiry", "photo", "qr"] as const;
export type CardField = (typeof CARD_FIELDS)[number];
export type CardElement = { x: number; y: number; size: number; visible: boolean };
export type CardDesignLayout = {
  canvasWidth: number;
  canvasHeight: number;
  photoShape: "rect" | "circle";
  backgroundColor: string;
  accentColor: string;
  textColor: string;
  fields: Record<CardField, CardElement>;
};

export const defaultCardDesign: CardDesignLayout = {
  canvasWidth: CARD_WIDTH,
  canvasHeight: CARD_HEIGHT,
  photoShape: "rect",
  backgroundColor: "#f8fbfc",
  accentColor: "#078f87",
  textColor: "#12253b",
  fields: {
    school: { x: 54, y: 76, size: 44, visible: true },
    name: { x: 300, y: 178, size: 48, visible: true },
    admission: { x: 300, y: 246, size: 28, visible: true },
    className: { x: 300, y: 296, size: 28, visible: true },
    campus: { x: 300, y: 346, size: 28, visible: true },
    session: { x: 300, y: 396, size: 28, visible: true },
    expiry: { x: 54, y: 495, size: 24, visible: true },
    photo: { x: 54, y: 168, size: 196, visible: true },
    qr: { x: 690, y: 344, size: 112, visible: true },
  },
};

const hex = (value: unknown, fallback: string) =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
const number = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export function normalizeCardDesign(value: unknown): CardDesignLayout {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const portrait = row.canvasWidth === CARD_HEIGHT && row.canvasHeight === CARD_WIDTH;
  const canvasWidth = portrait ? CARD_HEIGHT : CARD_WIDTH;
  const canvasHeight = portrait ? CARD_WIDTH : CARD_HEIGHT;
  const inputFields = row.fields && typeof row.fields === "object" ? row.fields as Record<string, unknown> : {};
  const fields = {} as Record<CardField, CardElement>;
  for (const key of CARD_FIELDS) {
    const input = inputFields[key] && typeof inputFields[key] === "object" ? inputFields[key] as Record<string, unknown> : {};
    const fallback = defaultCardDesign.fields[key];
    fields[key] = {
      x: number(input.x, 0, canvasWidth, fallback.x),
      y: number(input.y, 0, canvasHeight, fallback.y),
      size: number(input.size, 14, key === "photo" || key === "qr" ? 300 : 72, fallback.size),
      visible: typeof input.visible === "boolean" ? input.visible : fallback.visible,
    };
  }
  return {
    canvasWidth,
    canvasHeight,
    photoShape: row.photoShape === "circle" ? "circle" : "rect",
    backgroundColor: hex(row.backgroundColor, defaultCardDesign.backgroundColor),
    accentColor: hex(row.accentColor, defaultCardDesign.accentColor),
    textColor: hex(row.textColor, defaultCardDesign.textColor),
    fields,
  };
}

export function cardFieldText(value: string, field: CardElement, canvasWidth = CARD_WIDTH): string {
  const maxCharacters = Math.max(4, Math.floor((canvasWidth - field.x - 12) / Math.max(1, field.size * 0.56)));
  return value.length > maxCharacters ? `${value.slice(0, Math.max(1, maxCharacters - 3))}...` : value;
}
