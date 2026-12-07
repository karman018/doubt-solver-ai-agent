import type { ExtractedPage } from './pdf.extractor';

export interface TextChunk {
  chunkIndex: number;
  chunkText: string;
  sectionTitle?: string;
  topic?: string;
  pageNumber: number | null;
}

export const DEFAULT_CHUNK_MAX_CHARS = 850;
export const DEFAULT_CHUNK_OVERLAP_CHARS = 120;
const HEADING_RE =
  /^(?:#{1,3}\s+(.+)|(?:Section|Topic|Unit|Chapter)\s+[0-9.]+[:\s-]*(.+)|([0-9]+\.[0-9]+\s+.+))$/i;

function splitPreservingFormulas(text: string): string[] {
  const blocks: string[] = [];
  const parts = text.split(/(\$\$[\s\S]*?\$\$)/g);

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('$$') && part.endsWith('$$')) {
      blocks.push(part.trim());
    } else {
      for (const para of part.split(/\n{2,}/)) {
        const trimmed = para.trim();
        if (trimmed) blocks.push(trimmed);
      }
    }
  }

  return blocks;
}

/**
 * Splits any single oversized block strictly <= maxChars while preserving
 * sentences, lines, and word boundaries wherever possible. Guaranteed progress (never loops).
 */
function splitOversizedText(text: string, maxChars: number, overlapChars: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const safeOverlap = Math.max(0, Math.min(overlapChars, Math.floor(maxChars / 4)));

  // First try splitting by lines, then sentences, then spaces
  const units = clean
    .split(/(?<=\n)|(?<=[.!?।])\s+|\s+/)
    .map((u) => u.trim())
    .filter(Boolean);

  const pieces: string[] = [];
  let current = '';

  const pushPiece = (piece: string) => {
    const trimmed = piece.trim();
    if (trimmed) pieces.push(trimmed);
  };

  for (const unit of units) {
    if (unit.length > maxChars) {
      // Flush current buffer first, then hard-slice long continuous token (e.g., unbroken 100KB string)
      if (current) {
        pushPiece(current);
        current = '';
      }
      const step = Math.max(1, maxChars - safeOverlap);
      for (let i = 0; i < unit.length; i += step) {
        const slice = unit.slice(i, i + maxChars);
        if (slice.trim()) pieces.push(slice.trim());
        if (i + maxChars >= unit.length) break;
      }
      continue;
    }

    const candidate = current ? `${current} ${unit}` : unit;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      pushPiece(current);
      // Bounded overlap from end of previous piece ONLY if it keeps candidate <= maxChars
      const tailWords = safeOverlap > 0 ? current.slice(-safeOverlap).trim() : '';
      const hasUnbalancedMath = (tailWords.match(/\$\$/g) || []).length % 2 !== 0;
      const overlapped = !hasUnbalancedMath && tailWords && tailWords.length + 1 + unit.length <= maxChars
        ? `${tailWords} ${unit}`
        : unit;
      current = overlapped;
    }
  }

  if (current) pushPiece(current);
  return pieces;
}

/**
 * Formula-aware, strict-max-length document chunker.
 * Guarantees EVERY emitted chunk has length <= maxChars (default 850 chars),
 * keeps $$...$$ display formulas intact when <= maxChars, preserves page numbers
 * and section titles, and avoids infinite loops or duplicate adjacent chunks.
 */
export function chunkExtractedPages(
  pages: ExtractedPage[],
  options: { maxChars?: number; overlapChars?: number; defaultTopic?: string } = {}
): TextChunk[] {
  const maxChars = Math.max(100, options.maxChars ?? DEFAULT_CHUNK_MAX_CHARS);
  const overlapChars = Math.max(0, Math.min(options.overlapChars ?? DEFAULT_CHUNK_OVERLAP_CHARS, Math.floor(maxChars / 4)));
  const chunks: TextChunk[] = [];
  let currentSection: string | undefined;
  let chunkIndex = 0;

  for (const page of pages) {
    const rawBlocks = splitPreservingFormulas(page.text);
    const boundedBlocks: Array<{ text: string; section?: string }> = [];

    for (const block of rawBlocks) {
      const firstLine = block.split('\n')[0].trim();
      const headingMatch = firstLine.match(HEADING_RE);
      if (headingMatch) {
        const headingText = (headingMatch[1] || headingMatch[2] || headingMatch[3] || firstLine).trim();
        currentSection = headingText.slice(0, 120);
      }

      const subBlocks = splitOversizedText(block, maxChars, overlapChars);
      for (const sb of subBlocks) {
        boundedBlocks.push({ text: sb, section: currentSection });
      }
    }

    let buffer = '';
    let bufferSection = currentSection;

    const flushBuffer = () => {
      const trimmed = buffer.trim();
      if (!trimmed) return;
      // Defensive ceiling guard — never emit an oversized chunk
      const finalPieces = trimmed.length <= maxChars ? [trimmed] : splitOversizedText(trimmed, maxChars, overlapChars);
      for (const piece of finalPieces) {
        chunks.push({
          chunkIndex: chunkIndex++,
          chunkText: piece,
          sectionTitle: bufferSection,
          topic: bufferSection || options.defaultTopic,
          pageNumber: page.pageNumber,
        });
      }
      buffer = '';
    };

    for (const item of boundedBlocks) {
      if (item.section) currentSection = item.section;
      const block = item.text;

      if (buffer.length > 0 && buffer.length + block.length + 2 > maxChars) {
        const prevBuffer = buffer;
        flushBuffer();
        const tail = overlapChars > 0 ? prevBuffer.slice(-overlapChars).trim() : '';
        const hasUnbalancedDisplayMath = (tail.match(/\$\$/g) || []).length % 2 !== 0;
        if (!hasUnbalancedDisplayMath && tail && tail.length + 2 + block.length <= maxChars) {
          buffer = `${tail}\n\n${block}`;
        } else {
          buffer = block;
        }
        bufferSection = currentSection;
      } else {
        buffer = buffer ? `${buffer}\n\n${block}` : block;
        if (!bufferSection) bufferSection = currentSection;
      }
    }

    flushBuffer();
  }

  return chunks;
}
