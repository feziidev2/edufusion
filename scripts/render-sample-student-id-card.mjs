import fs from "node:fs/promises";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";

const pdf = await PDFDocument.create();
const regular = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
const page = pdf.addPage([595.28, 841.89]);

for (let index = 0; index < 8; index += 1) {
  const column = index % 2;
  const row = Math.floor(index / 2);
  const x = 28 + column * 270;
  const y = 841.89 - (25 + (row + 1) * 195);
  const width = 255;
  const height = 175;
  page.drawRectangle({ x, y, width, height, color: rgb(1, 1, 1), borderColor: rgb(0.75, 0.8, 0.85), borderWidth: 1 });
  page.drawRectangle({ x, y: y + height - 38, width, height: 38, color: rgb(0.12, 0.35, 0.75) });
  page.drawText("EduFusion Suite", { x: x + 12, y: y + height - 23, size: 13, font: bold, color: rgb(1, 1, 1) });
  page.drawText("STUDENT ID CARD", { x: x + width - 92, y: y + height - 22, size: 7, font: regular, color: rgb(1, 1, 1) });
  page.drawRectangle({ x: x + 12, y: y + 52, width: 62, height: 75, color: rgb(0.92, 0.94, 0.96) });
  page.drawText("AS", { x: x + 29, y: y + 82, size: 19, font: bold, color: rgb(0.35, 0.4, 0.48) });
  page.drawText("Aarav Sharma", { x: x + 84, y: y + 111, size: 12, font: bold, color: rgb(0.06, 0.09, 0.16) });
  page.drawText("Admission: EF2026001", { x: x + 84, y: y + 92, size: 8, font: regular });
  page.drawText("Class: Grade 6  Section: A", { x: x + 84, y: y + 76, size: 8, font: regular });
  page.drawText("Session: 2026 - 2027", { x: x + 84, y: y + 60, size: 8, font: regular });
  page.drawText("Expires: 2027-10-16", { x: x + 84, y: y + 44, size: 8, font: regular });
  const qr = await QRCode.toDataURL(`EFCARD:00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, { width: 140, margin: 0 });
  const qrImage = await pdf.embedPng(Buffer.from(qr.split(",")[1], "base64"));
  page.drawImage(qrImage, { x: x + width - 49, y: y + 4, width: 42, height: 42 });
  page.drawText(`CARD ${index + 1}`, { x: x + 10, y: y + 14, size: 6, font: regular, color: rgb(0.35, 0.4, 0.48) });
}

await fs.mkdir("output/pdf", { recursive: true });
await fs.writeFile("output/pdf/student-id-card-layout-sample.pdf", await pdf.save());
