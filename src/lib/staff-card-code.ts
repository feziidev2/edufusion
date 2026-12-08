export const staffCardCode = (cardId: string) => `EFSTAFF:${cardId}`;
export const staffBarcodeCode = (hex: string) => `EFSTF-${hex.toUpperCase()}`;

export const parseStaffCardCode = (value: unknown) => {
  const match = typeof value === "string" ? value.trim().match(/^EFSTAFF:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i) : null;
  return match?.[1].toLowerCase() || null;
};

export const parseStaffBarcodeCode = (value: unknown) => {
  const match = typeof value === "string" ? value.trim().match(/^EFSTF-([0-9A-F]{12})$/i) : null;
  return match ? staffBarcodeCode(match[1]) : null;
};
