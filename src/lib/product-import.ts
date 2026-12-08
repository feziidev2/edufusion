export const MAX_IMPORT_ROWS = 2000;
export const IMPORT_UNITS = ["pcs", "box", "pack", "dozen", "kg", "litre", "set"];

export const PRODUCT_COLUMNS = [
  { key: "sku", label: "SKU / Barcode", required: true, aliases: ["sku", "barcode", "skubarcode"] },
  { key: "name", label: "Name", required: true, aliases: ["name", "productname"] },
  { key: "category", label: "Category", required: true, aliases: ["category"] },
  { key: "unit", label: "Unit", required: true, aliases: ["unit"] },
  { key: "cost", label: "Cost Price", required: false, aliases: ["cost", "costprice"] },
  { key: "sellingPrice", label: "Selling Price", required: true, aliases: ["sellingprice", "price"] },
  { key: "stock", label: "Opening Stock", required: true, aliases: ["stock", "openingstock"] },
  { key: "store", label: "Store", required: true, aliases: ["store", "campus", "storecampus"] },
  { key: "reorderLevel", label: "Reorder Level", required: false, aliases: ["reorder", "reorderlevel"] },
  { key: "supplier", label: "Supplier", required: false, aliases: ["supplier"] },
] as const;

export type ProductColumn = typeof PRODUCT_COLUMNS[number]["key"];
export type ImportMode = "skip" | "update";
export type ImportInput = Partial<Record<ProductColumn, string | number>> & { row?: number };
export type ImportOptions = {
  stores: string[];
  categories: string[];
  units: string[];
  existingProducts: { sku: string; category: string }[];
};
type InputValues = Record<ProductColumn, string>;
type NumericKey = "cost" | "sellingPrice" | "stock" | "reorderLevel";
type ImportValues = Omit<InputValues, NumericKey> & Record<NumericKey, number>;
type ImportStatus = "new" | "update" | "skip" | "invalid";

export type ReviewedRow = {
  row: number;
  input: InputValues;
  values?: ImportValues;
  status: ImportStatus;
  note: string;
};

export const skuKey = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const fieldText = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";

export function reviewProductImport(rows: ImportInput[], options: ImportOptions, mode: ImportMode): ReviewedRow[] {
  const categoryNames = new Map(options.categories.map((name) => [name.toLowerCase(), name]));
  const stores = new Map(options.stores.map((name) => [name.toLowerCase(), name]));
  const units = new Map(options.units.map((unit) => [unit.toLowerCase(), unit]));
  const existing = new Map(options.existingProducts.map(({ sku, category }) => [skuKey(sku), category]));
  const seen = new Map<string, number>();
  return rows.map((entry, index) => {
    const row = Number.isSafeInteger(entry?.row) && entry.row! > 0 ? entry.row! : index + 1;
    const input = Object.fromEntries(PRODUCT_COLUMNS.map(({ key }) => [key, fieldText(entry?.[key])])) as InputValues;
    const fail = (note: string): ReviewedRow => ({ row, input, status: "invalid", note });
    const { sku, name, category, unit, store, supplier } = input;
    if (!sku) return fail("SKU / Barcode is required.");
    if (sku.length > 40) return fail("SKU / Barcode is limited to 40 characters.");
    const normalizedSku = skuKey(sku);
    const prior = seen.get(normalizedSku);
    if (prior !== undefined) return fail("Duplicate SKU in this file (also row " + prior + ").");
    seen.set(normalizedSku, row);
    const existingCategory = existing.get(normalizedSku);
    if (existingCategory !== undefined && mode === "skip") {
      return { row, input, status: "skip", note: "Existing SKU. This row will be skipped." };
    }
    if (!name || !category || !unit || !store) return fail("Name, category, unit and store are required.");
    if (name.length > 120 || category.length > 60 || unit.length > 20 || store.length > 100 || supplier.length > 120) {
      return fail("A text value exceeds the field’s character limit.");
    }
    const canonicalStore = stores.get(store.toLowerCase());
    const canonicalUnit = units.get(unit.toLowerCase());
    const canonicalCategory = categoryNames.get(category.toLowerCase());
    if (!canonicalStore) return fail("Choose an active store from the catalogue.");
    if (!canonicalUnit) return fail("Choose a unit from the catalogue.");
    if (!canonicalCategory && category !== existingCategory) return fail("Choose an active category from the catalogue.");

    const numbers = { cost: 0, sellingPrice: 0, stock: 0, reorderLevel: 0 };
    for (const key of ["cost", "sellingPrice", "stock", "reorderLevel"] as const) {
      const raw = input[key];
      const optional = key === "cost" || key === "reorderLevel";
      const integer = key === "stock" || key === "reorderLevel";
      const value = Number(raw);
      if (optional && !raw) continue;
      const label = PRODUCT_COLUMNS.find((column) => column.key === key)!.label;
      const numericPattern = integer ? /^\d+(?:\.0+)?$/ : /^(?:\d+(?:\.\d+)?|\.\d+)$/;
      if (!numericPattern.test(raw) || !Number.isFinite(value) || value > (integer ? 2_147_483_647 : 9_999_999_999.99)) {
        return fail(label + (integer ? " must be a whole number zero or greater." : " must be a valid amount zero or greater."));
      }
      numbers[key] = integer ? value : Math.round((value + Number.EPSILON) * 100) / 100;
    }
    return {
      row, input,
      values: { ...input, ...numbers, category: canonicalCategory ?? category, store: canonicalStore, unit: canonicalUnit },
      status: existingCategory !== undefined ? "update" : "new",
      note: existingCategory !== undefined ? "Update product details. Stock quantities stay the same." : "Create product and record its opening stock.",
    };
  });
}

export type ImportSheetRow = { row: number; cells: string[] };

export function parseProductCsv(raw: string): ImportSheetRow[] {
  const rows: ImportSheetRow[] = [];
  let cells: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let row = 1;
  const source = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  function endField() {
    cells.push(field.trim());
    field = "";
    closedQuote = false;
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') { quoted = false; closedQuote = true; }
      else field += char;
    } else if (char === "," || char === "\n") {
      endField();
      if (char === "\n") {
        if (cells.some(Boolean)) rows.push({ row, cells });
        cells = [];
        row = line + 1;
      }
    } else if (char === '"' && !field.trim() && !closedQuote) {
      field = "";
      quoted = true;
    } else if (char === '"' || (closedQuote && char.trim())) {
      throw new Error("Check the quoted fields on line " + line + ".");
    } else field += char;
    if (char === "\n") line++;
  }
  if (quoted) throw new Error("An opening quote has no closing quote on row " + row + ".");
  endField();
  if (cells.some(Boolean)) rows.push({ row, cells });
  return rows;
}
