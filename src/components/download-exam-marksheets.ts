import styles from "./exam-print-marksheets-view.module.css";

export async function downloadMarksheets(area: HTMLElement, filename: string, signal: AbortSignal) {
  const [{ default: html2canvas }, { PDFDocument, PageSizes }] = await Promise.all([
    import("@html2canvas/html2canvas"), import("pdf-lib"),
  ]);
  const pdf = await PDFDocument.create();
  const capture = document.createElement("div");
  capture.className = styles.capture;
  document.body.append(capture);
  try {
    for (const sheet of Array.from(area.children)) {
      if (signal.aborted) return;
      capture.replaceChildren(sheet.cloneNode(true));
      await Promise.all(Array.from(capture.querySelectorAll("img"), (image) => image.decode().catch(() => undefined)));
      const canvas = await html2canvas(capture, { scale: 2, backgroundColor: "#ffffff", logging: false, imageTimeout: 1500 });
      const artwork = await pdf.embedPng(canvas.toDataURL("image/png"));
      const page = pdf.addPage(PageSizes.A4);
      const { width, height } = page.getSize();
      const fit = Math.min((width - 58) / artwork.width, (height - 58) / artwork.height);
      const imageWidth = artwork.width * fit;
      const imageHeight = artwork.height * fit;
      page.drawImage(artwork, { x: (width - imageWidth) / 2, y: height - 29 - imageHeight, width: imageWidth, height: imageHeight });
      canvas.width = 0;
      canvas.height = 0;
    }
    const bytes = await pdf.save();
    if (signal.aborted) return;
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } finally {
    capture.remove();
  }
}
