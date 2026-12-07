import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import { decodePdfPrivateUseText } from './pdf.extractor';

export interface ExtractedPdfFigure {
  pageNumber: number;
  figureIndexOnPage: number;
  figureLabel?: string;
  caption?: string;
  altText: string;
  keywords: string[];
  visualType: 'raster' | 'vector' | 'page_region' | 'scanned';
  mimeType: 'image/png';
  width: number;
  height: number;
  pngBuffer: Buffer;
  bbox: { x: number; y: number; width: number; height: number };
}

interface RawBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  kind: 'raster' | 'vector';
  pathCount: number;
}

interface CaptionAnchor {
  label?: string;
  caption: string;
  x: number;
  y: number;
  width: number;
}

class NodeCanvasFactory {
  create(width: number, height: number): { canvas: Canvas; context: SKRSContext2D } {
    const w = Math.max(1, Math.ceil(width));
    const h = Math.max(1, Math.ceil(height));
    const canvas = createCanvas(w, h);
    const context = canvas.getContext('2d');
    return { canvas, context };
  }

  reset(canvasAndContext: { canvas: Canvas; context: unknown }, width: number, height: number) {
    canvasAndContext.canvas.width = Math.max(1, Math.ceil(width));
    canvasAndContext.canvas.height = Math.max(1, Math.ceil(height));
  }

  destroy(canvasAndContext: { canvas: Canvas | null; context: unknown }) {
    if (canvasAndContext.canvas) {
      canvasAndContext.canvas.width = 0;
      canvasAndContext.canvas.height = 0;
    }
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedPdfJs: any = null;
function loadPdfJs() {
  if (cachedPdfJs) return cachedPdfJs;
  const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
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

function multiplyMatrix(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function transformPoint(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function boxFromTransformedUnitSquare(m: number[], kind: 'raster' | 'vector'): RawBox {
  const corners = [
    transformPoint(m, 0, 0),
    transformPoint(m, 1, 0),
    transformPoint(m, 0, 1),
    transformPoint(m, 1, 1),
  ];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
    kind,
    pathCount: 1,
  };
}

function boxArea(b: { x0: number; y0: number; x1: number; y1: number }): number {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

function boxesClose(a: RawBox, b: RawBox, margin: number): boolean {
  return !(a.x1 + margin < b.x0 || b.x1 + margin < a.x0 || a.y1 + margin < b.y0 || b.y1 + margin < a.y0);
}

function mergeBox(a: RawBox, b: RawBox): RawBox {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
    kind: a.kind === 'raster' && b.kind === 'raster' ? 'raster' : 'vector',
    pathCount: a.pathCount + b.pathCount,
  };
}

function clusterGraphicBoxes(boxes: RawBox[], mergeMargin = 28): RawBox[] {
  const active = [...boxes];
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        if (boxesClose(active[i], active[j], mergeMargin)) {
          active[i] = mergeBox(active[i], active[j]);
          active.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }
  return active;
}

function extractKeywords(text: string): string[] {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was',
    'shown', 'figure', 'fig', 'about', 'around', 'page', 'class', 'physics',
  ]);
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\u0a80-\u0aff\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  return Array.from(new Set(words)).slice(0, 18);
}

const CAPTION_START_RE = /^(?:Fig(?:ure)?\.?\s*\d+(?:\.\d+)*(?:\s*\([a-z0-9]+\))?|આકૃતિ\s*\d+(?:\.\d+)*)/i;

function extractPageCaptions(
  items: Array<{ str?: string; transform?: number[]; width?: number }>,
  pageW = 600
): CaptionAnchor[] {
  const positioned = items
    .filter(
      (it): it is { str: string; transform: number[]; width?: number } =>
        typeof it.str === 'string' && it.str.trim().length > 0 && Array.isArray(it.transform) && it.transform.length >= 6
    )
    .map((it) => ({
      ...it,
      str: decodePdfPrivateUseText(it.str),
    }));

  // Group items into horizontal lines (sorted top-to-bottom in PDF space: descending Y, then left-to-right X)
  const sorted = [...positioned].sort((a, b) => {
    const dy = b.transform[5] - a.transform[5];
    if (Math.abs(dy) > 3.5) return dy;
    return a.transform[4] - b.transform[4];
  });

  // Split separate columns on the same baseline whenever a horizontal column gutter (> 24pt) exists
  const lines: Array<{ y: number; x: number; endX: number; text: string }> = [];
  for (const it of sorted) {
    const x = it.transform[4];
    const y = it.transform[5];
    const w = typeof it.width === 'number' ? it.width : it.str.length * 4;
    const prev = lines[lines.length - 1];
    const sameBaseline = prev && Math.abs(prev.y - y) <= 3.5;
    const withinSameColSeg = sameBaseline && x - prev.endX <= 24 && x >= prev.x - 10;
    if (withinSameColSeg) {
      const sep = x - prev.endX > 2 ? ' ' : '';
      prev.text = `${prev.text}${sep}${it.str}`.trim();
      prev.endX = Math.max(prev.endX, x + w);
    } else {
      lines.push({ y, x, endX: x + w, text: it.str.trim() });
    }
  }

  const midX = pageW * 0.49;
  const sameColumn = (x1: number, x2: number) => {
    if (pageW < 420) return Math.abs(x1 - x2) <= 90;
    const col1Left = x1 < midX;
    const col2Left = x2 < midX;
    return (col1Left === col2Left && Math.abs(x1 - x2) <= 70) || Math.abs(x1 - x2) <= 35;
  };

  const anchors: CaptionAnchor[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.text.match(CAPTION_START_RE);
    if (!match) continue;

    // Exclude inline prose references like "Fig. 7.1a). This law..." by requiring sentence-like caption follow-up
    const afterLabel = line.text.slice(match[0].length).trim();
    if (/^[.,)]/.test(afterLabel) && afterLabel.length <= 2) continue;
    if (afterLabel.startsWith(')') || afterLabel.startsWith(').')) continue;

    let captionText = line.text;
    let lastJoinedY = line.y;
    let maxEndX = line.endX;
    // Scan forward strictly within the same column, skipping right/left neighbor column lines interleaved in Y
    for (let j = i + 1; j < lines.length && line.y - lines[j].y <= 60; j++) {
      const candidate = lines[j];
      if (!sameColumn(line.x, candidate.x)) continue;
      if (lastJoinedY - candidate.y > 16) break;
      if (CAPTION_START_RE.test(candidate.text)) break;
      captionText += ` ${candidate.text}`;
      lastJoinedY = candidate.y;
      maxEndX = Math.max(maxEndX, candidate.endX);
      if (captionText.length > 260 || /[.!?]$/.test(candidate.text)) break;
    }

    anchors.push({
      label: match[0].replace(/\s+/g, ' ').trim(),
      caption: captionText.replace(/\s+/g, ' ').trim().slice(0, 320),
      x: line.x,
      y: line.y,
      width: Math.max(80, maxEndX - line.x),
    });
  }

  return anchors;
}

function hasVisibleInk(ctxData: Uint8ClampedArray): boolean {
  let darkOrColoredPixels = 0;
  const totalPixels = Math.floor(ctxData.length / 4);
  const step = Math.max(1, Math.floor(totalPixels / 1500));
  let sampled = 0;
  for (let i = 0; i < totalPixels; i += step) {
    const off = i * 4;
    const r = ctxData[off];
    const g = ctxData[off + 1];
    const b = ctxData[off + 2];
    const a = ctxData[off + 3];
    if (a > 20 && (r < 240 || g < 240 || b < 240)) {
      darkOrColoredPixels++;
    }
    sampled++;
  }
  return sampled > 0 && darkOrColoredPixels / sampled >= 0.004;
}

function collectConstructPathBoxes(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: any[],
  ctm: number[],
  pageW: number,
  pageH: number
): RawBox | null {
  if (!Array.isArray(args) || args.length < 2) return null;
  const coords = args[1];
  // PDF.js v4/v5/v6 stores path coords inside Float32Array / Array in args[1] (or args[1][0])
  const flat: ArrayLike<number> | null =
    coords && typeof coords.length === 'number' && typeof coords[0] === 'number'
      ? coords
      : Array.isArray(coords) && coords[0] && typeof coords[0].length === 'number'
        ? coords[0]
        : null;

  if (!flat || flat.length < 2) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  // Coords in pdfjs constructPath are interleaved pairs/control points; inspect all numeric pairs conservatively
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const px = Number(flat[i]);
    const py = Number(flat[i + 1]);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    const [tx, ty] = transformPoint(ctm, px, py);
    if (tx < -pageW || tx > pageW * 2 || ty < -pageH || ty > pageH * 2) continue;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  // Filter tiny bullets (<6pt), long single separator rules, and oversized page/margin borders
  if (w < 6 && h < 6) return null;
  if ((w > 150 && h < 4) || (h > 150 && w < 4)) return null;
  if (w > pageW * 0.68 && h > pageH * 0.58) return null;
  if (w * h > pageW * pageH * 0.45) return null;
  return { x0: minX, y0: minY, x1: maxX, y1: maxY, kind: 'vector', pathCount: 1 };
}

export async function extractPdfFigures(
  buffer: Buffer,
  opts: { maxFigures?: number; pageTexts?: Map<number, string> } = {}
): Promise<ExtractedPdfFigure[]> {
  if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') return [];

  const maxFigures = opts.maxFigures ?? 30;
  const pdfjs = loadPdfJs();
  const { cMapUrl, standardFontDataUrl } = getPdfJsPaths();
  const canvasFactory = new NodeCanvasFactory();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pdfDoc: any = null;
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      isEvalSupported: false,
      disableFontFace: true,
      cMapUrl,
      cMapPacked: true,
      standardFontDataUrl,
      canvasFactory,
      verbosity: 0,
    });

    pdfDoc = await loadingTask.promise;
    const numPages: number = pdfDoc.numPages || 0;
    if (numPages === 0) return [];

    const OPS = pdfjs.OPS;

    interface PageCandidate {
      pageNumber: number;
      pageW: number;
      pageH: number;
      clusters: RawBox[];
      captions: CaptionAnchor[];
      rawImageCount: number;
      isLikelyScanned: boolean;
    }

    const candidates: PageCandidate[] = [];
    const headerBandHits = new Map<string, number>();

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const pageW = viewport.width;
      const pageH = viewport.height;

      const opList = await page.getOperatorList();
      const textContent = await page.getTextContent({ includeMarkedContent: false });
      const textItems = (textContent?.items || []) as Array<{ str?: string; transform?: number[]; width?: number }>;
      const captions = extractPageCaptions(textItems, pageW);

      const ctmStack: number[][] = [];
      let ctm = [1, 0, 0, 1, 0, 0];
      const rawBoxes: RawBox[] = [];
      let rawImageCount = 0;

      for (let idx = 0; idx < opList.fnArray.length; idx++) {
        const fn = opList.fnArray[idx];
        const args = opList.argsArray[idx];

        if (fn === OPS.save) {
          ctmStack.push([...ctm]);
        } else if (fn === OPS.restore) {
          ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
        } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
          ctm = multiplyMatrix(ctm, args.slice(0, 6) as number[]);
        } else if (
          fn === OPS.paintImageXObject ||
          fn === OPS.paintInlineImageXObject ||
          fn === OPS.paintImageMaskXObject ||
          fn === OPS.paintXObject
        ) {
          const box = boxFromTransformedUnitSquare(ctm, 'raster');
          const w = box.x1 - box.x0;
          const h = box.y1 - box.y0;
          if (w >= 28 && h >= 28) {
            rawBoxes.push(box);
            rawImageCount++;
            // Fingerprint header/footer repeating decorative bands
            const bandKey = `${Math.round(box.y0 / 15)}-${Math.round(box.y1 / 15)}-${Math.round(w / 20)}`;
            headerBandHits.set(bandKey, (headerBandHits.get(bandKey) || 0) + 1);
          }
        } else if (fn === OPS.constructPath) {
          const vBox = collectConstructPathBoxes(args, ctm, pageW, pageH);
          if (vBox) rawBoxes.push(vBox);
        }
      }

      const pageTextLen = textItems.reduce((acc, it) => acc + (it.str?.trim().length || 0), 0);
      const hasLargeRaster = rawBoxes.some(
        (b) => b.kind === 'raster' && boxArea(b) > pageW * pageH * 0.28
      );
      const isLikelyScanned = pageTextLen < 40 && hasLargeRaster;

      candidates.push({
        pageNumber: pageNum,
        pageW,
        pageH,
        clusters: rawBoxes,
        captions,
        rawImageCount,
        isLikelyScanned,
      });
    }

    const results: ExtractedPdfFigure[] = [];
    const renderScale = 2.0;

    for (const cand of candidates) {
      if (results.length >= maxFigures) break;

      // Filter out repeating decorative header/footer graphics across multipage docs
      const filteredBoxes = cand.clusters.filter((b) => {
        const w = b.x1 - b.x0;
        const h = b.y1 - b.y0;
        const inHeaderOrFooter = b.y0 > cand.pageH * 0.9 || b.y1 < cand.pageH * 0.08;
        const bandKey = `${Math.round(b.y0 / 15)}-${Math.round(b.y1 / 15)}-${Math.round(w / 20)}`;
        if (numPages >= 3 && b.kind === 'raster' && (headerBandHits.get(bandKey) || 0) >= Math.ceil(numPages * 0.5)) {
          return false;
        }
        if (inHeaderOrFooter && h < 55) return false;
        // Ignore thin single-line rule separators (width > 200, height < 4)
        if (b.kind === 'vector' && (h < 5 || w < 5)) return false;
        return true;
      });

      const mergedClusters = clusterGraphicBoxes(filteredBoxes, 22).filter((c) => {
        const w = c.x1 - c.x0;
        const h = c.y1 - c.y0;
        if (w < 55 || h < 42) return false;
        // Reject merged oversized vector boxes spanning most of the page (margin frames / tables)
        if (c.kind === 'vector' && ((w > cand.pageW * 0.72 && h > cand.pageH * 0.56) || w * h > cand.pageW * cand.pageH * 0.50)) {
          return false;
        }
        return true;
      });

      // Keep page ONLY if it actually contains meaningful diagram clusters, captions, or scanned page visuals
      if (mergedClusters.length === 0 && cand.captions.length === 0 && !cand.isLikelyScanned) {
        continue;
      }

      // Build paired figure boxes: prefer matching graphic clusters to captions; synthesize crop above caption if cluster wasn't caught
      const targets: Array<{
        box: { x0: number; y0: number; x1: number; y1: number };
        visualType: ExtractedPdfFigure['visualType'];
        caption?: CaptionAnchor;
      }> = [];

      const usedClusterIndexes = new Set<number>();

      // Pair each detected caption with the closest graphic cluster above/beside it in the same column region
      for (const cap of cand.captions) {
        let bestIdx = -1;
        let bestScore = Infinity;
        for (let i = 0; i < mergedClusters.length; i++) {
          if (usedClusterIndexes.has(i)) continue;
          const cl = mergedClusters[i];
          const cw = cl.x1 - cl.x0;
          const ch = cl.y1 - cl.y0;
          if (cl.kind === 'vector' && (ch > cand.pageH * 0.55 || cw > cand.pageW * 0.85)) continue;
          // In PDF coords Y increases upward: caption is usually right BELOW the figure (cl.y0 >= cap.y - 25) or adjacent
          const verticalGap = cl.y0 >= cap.y - 25 ? cl.y0 - cap.y : cap.y - cl.y1 + 90;
          const horizCenterDist = Math.abs((cl.x0 + cl.x1) / 2 - (cap.x + cap.width / 2));
          if (horizCenterDist > cand.pageW * 0.45) continue;
          const dist = verticalGap * 1.4 + horizCenterDist * 0.5;
          if (verticalGap <= 260 && dist < bestScore) {
            bestScore = dist;
            bestIdx = i;
          }
        }

        if (bestIdx !== -1) {
          usedClusterIndexes.add(bestIdx);
          const cl = mergedClusters[bestIdx];
          targets.push({
            box: {
              x0: Math.max(8, Math.min(cl.x0, cap.x) - 18),
              y0: Math.max(8, Math.min(cl.y0, cap.y - 18) - 14),
              x1: Math.min(cand.pageW - 8, Math.max(cl.x1, cap.x + cap.width) + 18),
              y1: Math.min(cand.pageH - 8, Math.max(cl.y1, cap.y + 18) + 18),
            },
            visualType: cl.kind,
            caption: cap,
          });
        } else {
          // Caption exists without isolated cluster: crop bounded region right above caption (column-aware width)
          const isTwoCol = cand.pageW >= 420 && cap.width < cand.pageW * 0.48;
          const maxRight = isTwoCol
            ? cap.x < cand.pageW * 0.49
              ? cand.pageW * 0.51
              : cand.pageW - 14
            : cand.pageW - 14;
          targets.push({
            box: {
              x0: Math.max(14, cap.x - 36),
              y0: Math.max(14, cap.y - 18),
              x1: Math.min(maxRight, Math.max(cap.x + cap.width + 48, cap.x + cand.pageW * 0.38)),
              y1: Math.min(cand.pageH - 20, cap.y + 215),
            },
            visualType: 'page_region',
            caption: cap,
          });
        }
      }

      // Include strong standalone diagrams (embedded images, complex vector charts with >= 5 paths, scanned pages) without explicit Fig. label
      for (let i = 0; i < mergedClusters.length; i++) {
        if (usedClusterIndexes.has(i)) continue;
        const cl = mergedClusters[i];
        const w = cl.x1 - cl.x0;
        const h = cl.y1 - cl.y0;
        if (w < 85 || h < 65) continue;
        if (
          cl.kind === 'vector' &&
          !cand.isLikelyScanned &&
          (cl.pathCount < 5 || h > cand.pageH * 0.50 || w > cand.pageW * 0.80)
        ) {
          continue;
        }
        targets.push({
          box: {
            x0: Math.max(8, cl.x0 - 16),
            y0: Math.max(8, cl.y0 - 16),
            x1: Math.min(cand.pageW - 8, cl.x1 + 16),
            y1: Math.min(cand.pageH - 8, cl.y1 + 16),
          },
          visualType: cand.isLikelyScanned ? 'scanned' : cl.kind,
        });
      }

      if (targets.length === 0) continue;

      // Selectively render ONLY this page once via pdfjs-dist + @napi-rs/canvas
      const page = await pdfDoc.getPage(cand.pageNumber);
      const viewport = page.getViewport({ scale: renderScale });
      const pageCanvasObj = canvasFactory.create(viewport.width, viewport.height);

      // White page background so transparent vector diagrams stay legible
      pageCanvasObj.context.fillStyle = '#ffffff';
      pageCanvasObj.context.fillRect(0, 0, pageCanvasObj.canvas.width, pageCanvasObj.canvas.height);

      await page.render({
        canvasContext: pageCanvasObj.context,
        viewport,
      }).promise;

      const fullCanvas = pageCanvasObj.canvas;
      const pageContextText = opts.pageTexts?.get(cand.pageNumber) || '';

      for (let tIdx = 0; tIdx < targets.length; tIdx++) {
        if (results.length >= maxFigures) break;
        const t = targets[tIdx];

        // Convert PDF bottom-left coordinates into Canvas top-left pixel coordinates via viewport transform
        const [vx0, vy1] = viewport.convertToViewportPoint(t.box.x0, t.box.y0);
        const [vx1, vy0] = viewport.convertToViewportPoint(t.box.x1, t.box.y1);

        const cropX = Math.max(0, Math.floor(Math.min(vx0, vx1)));
        const cropY = Math.max(0, Math.floor(Math.min(vy0, vy1)));
        const cropW = Math.min(fullCanvas.width - cropX, Math.ceil(Math.abs(vx1 - vx0)));
        const cropH = Math.min(fullCanvas.height - cropY, Math.ceil(Math.abs(vy1 - vy0)));

        if (cropW < 80 || cropH < 60) continue;

        const cropCanvas = createCanvas(cropW, cropH);
        const cropCtx = cropCanvas.getContext('2d');
        cropCtx.fillStyle = '#ffffff';
        cropCtx.fillRect(0, 0, cropW, cropH);
        cropCtx.drawImage(fullCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

        const imgData = cropCtx.getImageData(0, 0, cropW, cropH);
        if (!hasVisibleInk(imgData.data)) continue;

        const pngBuffer = cropCanvas.toBuffer('image/png');
        const label = t.caption?.label;
        const caption = t.caption?.caption;
        const contextSnippet = pageContextText.slice(0, 380).replace(/\s+/g, ' ').trim();
        const altText = caption
          ? `${caption}${contextSnippet ? ` — Context: ${contextSnippet.slice(0, 180)}` : ''}`
          : `${t.visualType === 'scanned' ? 'Scanned diagram' : 'Concept diagram'} from page ${cand.pageNumber}${
              contextSnippet ? `: ${contextSnippet.slice(0, 220)}` : ''
            }`;

        results.push({
          pageNumber: cand.pageNumber,
          figureIndexOnPage: tIdx,
          figureLabel: label,
          caption,
          altText,
          keywords: extractKeywords(`${label || ''} ${caption || ''} ${contextSnippet}`),
          visualType: t.visualType,
          mimeType: 'image/png',
          width: cropW,
          height: cropH,
          pngBuffer,
          bbox: {
            x: Number(t.box.x0.toFixed(1)),
            y: Number(t.box.y0.toFixed(1)),
            width: Number((t.box.x1 - t.box.x0).toFixed(1)),
            height: Number((t.box.y1 - t.box.y0).toFixed(1)),
          },
        });
      }

      canvasFactory.destroy(pageCanvasObj);
    }

    return results;
  } catch (err) {
    console.warn('[PDF Figure Extractor]', err instanceof Error ? err.message : 'Figure extraction skipped');
    return [];
  } finally {
    if (pdfDoc && typeof pdfDoc.destroy === 'function') {
      try {
        await pdfDoc.destroy();
      } catch {
        // ignore cleanup
      }
    }
  }
}
