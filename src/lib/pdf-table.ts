/**
 * Minimal dependency-free PDF writer for tabular reports (Fee Types export).
 * Produces a printable A4-landscape PDF using the built-in Helvetica font, so
 * the file opens in any reader without embedding assets. Only Latin-1 text is
 * preserved; other characters fall back to "?".
 */

export type PdfTable = {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: (string | number)[][];
};

const PAGE_WIDTH = 842; // A4 landscape (points)
const PAGE_HEIGHT = 595;
const MARGIN = 40;
const LINE_HEIGHT = 16;
const ROWS_PER_PAGE = 30;

/** Strips anything PDF text strings can't hold, then escapes delimiters. */
const pdfText = (value: string | number) =>
  String(value ?? "")
    .replace(/[^\u0020-\u007E\u00A0-\u00FF]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");

/** Fixed-width layout so columns stay aligned in the PDF's Helvetica font. */
const pad = (value: string | number, width: number) => {
  const text = String(value ?? "");
  return text.length > width ? `${text.slice(0, Math.max(0, width - 1))}...` : text.padEnd(width);
};

function pageContent(lines: { text: string; bold?: boolean; size?: number; gap?: number }[]): string {
  let y = PAGE_HEIGHT - MARGIN;
  const ops: string[] = ["BT"];
  for (const line of lines) {
    y -= line.gap ?? LINE_HEIGHT;
    const size = line.size ?? 9;
    ops.push(`/${line.bold ? "F2" : "F1"} ${size} Tf`, `1 0 0 1 ${MARGIN} ${y} Tm`, `(${pdfText(line.text)}) Tj`);
  }
  ops.push("ET");
  return ops.join("\n");
}

/** Renders the table as a printable PDF document (one page per 30 rows). */
export function buildPdf({ title, subtitle, columns, rows }: PdfTable): string {
  const widths = columns.map((column, index) =>
    Math.max(6, Math.floor(Math.max(column.length, ...rows.map((row) => String(row[index] ?? "").length)) * 5.6)),
  );

  const header = columns.map((column, index) => pad(column.toUpperCase(), Math.floor(widths[index] / 5.6))).join("  ");
  const body = rows.map((row) =>
    row
      .map((cell, index) => pad(cell, Math.floor(widths[index] / 5.6)))
      .join("  ")
      .slice(0, 128),
  );

  const chunks: string[][] = [];
  for (let i = 0; i < body.length; i += ROWS_PER_PAGE) chunks.push(body.slice(i, i + ROWS_PER_PAGE));
  if (!chunks.length) chunks.push(["No records found."]);

  const pages = chunks.map((chunk, pageIndex) =>
    pageContent([
      ...(pageIndex === 0
        ? [
            { text: title, bold: true, size: 14, gap: 0 },
            { text: subtitle ?? "", size: 9, gap: 14 },
          ]
        : []),
      { text: header, bold: true, size: 9, gap: pageIndex === 0 ? 20 : 0 },
      { text: "-".repeat(Math.min(120, header.length || 60)), size: 9, gap: 13 },
      ...chunk.map((text) => ({ text, size: 9 })),
      { text: `Page ${pageIndex + 1} of ${chunks.length}`, size: 8, gap: 24 },
    ]),
  );

  // Object graph: 1=catalog, 2=pages, 3=regular font, then page/content pairs,
  // and the bold font last (id 3 + 2 * pageCount).
  const objects: string[] = [];
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ");

  objects.push(`<< /Type /Catalog /Pages 2 0 R >>`);
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);
  pages.forEach((content, index) => {
    const pageId = 4 + index * 2;
    const contentId = pageId + 1;
    const boldId = 3 + pages.length * 2;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 ${boldId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>`);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body2, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body2}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((offset) => {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return pdf;
}
