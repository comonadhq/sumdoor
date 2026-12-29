import { PDFDocument, PDFName } from "@cantoo/pdf-lib";

export async function receiptPdf(label = "Receipt", size?: number) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setAuthor("PRIVATE-AUTHOR");
  const xmp = doc.context.register(
    doc.context.stream("<x:xmpmeta>PRIVATE-XMP</x:xmpmeta>", { Type: "Metadata", Subtype: "XML" }),
  );
  doc.catalog.set(PDFName.of("Metadata"), xmp);
  for (const number of [1, 2]) {
    const page = doc.addPage();
    page.node.set(PDFName.of("Metadata"), xmp);
    page.drawText(label + number);
  }
  const raw = Buffer.from(await doc.save());
  if (!size) return raw;
  const end = raw.lastIndexOf("%%EOF");
  return Buffer.concat([
    raw.subarray(0, end),
    Buffer.alloc(size - raw.length, 32),
    raw.subarray(end),
  ]);
}
