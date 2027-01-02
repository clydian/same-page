import { PDFDocument } from "pdf-lib";

// One document per export. The caller waits for each append before sending
// another PDF. No session, cache, or network access belongs in this worker.
const merged = PDFDocument.create();
self.onmessage = async ({ data }: MessageEvent<ArrayBuffer | null>) => {
  try {
    const output = await merged;
    if (data === null) {
      const bytes = await output.save({ objectsPerTick: Infinity });
      self.postMessage(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
      return;
    }
    const pdf = await PDFDocument.load(data);
    if (!pdf.getPageCount()) throw new Error("folder_export_empty");
    for (const page of await output.copyPages(pdf, pdf.getPageIndices())) output.addPage(page);
    self.postMessage(true);
  } catch {
    self.postMessage(false);
  }
};
self.postMessage(true);
