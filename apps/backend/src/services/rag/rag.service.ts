import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import {
  CHAPTER_CATALOG_METADATA_NOTE,
  CLASS_LEVELS,
  GSEB_CHAPTERS,
  SUBJECTS,
  getDefaultAcademicYear,
  isSchoolAdminRole,
  type ApprovalStatus,
  DocumentChunk,
  DocumentFigure,
  DocumentSourceType,
  GroundingStatus,
  LearningDocument,
  type MaterialCoverageChapterRow,
  type MaterialCoverageSummary,
  MessageVisual,
  SourceCitation,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../../db/client';
import { demoStore } from '../../demo/data';
import { getPlatformAiSettings } from '../platform-config.service';
import { extractDocumentText, type ExtractedPage } from './pdf.extractor';
import { extractPdfFigures } from './pdf.figure-extractor';
import { assessVisualSupport, selectConceptualFallbackVisuals } from './diagram.fallback';
import { chunkExtractedPages } from './chunker';
import {
  areEmbeddingSpacesCompatible,
  cosineSimilarity,
  embedBatch,
  embedText,
  getConfiguredEmbeddingMetadata,
  isDenseNeuralEmbeddingProvider,
  LEGACY_GEMINI_EMBEDDING_SPACE_KEY,
} from './embedder';

const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10 MB
const SUPPORTED_DOC_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
]);
const LEARNING_MATERIALS_BUCKET = 'learning-materials';
const activeProcessingDocs = new Set<string>();

const MULTILINGUAL_SCIENCE_SYNONYMS: Array<[RegExp, string]> = [
  [/ન્યુટન|newton\s*no/i, 'newton'],
  [/બીજો\s*નિયમ|bijo\s*niyam/i, 'second law'],
  [/પહેલો\s*નિયમ|પ્રથમ\s*નિયમ|pahilo\s*niyam|pahelo\s*niyam/i, 'first law'],
  [/ત્રીજો\s*નિયમ|trijo\s*niyam/i, 'third law'],
  [/ત્રણેય\s*નિયમ|ત્રણ\s*નિયમ|trane\s*niyam/i, 'three laws orbit ellipse area period'],
  [/ગતિના\s*નિયમો|gati\s*na\s*niyam|niyam/i, 'laws motion'],
  [/વેગમાન|\bvegman\b/i, 'momentum'],
  [/\bવેગ\b|\bveg\b/i, 'velocity'],
  [/પ્રવેગ|\bpraveg\b/i, 'acceleration'],
  [/\bબળ\b|\bbal\b/i, 'force'],
  [/દળ|દ્રવ્યમાન|\bdal\b/i, 'mass'],
  [/કાર્ય|\bkarya\b/i, 'work'],
  [/ઊર્જા|\burja\b/i, 'energy'],
  [/શક્તિ|\bshakti\b/i, 'power'],
  [/ગુરુત્વાકર્ષણ|gurutvakarshan/i, 'gravitation gravity'],
  [/કેપલર/i, 'kepler planetary motion'],
  [/ઉપવલય|લંબવૃત્ત|upvalay|lambvrutt/i, 'ellipse elliptical orbit'],
  [/સૂર્ય|surya/i, 'sun focus'],
  [/ગ્રહ|grah/i, 'planet orbit'],
  [/ક્ષેત્રફળ|kshetrafal/i, 'area equal areas'],
  [/આવર્તકાળ|avartkal/i, 'time period'],
  [/ઉપસૂર|upsur/i, 'perihelion closest'],
  [/અપસૂર|apsur/i, 'aphelion farthest'],
  [/ઉષ્માગતિશાસ્ત્ર|ushmagatishastra/i, 'thermodynamics'],
  [/વિદ્યુત\s*પ્રવાહ|vidyut\s*pravah/i, 'electric current'],
  [/વિદ્યુત\s*ફ્લક્સ|vidyut\s*flux/i, 'electric flux gauss'],
  [/વિદ્યુતરાસાયણિક|ગેલ્વેનિક/i, 'galvanic electrochemical cell anode cathode'],
  [/સક્રિયકરણ/i, 'activation energy catalyst reaction'],
  [/ચુંબકીય|chumbakiya/i, 'magnetic magnetism'],
  [/પ્રકાશસંશ્લેષણ|હરિતકણ|prakashsanshleshan/i, 'photosynthesis chloroplast thylakoid stroma'],
  [/ચેતાકોષ/i, 'neuron axon dendrite synapse'],
  [/વિકલન|સ્પર્શક|\bvikalana\b/i, 'differentiation derivative tangent'],
  [/સંકલન|\bsankalana\b/i, 'integration integral'],
  [/રાસાયણિક\s*બંધન|rasayanik\s*bandhan/i, 'chemical bonding covalent'],
  [/મોલ|\bmole\b/i, 'mole stoichiometry'],
  [/સંતુલન|\bsantulan\b/i, 'equilibrium'],
];

/**
 * Expands Gujarati script and Roman Gujarati STEM terminology with canonical English
 * keywords during RAG search so cross-lingual questions retrieve the same school materials.
 */
export function expandMultilingualScienceQuery(query: string): string {
  const base = (query || '').trim();
  if (!base) return '';
  const extras: string[] = [];
  for (const [pattern, expansion] of MULTILINGUAL_SCIENCE_SYNONYMS) {
    if (pattern.test(base)) {
      extras.push(expansion);
    }
  }
  return extras.length > 0 ? `${base} ${extras.join(' ')}` : base;
}

export function normalizeDocExtension(mimeType: string): string {
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === 'text/markdown') return 'md';
  return 'txt';
}

export class DocumentAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentAuthorizationError';
  }
}

export class DocumentPayloadTooLargeError extends Error {
  constructor(message = 'Document exceeds maximum allowed size of 10MB.') {
    super(message);
    this.name = 'DocumentPayloadTooLargeError';
  }
}

export interface IngestDocumentInput {
  schoolId: string;
  uploadedBy: string;
  uploadedByRole?: string;
  board?: string;
  curriculumBasis?: string;
  academicYear?: string;
  classLevel: 11 | 12;
  subjectId?: string;
  subjectName: string;
  chapterId?: string;
  chapterName?: string;
  language?: string;
  title: string;
  sourceType: DocumentSourceType;
  sourceAuthority?: string;
  sourceUrl?: string;
  sourceEdition?: string;
  mimeType: string;
  fileBuffer: Buffer;
  allowNewVersion?: boolean;
}

export interface IngestDocumentResult {
  document: LearningDocument;
  duplicate?: boolean;
  embeddingProvider?: string;
}

export interface RetrieveContextInput {
  schoolId: string;
  classLevel: 11 | 12;
  subjectName: string;
  chapterName?: string;
  academicYear?: string;
  query: string;
  topK?: number;
}

export interface RetrieveContextResult {
  groundingStatus: GroundingStatus;
  citations: SourceCitation[];
  ragContext?: string;
  syllabusNote?: string;
  strictGroundedMode: boolean;
}

export interface RetrieveVisualsResult {
  visuals: MessageVisual[];
  aiReferenceImages: Array<{
    visualId: string;
    label: string;
    mimeType: 'image/png';
    dataBase64: string;
  }>;
  visualUnavailableReason?: string;
}

const VISUAL_INTENT_RE =
  /\b(diagram|figure|fig\.?|visual|visually|illustrat|draw|sketch|graph|plot|curve|structure|cell|organelle|pathway|cycle|circuit|ray|lens|mirror|orbit|ellipse|trajectory|inclined\s+plane|activation\s+energy|galvanic|tangent|derivative|anatomy|free\s+body|fbd|difference\s+between)\b|આકૃતિ|ગ્રાફ|દર્શાવો|ચિત્ર/i;

const KEYWORD_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was',
  'what', 'how', 'why', 'when', 'where', 'which', 'who', 'explain', 'describe',
  'state', 'show', 'using', 'use', 'between', 'difference', 'compare', 'diagram',
  'diagrams', 'figure', 'figures', 'visual', 'visually', 'suitable', 'formula',
  'about', 'concept', 'gujarati', 'english', 'hindi', 'સમજાવો', 'આકૃતિ', 'સાથે',
  'વચ્ચે', 'તફાવત', 'દર્શાવો', 'ગુજરાતીમાં',
]);

const PURE_TRIVIAL_RE =
  /^\s*(?:what is (?:the )?(?:si )?unit|define\s+unit|value of g\b|calculate\s+\d)/i;

function classifyVisualNeed(query: string, citations: SourceCitation[]): boolean {
  const q = query.trim();
  if (!q) return false;
  if (PURE_TRIVIAL_RE.test(q)) return false;
  if (VISUAL_INTENT_RE.test(q)) return true;
  // Trigger universally for conceptual explanations when approved school citations exist
  // (figure relevance threshold still filters out off-topic or ungrounded figures downstream)
  const expanded = expandMultilingualScienceQuery(q);
  if (
    citations.length > 0 &&
    /\b(explain|laws?|three|process|working|mechanism|derive|difference|compare|structure)\b|સમજાવો|નિયમ|નિયમો|પ્રક્રિયા|તફાવત/i.test(
      expanded
    )
  ) {
    return true;
  }
  return false;
}

function tokenizeKeywords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\u0a80-\u0aff\u0900-\u097f\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !KEYWORD_STOPWORDS.has(t))
  );
}

function keywordOverlapScore(query: string, chunkText: string, chapterName?: string): number {
  const qTokens = tokenizeKeywords(query);
  if (qTokens.size === 0) return 0;
  const cTokens = tokenizeKeywords(chunkText);
  let hits = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) hits++;
  }
  let score = hits / qTokens.size;
  if (hits > 0 && chapterName && chunkText.toLowerCase().includes(chapterName.toLowerCase())) {
    score += 0.15;
  }
  return Math.min(1, score);
}

export class RagService {
  async resolveSchoolAcademicYear(schoolId: string): Promise<string> {
    if (isDemoMode) {
      const schoolObj =
        demoStore.schools.find((s) => s.id === schoolId) || demoStore.schoolSettings;
      return schoolObj.academicYear || getDefaultAcademicYear();
    }
    const { data: schoolRow } = await supabase!
      .from('schools')
      .select('academic_year')
      .eq('id', schoolId)
      .maybeSingle();
    return (schoolRow?.academic_year as string | undefined) || getDefaultAcademicYear();
  }

  async getDocumentMetadataById(
    documentId: string,
    schoolId: string
  ): Promise<LearningDocument | null> {
    if (isDemoMode) {
      return (
        demoStore.documents.find((d) => d.id === documentId && d.schoolId === schoolId) || null
      );
    }
    const { data, error } = await supabase!
      .from('learning_documents')
      .select('*')
      .eq('id', documentId)
      .eq('school_id', schoolId)
      .maybeSingle();
    if (error || !data) return null;
    return mapSupabaseDocRow(data as Record<string, unknown>);
  }

  async isDocumentReferencedInEvidence(
    documentId: string,
    schoolId: string
  ): Promise<boolean> {
    if (isDemoMode) {
      return demoStore.reportEvidences.some(
        (ev) =>
          ev.schoolId === schoolId &&
          ((ev.citations || []).some((c) => c.documentId === documentId) ||
            (ev.visuals || []).some((v) => v.documentId === documentId))
      );
    }
    const { data, error } = await supabase!
      .from('reported_answer_evidence')
      .select('id, citations, visuals')
      .eq('school_id', schoolId)
      .limit(2000);
    if (error || !data) return false;
    return (data as Array<Record<string, unknown>>).some((row) => {
      const citations = Array.isArray(row.citations)
        ? (row.citations as Array<{ documentId?: string }>)
        : [];
      const visuals = Array.isArray(row.visuals)
        ? (row.visuals as Array<{ documentId?: string }>)
        : [];
      return (
        citations.some((c) => c.documentId === documentId) ||
        visuals.some((v) => v.documentId === documentId)
      );
    });
  }

  async ingestDocument(input: IngestDocumentInput): Promise<IngestDocumentResult> {
    if (!SUPPORTED_DOC_MIME_TYPES.has(input.mimeType)) {
      throw new Error('Unsupported document type. Upload PDF, TXT, or Markdown.');
    }
    if (input.fileBuffer.length === 0) {
      throw new Error('Document file is empty.');
    }
    if (input.fileBuffer.length > MAX_DOC_BYTES) {
      throw new DocumentPayloadTooLargeError('Document exceeds maximum allowed size of 10MB.');
    }

    const academicYear = input.academicYear || (await this.resolveSchoolAcademicYear(input.schoolId));
    const board = input.board || 'GSEB';
    const curriculumBasis = input.curriculumBasis || 'NCERT';
    const language = input.language || 'english';
    // Priority 0 security fix: uploaded documents NEVER auto-approve; always start as 'pending'
    const approvalStatus: ApprovalStatus = 'pending';
    const contentHash = crypto.createHash('sha256').update(input.fileBuffer).digest('hex');

    if (isDemoMode) {
      // Check duplicate hash for same school/year/class/subject
      const existingSameHash = demoStore.documents.find(
        (d) =>
          d.schoolId === input.schoolId &&
          d.academicYear === academicYear &&
          d.classLevel === input.classLevel &&
          d.subjectName.toLowerCase() === input.subjectName.toLowerCase() &&
          d.contentHash === contentHash
      );

      if (existingSameHash && !input.allowNewVersion) {
        return { document: existingSameHash, duplicate: true };
      }

      const priorVersions = demoStore.documents.filter(
        (d) =>
          d.schoolId === input.schoolId &&
          d.academicYear === academicYear &&
          d.classLevel === input.classLevel &&
          d.subjectName.toLowerCase() === input.subjectName.toLowerCase() &&
          d.title.toLowerCase() === input.title.trim().toLowerCase()
      );
      const version = priorVersions.length > 0
        ? Math.max(...priorVersions.map((d) => d.version)) + 1
        : 1;

      const docId = uuidv4();
      const now = new Date().toISOString();
      const storagePath = `${input.schoolId}/${docId}/v${version}.${normalizeDocExtension(input.mimeType)}`;
      demoStore.documentFiles.set(docId, Buffer.from(input.fileBuffer));

      const extraction = await extractDocumentText(input.fileBuffer, input.mimeType);
      if (extraction.status === 'needs_ocr') {
        const scannedFigCount = await this.indexExtractedFiguresForDoc({
          documentId: docId,
          schoolId: input.schoolId,
          academicYear,
          classLevel: input.classLevel,
          subjectName: input.subjectName,
          chapterName: input.chapterName,
          title: input.title.trim(),
          version,
          mimeType: input.mimeType,
          fileBuffer: input.fileBuffer,
          pages: [],
          approvalStatus: 'pending',
        });
        const doc: LearningDocument = {
          id: docId,
          schoolId: input.schoolId,
          uploadedBy: input.uploadedBy,
          uploadedByRole: input.uploadedByRole,
          board,
          curriculumBasis,
          academicYear,
          classLevel: input.classLevel,
          subjectId: input.subjectId,
          subjectName: input.subjectName,
          chapterId: input.chapterId,
          chapterName: input.chapterName,
          language,
          title: input.title.trim(),
          sourceType: input.sourceType,
          sourceAuthority: input.sourceAuthority,
          sourceUrl: input.sourceUrl,
          sourceEdition: input.sourceEdition,
          version,
          indexingVersion: 1,
          storagePath,
          contentHash,
          mimeType: input.mimeType,
          sizeBytes: input.fileBuffer.length,
          processingStatus: 'needs_ocr',
          approvalStatus: 'pending',
          chunkCount: 0,
          figureCount: scannedFigCount,
          errorMessage: extraction.errorMessage,
          createdAt: now,
          updatedAt: now,
        };
        demoStore.documents.push(doc);
        return { document: doc };
      }

      if (extraction.status === 'failed') {
        demoStore.documentFiles.delete(docId);
        throw new Error(extraction.errorMessage || 'Document text extraction failed.');
      }

      const rawChunks = chunkExtractedPages(extraction.pages, {
        defaultTopic: input.chapterName || input.title,
      });

      if (rawChunks.length === 0) {
        demoStore.documentFiles.delete(docId);
        throw new Error('No meaningful text chunks could be extracted from this document.');
      }

      const { vectors, provider } = await embedBatch(rawChunks.map((c) => c.chunkText));
      const figureCount = await this.indexExtractedFiguresForDoc({
        documentId: docId,
        schoolId: input.schoolId,
        academicYear,
        classLevel: input.classLevel,
        subjectName: input.subjectName,
        chapterName: input.chapterName,
        title: input.title.trim(),
        version,
        mimeType: input.mimeType,
        fileBuffer: input.fileBuffer,
        pages: extraction.pages,
        approvalStatus,
      });

      const doc: LearningDocument = {
        id: docId,
        schoolId: input.schoolId,
        uploadedBy: input.uploadedBy,
        uploadedByRole: input.uploadedByRole,
        board,
        curriculumBasis,
        academicYear,
        classLevel: input.classLevel,
        subjectId: input.subjectId,
        subjectName: input.subjectName,
        chapterId: input.chapterId,
        chapterName: input.chapterName,
        language,
        title: input.title.trim(),
        sourceType: input.sourceType,
        sourceAuthority: input.sourceAuthority,
        sourceUrl: input.sourceUrl,
        sourceEdition: input.sourceEdition,
        version,
        indexingVersion: 1,
        storagePath,
        contentHash,
        mimeType: input.mimeType,
        sizeBytes: input.fileBuffer.length,
        processingStatus: 'indexed',
        approvalStatus,
        chunkCount: rawChunks.length,
        figureCount,
        allowFigureDisplay: true,
        createdAt: now,
        updatedAt: now,
      };

      const storedChunks: DocumentChunk[] = rawChunks.map((rc, i) => ({
        id: uuidv4(),
        documentId: docId,
        schoolId: input.schoolId,
        academicYear,
        classLevel: input.classLevel,
        subjectName: input.subjectName,
        chapterName: input.chapterName,
        sectionTitle: rc.sectionTitle,
        topic: rc.topic,
        language,
        pageNumber: rc.pageNumber,
        chunkIndex: rc.chunkIndex,
        chunkText: rc.chunkText,
        embedding: vectors[i],
        approvalStatus,
        createdAt: now,
      }));

      demoStore.documents.push(doc);
      demoStore.chunks.push(...storedChunks);
      return { document: doc, embeddingProvider: provider };
    }

    // ── Supabase PostgreSQL + pgvector persistence ───────────────────────────
    const { data: existingDoc } = await supabase!
      .from('learning_documents')
      .select('*')
      .eq('school_id', input.schoolId)
      .eq('academic_year', academicYear)
      .eq('class_level', input.classLevel)
      .eq('subject_name', input.subjectName)
      .eq('content_hash', contentHash)
      .limit(1)
      .maybeSingle();

    if (existingDoc && !input.allowNewVersion) {
      return {
        document: mapSupabaseDocRow(existingDoc as Record<string, unknown>),
        duplicate: true,
      };
    }

    const { data: sameTitleDocs } = await supabase!
      .from('learning_documents')
      .select('version')
      .eq('school_id', input.schoolId)
      .eq('academic_year', academicYear)
      .eq('class_level', input.classLevel)
      .eq('subject_name', input.subjectName)
      .ilike('title', input.title.trim());

    const version = sameTitleDocs && sameTitleDocs.length > 0
      ? Math.max(...sameTitleDocs.map((d: { version: number }) => d.version)) + 1
      : 1;

    const docId = uuidv4();
    const storagePath = `${input.schoolId}/${docId}/v${version}.${normalizeDocExtension(input.mimeType)}`;
    let persistedStoragePath: string | null = null;
    try {
      const { error: uploadErr } = await supabase!.storage
        .from(LEARNING_MATERIALS_BUCKET)
        .upload(storagePath, input.fileBuffer, {
          contentType: input.mimeType,
          upsert: false,
        });
      if (!uploadErr) {
        persistedStoragePath = storagePath;
      } else {
        console.warn('[RAG Storage] Bucket upload skipped/unavailable:', uploadErr.message);
      }
    } catch {
      // Continue with DB extraction if learning-materials bucket isn't provisioned yet
    }

    const extraction = await extractDocumentText(input.fileBuffer, input.mimeType);

    if (extraction.status === 'needs_ocr') {
      const { data: inserted, error } = await supabase!
        .from('learning_documents')
        .insert({
          id: docId,
          school_id: input.schoolId,
          uploaded_by: input.uploadedBy,
          uploaded_by_role: input.uploadedByRole || null,
          board,
          curriculum_basis: curriculumBasis,
          academic_year: academicYear,
          class_level: input.classLevel,
          subject_id: input.subjectId || null,
          subject_name: input.subjectName,
          chapter_id: input.chapterId || null,
          chapter_name: input.chapterName || null,
          language,
          title: input.title.trim(),
          source_type: input.sourceType,
          source_authority: input.sourceAuthority || null,
          source_url: input.sourceUrl || null,
          source_edition: input.sourceEdition || null,
          version,
          storage_path: persistedStoragePath,
          indexing_version: 1,
          content_hash: contentHash,
          mime_type: input.mimeType,
          size_bytes: input.fileBuffer.length,
          processing_status: 'needs_ocr',
          approval_status: 'pending',
          chunk_count: 0,
          error_message: extraction.errorMessage,
        })
        .select()
        .single();
      if (error) {
        if (persistedStoragePath) {
          await supabase!.storage.from(LEARNING_MATERIALS_BUCKET).remove([persistedStoragePath]);
        }
        throw error;
      }
      return { document: mapSupabaseDocRow(inserted as Record<string, unknown>) };
    }

    if (extraction.status === 'failed') {
      if (persistedStoragePath) {
        await supabase!.storage.from(LEARNING_MATERIALS_BUCKET).remove([persistedStoragePath]);
      }
      throw new Error(extraction.errorMessage || 'Document text extraction failed.');
    }

    const rawChunks = chunkExtractedPages(extraction.pages, {
      defaultTopic: input.chapterName || input.title,
    });
    if (rawChunks.length === 0) {
      if (persistedStoragePath) {
        await supabase!.storage.from(LEARNING_MATERIALS_BUCKET).remove([persistedStoragePath]);
      }
      throw new Error('No meaningful text chunks could be extracted from this document.');
    }

    // Track document in 'processing' state first so interrupted embedding/indexing never marks failed work 'indexed'
    const { data: processingRow, error: procInsertErr } = await supabase!
      .from('learning_documents')
      .insert({
        id: docId,
        school_id: input.schoolId,
        uploaded_by: input.uploadedBy,
        uploaded_by_role: input.uploadedByRole || null,
        board,
        curriculum_basis: curriculumBasis,
        academic_year: academicYear,
        class_level: input.classLevel,
        subject_id: input.subjectId || null,
        subject_name: input.subjectName,
        chapter_id: input.chapterId || null,
        chapter_name: input.chapterName || null,
        language,
        title: input.title.trim(),
        source_type: input.sourceType,
        source_authority: input.sourceAuthority || null,
        source_url: input.sourceUrl || null,
        source_edition: input.sourceEdition || null,
        version,
        storage_path: persistedStoragePath,
        indexing_version: 1,
        content_hash: contentHash,
        mime_type: input.mimeType,
        size_bytes: input.fileBuffer.length,
        processing_status: 'processing',
        approval_status: approvalStatus,
        chunk_count: 0,
      })
      .select()
      .single();

    if (procInsertErr || !processingRow) {
      if (persistedStoragePath) {
        await supabase!.storage.from(LEARNING_MATERIALS_BUCKET).remove([persistedStoragePath]);
      }
      throw procInsertErr || new Error('Failed to create document record');
    }

    activeProcessingDocs.add(docId);
    try {
      const { vectors, provider } = await embedBatch(rawChunks.map((c) => c.chunkText));

      const chunkRows = rawChunks.map((rc, idx) => ({
        id: uuidv4(),
        document_id: docId,
        school_id: input.schoolId,
        academic_year: academicYear,
        class_level: input.classLevel,
        subject_name: input.subjectName,
        chapter_name: input.chapterName || null,
        section_title: rc.sectionTitle || null,
        topic: rc.topic || null,
        language,
        page_number: rc.pageNumber,
        chunk_index: rc.chunkIndex,
        chunk_text: rc.chunkText,
        embedding: `[${vectors[idx].join(',')}]`,
        approval_status: approvalStatus,
      }));

      const BATCH_SIZE = 250;
      for (let i = 0; i < chunkRows.length; i += BATCH_SIZE) {
        const slice = chunkRows.slice(i, i + BATCH_SIZE);
        const { error: chunkErr } = await supabase!.from('document_chunks').insert(slice);
        if (chunkErr) {
          await supabase!.from('document_chunks').delete().eq('document_id', docId);
          throw chunkErr;
        }
      }

      const figureCount = await this.indexExtractedFiguresForDoc({
        documentId: docId,
        schoolId: input.schoolId,
        academicYear,
        classLevel: input.classLevel,
        subjectName: input.subjectName,
        chapterName: input.chapterName,
        title: input.title.trim(),
        version,
        mimeType: input.mimeType,
        fileBuffer: input.fileBuffer,
        pages: extraction.pages,
        approvalStatus,
      });

      const { data: indexedDoc, error: finalizeErr } = await supabase!
        .from('learning_documents')
        .update({
          processing_status: 'indexed',
          chunk_count: rawChunks.length,
          figure_count: figureCount,
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', docId)
        .select()
        .single();

      if (finalizeErr || !indexedDoc) throw finalizeErr || new Error('Failed to finalize document');

      return {
        document: mapSupabaseDocRow(indexedDoc as Record<string, unknown>),
        embeddingProvider: provider,
      };
    } catch (procErr) {
      const msg = procErr instanceof Error ? procErr.message : 'Indexing failed';
      await supabase!
        .from('learning_documents')
        .update({
          processing_status: 'failed',
          chunk_count: 0,
          error_message: msg.slice(0, 400),
          updated_at: new Date().toISOString(),
        })
        .eq('id', docId);
      throw procErr;
    } finally {
      activeProcessingDocs.delete(docId);
    }
  }

  async listDocuments(schoolId: string): Promise<LearningDocument[]> {
    if (isDemoMode) {
      return demoStore.documents
        .filter((d) => d.schoolId === schoolId)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    const { data, error } = await supabase!
      .from('learning_documents')
      .select('*')
      .eq('school_id', schoolId)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return (data || []).map((r) => mapSupabaseDocRow(r as Record<string, unknown>));
  }

  async getDocumentPreview(
    documentId: string,
    schoolId: string,
    limit = 20
  ): Promise<{
    document: LearningDocument;
    chunks: Array<{
      id: string;
      chunkIndex: number;
      pageNumber: number | null;
      sectionTitle?: string;
      topic?: string;
      chunkText: string;
    }>;
    figures: DocumentFigure[];
  } | null> {
    if (isDemoMode) {
      const doc = demoStore.documents.find((d) => d.id === documentId && d.schoolId === schoolId);
      if (!doc) return null;
      const chunks = demoStore.chunks
        .filter((c) => c.documentId === documentId && c.schoolId === schoolId)
        .sort((a, b) => a.chunkIndex - b.chunkIndex)
        .slice(0, limit)
        .map((c) => ({
          id: c.id,
          chunkIndex: c.chunkIndex,
          pageNumber: c.pageNumber,
          sectionTitle: c.sectionTitle,
          topic: c.topic,
          chunkText: c.chunkText,
        }));
      const figures = demoStore.figures
        .filter((f) => f.documentId === documentId && f.schoolId === schoolId)
        .sort((a, b) => a.pageNumber - b.pageNumber);
      return { document: doc, chunks, figures };
    }

    const { data: docRow, error: docErr } = await supabase!
      .from('learning_documents')
      .select('*')
      .eq('id', documentId)
      .eq('school_id', schoolId)
      .maybeSingle();

    if (docErr || !docRow) return null;

    const { data: chunkRows, error: chunkErr } = await supabase!
      .from('document_chunks')
      .select('id, chunk_index, page_number, section_title, topic, chunk_text')
      .eq('document_id', documentId)
      .eq('school_id', schoolId)
      .order('chunk_index', { ascending: true })
      .limit(limit);

    if (chunkErr) throw chunkErr;

    const doc = mapSupabaseDocRow(docRow as Record<string, unknown>);
    let figures: DocumentFigure[] = [];
    try {
      const { data: figRows } = await supabase!
        .from('document_figures')
        .select('*')
        .eq('document_id', documentId)
        .eq('school_id', schoolId)
        .order('page_number', { ascending: true })
        .limit(30);
      figures = (figRows || []).map((f: Record<string, unknown>) => mapSupabaseFigureRow(f, doc));
    } catch {
      figures = [];
    }

    return {
      document: doc,
      chunks: (chunkRows || []).map((c: Record<string, unknown>) => ({
        id: c.id as string,
        chunkIndex: c.chunk_index as number,
        pageNumber: (c.page_number as number | null) ?? null,
        sectionTitle: (c.section_title as string | null) ?? undefined,
        topic: (c.topic as string | null) ?? undefined,
        chunkText: c.chunk_text as string,
      })),
      figures,
    };
  }

  async reprocessDocument(documentId: string, schoolId: string): Promise<LearningDocument | null> {
    if (activeProcessingDocs.has(documentId)) {
      throw new Error('This document is already being processed. Please wait.');
    }

    activeProcessingDocs.add(documentId);
    const now = new Date().toISOString();
    try {
      if (isDemoMode) {
        const doc = demoStore.documents.find((d) => d.id === documentId && d.schoolId === schoolId);
        if (!doc) return null;
        const fileBuf = demoStore.documentFiles.get(documentId);
        if (!fileBuf) {
          throw new Error('Stored binary file is unavailable for reprocessing. Upload a new version instead.');
        }

        doc.processingStatus = 'processing';
        doc.updatedAt = now;

        const extraction = await extractDocumentText(fileBuf, doc.mimeType);
        if (extraction.status === 'needs_ocr') {
          doc.processingStatus = 'needs_ocr';
          doc.approvalStatus = 'pending';
          doc.chunkCount = 0;
          doc.errorMessage = extraction.errorMessage;
          demoStore.chunks = demoStore.chunks.filter((c) => c.documentId !== documentId);
          return doc;
        }
        if (extraction.status === 'failed') {
          doc.processingStatus = 'failed';
          doc.approvalStatus = 'pending';
          doc.chunkCount = 0;
          doc.errorMessage = extraction.errorMessage || 'Document reprocessing failed.';
          demoStore.chunks = demoStore.chunks.filter((c) => c.documentId !== documentId);
          return doc;
        }

        const rawChunks = chunkExtractedPages(extraction.pages, {
          defaultTopic: doc.chapterName || doc.title,
        });
        if (rawChunks.length === 0) {
          doc.processingStatus = 'failed';
          doc.approvalStatus = 'pending';
          doc.chunkCount = 0;
          doc.errorMessage = 'No meaningful text chunks could be extracted.';
          return doc;
        }

        const { vectors } = await embedBatch(rawChunks.map((c) => c.chunkText));
        demoStore.chunks = demoStore.chunks.filter((c) => c.documentId !== documentId);
        for (let i = 0; i < rawChunks.length; i++) {
          const rc = rawChunks[i];
          demoStore.chunks.push({
            id: uuidv4(),
            documentId,
            schoolId: doc.schoolId,
            academicYear: doc.academicYear,
            classLevel: doc.classLevel,
            subjectName: doc.subjectName,
            chapterName: doc.chapterName,
            sectionTitle: rc.sectionTitle,
            topic: rc.topic,
            language: doc.language,
            pageNumber: rc.pageNumber,
            chunkIndex: rc.chunkIndex,
            chunkText: rc.chunkText,
            embedding: vectors[i],
            approvalStatus: 'pending',
            createdAt: now,
          });
        }
        const figureCount = await this.indexExtractedFiguresForDoc({
          documentId,
          schoolId: doc.schoolId,
          academicYear: doc.academicYear,
          classLevel: doc.classLevel,
          subjectName: doc.subjectName,
          chapterName: doc.chapterName,
          title: doc.title,
          version: doc.version,
          mimeType: doc.mimeType,
          fileBuffer: fileBuf,
          pages: extraction.pages,
          approvalStatus: 'pending',
        });
        doc.indexingVersion = (doc.indexingVersion || 1) + 1;
        doc.processingStatus = 'indexed';
        doc.approvalStatus = 'pending';
        doc.chunkCount = rawChunks.length;
        doc.figureCount = figureCount;
        doc.errorMessage = undefined;
        doc.updatedAt = new Date().toISOString();
        return doc;
      }

      const { data: row, error: fetchErr } = await supabase!
        .from('learning_documents')
        .select('*')
        .eq('id', documentId)
        .eq('school_id', schoolId)
        .maybeSingle();

      if (fetchErr || !row) return null;
      const doc = mapSupabaseDocRow(row as Record<string, unknown>);
      if (!doc.storagePath) {
        throw new Error('Stored binary file is unavailable for reprocessing. Upload a new version instead.');
      }

      await supabase!
        .from('learning_documents')
        .update({ processing_status: 'processing', updated_at: now })
        .eq('id', documentId)
        .eq('school_id', schoolId);

      const { data: fileBlob, error: dlErr } = await supabase!.storage
        .from(LEARNING_MATERIALS_BUCKET)
        .download(doc.storagePath);

      if (dlErr || !fileBlob) {
        await supabase!
          .from('learning_documents')
          .update({
            processing_status: 'failed',
            approval_status: 'pending',
            chunk_count: 0,
            error_message: 'Stored source file could not be downloaded for reprocessing.',
            updated_at: new Date().toISOString(),
          })
          .eq('id', documentId);
        throw new Error('Stored source file could not be downloaded for reprocessing.');
      }

      const buffer = Buffer.from(await fileBlob.arrayBuffer());
      const extraction = await extractDocumentText(buffer, doc.mimeType);

      if (extraction.status === 'needs_ocr' || extraction.status === 'failed') {
        await supabase!.from('document_chunks').delete().eq('document_id', documentId);
        const { data: failedDoc } = await supabase!
          .from('learning_documents')
          .update({
            processing_status: extraction.status === 'needs_ocr' ? 'needs_ocr' : 'failed',
            approval_status: 'pending',
            chunk_count: 0,
            error_message: extraction.errorMessage || 'Document processing failed.',
            updated_at: new Date().toISOString(),
          })
          .eq('id', documentId)
          .select()
          .single();
        return failedDoc ? mapSupabaseDocRow(failedDoc as Record<string, unknown>) : null;
      }

      const rawChunks = chunkExtractedPages(extraction.pages, {
        defaultTopic: doc.chapterName || doc.title,
      });
      if (rawChunks.length === 0) {
        await supabase!.from('document_chunks').delete().eq('document_id', documentId);
        const { data: emptyDoc } = await supabase!
          .from('learning_documents')
          .update({
            processing_status: 'failed',
            approval_status: 'pending',
            chunk_count: 0,
            error_message: 'No meaningful text chunks extracted.',
            updated_at: new Date().toISOString(),
          })
          .eq('id', documentId)
          .select()
          .single();
        return emptyDoc ? mapSupabaseDocRow(emptyDoc as Record<string, unknown>) : null;
      }

      const { vectors } = await embedBatch(rawChunks.map((c) => c.chunkText));
      await supabase!.from('document_chunks').delete().eq('document_id', documentId);

      const chunkRows = rawChunks.map((rc, idx) => ({
        id: uuidv4(),
        document_id: documentId,
        school_id: doc.schoolId,
        academic_year: doc.academicYear,
        class_level: doc.classLevel,
        subject_name: doc.subjectName,
        chapter_name: doc.chapterName || null,
        section_title: rc.sectionTitle || null,
        topic: rc.topic || null,
        language: doc.language,
        page_number: rc.pageNumber,
        chunk_index: rc.chunkIndex,
        chunk_text: rc.chunkText,
        embedding: `[${vectors[idx].join(',')}]`,
        approval_status: 'pending',
      }));

      for (let i = 0; i < chunkRows.length; i += 250) {
        const { error: chunkErr } = await supabase!.from('document_chunks').insert(chunkRows.slice(i, i + 250));
        if (chunkErr) throw chunkErr;
      }

      const figureCount = await this.indexExtractedFiguresForDoc({
        documentId,
        schoolId: doc.schoolId,
        academicYear: doc.academicYear,
        classLevel: doc.classLevel,
        subjectName: doc.subjectName,
        chapterName: doc.chapterName,
        title: doc.title,
        version: doc.version,
        mimeType: doc.mimeType,
        fileBuffer: buffer,
        pages: extraction.pages,
        approvalStatus: 'pending',
      });

      const { data: updatedRow, error: updErr } = await supabase!
        .from('learning_documents')
        .update({
          processing_status: 'indexed',
          approval_status: 'pending',
          chunk_count: rawChunks.length,
          figure_count: figureCount,
          indexing_version: (doc.indexingVersion || 1) + 1,
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', documentId)
        .select()
        .single();

      if (updErr || !updatedRow) throw updErr || new Error('Failed to finalize reprocessed document');
      return mapSupabaseDocRow(updatedRow as Record<string, unknown>);
    } finally {
      activeProcessingDocs.delete(documentId);
    }
  }

  async recoverInterruptedJobs(): Promise<{ checked: number; recovered: number; failed: number }> {
    let checked = 0;
    let recovered = 0;
    let failed = 0;

    if (isDemoMode) {
      const pendingDocs = demoStore.documents.filter(
        (d) =>
          (d.processingStatus === 'pending' ||
            d.processingStatus === 'queued' ||
            d.processingStatus === 'processing') &&
          !activeProcessingDocs.has(d.id)
      );
      checked = pendingDocs.length;
      for (const doc of pendingDocs) {
        try {
          const res = await this.reprocessDocument(doc.id, doc.schoolId);
          if (res?.processingStatus === 'indexed' || res?.processingStatus === 'needs_ocr') {
            recovered++;
          } else {
            failed++;
          }
        } catch {
          doc.processingStatus = 'failed';
          doc.errorMessage = 'Interrupted job could not recover automatically; retry or re-upload.';
          failed++;
        }
      }
      return { checked, recovered, failed };
    }

    if (!supabase) return { checked: 0, recovered: 0, failed: 0 };
    const { data: stuckRows, error } = await supabase
      .from('learning_documents')
      .select('id, school_id')
      .in('processing_status', ['pending', 'queued', 'processing'])
      .order('created_at', { ascending: true })
      .limit(20);

    if (error || !stuckRows) return { checked: 0, recovered: 0, failed: 0 };
    checked = stuckRows.length;

    for (const row of stuckRows as Array<{ id: string; school_id: string }>) {
      if (activeProcessingDocs.has(row.id)) continue;
      try {
        const res = await this.reprocessDocument(row.id, row.school_id);
        if (res?.processingStatus === 'indexed' || res?.processingStatus === 'needs_ocr') {
          recovered++;
        } else {
          failed++;
        }
      } catch (err) {
        await supabase
          .from('learning_documents')
          .update({
            processing_status: 'failed',
            error_message: err instanceof Error ? err.message.slice(0, 300) : 'Recovery failed',
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);
        failed++;
      }
    }

    return { checked, recovered, failed };
  }

  async updateDocumentApproval(
    documentId: string,
    schoolId: string,
    approvalStatus: ApprovalStatus,
    reviewer?: {
      reviewedBy: string;
      reviewerRole: string;
      isAcademicReviewer?: boolean;
      reviewerNotes?: string;
      sourceAuthority?: string;
      sourceEdition?: string;
    }
  ): Promise<LearningDocument | null> {
    const assertApprovalAllowed = (
      uploadedBy: string,
      sourceType: DocumentSourceType,
      processingStatus: string
    ) => {
      const reviewerIsSchoolAdmin = reviewer ? isSchoolAdminRole(reviewer.reviewerRole) : false;

      if (approvalStatus === 'approved') {
        if (processingStatus !== 'indexed') {
          throw new DocumentAuthorizationError(
            'Only cleanly indexed documents can be approved for student retrieval.'
          );
        }
        if (reviewer && !reviewerIsSchoolAdmin && uploadedBy === reviewer.reviewedBy) {
          throw new DocumentAuthorizationError(
            'Uploaders cannot self-approve their own document. An administrator or designated Academic Reviewer must approve it.'
          );
        }
        if (
          reviewer &&
          (sourceType === 'ncert_textbook' || sourceType === 'gseb_syllabus') &&
          !reviewerIsSchoolAdmin
        ) {
          throw new DocumentAuthorizationError(
            'NCERT textbook and GSEB syllabus sources require school administrator approval.'
          );
        }
        if (
          reviewer &&
          !reviewerIsSchoolAdmin &&
          reviewer.isAcademicReviewer === false
        ) {
          throw new DocumentAuthorizationError(
            'Only designated Academic Reviewers or School Administrators can approve materials.'
          );
        }
      }

      if (
        (approvalStatus === 'rejected' || approvalStatus === 'archived') &&
        reviewer &&
        !reviewerIsSchoolAdmin
      ) {
        if (sourceType === 'ncert_textbook' || sourceType === 'gseb_syllabus') {
          throw new DocumentAuthorizationError(
            'NCERT textbook and GSEB syllabus sources can only be rejected or archived by a school administrator.'
          );
        }
        if (reviewer.isAcademicReviewer === false && uploadedBy !== reviewer.reviewedBy) {
          throw new DocumentAuthorizationError(
            'Only designated Academic Reviewers or School Administrators can reject/archive peer materials.'
          );
        }
      }
    };

    const now = new Date().toISOString();

    if (isDemoMode) {
      const doc = demoStore.documents.find(
        (d) => d.id === documentId && d.schoolId === schoolId
      );
      if (!doc) return null;

      assertApprovalAllowed(doc.uploadedBy, doc.sourceType, doc.processingStatus);

      doc.approvalStatus = approvalStatus;
      doc.updatedAt = now;
      doc.archivedAt = approvalStatus === 'archived' ? now : undefined;
      if (reviewer) {
        doc.reviewedBy = reviewer.reviewedBy;
        doc.reviewedAt = now;
        if (reviewer.reviewerNotes !== undefined) doc.reviewerNotes = reviewer.reviewerNotes;
        if (reviewer.sourceAuthority !== undefined) doc.sourceAuthority = reviewer.sourceAuthority;
        if (reviewer.sourceEdition !== undefined) doc.sourceEdition = reviewer.sourceEdition;
      }
      for (const ch of demoStore.chunks) {
        if (ch.documentId === documentId) ch.approvalStatus = approvalStatus;
      }
      for (const fg of demoStore.figures) {
        if (fg.documentId === documentId) fg.approvalStatus = approvalStatus;
      }

      // Auto-archive superseded prior approved versions of the same material
      if (approvalStatus === 'approved') {
        for (const older of demoStore.documents) {
          if (
            older.id !== documentId &&
            older.schoolId === doc.schoolId &&
            older.academicYear === doc.academicYear &&
            older.classLevel === doc.classLevel &&
            older.subjectName.toLowerCase() === doc.subjectName.toLowerCase() &&
            older.title.trim().toLowerCase() === doc.title.trim().toLowerCase() &&
            older.approvalStatus === 'approved'
          ) {
            older.approvalStatus = 'archived';
            older.archivedAt = now;
            older.replacedByDocumentId = documentId;
            older.updatedAt = now;
            for (const ch of demoStore.chunks) {
              if (ch.documentId === older.id) ch.approvalStatus = 'archived';
            }
            for (const fg of demoStore.figures) {
              if (fg.documentId === older.id) fg.approvalStatus = 'archived';
            }
          }
        }
      }
      return doc;
    }

    const { data: existing, error: fetchErr } = await supabase!
      .from('learning_documents')
      .select('id, uploaded_by, source_type, processing_status, academic_year, class_level, subject_name, title')
      .eq('id', documentId)
      .eq('school_id', schoolId)
      .single();

    if (fetchErr || !existing) return null;

    assertApprovalAllowed(
      existing.uploaded_by as string,
      existing.source_type as DocumentSourceType,
      existing.processing_status as string
    );

    const updatePayload: Record<string, unknown> = {
      approval_status: approvalStatus,
      archived_at: approvalStatus === 'archived' ? now : null,
      updated_at: now,
    };
    if (reviewer) {
      updatePayload.reviewed_by = reviewer.reviewedBy;
      updatePayload.reviewed_at = now;
      if (reviewer.reviewerNotes !== undefined) updatePayload.reviewer_notes = reviewer.reviewerNotes;
      if (reviewer.sourceAuthority !== undefined) updatePayload.source_authority = reviewer.sourceAuthority;
      if (reviewer.sourceEdition !== undefined) updatePayload.source_edition = reviewer.sourceEdition;
    }

    const { data, error } = await supabase!
      .from('learning_documents')
      .update(updatePayload)
      .eq('id', documentId)
      .eq('school_id', schoolId)
      .select()
      .single();

    if (error || !data) return null;
    await supabase!
      .from('document_chunks')
      .update({ approval_status: approvalStatus })
      .eq('document_id', documentId)
      .eq('school_id', schoolId);

    try {
      await supabase!
        .from('document_figures')
        .update({ approval_status: approvalStatus })
        .eq('document_id', documentId)
        .eq('school_id', schoolId);
    } catch { /* non-fatal before 006 */ }

    // Auto-archive superseded prior approved versions of the same document title in scope
    if (approvalStatus === 'approved') {
      const { data: superseded } = await supabase!
        .from('learning_documents')
        .select('id')
        .eq('school_id', schoolId)
        .eq('academic_year', existing.academic_year)
        .eq('class_level', existing.class_level)
        .eq('subject_name', existing.subject_name)
        .ilike('title', (existing.title as string).trim())
        .eq('approval_status', 'approved')
        .neq('id', documentId);

      const oldIds = (superseded || []).map((r: { id: string }) => r.id);
      if (oldIds.length > 0) {
        await supabase!
          .from('learning_documents')
          .update({
            approval_status: 'archived',
            archived_at: now,
            replaced_by_document_id: documentId,
            updated_at: now,
          })
          .in('id', oldIds)
          .eq('school_id', schoolId);
        await supabase!
          .from('document_chunks')
          .update({ approval_status: 'archived' })
          .in('document_id', oldIds)
          .eq('school_id', schoolId);
        try {
          await supabase!
            .from('document_figures')
            .update({ approval_status: 'archived' })
            .in('document_id', oldIds)
            .eq('school_id', schoolId);
        } catch { /* non-fatal before 006 */ }
      }
    }

    return mapSupabaseDocRow(data as Record<string, unknown>);
  }

  async deleteDocument(documentId: string, schoolId: string): Promise<boolean> {
    if (isDemoMode) {
      const idx = demoStore.documents.findIndex(
        (d) => d.id === documentId && d.schoolId === schoolId
      );
      if (idx === -1) return false;
      demoStore.documents.splice(idx, 1);
      demoStore.documentFiles.delete(documentId);
      demoStore.chunks = demoStore.chunks.filter((c) => c.documentId !== documentId);
      const removedFigs = demoStore.figures.filter((f) => f.documentId === documentId);
      for (const fg of removedFigs) demoStore.figureFiles.delete(fg.id);
      demoStore.figures = demoStore.figures.filter((f) => f.documentId !== documentId);
      return true;
    }

    const { data: existing } = await supabase!
      .from('learning_documents')
      .select('id, storage_path')
      .eq('id', documentId)
      .eq('school_id', schoolId)
      .maybeSingle();

    if (!existing) return false;

    let figPaths: string[] = [];
    try {
      const { data: figRows } = await supabase!
        .from('document_figures')
        .select('storage_path')
        .eq('document_id', documentId)
        .eq('school_id', schoolId);
      figPaths = (figRows || [])
        .map((f: { storage_path?: string | null }) => f.storage_path)
        .filter((p): p is string => Boolean(p));
    } catch { figPaths = []; }

    const { error } = await supabase!
      .from('learning_documents')
      .delete()
      .eq('id', documentId)
      .eq('school_id', schoolId);

    if (error) throw error;

    const toRemove = [
      ...(existing.storage_path ? [existing.storage_path as string] : []),
      ...figPaths,
    ];
    if (toRemove.length > 0) {
      await supabase!.storage.from(LEARNING_MATERIALS_BUCKET).remove(toRemove);
    }
    return true;
  }

  async retrieveRelevantContext(input: RetrieveContextInput): Promise<RetrieveContextResult> {
    const topK = input.topK ?? 4;
    const platformSettings = await getPlatformAiSettings();

    if (isDemoMode) {
      const schoolObj =
        demoStore.schools.find((s) => s.id === input.schoolId) || demoStore.schoolSettings;
      const strictGroundedMode =
        platformSettings.groundingPolicy === 'always_strict'
          ? true
          : platformSettings.groundingPolicy === 'disabled_strict'
            ? false
            : Boolean(schoolObj.strictGroundedMode);
      const academicYear =
        input.academicYear || schoolObj.academicYear || getDefaultAcademicYear();

      // Never match random chunks for an unreadable/empty query (e.g., unreadable image-only upload)
      if (!input.query.trim()) {
        return {
          groundingStatus: strictGroundedMode ? 'unverified' : 'general_ai',
          citations: [],
          strictGroundedMode,
        };
      }

      // Manual topic mapping decoupled: RAG relies strictly on indexed/approved school materials
      // and never emits "Out of Syllabus" / exclusion claims from unverified curriculum_topics rows.
      const syllabusNote: string | undefined = undefined;

      // Expand Gujarati script and Roman Gujarati STEM terms for cross-lingual retrieval
      const searchQuery = expandMultilingualScienceQuery(
        input.chapterName ? `${input.chapterName} ${input.query}` : input.query
      );

      // Filter strictly to approved, non-archived indexed documents in THIS school + class + subject + year
      const approvedDocs = demoStore.documents.filter(
        (d) =>
          d.schoolId === input.schoolId &&
          d.classLevel === input.classLevel &&
          d.subjectName.toLowerCase() === input.subjectName.toLowerCase() &&
          d.approvalStatus === 'approved' &&
          d.processingStatus === 'indexed' &&
          !d.archivedAt &&
          d.academicYear === academicYear
      );

      if (approvedDocs.length === 0) {
        return {
          groundingStatus: strictGroundedMode ? 'unverified' : 'general_ai',
          citations: [],
          syllabusNote,
          strictGroundedMode,
        };
      }

      const approvedDocMap = new Map(approvedDocs.map((d) => [d.id, d]));
      const candidateChunks = demoStore.chunks.filter(
        (c) =>
          c.schoolId === input.schoolId &&
          c.classLevel === input.classLevel &&
          c.subjectName.toLowerCase() === input.subjectName.toLowerCase() &&
          c.approvalStatus === 'approved' &&
          approvedDocMap.has(c.documentId)
      );

      if (candidateChunks.length === 0) {
        return {
          groundingStatus: strictGroundedMode ? 'unverified' : 'general_ai',
          citations: [],
          syllabusNote,
          strictGroundedMode,
        };
      }

      const { vector: queryVec, provider: embedProvider } = await embedText(searchQuery);
      const scored = candidateChunks
        .map((chunk) => {
          const vecSim = cosineSimilarity(queryVec, chunk.embedding);
          const kwScore = keywordOverlapScore(searchQuery, chunk.chunkText, chunk.chapterName);
          const chapterBoost =
            input.chapterName &&
            chunk.chapterName &&
            chunk.chapterName.toLowerCase() === input.chapterName.toLowerCase()
              ? 0.1
              : 0;
          const combined = Math.min(1, vecSim * 0.7 + kwScore * 0.3 + chapterBoost);
          return { chunk, similarity: Number(combined.toFixed(3)), kwScore, vecSim };
        })
        .sort((a, b) => b.similarity - a.similarity);

      const isDense = isDenseNeuralEmbeddingProvider(embedProvider);
      const RELEVANT_THRESHOLD = isDense ? 0.50 : 0.22;
      const relevant = scored
        .filter((s) =>
          isDense
            ? s.vecSim >= 0.66 || (s.vecSim >= 0.48 && s.kwScore >= 0.15)
            : s.similarity >= RELEVANT_THRESHOLD && (s.vecSim >= 0.15 || s.kwScore >= 0.18)
        )
        .slice(0, topK);

      if (relevant.length === 0) {
        return {
          groundingStatus: 'unverified',
          citations: [],
          syllabusNote,
          strictGroundedMode,
        };
      }

      const citations: SourceCitation[] = relevant.map(({ chunk, similarity }) => {
        const doc = approvedDocMap.get(chunk.documentId)!;
        return {
          documentId: doc.id,
          documentTitle: doc.title,
          sourceType: doc.sourceType,
          sourceAuthority: doc.sourceAuthority,
          sourceEdition: doc.sourceEdition,
          classLevel: doc.classLevel,
          subjectName: doc.subjectName,
          chapterName: chunk.chapterName,
          sectionTitle: chunk.sectionTitle,
          pageNumber: chunk.pageNumber,
          academicYear: doc.academicYear,
          similarity,
          excerpt: chunk.chunkText.slice(0, 220).trim(),
        };
      });

      const ragContext = relevant
        .map(({ chunk }, idx) => {
          const doc = approvedDocMap.get(chunk.documentId)!;
          const pageAttr = chunk.pageNumber !== null ? ` page="${chunk.pageNumber}"` : '';
          const chapterAttr = chunk.chapterName ? ` chapter="${chunk.chapterName}"` : '';
          const sectionAttr = chunk.sectionTitle ? ` section="${chunk.sectionTitle}"` : '';
          const authAttr = doc.sourceAuthority ? ` authority="${doc.sourceAuthority}"` : '';
          return `<retrieved_source index="${idx + 1}" title="${doc.title}" type="${doc.sourceType}"${authAttr} class="${doc.classLevel}" subject="${doc.subjectName}"${chapterAttr}${sectionAttr}${pageAttr}>\n${chunk.chunkText}\n</retrieved_source>`;
        })
        .join('\n\n');

      return {
        groundingStatus: 'approved_school_sources',
        citations,
        ragContext,
        syllabusNote,
        strictGroundedMode,
      };
    }

    // ── Supabase pgvector RPC retrieval ──────────────────────────────────────
    const { data: schoolRow } = await supabase!
      .from('schools')
      .select('strict_grounded_mode, academic_year')
      .eq('id', input.schoolId)
      .single();

    const strictGroundedMode =
      platformSettings.groundingPolicy === 'always_strict'
        ? true
        : platformSettings.groundingPolicy === 'disabled_strict'
          ? false
          : Boolean(schoolRow?.strict_grounded_mode);
    const academicYear =
      input.academicYear ||
      (schoolRow?.academic_year as string | undefined) ||
      getDefaultAcademicYear();

    if (!input.query.trim()) {
      return {
        groundingStatus: strictGroundedMode ? 'unverified' : 'general_ai',
        citations: [],
        strictGroundedMode,
      };
    }

    // Manual topic mapping decoupled: RAG retrieves cleanly without curriculum_topics rows
    // and never fabricates "Out of Syllabus" claims from stale manual entries.
    const syllabusNote: string | undefined = undefined;

    const { docs: approvedDocs, error: docListErr } = await (async () => {
      const ext = await supabase!
        .from('learning_documents')
        .select('id, embedding_provider, embedding_model')
        .eq('school_id', input.schoolId)
        .eq('class_level', input.classLevel)
        .ilike('subject_name', input.subjectName)
        .eq('academic_year', academicYear)
        .eq('approval_status', 'approved')
        .eq('processing_status', 'indexed')
        .is('archived_at', null);

      if (ext.error && ext.error.message?.toLowerCase().includes('column')) {
        const legacy = await supabase!
          .from('learning_documents')
          .select('id')
          .eq('school_id', input.schoolId)
          .eq('class_level', input.classLevel)
          .ilike('subject_name', input.subjectName)
          .eq('academic_year', academicYear)
          .eq('approval_status', 'approved')
          .eq('processing_status', 'indexed')
          .is('archived_at', null);
        return {
          docs: (legacy.data || []).map((r: { id: string }) => ({
            id: r.id,
            embedding_provider: 'gemini',
            embedding_model: 'gemini-embedding-001',
          })),
          error: legacy.error,
        };
      }
      return {
        docs: (ext.data || []) as Array<{
          id: string;
          embedding_provider?: string | null;
          embedding_model?: string | null;
        }>,
        error: ext.error,
      };
    })();

    if (docListErr) throw docListErr;

    if (!approvedDocs || approvedDocs.length === 0) {
      return {
        groundingStatus: strictGroundedMode ? 'unverified' : 'general_ai',
        citations: [],
        syllabusNote,
        strictGroundedMode,
      };
    }

    const queryEmbedMeta = getConfiguredEmbeddingMetadata();
    const compatibleDocIds = new Set<string>();
    for (const d of approvedDocs) {
      const docSpaceKey = d.embedding_provider
        ? `${d.embedding_provider}:${d.embedding_model || (d.embedding_provider === 'openai' ? 'text-embedding-3-small' : 'gemini-embedding-001')}:768`
        : LEGACY_GEMINI_EMBEDDING_SPACE_KEY;
      if (areEmbeddingSpacesCompatible(docSpaceKey, queryEmbedMeta.vectorSpaceKey)) {
        compatibleDocIds.add(d.id);
      }
    }

    // Never mix incompatible vectors (e.g. Gemini index queried with OpenAI/local embeddings)
    // and never emit unverified NCERT citations when re-embedding has not occurred yet.
    if (compatibleDocIds.size === 0) {
      return {
        groundingStatus: strictGroundedMode ? 'unverified' : 'general_ai',
        citations: [],
        syllabusNote,
        strictGroundedMode,
      };
    }

    const searchQuery = expandMultilingualScienceQuery(
      input.chapterName ? `${input.chapterName} ${input.query}` : input.query
    );
    const { vector: queryVec, provider: embedProvider } = await embedText(searchQuery);
    const { data: matched, error } = await supabase!.rpc('match_document_chunks', {
      query_embedding: `[${queryVec.join(',')}]`,
      filter_school_id: input.schoolId,
      filter_class_level: input.classLevel,
      filter_subject_name: input.subjectName,
      filter_academic_year: academicYear,
      match_count: Math.max(topK * 3, 12),
    });

    if (error) throw error;

    const compatibleMatched = ((matched || []) as Array<{ document_id: string }>).filter((m) =>
      compatibleDocIds.has(m.document_id)
    );

    type MatchedChunkRow = {
      document_id: string;
      document_title: string;
      source_type: LearningDocument['sourceType'];
      source_authority?: string;
      source_edition?: string;
      academic_year: string;
      class_level: 11 | 12;
      subject_name: string;
      chapter_name?: string;
      section_title?: string;
      page_number?: number | null;
      chunk_text: string;
      similarity: number;
    };

    const relevant = (compatibleMatched as MatchedChunkRow[])
      .map((r) => {
        const kwScore = keywordOverlapScore(searchQuery, r.chunk_text, r.chapter_name);
        const chapterBoost =
          input.chapterName &&
          r.chapter_name &&
          r.chapter_name.toLowerCase() === input.chapterName.toLowerCase()
            ? 0.08
            : 0;
        const hybridScore = Math.min(1, r.similarity * 0.78 + kwScore * 0.14 + chapterBoost);
        return { ...r, similarity: Number(hybridScore.toFixed(3)), rawVecSim: r.similarity, kwScore };
      })
      .filter((r) => {
        if (isDenseNeuralEmbeddingProvider(embedProvider)) {
          // Dense neural embeddings give ~0.48-0.58 baseline similarity between unrelated physics topics;
          // require either keyword overlap or strong neural similarity so off-topic chapters never leak.
          return r.rawVecSim >= 0.66 || (r.rawVecSim >= 0.48 && r.kwScore >= 0.15);
        }
        return r.rawVecSim >= 0.25 || (r.rawVecSim >= 0.18 && r.kwScore >= 0.2);
      })
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);

    if (relevant.length === 0) {
      return {
        groundingStatus: 'unverified',
        citations: [],
        syllabusNote,
        strictGroundedMode,
      };
    }

    const citations: SourceCitation[] = relevant.map((r) => ({
      documentId: r.document_id,
      documentTitle: r.document_title,
      sourceType: r.source_type,
      sourceAuthority: r.source_authority ?? undefined,
      sourceEdition: r.source_edition ?? undefined,
      classLevel: r.class_level,
      subjectName: r.subject_name,
      chapterName: r.chapter_name,
      sectionTitle: r.section_title,
      pageNumber: r.page_number ?? null,
      academicYear: r.academic_year,
      similarity: r.similarity,
      excerpt: r.chunk_text.slice(0, 220).trim(),
    }));

    const ragContext = relevant
      .map((r, idx) => {
        const pageAttr = r.page_number ? ` page="${r.page_number}"` : '';
        const chapterAttr = r.chapter_name ? ` chapter="${r.chapter_name}"` : '';
        const sectionAttr = r.section_title ? ` section="${r.section_title}"` : '';
        const authAttr = r.source_authority ? ` authority="${r.source_authority}"` : '';
        return `<retrieved_source index="${idx + 1}" title="${r.document_title}" type="${r.source_type}"${authAttr} class="${r.class_level}" subject="${r.subject_name}"${chapterAttr}${sectionAttr}${pageAttr}>\n${r.chunk_text}\n</retrieved_source>`;
      })
      .join('\n\n');

    return {
      groundingStatus: 'approved_school_sources',
      citations,
      ragContext,
      syllabusNote,
      strictGroundedMode,
    };
  }

  private async indexExtractedFiguresForDoc(input: {
    documentId: string;
    schoolId: string;
    academicYear: string;
    classLevel: 11 | 12;
    subjectName: string;
    chapterName?: string;
    title: string;
    version: number;
    mimeType: string;
    fileBuffer: Buffer;
    pages: ExtractedPage[];
    approvalStatus: ApprovalStatus;
  }): Promise<number> {
    if (input.mimeType !== 'application/pdf') return 0;

    const pageTexts = new Map<number, string>();
    for (const p of input.pages) {
      if (p.pageNumber !== null) pageTexts.set(p.pageNumber, p.text);
    }

    const extracted = await extractPdfFigures(input.fileBuffer, { pageTexts });
    if (extracted.length === 0) {
      if (isDemoMode) {
        for (const fg of demoStore.figures.filter((f) => f.documentId === input.documentId)) {
          demoStore.figureFiles.delete(fg.id);
        }
        demoStore.figures = demoStore.figures.filter((f) => f.documentId !== input.documentId);
      }
      return 0;
    }

    const searchDescriptions = extracted.map((f) =>
      `${input.chapterName || ''} ${input.title} ${f.figureLabel || ''} ${f.caption || ''} ${f.altText}`.trim()
    );
    const { vectors } = await embedBatch(searchDescriptions);
    const now = new Date().toISOString();

    if (isDemoMode) {
      for (const fg of demoStore.figures.filter((f) => f.documentId === input.documentId)) {
        demoStore.figureFiles.delete(fg.id);
      }
      demoStore.figures = demoStore.figures.filter((f) => f.documentId !== input.documentId);

      for (let i = 0; i < extracted.length; i++) {
        const fig = extracted[i];
        const figId = uuidv4();
        const storagePath = `${input.schoolId}/${input.documentId}/figures/v${input.version}-p${fig.pageNumber}-${i}.png`;
        demoStore.figureFiles.set(figId, fig.pngBuffer);
        demoStore.figures.push({
          id: figId,
          documentId: input.documentId,
          schoolId: input.schoolId,
          academicYear: input.academicYear,
          classLevel: input.classLevel,
          subjectName: input.subjectName,
          chapterName: input.chapterName,
          pageNumber: fig.pageNumber,
          figureLabel: fig.figureLabel,
          caption: fig.caption,
          altText: fig.altText,
          keywords: fig.keywords,
          visualType: fig.visualType,
          mimeType: fig.mimeType,
          width: fig.width,
          height: fig.height,
          imageUrl: `/api/v1/documents/figures/${figId}`,
          documentTitle: input.title,
          version: input.version,
          approvalStatus: input.approvalStatus,
          createdAt: now,
          embedding: vectors[i],
          storagePath,
        });
      }
      return extracted.length;
    }

    try {
      const { data: oldRows } = await supabase!
        .from('document_figures')
        .select('storage_path')
        .eq('document_id', input.documentId)
        .eq('school_id', input.schoolId);

      const oldPaths = (oldRows || [])
        .map((r: { storage_path?: string | null }) => r.storage_path)
        .filter((p): p is string => Boolean(p));
      if (oldPaths.length > 0) {
        await supabase!.storage.from(LEARNING_MATERIALS_BUCKET).remove(oldPaths);
      }
      await supabase!.from('document_figures').delete().eq('document_id', input.documentId);

      const rowsToInsert: Record<string, unknown>[] = [];
      for (let i = 0; i < extracted.length; i++) {
        const fig = extracted[i];
        const figId = uuidv4();
        const storagePath = `${input.schoolId}/${input.documentId}/figures/v${input.version}-p${fig.pageNumber}-${i}-${figId.slice(0, 8)}.png`;
        const { error: upErr } = await supabase!.storage
          .from(LEARNING_MATERIALS_BUCKET)
          .upload(storagePath, fig.pngBuffer, { contentType: 'image/png', upsert: false });
        if (upErr) {
          console.warn('[RAG Figure Storage]', upErr.message);
          continue;
        }
        rowsToInsert.push({
          id: figId,
          document_id: input.documentId,
          school_id: input.schoolId,
          academic_year: input.academicYear,
          class_level: input.classLevel,
          subject_name: input.subjectName,
          chapter_name: input.chapterName || null,
          page_number: fig.pageNumber,
          figure_label: fig.figureLabel || null,
          caption: fig.caption || null,
          alt_text: fig.altText,
          keywords: fig.keywords,
          visual_type: fig.visualType,
          mime_type: fig.mimeType,
          width: fig.width,
          height: fig.height,
          storage_path: storagePath,
          bbox: fig.bbox,
          version: input.version,
          approval_status: input.approvalStatus,
          embedding: `[${vectors[i].join(',')}]`,
        });
      }

      if (rowsToInsert.length > 0) {
        const { error: insErr } = await supabase!.from('document_figures').insert(rowsToInsert);
        if (insErr) {
          console.warn('[RAG Figure Insert]', insErr.message);
          return 0;
        }
      }
      return rowsToInsert.length;
    } catch (err) {
      console.warn('[RAG Figure Indexing]', err instanceof Error ? err.message : 'Skipped figure indexing');
      return 0;
    }
  }

  async retrieveRelevantVisuals(input: {
    schoolId: string;
    classLevel: 11 | 12;
    subjectName: string;
    chapterName?: string;
    academicYear?: string;
    query: string;
    citations: SourceCitation[];
    groundingStatus?: GroundingStatus;
    strictGroundedMode?: boolean;
  }): Promise<RetrieveVisualsResult> {
    if (!classifyVisualNeed(input.query, input.citations)) {
      return { visuals: [], aiReferenceImages: [] };
    }

    const searchQuery = expandMultilingualScienceQuery(
      input.chapterName ? `${input.chapterName} ${input.query}` : input.query
    );
    const citedPages = new Set(
      input.citations
        .filter((c) => c.pageNumber !== null && c.pageNumber !== undefined)
        .map((c) => `${c.documentId}:${c.pageNumber}`)
    );
    const citedDocIds = new Set(input.citations.map((c) => c.documentId));

    const citedExcerptsBlob = input.citations.map((c) => c.excerpt || '').join(' ').toLowerCase();
    const expandedCleanQuery = expandMultilingualScienceQuery(input.query);
    const queryHasSpecificTokens = tokenizeKeywords(expandedCleanQuery).size > 0;
    const scoreFigureCandidate = (opts: {
      documentId: string;
      pageNumber: number;
      chapterName?: string;
      figureLabel?: string;
      caption?: string;
      altText: string;
      keywords: string[];
      vecSim: number;
    }) => {
      const captionText = `${opts.figureLabel || ''} ${opts.caption || ''}`.trim();
      const altBlob = `${opts.altText} ${opts.keywords.join(' ')}`.trim();
      const captionKw = captionText
        ? keywordOverlapScore(expandedCleanQuery, captionText)
        : 0;
      // Score against actual figure altText & keywords (NOT chapter-wide boilerplate)
      const altKw = keywordOverlapScore(expandedCleanQuery, altBlob);
      const labelCitedBonus =
        opts.figureLabel && citedExcerptsBlob.includes(opts.figureLabel.toLowerCase()) ? 0.16 : 0;
      const pageBonus = citedPages.has(`${opts.documentId}:${opts.pageNumber}`) ? 0.12 : 0;
      const docBonus = citedDocIds.has(opts.documentId) ? 0.04 : 0;
      const uncaptionedPenalty = !opts.caption && !opts.figureLabel ? -0.10 : 0;
      const total = Math.max(
        0,
        Math.min(
          1,
          opts.vecSim * 0.40 +
            captionKw * 0.36 +
            altKw * 0.16 +
            labelCitedBonus +
            pageBonus +
            docBonus +
            uncaptionedPenalty
        )
      );
      return { total, captionKw, altKw, labelCitedBonus, pageBonus, vecSim: opts.vecSim };
    };

    type RankedFig = {
      fig: DocumentFigure;
      storagePath?: string;
      score: number;
      captionKw: number;
      altKw: number;
      labelCitedBonus: number;
      pageBonus: number;
      vecSim: number;
    };

    const ranked: RankedFig[] = [];

    const platformSettings = await getPlatformAiSettings();
    const allowSourceFigures = platformSettings.featureFlags.figureRagEnabled !== false;
    const allowConceptualFallback =
      platformSettings.featureFlags.visualExplanationsEnabled !== false &&
      platformSettings.defaultVisualMode === 'conceptual_fallback_allowed';

    if (!allowSourceFigures && !allowConceptualFallback) {
      return { visuals: [], aiReferenceImages: [] };
    }

    // Two-stage retrieval: only search candidate PDF figures when Stage 1 found relevant approved sources.
    // This guarantees unrelated uploaded PDFs never donate figures to off-topic questions.
    if (allowSourceFigures && input.citations.length > 0) {
      if (isDemoMode) {
      const academicYear =
        input.academicYear || demoStore.schoolSettings.academicYear || getDefaultAcademicYear();
      const approvedDocs = new Map(
        demoStore.documents
          .filter(
            (d) =>
              d.schoolId === input.schoolId &&
              d.classLevel === input.classLevel &&
              d.subjectName.toLowerCase() === input.subjectName.toLowerCase() &&
              d.approvalStatus === 'approved' &&
              d.processingStatus === 'indexed' &&
              !d.archivedAt &&
              d.allowFigureDisplay !== false &&
              d.academicYear === academicYear
          )
          .map((d) => [d.id, d])
      );

      if (approvedDocs.size > 0) {
        const candidateFigs = demoStore.figures.filter(
          (f) =>
            f.schoolId === input.schoolId &&
            f.classLevel === input.classLevel &&
            f.subjectName.toLowerCase() === input.subjectName.toLowerCase() &&
            f.approvalStatus === 'approved' &&
            approvedDocs.has(f.documentId)
        );
        if (candidateFigs.length > 0) {
          const { vector: qVec } = await embedText(searchQuery);
          for (const f of candidateFigs) {
            const vecSim = f.embedding ? cosineSimilarity(qVec, f.embedding) : 0;
            const breakdown = scoreFigureCandidate({
              documentId: f.documentId,
              pageNumber: f.pageNumber,
              chapterName: f.chapterName,
              figureLabel: f.figureLabel,
              caption: f.caption,
              altText: f.altText,
              keywords: f.keywords,
              vecSim,
            });
            const doc = approvedDocs.get(f.documentId)!;
            ranked.push({
              fig: {
                ...f,
                documentTitle: doc.title,
                sourceType: doc.sourceType,
                sourceAuthority: doc.sourceAuthority,
              },
              storagePath: f.storagePath,
              score: breakdown.total,
              captionKw: breakdown.captionKw,
              altKw: breakdown.altKw,
              labelCitedBonus: breakdown.labelCitedBonus,
              pageBonus: breakdown.pageBonus,
              vecSim: breakdown.vecSim,
            });
          }
        }
      }
    } else if (supabase) {
      try {
        const { data: schoolRow } = await supabase
          .from('schools')
          .select('academic_year')
          .eq('id', input.schoolId)
          .single();
        const academicYear =
          input.academicYear ||
          (schoolRow?.academic_year as string | undefined) ||
          getDefaultAcademicYear();

        const queryEmbedMeta = getConfiguredEmbeddingMetadata();
        const extDocs = await supabase
          .from('learning_documents')
          .select('id, embedding_provider, embedding_model')
          .eq('school_id', input.schoolId)
          .eq('class_level', input.classLevel)
          .ilike('subject_name', input.subjectName)
          .eq('academic_year', academicYear)
          .eq('approval_status', 'approved')
          .eq('processing_status', 'indexed')
          .is('archived_at', null);

        const docRows =
          extDocs.error && extDocs.error.message?.toLowerCase().includes('column')
            ? (
                (
                  await supabase
                    .from('learning_documents')
                    .select('id')
                    .eq('school_id', input.schoolId)
                    .eq('class_level', input.classLevel)
                    .ilike('subject_name', input.subjectName)
                    .eq('academic_year', academicYear)
                    .eq('approval_status', 'approved')
                    .eq('processing_status', 'indexed')
                    .is('archived_at', null)
                ).data || []
              ).map((r: { id: string }) => ({
                id: r.id,
                embedding_provider: 'gemini',
                embedding_model: 'gemini-embedding-001',
              }))
            : ((extDocs.data || []) as Array<{
                id: string;
                embedding_provider?: string | null;
                embedding_model?: string | null;
              }>);

        const compatibleFigDocIds = new Set<string>();
        for (const d of docRows) {
          const docSpaceKey = d.embedding_provider
            ? `${d.embedding_provider}:${d.embedding_model || (d.embedding_provider === 'openai' ? 'text-embedding-3-small' : 'gemini-embedding-001')}:768`
            : LEGACY_GEMINI_EMBEDDING_SPACE_KEY;
          if (areEmbeddingSpacesCompatible(docSpaceKey, queryEmbedMeta.vectorSpaceKey)) {
            compatibleFigDocIds.add(d.id);
          }
        }

        if (compatibleFigDocIds.size > 0) {
          const { vector: qVec } = await embedText(searchQuery);
          const { data: matchedFigs, error: figRpcErr } = await supabase.rpc('match_document_figures', {
            query_embedding: `[${qVec.join(',')}]`,
            filter_school_id: input.schoolId,
            filter_class_level: input.classLevel,
            filter_subject_name: input.subjectName,
            filter_academic_year: academicYear,
            match_count: 10,
          });

          if (!figRpcErr && Array.isArray(matchedFigs)) {
            for (const r of matchedFigs as Array<Record<string, unknown>>) {
              if (!compatibleFigDocIds.has(String(r.document_id))) continue;
              const breakdown = scoreFigureCandidate({
                documentId: r.document_id as string,
                pageNumber: r.page_number as number,
                chapterName: (r.chapter_name as string | null) ?? undefined,
                figureLabel: (r.figure_label as string | null) ?? undefined,
                caption: (r.caption as string | null) ?? undefined,
                altText: (r.alt_text as string) || '',
                keywords: Array.isArray(r.keywords) ? (r.keywords as string[]) : [],
                vecSim: typeof r.similarity === 'number' ? r.similarity : 0,
              });
              ranked.push({
                fig: mapSupabaseFigureRow(r),
                storagePath: r.storage_path as string,
                score: breakdown.total,
                captionKw: breakdown.captionKw,
                altKw: breakdown.altKw,
                labelCitedBonus: breakdown.labelCitedBonus,
                pageBonus: breakdown.pageBonus,
                vecSim: breakdown.vecSim,
              });
            }
          }
        }
      } catch (err) {
        console.warn('[RAG Figure Retrieval]', err instanceof Error ? err.message : 'Skipped');
      }
    }
    }

    ranked.sort((a, b) => b.score - a.score);

    // Select genuinely relevant source figures from documents cited in Stage 1:
    // require true keyword alignment or strong neural+page match so unrelated-chapter figures never leak
    const docsHaveCaptionedFigs = ranked.some((r) => Boolean(r.fig.caption || r.fig.figureLabel));
    const qualified = ranked.filter((r) => {
      if (!citedDocIds.has(r.fig.documentId)) return false;
      if (r.score < 0.36) return false;
      const hasKeywordMatch = r.captionKw >= 0.12 || r.altKw >= 0.20;
      const hasStrongNeuralAndPageMatch =
        r.vecSim >= 0.68 && (r.labelCitedBonus > 0 || r.pageBonus > 0);
      if (docsHaveCaptionedFigs && queryHasSpecificTokens) {
        return hasKeywordMatch || hasStrongNeuralAndPageMatch;
      }
      return true;
    });

    const selectedSource: RankedFig[] = [];
    if (qualified.length > 0) {
      selectedSource.push(qualified[0]);
      // Only attach a second figure when it strongly reinforces a distinct part of the question
      const second = qualified[1];
      if (
        second &&
        second.score >= 0.44 &&
        qualified[0].score - second.score <= 0.18 &&
        (second.captionKw >= 0.15 || second.labelCitedBonus > 0)
      ) {
        selectedSource.push(second);
      }
    }

    const visuals: MessageVisual[] = [];
    const aiReferenceImages: RetrieveVisualsResult['aiReferenceImages'] = [];

    const nowIso = new Date().toISOString();
    for (let i = 0; i < selectedSource.length; i++) {
      const { fig, storagePath } = selectedSource[i];
      const visualId = `fig_${i + 1}`;
      const pageTxt = fig.pageNumber ? `p. ${fig.pageNumber}` : '';
      const docName = fig.documentTitle || 'Uploaded School Material';
      const title = fig.figureLabel
        ? `${fig.figureLabel}${fig.caption ? ` — ${fig.caption.slice(0, 80)}` : ''}`
        : fig.caption?.slice(0, 90) || `Diagram from ${docName}`;

      visuals.push({
        id: visualId,
        kind: fig.visualType === 'scanned' ? 'rendered_page_excerpt' : 'extracted_figure',
        provenanceType: 'RETRIEVED_SOURCE_FIGURE',
        assetId: fig.id,
        schoolId: input.schoolId,
        documentVersion: fig.version,
        selectedAt: nowIso,
        title,
        caption: fig.caption,
        figureLabel: fig.figureLabel,
        sourceTitle: docName,
        sourceType: fig.sourceType,
        sourceAuthority: fig.sourceAuthority,
        documentId: fig.documentId,
        figureId: fig.id,
        pageNumber: fig.pageNumber,
        chapterName: fig.chapterName,
        imageUrl: fig.imageUrl,
        attributionLabel: `Source Figure · ${docName}${pageTxt ? ` (${pageTxt})` : ''}`,
        altText: fig.altText,
        placementHint: fig.figureLabel || fig.caption?.slice(0, 40),
      });

      // Load PNG binary privately so Gemini actually inspects the diagram elements
      try {
        let bin: Buffer | null = null;
        if (isDemoMode) {
          bin = demoStore.figureFiles.get(fig.id) || null;
        } else if (supabase && storagePath) {
          const { data: blob } = await supabase.storage
            .from(LEARNING_MATERIALS_BUCKET)
            .download(storagePath);
          if (blob) bin = Buffer.from(await blob.arrayBuffer());
        }
        if (bin && bin.length > 0 && bin.length <= 2 * 1024 * 1024) {
          aiReferenceImages.push({
            visualId,
            label: `${title} (${docName}, Page ${fig.pageNumber})`,
            mimeType: 'image/png',
            dataBase64: bin.toString('base64'),
          });
        }
      } catch {
        // Non-fatal: still display authorized figure even if vision attachment skipped
      }
    }

    // Supplement or fall back generically with original SVG visuals only when permitted & needed:
    // skip fallback diagrams if strict school-only mode is enabled and no approved school sources matched
    const strictBlockedFallback =
      (input.strictGroundedMode && input.groundingStatus !== 'approved_school_sources') ||
      platformSettings.defaultVisualMode === 'source_only' ||
      platformSettings.featureFlags.visualExplanationsEnabled === false;
    const rawFallbacks = strictBlockedFallback
      ? []
      : selectConceptualFallbackVisuals({
          query: expandMultilingualScienceQuery(input.query),
          subjectName: input.subjectName,
        }).map((fb) => ({
          ...fb,
          provenanceType: 'ORIGINAL_EXPLANATORY_DIAGRAM' as const,
          schoolId: input.schoolId,
          selectedAt: nowIso,
        }));
    const fallbacks = rawFallbacks;
    if (visuals.length === 0) {
      visuals.push(...fallbacks);
    } else {
      const coveredText = visuals
        .map((v) => `${v.title} ${v.caption || ''} ${v.altText}`)
        .join(' ')
        .toLowerCase();
      for (const fb of fallbacks) {
        if (visuals.length >= 3) break;
        const hintTerms = (fb.placementHint || fb.title)
          .split('|')
          .map((t) => t.replace(/\\./g, '').trim().toLowerCase())
          .filter((t) => t.length >= 3);
        const alreadyCovered = hintTerms.some((term) => coveredText.includes(term));
        if (!alreadyCovered) {
          visuals.push(fb);
        }
      }
    }

    const support = assessVisualSupport({
      query: input.query,
      visualsCount: visuals.length,
    });

    return {
      visuals,
      aiReferenceImages,
      ...(support.visualUnavailableReason ? { visualUnavailableReason: support.visualUnavailableReason } : {}),
    };
  }

  async getMaterialCoverage(
    schoolId: string,
    scope?: { assignedSubjects?: string[]; assignedClasses?: number[]; permissions?: string[] },
    requestedAcademicYear?: string
  ): Promise<MaterialCoverageSummary> {
    const [activeSchoolYear, docs] = await Promise.all([
      this.resolveSchoolAcademicYear(schoolId),
      this.listDocuments(schoolId),
    ]);

    const academicYear = requestedAcademicYear?.trim() || activeSchoolYear;
    const availableAcademicYears = Array.from(
      new Set([
        activeSchoolYear,
        ...docs.map((d) => d.academicYear).filter((y): y is string => Boolean(y)),
      ])
    ).sort();

    const yearDocs = docs.filter((d) => !d.academicYear || d.academicYear === academicYear);
    const hasAllSubjects = Boolean(scope?.permissions?.includes('all_subjects'));

    let allowedSubjSet: Set<string> | null = null;
    let allowedClassSet: Set<number> | null = null;

    if (scope) {
      if (hasAllSubjects) {
        allowedSubjSet = null;
        allowedClassSet =
          Array.isArray(scope.assignedClasses) && scope.assignedClasses.length > 0
            ? new Set(scope.assignedClasses)
            : null;
      } else {
        // Default-deny for unscoped teachers
        allowedSubjSet = new Set(
          (scope.assignedSubjects || []).map((s) => s.trim().toLowerCase())
        );
        allowedClassSet = new Set(scope.assignedClasses || []);
      }
    }

    const scopedDocs = yearDocs.filter((d) => {
      if (allowedSubjSet && !allowedSubjSet.has(d.subjectName.toLowerCase())) return false;
      if (allowedClassSet && !allowedClassSet.has(d.classLevel)) return false;
      return true;
    });

    const chapters: MaterialCoverageChapterRow[] = [];
    let chaptersWithApprovedMaterial = 0;

    for (const cls of CLASS_LEVELS as readonly (11 | 12)[]) {
      if (allowedClassSet && !allowedClassSet.has(cls)) continue;
      for (const subj of SUBJECTS) {
        if (allowedSubjSet && !allowedSubjSet.has(subj.toLowerCase())) continue;
        const chNames = GSEB_CHAPTERS[subj]?.[cls] || [];
        for (const ch of chNames) {
          const matching = scopedDocs.filter(
            (d) =>
              d.classLevel === cls &&
              d.subjectName.toLowerCase() === subj.toLowerCase() &&
              (d.chapterName || '').trim().toLowerCase() === ch.trim().toLowerCase()
          );
          const approvedCount = matching.filter(
            (d) => d.approvalStatus === 'approved' && d.processingStatus === 'indexed'
          ).length;
          const pendingReviewCount = matching.filter((d) => d.approvalStatus === 'pending').length;
          const failedOrNeedsOcrCount = matching.filter(
            (d) => d.processingStatus === 'failed' || d.processingStatus === 'needs_ocr'
          ).length;
          const indexedCount = matching.filter((d) => d.processingStatus === 'indexed').length;
          const archivedCount = matching.filter((d) => d.approvalStatus === 'archived').length;

          if (approvedCount > 0) chaptersWithApprovedMaterial++;

          const statusLabel: MaterialCoverageChapterRow['statusLabel'] =
            approvedCount > 0
              ? 'Covered (Approved)'
              : pendingReviewCount > 0
                ? 'Pending Review'
                : failedOrNeedsOcrCount > 0
                  ? 'Processing Failed / Needs OCR'
                  : 'No Uploaded Material Yet';

          chapters.push({
            classLevel: cls,
            subjectName: subj,
            chapterName: ch,
            uploadedCount: matching.length,
            indexedCount,
            approvedCount,
            pendingReviewCount,
            failedOrNeedsOcrCount,
            archivedCount,
            statusLabel,
          });
        }
      }
    }

    return {
      academicYear,
      availableAcademicYears,
      chapterMetadataSource: CHAPTER_CATALOG_METADATA_NOTE,
      totals: {
        totalDocuments: scopedDocs.length,
        indexedDocuments: scopedDocs.filter((d) => d.processingStatus === 'indexed').length,
        approvedDocuments: scopedDocs.filter(
          (d) => d.approvalStatus === 'approved' && d.processingStatus === 'indexed'
        ).length,
        pendingReviewDocuments: scopedDocs.filter((d) => d.approvalStatus === 'pending').length,
        failedOrNeedsOcrDocuments: scopedDocs.filter(
          (d) => d.processingStatus === 'failed' || d.processingStatus === 'needs_ocr'
        ).length,
        archivedDocuments: scopedDocs.filter((d) => d.approvalStatus === 'archived').length,
        chaptersWithApprovedMaterial,
        totalStandardChapters: chapters.length,
        chaptersWithMissingMaterial: Math.max(0, chapters.length - chaptersWithApprovedMaterial),
      },
      chapters,
    };
  }

  async getAuthorizedFigureBinary(
    figureId: string,
    schoolId: string,
    role: string
  ): Promise<{ buffer: Buffer; mimeType: string } | 'forbidden' | null> {
    if (isDemoMode) {
      const fig = demoStore.figures.find((f) => f.id === figureId);
      if (!fig) return null;
      if (fig.schoolId !== schoolId) return 'forbidden';

      const doc = demoStore.documents.find((d) => d.id === fig.documentId);
      if (!doc) return null;
      if (role === 'student') {
        if (
          fig.approvalStatus !== 'approved' ||
          doc.approvalStatus !== 'approved' ||
          doc.processingStatus !== 'indexed' ||
          Boolean(doc.archivedAt) ||
          doc.allowFigureDisplay === false
        ) {
          return 'forbidden';
        }
      }
      const buffer = demoStore.figureFiles.get(figureId);
      if (!buffer) return null;
      return { buffer, mimeType: fig.mimeType || 'image/png' };
    }

    const { data: figRow, error } = await supabase!
      .from('document_figures')
      .select('id, document_id, school_id, mime_type, storage_path, approval_status')
      .eq('id', figureId)
      .maybeSingle();

    if (error || !figRow) return null;
    if (figRow.school_id !== schoolId) return 'forbidden';

    const { data: docRow } = await supabase!
      .from('learning_documents')
      .select('approval_status, processing_status, archived_at, allow_figure_display')
      .eq('id', figRow.document_id)
      .eq('school_id', schoolId)
      .maybeSingle();

    if (!docRow) return null;
    if (role === 'student') {
      if (
        figRow.approval_status !== 'approved' ||
        docRow.approval_status !== 'approved' ||
        docRow.processing_status !== 'indexed' ||
        docRow.archived_at !== null ||
        docRow.allow_figure_display === false
      ) {
        return 'forbidden';
      }
    }

    const { data: blob, error: dlErr } = await supabase!.storage
      .from(LEARNING_MATERIALS_BUCKET)
      .download(figRow.storage_path as string);

    if (dlErr || !blob) return null;
    return {
      buffer: Buffer.from(await blob.arrayBuffer()),
      mimeType: (figRow.mime_type as string) || 'image/png',
    };
  }
}

function mapSupabaseFigureRow(
  row: Record<string, unknown>,
  parentDoc?: LearningDocument
): DocumentFigure {
  const id = row.id as string;
  return {
    id,
    documentId: row.document_id as string,
    schoolId: (row.school_id as string) || parentDoc?.schoolId || '',
    academicYear:
      (row.academic_year as string) || parentDoc?.academicYear || getDefaultAcademicYear(),
    classLevel: (row.class_level as 11 | 12) || parentDoc?.classLevel || 11,
    subjectName: (row.subject_name as string) || parentDoc?.subjectName || '',
    chapterName: (row.chapter_name as string | null) ?? parentDoc?.chapterName ?? undefined,
    pageNumber: row.page_number as number,
    figureLabel: (row.figure_label as string | null) ?? undefined,
    caption: (row.caption as string | null) ?? undefined,
    altText: (row.alt_text as string) || '',
    keywords: Array.isArray(row.keywords) ? (row.keywords as string[]) : [],
    visualType: (row.visual_type as DocumentFigure['visualType']) || 'vector',
    mimeType: (row.mime_type as string) || 'image/png',
    width: (row.width as number | null) ?? undefined,
    height: (row.height as number | null) ?? undefined,
    imageUrl: `/api/v1/documents/figures/${id}`,
    documentTitle: (row.document_title as string | null) ?? parentDoc?.title ?? undefined,
    sourceType: (row.source_type as DocumentSourceType | null) ?? parentDoc?.sourceType ?? undefined,
    sourceAuthority: (row.source_authority as string | null) ?? parentDoc?.sourceAuthority ?? undefined,
    version: typeof row.version === 'number' ? row.version : 1,
    approvalStatus: (row.approval_status as ApprovalStatus) || parentDoc?.approvalStatus || 'pending',
    createdAt: (row.created_at as string) || new Date().toISOString(),
  };
}

function mapSupabaseDocRow(row: Record<string, unknown>): LearningDocument {
  return {
    id: row.id as string,
    schoolId: row.school_id as string,
    uploadedBy: row.uploaded_by as string,
    uploadedByRole: (row.uploaded_by_role as string | null) ?? undefined,
    board: row.board as string,
    curriculumBasis: row.curriculum_basis as string,
    academicYear: row.academic_year as string,
    classLevel: row.class_level as 11 | 12,
    subjectId: (row.subject_id as string | null) ?? undefined,
    subjectName: row.subject_name as string,
    chapterId: (row.chapter_id as string | null) ?? undefined,
    chapterName: (row.chapter_name as string | null) ?? undefined,
    language: row.language as string,
    title: row.title as string,
    sourceType: row.source_type as DocumentSourceType,
    sourceAuthority: (row.source_authority as string | null) ?? undefined,
    sourceUrl: (row.source_url as string | null) ?? undefined,
    sourceEdition: (row.source_edition as string | null) ?? undefined,
    reviewedBy: (row.reviewed_by as string | null) ?? undefined,
    reviewedAt: (row.reviewed_at as string | null) ?? undefined,
    reviewerNotes: (row.reviewer_notes as string | null) ?? undefined,
    version: row.version as number,
    indexingVersion: typeof row.indexing_version === 'number' ? row.indexing_version : 1,
    replacedByDocumentId: (row.replaced_by_document_id as string | null) ?? undefined,
    archivedAt: (row.archived_at as string | null) ?? undefined,
    storagePath: (row.storage_path as string | null) ?? undefined,
    contentHash: row.content_hash as string,
    mimeType: row.mime_type as string,
    sizeBytes: row.size_bytes as number,
    processingStatus: row.processing_status as LearningDocument['processingStatus'],
    approvalStatus: row.approval_status as ApprovalStatus,
    chunkCount: row.chunk_count as number,
    figureCount: typeof row.figure_count === 'number' ? row.figure_count : 0,
    allowFigureDisplay: row.allow_figure_display !== undefined ? Boolean(row.allow_figure_display) : true,
    errorMessage: (row.error_message as string | null) ?? undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export const ragService = new RagService();
