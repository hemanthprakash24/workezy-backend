import type {
  DocumentChunk,
  PdfTextItem,
  StructuredDocument,
  StructuredDocumentPage,
} from '../types/canonicalResume.js';

export const MAX_DOCUMENT_PAGES = 40;
export const MAX_DOCUMENT_CHARS = 120_000;
export const DEFAULT_SINGLE_PASS_MAX_CHARS = 24_000;
export const DEFAULT_CHUNK_OVERLAP_CHARS = 600;

export class DocumentLimitError extends Error {
  public code: string;
  public statusCode: number;

  constructor(code: string, message: string, statusCode = 422) {
    super(message);
    this.name = 'DocumentLimitError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const STANDALONE_PAGE_NUMBER_RX = /^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?$/i;

/**
 * Strips isolated header/footer page numbers so page numbers remain document
 * metadata and never leak into skills or responsibilities.
 */
export function stripPageNumberLines(
  lines: Array<{ text: string; y: number }>,
  pageHeight: number
): string[] {
  const topBand = pageHeight * 0.92;
  const bottomBand = pageHeight * 0.08;
  return lines
    .filter(({ text, y }) => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      const inMargin = pageHeight > 0 && (y >= topBand || y <= bottomBand);
      if (inMargin && STANDALONE_PAGE_NUMBER_RX.test(trimmed)) return false;
      if (/^page\s+\d+\s*(?:of\s*\d+)?$/i.test(trimmed)) return false;
      return true;
    })
    .map((l) => l.text);
}

/**
 * Groups PDF text items on the same horizontal baseline into ordered text lines.
 */
function reconstructColumnLines(items: PdfTextItem[]): Array<{ text: string; y: number }> {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => {
    const dy = b.y - a.y;
    if (Math.abs(dy) > Math.max(3, Math.min(a.height, b.height) * 0.55)) {
      return dy;
    }
    return a.x - b.x;
  });

  const lines: Array<{ text: string; y: number; right: number; height: number }> = [];
  for (const item of sorted) {
    if (!item.str) continue;
    const last = lines[lines.length - 1];
    const tol = Math.max(4, (item.height || 10) * 0.65);
    if (last && Math.abs(item.y - last.y) <= tol) {
      const gap = item.x - last.right;
      const wideSpace = item.str === ' ' && item.width > Math.max(10, item.height || 10);
      if (wideSpace) {
        if (!last.text.endsWith('\t')) last.text += '\t';
      } else {
        if (gap > Math.max(10, item.height || 10) && !last.text.endsWith('\t')) {
          last.text += '\t';
        } else if (gap > 1 && !/\s$/.test(last.text) && !/^\s/.test(item.str)) {
          last.text += ' ';
        }
        last.text += item.str;
      }
      last.right = Math.max(last.right, item.x + item.width);
    } else {
      const str = item.str.trimEnd();
      if (!str && item.str !== ' ') continue;
      lines.push({
        text: item.str,
        y: item.y,
        right: item.x + item.width,
        height: item.height || 10,
      });
    }
  }

  return lines
    .map((l) => ({ text: l.text.replace(/[ \t]+$/g, ''), y: l.y }))
    .filter((l) => l.text.trim().length > 0);
}

/**
 * Detects a two-column layout on a page by scanning for a vertical whitespace
 * gutter in the middle 30%–65% of the page width where both sides have dense
 * overlapping Y-coordinate lines.
 */
export function reconstructPageItems(
  rawItems: PdfTextItem[],
  pageWidth = 612,
  pageHeight = 792
): { text: string; layoutType: 'single_column' | 'multi_column' } {
  const nonEmpty = rawItems.filter((it) => it.str && it.str.trim().length > 0);
  if (nonEmpty.length === 0) {
    return { text: '', layoutType: 'single_column' };
  }

  const effectiveWidth = Math.max(
    pageWidth || 0,
    ...nonEmpty.map((it) => it.x + it.width)
  );
  const effectiveHeight = Math.max(
    pageHeight || 0,
    ...nonEmpty.map((it) => it.y + (it.height || 12))
  );

  // Search candidate vertical gutter positions between 28% and 62% of page width
  let bestSplitX: number | null = null;
  let bestScore = 0;

  for (let frac = 0.28; frac <= 0.62; frac += 0.02) {
    const splitX = effectiveWidth * frac;
    const gutterHalf = Math.max(8, effectiveWidth * 0.015);
    let crossing = 0;
    const leftYs: number[] = [];
    const rightYs: number[] = [];

    for (const it of nonEmpty) {
      const start = it.x;
      const end = it.x + it.width;
      if (start < splitX - gutterHalf && end > splitX + gutterHalf) {
        crossing++;
      } else if (end <= splitX + gutterHalf) {
        leftYs.push(Math.round(it.y / 6) * 6);
      } else {
        rightYs.push(Math.round(it.y / 6) * 6);
      }
    }

    const leftUnique = new Set(leftYs);
    const rightUnique = new Set(rightYs);
    let overlappingRows = 0;
    for (const y of leftUnique) {
      if (rightUnique.has(y) || rightUnique.has(y + 6) || rightUnique.has(y - 6)) {
        overlappingRows++;
      }
    }

    // Require strong column separation: >= 5 overlapping Y rows and very few gutter-crossing spans
    if (
      overlappingRows >= 5 &&
      leftUnique.size >= 5 &&
      rightUnique.size >= 5 &&
      crossing <= Math.max(2, Math.floor(nonEmpty.length * 0.03))
    ) {
      const score = overlappingRows * 10 - crossing * 20;
      if (score > bestScore) {
        bestScore = score;
        bestSplitX = splitX;
      }
    }
  }

  if (bestSplitX === null) {
    const lines = stripPageNumberLines(reconstructColumnLines(rawItems), effectiveHeight);
    return { text: lines.join('\n').trim(), layoutType: 'single_column' };
  }

  // Preserve full-width header/footer items outside the two-column Y band
  const leftItems: PdfTextItem[] = [];
  const rightItems: PdfTextItem[] = [];
  const fullWidthItems: PdfTextItem[] = [];

  for (const it of rawItems) {
    const start = it.x;
    const end = it.x + it.width;
    if (start < bestSplitX - 10 && end > bestSplitX + 10) {
      fullWidthItems.push(it);
    } else if (end <= bestSplitX + 10) {
      leftItems.push(it);
    } else {
      rightItems.push(it);
    }
  }

  const colTopY = Math.max(
    ...leftItems.map((i) => i.y),
    ...rightItems.map((i) => i.y),
    0
  );
  const topHeaderItems = fullWidthItems.filter((i) => i.y >= colTopY - 4);
  const bottomFooterItems = fullWidthItems.filter((i) => i.y < colTopY - 4);

  const headerLines = stripPageNumberLines(reconstructColumnLines(topHeaderItems), effectiveHeight);
  const leftLines = stripPageNumberLines(reconstructColumnLines(leftItems), effectiveHeight);
  const rightLines = stripPageNumberLines(reconstructColumnLines(rightItems), effectiveHeight);
  const footerLines = stripPageNumberLines(reconstructColumnLines(bottomFooterItems), effectiveHeight);

  const combined = [...headerLines, ...leftLines, ...rightLines, ...footerLines]
    .filter((l) => l.trim().length > 0)
    .join('\n')
    .trim();

  return { text: combined, layoutType: 'multi_column' };
}

/**
 * Extracts a structured multi-page document from a PDF buffer using layout-aware
 * column detection and per-page OCR fallback for mixed text+scanned PDFs.
 */
export async function extractStructuredPdfDocument(
  fileBuffer: Buffer,
  ocrPageFn?: (doc: any, pageNumber: number) => Promise<string>
): Promise<StructuredDocument> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(fileBuffer),
    verbosity: 0,
    useSystemFonts: true,
  });
  const doc = await loadingTask.promise;

  try {
    if (doc.numPages > MAX_DOCUMENT_PAGES) {
      throw new DocumentLimitError(
        'DOCUMENT_PAGE_LIMIT_EXCEEDED',
        `Resume has ${doc.numPages} pages, which exceeds the maximum supported limit of ${MAX_DOCUMENT_PAGES} pages.`
      );
    }

    const pages: StructuredDocumentPage[] = [];
    const ocrPages: number[] = [];

    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const [, , , , x, y] = item.transform;
        items.push({
          str: item.str,
          x,
          y,
          width: item.width || 0,
          height: item.height || Math.abs(item.transform[3]) || 10,
          hasEOL: Boolean(item.hasEOL),
        });
      }

      let { text, layoutType } = reconstructPageItems(items, viewport.width, viewport.height);
      let usedOcr = false;

      // Page-level quality check: if this specific page is sparse/scanned (< 40 chars),
      // run OCR on this page even if other pages had selectable text.
      if (text.trim().length < 40 && ocrPageFn && process.env.RESUME_LOCAL_OCR !== 'false') {
        const ocrText = (await ocrPageFn(doc, i)).trim();
        if (ocrText.length > text.trim().length) {
          text = ocrText;
          usedOcr = true;
          ocrPages.push(i);
        }
      }

      page.cleanup();
      pages.push({
        pageNumber: i,
        text,
        layoutType,
        usedOcr,
        charCount: text.length,
      });
    }

    const fullText = pages
      .map((p) => p.text)
      .filter((t) => t.trim().length > 0)
      .join('\n\f\n')
      .trim();

    if (fullText.length > MAX_DOCUMENT_CHARS) {
      throw new DocumentLimitError(
        'DOCUMENT_SIZE_LIMIT_EXCEEDED',
        `Extracted resume text (${fullText.length} characters) exceeds the maximum supported limit of ${MAX_DOCUMENT_CHARS} characters.`
      );
    }

    const layoutTypes = new Set(pages.map((p) => p.layoutType));
    const layoutType: StructuredDocument['layoutType'] =
      layoutTypes.size > 1 ? 'mixed' : pages[0]?.layoutType || 'single_column';

    return {
      fullText,
      pages,
      pageCount: doc.numPages,
      totalChars: fullText.length,
      layoutType,
      ocrPages,
      truncated: false,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export function estimateTokens(text: string): number {
  return Math.ceil((text || '').length / 3.8);
}

/**
 * Splits a document into logical, context-preserving chunks at section/paragraph
 * boundaries when it exceeds the single-pass safe character budget.
 * Never silently truncates content.
 */
export function chunkDocumentForExtraction(
  docText: string,
  maxChunkChars = DEFAULT_SINGLE_PASS_MAX_CHARS,
  overlapChars = DEFAULT_CHUNK_OVERLAP_CHARS
): DocumentChunk[] {
  const clean = (docText || '').trim();
  if (!clean) return [];

  if (clean.length <= maxChunkChars) {
    const pages = clean.split('\f');
    return [
      {
        chunkIndex: 0,
        totalChunks: 1,
        text: clean.replace(/\f/g, '\n'),
        pageNumbers: pages.map((_, idx) => idx + 1),
        charCount: clean.length,
        estimatedTokens: estimateTokens(clean),
      },
    ];
  }

  // Split by form-feed page markers first so we can track pageNumbers accurately
  const rawPages = clean.split('\f');
  const taggedLines: Array<{ line: string; pageNumber: number }> = [];
  rawPages.forEach((pg, idx) => {
    for (const line of pg.split('\n')) {
      taggedLines.push({ line, pageNumber: idx + 1 });
    }
  });

  const chunks: Array<{ text: string; pageNumbers: number[] }> = [];
  let currentLines: Array<{ line: string; pageNumber: number }> = [];
  let currentLen = 0;

  const isSectionBoundary = (line: string) =>
    /^(?:[A-Z][A-Z\s&/]{3,40}|(?:Work\s+Experience|Professional\s+Experience|Experience|Projects|Education|Certifications|Skills|Summary|Achievements)\s*:?)$/i.test(
      line.trim()
    );

  for (let i = 0; i < taggedLines.length; i++) {
    const item = taggedLines[i];
    const lineLen = item.line.length + 1;

    if (currentLen + lineLen > maxChunkChars && currentLines.length > 0) {
      // Try to backtrack slightly to a clean section boundary or blank line
      let splitIdx = currentLines.length;
      for (let j = currentLines.length - 1; j >= Math.max(1, currentLines.length - 12); j--) {
        if (!currentLines[j].line.trim() || isSectionBoundary(currentLines[j].line)) {
          splitIdx = j;
          break;
        }
      }

      const emit = currentLines.slice(0, splitIdx);
      const text = emit.map((x) => x.line).join('\n').trim();
      if (text) {
        chunks.push({
          text,
          pageNumbers: [...new Set(emit.map((x) => x.pageNumber))],
        });
      }

      // Preserve overlap from the tail of emit + remaining lines
      const tail: Array<{ line: string; pageNumber: number }> = [];
      let tailLen = 0;
      for (let k = emit.length - 1; k >= 0 && tailLen < overlapChars; k--) {
        tail.unshift(emit[k]);
        tailLen += emit[k].line.length + 1;
      }
      const leftover = currentLines.slice(splitIdx);
      currentLines = [...tail, ...leftover, item];
      currentLen = currentLines.reduce((sum, x) => sum + x.line.length + 1, 0);
    } else {
      currentLines.push(item);
      currentLen += lineLen;
    }
  }

  if (currentLines.length > 0) {
    const text = currentLines.map((x) => x.line).join('\n').trim();
    if (text) {
      chunks.push({
        text,
        pageNumbers: [...new Set(currentLines.map((x) => x.pageNumber))],
      });
    }
  }

  return chunks.map((c, idx) => ({
    chunkIndex: idx,
    totalChunks: chunks.length,
    text: c.text,
    pageNumbers: c.pageNumbers,
    charCount: c.text.length,
    estimatedTokens: estimateTokens(c.text),
  }));
}
