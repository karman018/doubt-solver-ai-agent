import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface ExtractedPage {
  pageNumber: number | null;
  text: string;
}

export interface ExtractionResult {
  status: 'ok' | 'needs_ocr' | 'failed';
  text: string;
  pages: ExtractedPage[];
  numPages?: number;
  errorMessage?: string;
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedPdfJs: any = null;

function loadPdfJs() {
  if (cachedPdfJs) return cachedPdfJs;
  const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
  // Load legacy Node-compatible build via CommonJS require (supported natively in Node 22/24)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  cachedPdfJs = require(path.join(pkgDir, 'legacy/build/pdf.mjs'));
  return cachedPdfJs;
}

function getPdfJsPaths() {
  const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
  return {
    cMapUrl: `${pathToFileURL(path.join(pkgDir, 'cmaps')).href}/`,
    standardFontDataUrl: `${pathToFileURL(path.join(pkgDir, 'standard_fonts')).href}/`,
  };
}

const PUA_EXTRA_MAP: Record<number, string> = {
  0xf085: '...',
  0xf091: '‘',
  0xf092: '’',
  0xf093: '“',
  0xf094: '”',
  0xf096: '-',
  0xf097: '—',
  0xf0a5: '∞',
  0xf0ae: '→',
  0xf0b0: '°',
  0xf0b4: '×',
  0xf0ba: '≡',
  0xf0d7: '×',
};

/**
 * Decodes legacy PDF Symbol/TrueType font Private Use Area glyphs (+0xF000 shifted ASCII
 * commonly seen in older NCERT physics/math PDFs) back into standard UTF-8 characters.
 */
export function decodePdfPrivateUseText(input: string): string {
  if (!/[\uF000-\uF0FF]/.test(input)) return input;
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xf020 && code <= 0xf07e) {
      out += String.fromCharCode(code - 0xf000);
    } else if (code in PUA_EXTRA_MAP) {
      out += PUA_EXTRA_MAP[code];
    } else if (code >= 0xf000 && code <= 0xf0ff) {
      out += ' ';
    } else {
      out += input[i];
    }
  }
  return out;
}

/**
 * Reconstructs natural reading lines, math symbols, and multi-column/table rows
 * from PDF.js TextContent items using Y/X coordinates.
 */
function formatPdfPageItems(items: PdfTextItem[]): string {
  const positioned = items
    .filter(
      (item): item is PdfTextItem & { str: string; transform: number[] } =>
        typeof item.str === 'string' && item.str.length > 0 && Array.isArray(item.transform) && item.transform.length >= 6
    )
    .map((item) => ({
      ...item,
      str: decodePdfPrivateUseText(item.str),
    }));

  if (positioned.length === 0) return '';

  // Sort primarily top-to-bottom (higher Y first in PDF space), then left-to-right (lower X first)
  const sorted = [...positioned].sort((a, b) => {
    const yDiff = b.transform[5] - a.transform[5];
    if (Math.abs(yDiff) > 3.5) return yDiff;
    return a.transform[4] - b.transform[4];
  });

  const lines: Array<{ y: number; parts: Array<{ x: number; text: string; width: number }> }> = [];
  for (const item of sorted) {
    const x = item.transform[4];
    const y = item.transform[5];
    const text = item.str;
    const width = typeof item.width === 'number' ? item.width : text.length * 4;

    const currentLine = lines[lines.length - 1];
    if (currentLine && Math.abs(currentLine.y - y) <= 3.5) {
      currentLine.parts.push({ x, text, width });
    } else {
      lines.push({ y, parts: [{ x, text, width }] });
    }
  }

  const renderedLines = lines.map((line) => {
    line.parts.sort((a, b) => a.x - b.x);
    let out = '';
    let prevEndX: number | null = null;
    for (const part of line.parts) {
      const trimmed = part.text;
      if (prevEndX !== null) {
        const gap = part.x - prevEndX;
        // Preserve column gaps for tables while joining adjacent glyphs cleanly
        if (gap > 18 && !out.endsWith('  ')) {
          out += ' | ';
        } else if (gap > 2 && !out.endsWith(' ') && !trimmed.startsWith(' ')) {
          out += ' ';
        }
      }
      out += trimmed;
      prevEndX = part.x + Math.max(part.width, 0);
    }
    return out.trim();
  });

  return renderedLines.filter(Boolean).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function validateExtractedTextQuality(text: string): { valid: boolean; reason?: string } {
  const nonWs = text.replace(/\s+/g, '');
  if (nonWs.length < 20) {
    return { valid: false, reason: 'Extracted document text is too short (under 20 characters).' };
  }

  // Reject binary control characters or heavy replacement-character glyph corruption
  const replacementCount = (text.match(/\uFFFD/g) || []).length;
  if (replacementCount > 5 && replacementCount / nonWs.length > 0.1) {
    return {
      valid: false,
      reason: 'Document appears to have corrupted Unicode font encoding (too many replacement glyphs).',
    };
  }

  // eslint-disable-next-line no-control-regex
  const controlCount = (text.match(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g) || []).length;
  if (controlCount > 10 || controlCount / nonWs.length > 0.05) {
    return {
      valid: false,
      reason: 'Document contains corrupted binary/control bytes instead of readable text.',
    };
  }

  return { valid: true };
}

/**
 * Extracts text from uploaded educational files (.txt, .md, .pdf).
 * - PDFs use Mozilla pdfjs-dist with CMap support for Unicode/Gujarati and real PDF page numbers.
 * - Scanned/image-only PDFs are explicitly returned as status='needs_ocr' without inventing text.
 * - Corrupted or empty extractions return status='failed' and are never silently indexed.
 */
export async function extractDocumentText(buffer: Buffer, mimeType: string): Promise<ExtractionResult> {
  if (buffer.length === 0) {
    return { status: 'failed', text: '', pages: [], errorMessage: 'Uploaded file is empty.' };
  }

  if (mimeType === 'text/plain' || mimeType === 'text/markdown') {
    // Reject obvious binary files disguised as .txt/.md (e.g. null bytes)
    if (buffer.includes(0x00)) {
      return {
        status: 'failed',
        text: '',
        pages: [],
        errorMessage: 'File contains binary NUL bytes and is not valid UTF-8 text/Markdown.',
      };
    }

    const text = buffer.toString('utf8').replace(/\r\n/g, '\n').trim();
    const quality = validateExtractedTextQuality(text);
    if (!quality.valid) {
      return {
        status: 'failed',
        text: '',
        pages: [],
        errorMessage: quality.reason,
      };
    }

    return {
      status: 'ok',
      text,
      pages: [{ pageNumber: null, text }],
    };
  }

  if (mimeType === 'application/pdf') {
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return {
        status: 'failed',
        text: '',
        pages: [],
        errorMessage: 'Invalid PDF file header.',
      };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let pdfDoc: any = null;
    try {
      const pdfjs = loadPdfJs();
      const { cMapUrl, standardFontDataUrl } = getPdfJsPaths();
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(buffer),
        useWorkerFetch: false,
        isEvalSupported: false,
        disableFontFace: true,
        cMapUrl,
        cMapPacked: true,
        standardFontDataUrl,
        verbosity: 0,
      });

      pdfDoc = await loadingTask.promise;
      const numPages: number = pdfDoc.numPages || 0;
      const pages: ExtractedPage[] = [];

      for (let pageNum = 1; pageNum <= numPages; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const textContent = await page.getTextContent({ includeMarkedContent: false });
        const pageText = formatPdfPageItems((textContent?.items || []) as PdfTextItem[]);
        if (pageText.trim().length > 0) {
          pages.push({ pageNumber: pageNum, text: pageText });
        }
      }

      if (pages.length === 0) {
        return {
          status: 'needs_ocr',
          text: '',
          pages: [],
          numPages,
          errorMessage:
            'No selectable text found in PDF. This appears to be a scanned/image-only PDF and requires OCR before indexing.',
        };
      }

      const fullText = pages.map((p) => p.text).join('\n\n').trim();
      const nonWsChars = fullText.replace(/\s+/g, '').length;
      if (nonWsChars < 20) {
        return {
          status: 'needs_ocr',
          text: '',
          pages: [],
          numPages,
          errorMessage:
            'PDF contains negligible extractable text (possibly image-only/scanned) and requires OCR.',
        };
      }

      const quality = validateExtractedTextQuality(fullText);
      if (!quality.valid) {
        return {
          status: 'failed',
          text: '',
          pages: [],
          numPages,
          errorMessage: quality.reason,
        };
      }

      return { status: 'ok', text: fullText, pages, numPages };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PDF parsing failed';
      return {
        status: 'failed',
        text: '',
        pages: [],
        errorMessage: `Corrupted or unreadable PDF: ${msg.slice(0, 180)}`,
      };
    } finally {
      if (pdfDoc && typeof pdfDoc.destroy === 'function') {
        try {
          await pdfDoc.destroy();
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  return {
    status: 'failed',
    text: '',
    pages: [],
    errorMessage: `Unsupported file type: ${mimeType}`,
  };
}
