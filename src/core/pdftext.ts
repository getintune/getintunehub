/**
 * Text from a PDF, line by line, read on this computer with Mozilla's pdf.js (nothing is sent anywhere).
 * Words on the same line (same height on the page) are joined left to right, so a table row reads as one line.
 */
export async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 }).promise;
  const out: string[] = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 20); n++) {
      const page = await doc.getPage(n);
      const items = (await page.getTextContent()).items as { str: string; transform: number[] }[];
      const rows = new Map<number, { x: number; s: string }[]>();
      for (const it of items) {
        if (!it.str?.trim()) continue;
        const y = Math.round(it.transform[5] / 3) * 3;
        (rows.get(y) ?? rows.set(y, []).get(y)!).push({ x: it.transform[4], s: it.str.trim() });
      }
      for (const y of [...rows.keys()].sort((a, b) => b - a)) out.push(rows.get(y)!.sort((a, b) => a.x - b.x).map((w) => w.s).join("  "));
    }
  } finally {
    await doc.destroy();
  }
  return out;
}
