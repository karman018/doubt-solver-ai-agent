/**
 * DoubtSolver AI — Staging / Pilot Safe Re-Indexing Script
 *
 * Audits all indexed learning_documents against the active non-Gemini embedding
 * provider and safely re-embeds document_chunks + document_figures using ONE
 * consistent embedding model across documents and query embeddings.
 *
 * NEVER mixes Gemini vectors and replacement vectors, even when both have 768 dims.
 * Defaults to --dry-run (strictly read-only). Passing --apply requires:
 *   1. Migration 013_model_routing_v11.sql applied (embedding_provider / embedding_model columns)
 *   2. A live non-Gemini neural embedding provider configured (e.g. OpenAI / custom_openai)
 *
 * Usage:
 *   npm run reindex:embeddings --workspace=apps/backend -- --dry-run
 *   npm run reindex:embeddings --workspace=apps/backend -- --apply
 */
import 'dotenv/config';
import { supabase } from '../db/client';
import { inspectEnvironment } from '../config/env';
import {
  areEmbeddingSpacesCompatible,
  embedBatch,
  getConfiguredEmbeddingMetadata,
  isDenseNeuralEmbeddingProvider,
  LEGACY_GEMINI_EMBEDDING_SPACE_KEY,
} from '../services/rag/embedder';
import { isGeminiDisabledForPilot } from '../services/ai/provider.adapter';

interface DocAuditRow {
  id: string;
  title: string;
  subject_name: string;
  class_level: number;
  approval_status: string;
  processing_status: string;
  chunk_count: number | null;
  figure_count?: number | null;
  indexing_version?: number | null;
  embedding_provider?: string | null;
  embedding_model?: string | null;
  embedding_dimensions?: number | null;
}

function resolveDocVectorSpace(doc: DocAuditRow): string {
  const provider = (doc.embedding_provider || 'gemini').trim().toLowerCase();
  const model =
    doc.embedding_model?.trim() ||
    (provider === 'openai'
      ? 'text-embedding-3-small'
      : provider === 'local'
        ? 'deterministic-768'
        : 'gemini-embedding-001');
  const dims = doc.embedding_dimensions || 768;
  return `${provider}:${model}:${dims}`;
}

async function fetchDocumentsForAudit(): Promise<{
  has013Columns: boolean;
  docs: DocAuditRow[];
}> {
  const with013 = await supabase!
    .from('learning_documents')
    .select(
      'id, title, subject_name, class_level, approval_status, processing_status, chunk_count, figure_count, indexing_version, embedding_provider, embedding_model, embedding_dimensions'
    )
    .order('class_level', { ascending: true })
    .order('subject_name', { ascending: true });

  if (!with013.error) {
    return {
      has013Columns: true,
      docs: (with013.data || []) as DocAuditRow[],
    };
  }

  const msg = with013.error.message || '';
  if (!msg.includes('embedding_provider') && with013.error.code !== '42703') {
    throw with013.error;
  }

  const fallback = await supabase!
    .from('learning_documents')
    .select('id, title, subject_name, class_level, approval_status, processing_status, chunk_count')
    .order('class_level', { ascending: true })
    .order('subject_name', { ascending: true });

  if (fallback.error) {
    throw fallback.error;
  }

  return {
    has013Columns: false,
    docs: ((fallback.data || []) as DocAuditRow[]).map((row) => ({
      ...row,
      embedding_provider: 'gemini',
      embedding_model: 'gemini-embedding-001',
      embedding_dimensions: 768,
    })),
  };
}

async function reindexDocument(doc: DocAuditRow): Promise<{ chunksUpdated: number; figuresUpdated: number }> {
  const targetMeta = getConfiguredEmbeddingMetadata();

  const { data: chunks, error: chunkErr } = await supabase!
    .from('document_chunks')
    .select('id, chunk_index, chunk_text')
    .eq('document_id', doc.id)
    .order('chunk_index', { ascending: true });

  if (chunkErr) throw chunkErr;
  const chunkRows = (chunks || []) as Array<{ id: string; chunk_index: number; chunk_text: string }>;

  let chunksUpdated = 0;
  for (let i = 0; i < chunkRows.length; i += 64) {
    const slice = chunkRows.slice(i, i + 64);
    const { vectors, provider } = await embedBatch(slice.map((c) => c.chunk_text));
    if (provider !== targetMeta.provider) {
      throw new Error(
        `Embedding provider mismatch during reindex: expected ${targetMeta.provider}, got ${provider}`
      );
    }
    for (let j = 0; j < slice.length; j += 1) {
      const { error: updChunkErr } = await supabase!
        .from('document_chunks')
        .update({ embedding: `[${vectors[j].join(',')}]` })
        .eq('id', slice[j].id);
      if (updChunkErr) throw updChunkErr;
      chunksUpdated += 1;
    }
  }

  const { data: figures, error: figErr } = await supabase!
    .from('document_figures')
    .select('id, figure_label, caption, alt_text, page_number')
    .eq('document_id', doc.id);

  if (figErr) throw figErr;
  const figureRows = (figures || []) as Array<{
    id: string;
    figure_label?: string | null;
    caption?: string | null;
    alt_text?: string | null;
    page_number?: number | null;
  }>;

  let figuresUpdated = 0;
  if (figureRows.length > 0) {
    const figureTexts = figureRows.map((f) =>
      [f.figure_label, f.caption, f.alt_text, f.page_number ? `Page ${f.page_number}` : null]
        .filter(Boolean)
        .join(' — ')
    );
    const { vectors, provider } = await embedBatch(figureTexts);
    if (provider !== targetMeta.provider) {
      throw new Error(
        `Figure embedding provider mismatch during reindex: expected ${targetMeta.provider}, got ${provider}`
      );
    }
    for (let j = 0; j < figureRows.length; j += 1) {
      const { error: updFigErr } = await supabase!
        .from('document_figures')
        .update({ embedding: `[${vectors[j].join(',')}]` })
        .eq('id', figureRows[j].id);
      if (updFigErr) throw updFigErr;
      figuresUpdated += 1;
    }
  }

  const { error: docUpdErr } = await supabase!
    .from('learning_documents')
    .update({
      embedding_provider: targetMeta.provider,
      embedding_model: targetMeta.model,
      embedding_dimensions: targetMeta.dimensions,
      indexing_version: (doc.indexing_version || 1) + 1,
      updated_at: new Date().toISOString(),
    })
    .eq('id', doc.id);

  if (docUpdErr) throw docUpdErr;
  return { chunksUpdated, figuresUpdated };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const applyMode = args.includes('--apply');
  const targetDocFlag = args.find((arg) => arg.startsWith('--doc-id='));
  const targetDocId = targetDocFlag ? targetDocFlag.slice('--doc-id='.length).trim() : null;

  const envReport = inspectEnvironment();
  const targetMeta = getConfiguredEmbeddingMetadata();
  const geminiDisabled = isGeminiDisabledForPilot();

  console.log('=== DoubtSolver AI — Embedding Space Audit & Safe Re-Indexing ===');
  console.log(`Mode                   : ${applyMode ? 'APPLY' : 'DRY-RUN (read-only)'}`);
  console.log(`Pilot Gemini Disabled  : ${geminiDisabled}`);
  console.log(`Active Vector Space    : ${targetMeta.vectorSpaceKey}`);
  console.log(`Legacy Gemini Space    : ${LEGACY_GEMINI_EMBEDDING_SPACE_KEY}`);

  if (!envReport.supabaseConfigured || !supabase) {
    console.error('BLOCKED: Supabase credentials are not configured in apps/backend/.env.');
    process.exitCode = 1;
    return;
  }

  const { has013Columns, docs } = await fetchDocumentsForAudit();
  const filteredDocs = targetDocId ? docs.filter((d) => d.id === targetDocId) : docs;

  console.log(`Migration 013 Columns  : ${has013Columns ? 'present' : 'MISSING (requires owner-approved 013_model_routing_v11.sql)'}`);
  console.log(`Documents Inspected    : ${filteredDocs.length}`);

  let compatibleCount = 0;
  let incompatibleCount = 0;
  let totalChunksNeedingReindex = 0;

  for (const doc of filteredDocs) {
    const docSpace = resolveDocVectorSpace(doc);
    const compatible = areEmbeddingSpacesCompatible(docSpace, targetMeta.vectorSpaceKey);
    if (compatible) {
      compatibleCount += 1;
    } else {
      incompatibleCount += 1;
      totalChunksNeedingReindex += doc.chunk_count || 0;
    }
    console.log(
      `  - [${compatible ? 'COMPATIBLE' : 'INCOMPATIBLE'}] Class ${doc.class_level} ${doc.subject_name} :: "${doc.title}" (${doc.approval_status}/${doc.processing_status}, chunks=${doc.chunk_count ?? 0}, vectorSpace=${docSpace})`
    );
  }

  console.log(
    `Summary: compatible=${compatibleCount}, incompatible=${incompatibleCount}, chunksNeedingReindex=${totalChunksNeedingReindex}`
  );

  if (!applyMode) {
    if (incompatibleCount > 0 && (!has013Columns || !isDenseNeuralEmbeddingProvider(targetMeta.provider))) {
      const reasons: string[] = [];
      if (!has013Columns) {
        reasons.push('Migration 013_model_routing_v11.sql is not applied');
      }
      if (!isDenseNeuralEmbeddingProvider(targetMeta.provider)) {
        reasons.push(
          `no non-Gemini dense embedding API key/provider configured (current=${targetMeta.vectorSpaceKey})`
        );
      }
      console.log(`STATUS: BLOCKED for live re-indexing (${reasons.join('; ')}).`);
    }
    return;
  }

  if (geminiDisabled && String(targetMeta.provider) === 'gemini') {
    console.error('BLOCKED: PILOT_GEMINI_DISABLED=true prohibits Gemini embeddings.');
    process.exitCode = 1;
    return;
  }

  if (!has013Columns) {
    console.error(
      'BLOCKED: Migration 013_model_routing_v11.sql has not been applied on Supabase (embedding_provider/embedding_model columns missing).'
    );
    process.exitCode = 1;
    return;
  }

  if (!isDenseNeuralEmbeddingProvider(targetMeta.provider)) {
    console.error(
      `BLOCKED: Target embedding provider "${targetMeta.provider}" is not a live dense neural provider (set OPENAI_API_KEY and EMBEDDING_PROVIDER=openai or custom_openai).`
    );
    process.exitCode = 1;
    return;
  }

  const docsToReindex = filteredDocs.filter(
    (doc) => !areEmbeddingSpacesCompatible(resolveDocVectorSpace(doc), targetMeta.vectorSpaceKey)
  );

  if (docsToReindex.length === 0) {
    console.log('No documents require re-indexing.');
    return;
  }

  for (const doc of docsToReindex) {
    const res = await reindexDocument(doc);
    console.log(
      `REINDEXED "${doc.title}" (${doc.id}) -> chunks=${res.chunksUpdated}, figures=${res.figuresUpdated}, vectorSpace=${targetMeta.vectorSpaceKey}`
    );
  }
}

main().catch((err) => {
  console.error('Re-index script error:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
