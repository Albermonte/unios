import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

export async function openOcr() {
  if (!process.env.PANEL_OCR_DIR) throw new Error('Set PANEL_OCR_DIR to the local Tesseract installation');
  const load = createRequire(join(resolve(process.env.PANEL_OCR_DIR), 'package.json'));
  const { createWorker, PSM } = load('tesseract.js');
  const { langPath } = load('@tesseract.js-data/eng');
  const worker = await createWorker('eng', 1, { langPath, cacheMethod: 'none' });
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  return {
    async wordIn(png, left, top, right, bottom) {
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      const x = Math.round(left * width), y = Math.round(top * height);
      const rectangle = { left: x, top: y, width: Math.round(right * width) - x, height: Math.round(bottom * height) - y };
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_WORD });
      try {
        const { data } = await worker.recognize(png, { rectangle }, { blocks: true });
        const word = data.blocks?.[0]?.paragraphs[0]?.lines[0]?.words[0];
        if (!word) return null;
        const { x0, x1, y0, y1 } = word.bbox;
        return { text: word.text.trim(), x: (x0 + x1) / (2 * width), y: (y0 + y1) / (2 * height) };
      } finally { await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT }); }
    },
    async labels(png) {
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      const { data } = await worker.recognize(png, {}, { blocks: true });
      const labels = [];
      for (const block of data.blocks ?? []) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
        for (const item of line.words.length > 1 ? [line, ...line.words] : line.words) {
          const { x0, x1, y0, y1 } = item.bbox;
          labels.push({ text: item.text.trim(), x: (x0 + x1) / (2 * width), y: (y0 + y1) / (2 * height) });
        }
      }
      return labels;
    },
    close: () => worker.terminate(),
  };
}
