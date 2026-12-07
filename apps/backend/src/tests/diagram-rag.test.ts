import zlib from 'node:zlib';
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { demoStore } from '../demo/data';
import { ragService } from '../services/rag/rag.service';
import { sanitizeSvgMarkup, selectConceptualFallbackVisuals } from '../services/rag/diagram.fallback';
import { decodePdfPrivateUseText } from '../services/rag/pdf.extractor';
import { extractPdfFigures } from '../services/rag/pdf.figure-extractor';
import { buildSystemPrompt } from '../services/ai/prompt.builder';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';

let app: Express;

const STUDENT_TOKEN = 'Bearer demo-student-token-001';
const TEACHER_TOKEN = 'Bearer demo-teacher-token-001';
const OTHER_TEACHER_TOKEN = 'Bearer demo-teacher-token-other-school';
const ADMIN_TOKEN = 'Bearer demo-admin-token-001';

function buildMultiPagePdfFromStreams(
  pages: Array<{ stream: string; hasXObjectImage?: { width: number; height: number; rgbData: Buffer } }>
): Buffer {
  const objects: string[] = [];
  const rawBuffers: Array<Buffer | string> = [];
  let objId = 1;

  const catalogId = objId++;
  const pagesId = objId++;
  const fontId = objId++;

  const pageIds: number[] = [];
  const pageEntries: Array<{ pageId: number; contentId: number; imgId?: number; imgW?: number; imgH?: number; imgData?: Buffer }> = [];

  for (const p of pages) {
    const pageId = objId++;
    const contentId = objId++;
    const imgId = p.hasXObjectImage ? objId++ : undefined;
    pageIds.push(pageId);
    pageEntries.push({
      pageId,
      contentId,
      imgId,
      imgW: p.hasXObjectImage?.width,
      imgH: p.hasXObjectImage?.height,
      imgData: p.hasXObjectImage?.rgbData,
    });
  }

  objects.push(`${catalogId} 0 obj\n<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);
  objects.push(`${pagesId} 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>\nendobj\n`);
  objects.push(`${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);

  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const meta = pageEntries[i];
    const xObjPart = meta.imgId ? ` /XObject << /Im1 ${meta.imgId} 0 R >>` : '';
    objects.push(
      `${meta.pageId} 0 obj\n<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >>${xObjPart} >> /Contents ${meta.contentId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${meta.contentId} 0 obj\n<< /Length ${Buffer.byteLength(spec.stream, 'utf8')} >>\nstream\n${spec.stream}\nendstream\nendobj\n`
    );
    if (meta.imgId && meta.imgData && meta.imgW && meta.imgH) {
      const compressed = zlib.deflateSync(meta.imgData);
      const header = Buffer.from(
        `${meta.imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${meta.imgW} /Height ${meta.imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
        'utf8'
      );
      const footer = Buffer.from('\nendstream\nendobj\n', 'utf8');
      objects.push('__BIN__');
      rawBuffers[objects.length - 1] = Buffer.concat([header, compressed, footer]);
    }
  }

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'utf8')];
  const offsets: number[] = [0];
  let bytePos = chunks[0].length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(bytePos);
    const part = objects[i] === '__BIN__' ? (rawBuffers[i] as Buffer) : Buffer.from(objects[i], 'utf8');
    chunks.push(part);
    bytePos += part.length;
  }

  const xrefPos = bytePos;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'utf8'));
  return Buffer.concat(chunks);
}

function buildRgbRaster(width: number, height: number): Buffer {
  const buf = Buffer.alloc(width * height * 3, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Draw clear geometric circle + border on white canvas so pixel ink check passes reliably
      const dx = x - width / 2;
      const dy = y - height / 2;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(dist - Math.min(width, height) * 0.35) < 3 || x < 3 || y < 3 || x > width - 4 || y > height - 4) {
        const idx = (y * width + x) * 3;
        buf[idx] = 25;
        buf[idx + 1] = 85;
        buf[idx + 2] = 210;
      }
    }
  }
  return buf;
}

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

afterEach(() => {
  vi.restoreAllMocks();
  demoStore.documents.length = 0;
  demoStore.chunks.length = 0;
  demoStore.figures.length = 0;
  demoStore.figureFiles.clear();
  demoStore.documentFiles.clear();
  demoStore.conversations.length = 0;
  demoStore.attachments.clear();
  demoStore.feedbacks.length = 0;
  demoStore.reportEvidences.length = 0;
  demoStore.teacherCorrections.length = 0;
  demoStore.schoolSettings.strictGroundedMode = false;
});

describe('Diagram-Aware PDF RAG & Visual Explanations', () => {
  it('extracts vector diagrams, embedded raster images, and scanned PDFs while skipping text-only PDFs', async () => {
    // 1. Vector drawing PDF (ellipse path + axes + Fig. 7.1(a) caption)
    const vectorPdf = buildMultiPagePdfFromStreams([
      {
        stream: [
          '1 0 0 1 0 0 cm',
          '0.1 0.3 0.8 RG 2 w',
          '120 500 m 380 500 l 380 650 l 120 650 l h S',
          '150 575 m 350 575 l S',
          'BT /F1 11 Tf 120 475 Td (Fig. 7.1\\(a\\) An ellipse traced out by a planet around the sun.) Tj ET',
          'BT /F1 11 Tf 100 420 Td (Kepler first law states orbits are elliptical with the Sun at one focus.) Tj ET',
        ].join('\n'),
      },
    ]);
    const vecFigs = await extractPdfFigures(vectorPdf);
    expect(vecFigs.length).toBeGreaterThanOrEqual(1);
    expect(vecFigs[0].figureLabel).toContain('7.1');
    expect(vecFigs[0].caption).toContain('ellipse traced out');
    expect(vecFigs[0].pngBuffer.subarray(0, 4).toString('hex')).toBe('89504e47');
    expect(vecFigs[0].width).toBeGreaterThanOrEqual(80);
    expect(vecFigs[0].height).toBeGreaterThanOrEqual(60);

    // 2. Embedded raster image PDF + caption
    const rasterPdf = buildMultiPagePdfFromStreams([
      {
        hasXObjectImage: { width: 120, height: 90, rgbData: buildRgbRaster(120, 90) },
        stream: [
          'q 220 0 0 140 160 500 cm /Im1 Do Q',
          'BT /F1 11 Tf 160 478 Td (Fig. 7.2 Equal areas swept out in equal time intervals.) Tj ET',
        ].join('\n'),
      },
    ]);
    const rasterFigs = await extractPdfFigures(rasterPdf);
    expect(rasterFigs.length).toBeGreaterThanOrEqual(1);
    expect(rasterFigs[0].figureLabel).toContain('7.2');
    expect(rasterFigs[0].pngBuffer.subarray(0, 4).toString('hex')).toBe('89504e47');

    // 3. Scanned-only PDF (no selectable text, large full-page bitmap)
    const scannedPdf = buildMultiPagePdfFromStreams([
      {
        hasXObjectImage: { width: 160, height: 120, rgbData: buildRgbRaster(160, 120) },
        stream: 'q 480 0 0 600 60 100 cm /Im1 Do Q',
      },
    ]);
    const scannedFigs = await extractPdfFigures(scannedPdf);
    expect(scannedFigs.length).toBe(1);
    expect(scannedFigs[0].visualType).toBe('scanned');

    // 4. Text-only PDF with NO figures
    const noFigPdf = buildMultiPagePdfFromStreams([
      {
        stream: 'BT /F1 12 Tf 72 720 Td (Pure text Gravitation definition F = G m1 m2 / r^2 without any figure.) Tj ET',
      },
    ]);
    const noFigs = await extractPdfFigures(noFigPdf);
    expect(noFigs).toHaveLength(0);
  });

  it('indexes figures on upload/reprocess, enforces private student figure security, and handles allowFigureDisplay=false fallback', async () => {
    const keplerPdf = buildMultiPagePdfFromStreams([
      {
        stream: [
          '0.1 0.3 0.8 RG 2 w',
          '120 510 m 380 510 l 380 650 l 120 650 l h S',
          'BT /F1 11 Tf 120 485 Td (Fig. 7.1\\(a\\) An ellipse traced out by a planet around the sun at focus F1.) Tj ET',
          'BT /F1 11 Tf 100 440 Td (Kepler first law: orbits are elliptical. Perihelion P is closest and Aphelion A is farthest.) Tj ET',
        ].join('\n'),
      },
      {
        hasXObjectImage: { width: 120, height: 90, rgbData: buildRgbRaster(120, 90) },
        stream: [
          'q 210 0 0 130 160 515 cm /Im1 Do Q',
          'BT /F1 11 Tf 160 490 Td (Fig. 7.2 Shaded equal areas swept by radius vector in equal time interval.) Tj ET',
          'BT /F1 11 Tf 100 440 Td (Kepler second law: areal velocity dA/dt is constant. Cavendish Fig. 7.6 torsion balance on another page.) Tj ET',
        ].join('\n'),
      },
    ]);

    const uploadRes = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Gravitation Kepler Module')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Gravitation')
      .field('sourceType', 'teacher_notes')
      .attach('file', keplerPdf, { filename: 'gravitation-kepler.pdf', contentType: 'application/pdf' });

    expect(uploadRes.status).toBe(201);
    const docId = uploadRes.body.data.id as string;
    expect(uploadRes.body.data.figureCount).toBeGreaterThanOrEqual(2);

    // Preview returns extracted figures with private URLs
    const previewRes = await request(app)
      .get(`/api/v1/documents/${docId}/preview`)
      .set('Authorization', TEACHER_TOKEN);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.figures.length).toBeGreaterThanOrEqual(2);
    const firstFigUrl = previewRes.body.data.figures[0].imageUrl as string;
    expect(firstFigUrl).toMatch(/^\/api\/v1\/documents\/figures\//);

    // Unapproved figure is visible to school teacher (200) but BLOCKED to student (403) and other school (403)
    const teacherPendingGet = await request(app).get(firstFigUrl).set('Authorization', TEACHER_TOKEN);
    expect(teacherPendingGet.status).toBe(200);

    const studentPendingGet = await request(app).get(firstFigUrl).set('Authorization', STUDENT_TOKEN);
    expect(studentPendingGet.status).toBe(403);

    const otherSchoolGet = await request(app).get(firstFigUrl).set('Authorization', OTHER_TEACHER_TOKEN);
    expect(otherSchoolGet.status).toBe(403);

    // Unapproved document retrieval yields no source figures (falls back cleanly to original_svg)
    const pendingVis = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: "Explain Kepler's First Law with a diagram",
      citations: [],
    });
    expect(pendingVis.visuals.length).toBeGreaterThan(0);
    expect(pendingVis.visuals.every((v) => v.kind === 'original_svg')).toBe(true);

    // Approve document -> student gets private PNG access (200) and source figures retrieve cleanly!
    const approveRes = await request(app)
      .patch(`/api/v1/documents/${docId}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });
    expect(approveRes.status).toBe(200);

    const studentApprovedGet = await request(app).get(firstFigUrl).set('Authorization', STUDENT_TOKEN);
    expect(studentApprovedGet.status).toBe(200);
    expect(studentApprovedGet.headers['content-type']).toContain('image/png');

    // Run all 5 Kepler questions through RAG + Visual retrieval
    const ragCtx1 = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: "Explain Kepler's First Law with a diagram",
    });
    expect(ragCtx1.groundingStatus).toBe('approved_school_sources');

    const vLaw1 = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: "Explain Kepler's First Law with a diagram",
      citations: ragCtx1.citations,
    });
    expect(vLaw1.visuals[0].kind).toBe('extracted_figure');
    expect(vLaw1.visuals[0].pageNumber).toBe(1);
    expect(vLaw1.aiReferenceImages.length).toBeGreaterThanOrEqual(1);

    const vLaw2 = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: "Explain Kepler's Second Law using equal area diagrams",
      citations: ragCtx1.citations,
    });
    expect(vLaw2.visuals[0].kind).toBe('extracted_figure');
    expect(vLaw2.visuals[0].caption?.toLowerCase()).toContain('equal areas');

    const vLaw3 = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: "Explain Kepler's Third Law with a formula and suitable visual",
      citations: ragCtx1.citations,
    });
    expect(vLaw3.visuals.some((v) => v.title.includes('Third Law') && v.kind === 'original_svg')).toBe(true);

    const vGuj = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: 'કેપલરના ત્રણેય નિયમો આકૃતિ સાથે ગુજરાતીમાં સમજાવો',
      citations: ragCtx1.citations,
    });
    expect(vGuj.visuals.length).toBeGreaterThanOrEqual(2);

    const vPeriAp = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: 'Explain the difference between perihelion and aphelion visually',
      citations: ragCtx1.citations,
    });
    expect(vPeriAp.visuals.some((v) => /perihelion|ellipse|7\.1/i.test(`${v.title} ${v.altText}`))).toBe(true);

    // Off-topic Optics query ("what is prizm explain with diagram") in Physics Class 11 with only Gravitation uploaded
    // MUST NOT leak Gravitation citations or Kepler Fig. 7.1(a)
    const offTopicRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'what is prizm explain with diagram',
    });
    expect(offTopicRag.citations).toHaveLength(0);
    const offTopicVis = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'what is prizm explain with diagram',
      citations: offTopicRag.citations,
    });
    expect(offTopicVis.visuals.some((v) => v.kind === 'extracted_figure')).toBe(false);
    expect(offTopicVis.visuals.some((v) => v.kind === 'original_svg' && /prism/i.test(v.title))).toBe(true);

    // Lightweight arithmetic/unit query avoids unnecessary diagram clutter
    const trivialVis = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: 'What is the SI unit of G',
      citations: [],
    });
    expect(trivialVis.visuals).toHaveLength(0);

    // Restrict licensing display -> source figure endpoint rejects student with 403 and falls back to original_svg
    const docRecord = demoStore.documents.find((d) => d.id === docId)!;
    docRecord.allowFigureDisplay = false;
    const blockedLicGet = await request(app).get(firstFigUrl).set('Authorization', STUDENT_TOKEN);
    expect(blockedLicGet.status).toBe(403);
    const licFallback = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      query: "Explain Kepler's First Law with a diagram",
      citations: ragCtx1.citations,
    });
    expect(licFallback.visuals.every((v) => v.kind === 'original_svg')).toBe(true);

    // Archive removes figure access from students
    docRecord.allowFigureDisplay = true;
    await request(app).post(`/api/v1/documents/${docId}/archive`).set('Authorization', ADMIN_TOKEN);
    const archivedGet = await request(app).get(firstFigUrl).set('Authorization', STUDENT_TOKEN);
    expect(archivedGet.status).toBe(403);
  });

  it('reuses original SVG diagram engine across other Physics subjects, sanitizes SVG safely, and injects diagram prompts', () => {
    const dirtySvg = '<svg viewBox="0 0 100 100"><script>alert(1)</script><circle cx="50" cy="50" r="20" onclick="evil()"/></svg>';
    const clean = sanitizeSvgMarkup(dirtySvg);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onclick');
    expect(clean).toContain('<circle');

    const proj = selectConceptualFallbackVisuals({ query: 'Draw projectile motion trajectory', subjectName: 'Physics' });
    expect(proj[0].kind).toBe('original_svg');
    expect(proj[0].title).toContain('Projectile');

    const lens = selectConceptualFallbackVisuals({ query: 'Show convex lens ray diagram', subjectName: 'Physics' });
    expect(lens[0].title).toContain('Convex Lens');

    const prompt = buildSystemPrompt({
      classLevel: 11,
      subjectName: 'Physics',
      chapterName: 'Gravitation',
      language: 'english',
      explanationMode: 'detailed',
      visualGuides: [
        {
          id: 'fig_1',
          title: 'Fig. 7.1(a) Elliptical Orbit',
          kind: 'extracted_figure',
          sourceTitle: 'gravitation text',
          pageNumber: 2,
          hasAttachedImage: true,
        },
      ],
    });
    expect(prompt).toContain('[[visual:fig_1]]');
    expect(prompt).toContain('gravitation text, p. 2');
  });

  it('decodes PUA glyphs, isolates two-column captions cleanly, and skips full-page vector borders', async () => {
    // Verify legacy +0xF000 NCERT font decoding
    const shifted = '\uF04B\uF065\uF070\uF06C\uF065\uF072\uF092\uF073\uF020\uF04C\uF061\uF077';
    expect(decodePdfPrivateUseText(shifted)).toBe("Kepler’s Law");

    // Page 1: outer full-page border frame + small divider (should extract 0 figures)
    // Page 2: left-column figure+caption on same Y as unrelated right-column prose
    const twoColPdf = buildMultiPagePdfFromStreams([
      {
        stream: [
          '0.2 0.2 0.2 RG 1 w',
          '20 20 572 752 re S',
          '60 400 m 550 400 l S',
          'BT /F1 11 Tf 72 700 Td (Text only page with decorative outer margin box.) Tj ET',
        ].join('\n'),
      },
      {
        stream: [
          '0.1 0.4 0.7 RG 2 w',
          '60 510 m 260 510 l 260 640 l 60 640 l h S',
          '70 575 m 250 575 l S',
          'BT /F1 10 Tf 60 485 Td (Fig. 3.4 Velocity vectors in two dimensions.) Tj ET',
          'BT /F1 10 Tf 330 485 Td (right column unrelated paragraph text here.) Tj ET',
          'BT /F1 10 Tf 60 473 Td (Horizontal component stays constant.) Tj ET',
        ].join('\n'),
      },
    ]);

    const extracted = await extractPdfFigures(twoColPdf);
    expect(extracted.length).toBe(1);
    expect(extracted[0].pageNumber).toBe(2);
    expect(extracted[0].figureLabel).toContain('3.4');
    expect(extracted[0].caption).toContain('Velocity vectors in two dimensions.');
    expect(extracted[0].caption).toContain('Horizontal component stays constant.');
    expect(extracted[0].caption).not.toContain('right column unrelated');
  });

  it('works universally across Chemistry, Biology, Mathematics, and Physics and reports unsupported diagrams honestly', async () => {
    // 1. Dynamically upload & approve a Chemistry PDF and Biology PDF with no hardcoded chapter rules
    const chemPdf = buildMultiPagePdfFromStreams([
      {
        hasXObjectImage: { width: 120, height: 90, rgbData: buildRgbRaster(120, 90) },
        stream: [
          'q 220 0 0 140 120 510 cm /Im1 Do Q',
          'BT /F1 11 Tf 120 485 Td (Fig. 2.1 Galvanic electrochemical cell showing Zn anode and Cu cathode.) Tj ET',
          'BT /F1 11 Tf 100 440 Td (Electrons flow from zinc anode to copper cathode through external wire.) Tj ET',
        ].join('\n'),
      },
    ]);
    const chemUp = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Class 12 Electrochemistry Visuals')
      .field('classLevel', '12')
      .field('subjectName', 'Chemistry')
      .field('chapterName', 'Electrochemistry')
      .field('sourceType', 'school_material')
      .attach('file', chemPdf, { filename: 'electrochem.pdf', contentType: 'application/pdf' });
    expect(chemUp.status).toBe(201);
    const chemDocId = chemUp.body.data.id as string;
    const chemApprove = await request(app)
      .patch(`/api/v1/documents/${chemDocId}/approval`)
      .set('Authorization', ADMIN_TOKEN)
      .send({ approvalStatus: 'approved' });
    expect(chemApprove.status).toBe(200);

    const chemRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 12,
      subjectName: 'Chemistry',
      chapterName: 'Electrochemistry',
      query: 'Explain galvanic electrochemical cell Zn anode and Cu cathode with diagram',
    });
    const chemVis = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 12,
      subjectName: 'Chemistry',
      chapterName: 'Electrochemistry',
      query: 'Explain galvanic electrochemical cell Zn anode and Cu cathode with diagram',
      citations: chemRag.citations,
    });
    expect(chemVis.visuals.some((v) => v.kind === 'extracted_figure' && v.figureLabel?.includes('2.1'))).toBe(true);

    // 2. Verify reusable conceptual SVG visuals across Chemistry, Biology, Mathematics, and Physics
    const chemFallback = selectConceptualFallbackVisuals({
      query: 'Draw activation energy reaction coordinate diagram with catalyst',
      subjectName: 'Chemistry',
    });
    expect(chemFallback[0].kind).toBe('original_svg');
    expect(chemFallback[0].title).toContain('Activation Energy');

    const mathFallback = selectConceptualFallbackVisuals({
      query: 'Explain geometric meaning of derivative tangent and secant slope with graph',
      subjectName: 'Mathematics',
    });
    expect(mathFallback[0].kind).toBe('original_svg');
    expect(mathFallback[0].title).toContain('Derivative');

    const bioFallback = selectConceptualFallbackVisuals({
      query: 'Show diagram of chloroplast thylakoid and Calvin cycle',
      subjectName: 'Biology',
    });
    expect(bioFallback[0].kind).toBe('original_svg');
    expect(bioFallback[0].title).toContain('Chloroplast');

    // 3. Report unsupported diagram types honestly when neither source figure nor schematic exists
    const unsupported = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 12,
      subjectName: 'Biology',
      chapterName: 'Human Reproduction',
      query: 'Draw a detailed histological cross-section diagram of seminiferous tubules',
      citations: [],
    });
    expect(unsupported.visuals).toHaveLength(0);
    expect(unsupported.visualUnavailableReason).toBeTruthy();

    const honestPrompt = buildSystemPrompt({
      classLevel: 12,
      subjectName: 'Biology',
      chapterName: 'Human Reproduction',
      language: 'english',
      explanationMode: 'detailed',
      visualUnavailableReason: unsupported.visualUnavailableReason,
    });
    expect(honestPrompt).toContain('Diagram Availability Notice');
    expect(honestPrompt).toContain('Inform the student honestly');

    // 4. Reported answers endpoint preserves attached figures & citations for Teacher review
    demoStore.conversations.push({
      id: 'conv-flagged-vis-1',
      studentId: 'demo-student-001',
      schoolId: 'demo-school-001',
      subjectId: 'sub-11-physics',
      subjectName: 'Physics',
      classLevel: 11,
      language: 'english',
      title: 'Prism Check',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: 'u-msg-1',
          conversationId: 'conv-flagged-vis-1',
          role: 'user',
          content: 'what is prizm explain with diagram',
          isFlagged: false,
          createdAt: new Date().toISOString(),
        },
        {
          id: 'a-msg-1',
          conversationId: 'conv-flagged-vis-1',
          role: 'assistant',
          content: '[[visual:fig_1]] Dispersion splits white light.',
          groundingStatus: 'approved_school_sources',
          citations: chemRag.citations,
          visuals: chemVis.visuals,
          isFlagged: true,
          replyToMessageId: 'u-msg-1',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const flaggedRes = await request(app).get('/api/v1/teacher/flagged').set('Authorization', TEACHER_TOKEN);
    expect(flaggedRes.status).toBe(200);
    const flaggedConvo = (flaggedRes.body.data as Array<{ conversationId: string; messages: Array<Record<string, unknown>> }>)
      .find((c) => c.conversationId === 'conv-flagged-vis-1');
    const flaggedAsst = flaggedConvo?.messages.find((m) => m.id === 'a-msg-1');
    expect(Array.isArray(flaggedAsst?.visuals)).toBe(true);
    expect((flaggedAsst?.visuals as unknown[]).length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(flaggedAsst?.citations)).toBe(true);
  });

  it('enforces Test 1-14: Optics PDF upload selects prism figure over Gravitation, preserves immutable incorrect evidence across archive/replacement, isolates cross-school reports, and separates provenance cleanly', async () => {
    // Upload & approve Physics Optics module containing an authentic prism ray diagram alongside Physics Gravitation
    const gravPdf = buildMultiPagePdfFromStreams([
      {
        stream: [
          '0.1 0.3 0.8 RG 2 w',
          '120 510 m 380 510 l 380 650 l 120 650 l h S',
          'BT /F1 11 Tf 120 485 Td (Fig. 7.1\\(a\\) An ellipse traced out by a planet around the sun.) Tj ET',
          'BT /F1 11 Tf 100 440 Td (Kepler first law orbital motion around sun.) Tj ET',
        ].join('\n'),
      },
    ]);
    const opticsPdf = buildMultiPagePdfFromStreams([
      {
        hasXObjectImage: { width: 120, height: 90, rgbData: buildRgbRaster(120, 90) },
        stream: [
          'q 220 0 0 140 120 510 cm /Im1 Do Q',
          'BT /F1 11 Tf 120 485 Td (Fig. 9.5 Refraction and dispersion of white light through an optical prism.) Tj ET',
          'BT /F1 11 Tf 100 440 Td (Prism deviates and disperses light into its spectrum colors.) Tj ET',
        ].join('\n'),
      },
    ]);

    const gravUp = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Gravitation V1')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Gravitation')
      .field('sourceType', 'school_material')
      .attach('file', gravPdf, { filename: 'grav.pdf', contentType: 'application/pdf' });
    expect(gravUp.status).toBe(201);
    const gravDocId = gravUp.body.data.id as string;
    await request(app).patch(`/api/v1/documents/${gravDocId}/approval`).set('Authorization', ADMIN_TOKEN).send({ approvalStatus: 'approved' });

    // TEST 1 & STRICT MODE: Asking prism with only Gravitation -> zero Gravitation citations, strict mode blocks fallback SVG
    demoStore.schoolSettings.strictGroundedMode = true;
    const strictPrismRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'What is prism? Explain with diagram.',
    });
    expect(strictPrismRag.citations).toHaveLength(0);
    const strictPrismVis = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'What is prism? Explain with diagram.',
      citations: strictPrismRag.citations,
      groundingStatus: strictPrismRag.groundingStatus,
      strictGroundedMode: true,
    });
    expect(strictPrismVis.visuals).toHaveLength(0);
    demoStore.schoolSettings.strictGroundedMode = false;

    // TEST 3: Approve Optics PDF -> prism question retrieves ONLY authorized Fig. 9.5 prism figure (NO orbit Fig. 7.1(a) and NO fallback override)
    const optUp = await request(app)
      .post('/api/v1/documents')
      .set('Authorization', TEACHER_TOKEN)
      .field('title', 'Ray Optics Prism')
      .field('classLevel', '11')
      .field('subjectName', 'Physics')
      .field('chapterName', 'Ray Optics')
      .field('sourceType', 'ncert_textbook')
      .attach('file', opticsPdf, { filename: 'optics.pdf', contentType: 'application/pdf' });
    expect(optUp.status).toBe(201);
    const optDocId = optUp.body.data.id as string;
    await request(app).patch(`/api/v1/documents/${optDocId}/approval`).set('Authorization', ADMIN_TOKEN).send({ approvalStatus: 'approved' });

    const optRag = await ragService.retrieveRelevantContext({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'Explain optical prism with diagram.',
    });
    expect(optRag.citations.some((c) => c.documentTitle === 'Ray Optics Prism')).toBe(true);
    const optVis = await ragService.retrieveRelevantVisuals({
      schoolId: 'demo-school-001',
      classLevel: 11,
      subjectName: 'Physics',
      query: 'Explain optical prism with diagram.',
      citations: optRag.citations,
      groundingStatus: optRag.groundingStatus,
    });
    expect(optVis.visuals).toHaveLength(1);
    expect(optVis.visuals[0].kind).toBe('extracted_figure');
    expect(optVis.visuals[0].provenanceType).toBe('RETRIEVED_SOURCE_FIGURE');
    expect(optVis.visuals[0].figureLabel).toContain('9.5');

    // TEST 8: Prompt provenance strictly forbids claiming retrieved figure was uploaded by student
    const provPrompt = buildSystemPrompt({
      classLevel: 11,
      subjectName: 'Physics',
      language: 'english',
      explanationMode: 'detailed',
      hasImage: false,
      visualGuides: [
        {
          id: 'fig_1',
          title: 'Fig. 7.1(a) Orbit',
          kind: 'extracted_figure',
          sourceTitle: 'Gravitation V1',
          pageNumber: 1,
          hasAttachedImage: true,
        },
      ],
    });
    expect(provPrompt).toContain('NOT uploaded by the student');
    expect(provPrompt).toContain('NEVER claim a `RETRIEVED_SOURCE_FIGURE`');

    // TEST 5, TEST 9 & TEST 10: Historical wrong-figure report stays intact even after Gravitation V1 is archived!
    const badVisualSnapshot = optVis.visuals.map((v) => ({ ...v, title: 'Fig. 7.1(a) Historical Wrong Orbit', figureLabel: 'Fig. 7.1(a)' }));
    const gravFigs = await ragService.getDocumentPreview(gravDocId, 'demo-school-001', 10);
    const gravFigId = gravFigs!.figures[0].id;
    demoStore.conversations.push({
      id: 'conv-hist-report-1',
      studentId: 'demo-student-001',
      schoolId: 'demo-school-001',
      subjectId: 'demo-physics-11',
      subjectName: 'Physics',
      classLevel: 11,
      language: 'english',
      title: 'Prism Historical Bug Report',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: 'hist-u-1',
          conversationId: 'conv-hist-report-1',
          role: 'user',
          content: 'What is prism? Explain with diagram.',
          isFlagged: false,
          createdAt: '2026-01-01T10:00:00.000Z',
        },
        {
          id: 'hist-a-1',
          conversationId: 'conv-hist-report-1',
          role: 'assistant',
          content: '[[visual:fig_1]] Historical incorrect orbit response.',
          groundingStatus: 'approved_school_sources',
          citations: optRag.citations,
          visuals: [
            {
              ...badVisualSnapshot[0],
              figureId: gravFigId,
              imageUrl: `/api/v1/documents/figures/${gravFigId}`,
            },
          ],
          isFlagged: false,
          replyToMessageId: 'hist-u-1',
          createdAt: '2026-01-01T10:00:05.000Z',
        },
      ],
    });

    const repPost = await request(app)
      .post('/api/v1/conversations/conv-hist-report-1/messages/hist-a-1/feedback')
      .set('Authorization', STUDENT_TOKEN)
      .send({
        feedbackType: 'incorrect',
        reportCategory: 'incorrect_figure',
        comment: 'Orbit figure shown instead of optical prism',
      });
    expect(repPost.status).toBe(201);

    // Archive Gravitation V1 (source replacement scenario):
    // 1) Student can no longer fetch archived figure binary (403) and new answers exclude V1
    await request(app).post(`/api/v1/documents/${gravDocId}/archive`).set('Authorization', ADMIN_TOKEN);
    const studentArchivedFig = await request(app)
      .get(`/api/v1/documents/figures/${gravFigId}`)
      .set('Authorization', STUDENT_TOKEN);
    expect(studentArchivedFig.status).toBe(403);

    // 2) Same-school Teacher STILL accesses immutable historical report AND historical archived figure binary (200)
    const teacherArchivedFig = await request(app)
      .get(`/api/v1/documents/figures/${gravFigId}`)
      .set('Authorization', TEACHER_TOKEN);
    expect(teacherArchivedFig.status).toBe(200);

    const teacherRepGet = await request(app).get('/api/v1/teacher/flagged').set('Authorization', TEACHER_TOKEN);
    expect(teacherRepGet.status).toBe(200);
    const histConvo = (teacherRepGet.body.data as Array<{
      conversationId: string;
      reportEvidences?: Array<{ reportCategory: string; reportReason?: string; visuals?: Array<{ title: string }> }>;
    }>).find((c) => c.conversationId === 'conv-hist-report-1');
    expect(histConvo?.reportEvidences?.[0]?.reportCategory).toBe('incorrect_figure');
    expect(histConvo?.reportEvidences?.[0]?.reportReason).toContain('Orbit figure shown');
    expect(histConvo?.reportEvidences?.[0]?.visuals?.[0]?.title).toContain('Historical Wrong Orbit');

    // TEST 9: Multi-school isolation — School B teacher sees 0 School A reports & 403 on School A figure binary
    const schoolBRepGet = await request(app).get('/api/v1/teacher/flagged').set('Authorization', OTHER_TEACHER_TOKEN);
    expect(schoolBRepGet.status).toBe(200);
    expect(schoolBRepGet.body.data).toHaveLength(0);
    const schoolBFigGet = await request(app)
      .get(`/api/v1/documents/figures/${gravFigId}`)
      .set('Authorization', OTHER_TEACHER_TOKEN);
    expect(schoolBFigGet.status).toBe(403);

    // TEST 11: Roman Gujarati visual query triggers cleanly
    const romanVis = selectConceptualFallbackVisuals({ query: 'Kepler na bijo niyam orbit area', subjectName: 'Physics' });
    expect(romanVis.some((v) => v.provenanceType === 'ORIGINAL_EXPLANATORY_DIAGRAM')).toBe(true);
  });
});
