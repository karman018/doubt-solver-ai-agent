-- DoubtSolver AI — Migration 006: Multimodal PDF Figure RAG & Visual Explanations
-- Additive, idempotent, non-destructive migration built on Migrations 001–005.

-- ── 1. Extend Learning Documents & Messages Metadata ──────────────────────────

ALTER TABLE public.learning_documents
  ADD COLUMN IF NOT EXISTS figure_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS allow_figure_display boolean NOT NULL DEFAULT true;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS visuals jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Ensure students cannot spoof server-controlled visuals via direct Supabase Data API INSERT
DROP POLICY IF EXISTS "messages_insert_student_user_only" ON public.messages;
CREATE POLICY "messages_insert_student_user_only"
  ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() = 'student'
    AND role = 'user'
    AND grounding_status IS NULL
    AND (citations IS NULL OR citations = '[]'::jsonb)
    AND (visuals IS NULL OR visuals = '[]'::jsonb)
    AND is_flagged = false
    AND reply_to_message_id IS NULL
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
    AND (
      reference_attachment_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.message_attachments ma
        WHERE ma.id = messages.reference_attachment_id
          AND ma.conversation_id = messages.conversation_id
          AND ma.student_id = auth.uid()
          AND ma.school_id = public.app_current_user_school_id()
      )
    )
  );

-- ── 2. Searchable Extracted Document Figures Table ────────────────────────────

CREATE TABLE IF NOT EXISTS public.document_figures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.learning_documents(id) ON DELETE CASCADE,
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  academic_year text NOT NULL DEFAULT '2025-2026',
  class_level int NOT NULL CHECK (class_level IN (11, 12)),
  subject_name text NOT NULL,
  chapter_name text,
  page_number int NOT NULL CHECK (page_number >= 1),
  figure_label text,
  caption text,
  alt_text text NOT NULL DEFAULT '',
  keywords text[] NOT NULL DEFAULT '{}',
  related_chunk_indexes int[] NOT NULL DEFAULT '{}',
  visual_type text NOT NULL CHECK (visual_type IN ('raster', 'vector', 'page_region', 'scanned')),
  mime_type text NOT NULL DEFAULT 'image/png',
  width int,
  height int,
  storage_path text NOT NULL,
  bbox jsonb,
  version int NOT NULL DEFAULT 1,
  approval_status text NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected', 'archived')),
  embedding vector(768),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_document_figures_doc_page
  ON public.document_figures (document_id, page_number);

CREATE INDEX IF NOT EXISTS idx_document_figures_active_school
  ON public.document_figures (school_id, academic_year, class_level, subject_name)
  WHERE approval_status = 'approved';

ALTER TABLE public.document_figures ENABLE ROW LEVEL SECURITY;

-- Least-privilege grants: authenticated users can ONLY read allowed school figures (server manages writes)
REVOKE ALL ON public.document_figures FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.document_figures TO authenticated;
GRANT ALL ON public.document_figures TO service_role;

DROP POLICY IF EXISTS "document_figures_select_approved_school" ON public.document_figures;
CREATE POLICY "document_figures_select_approved_school"
  ON public.document_figures FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND (
      public.app_current_user_role() IN ('teacher', 'admin')
      OR (
        approval_status = 'approved'
        AND EXISTS (
          SELECT 1 FROM public.learning_documents ld
          WHERE ld.id = document_figures.document_id
            AND ld.school_id = document_figures.school_id
            AND ld.approval_status = 'approved'
            AND ld.processing_status = 'indexed'
            AND ld.archived_at IS NULL
            AND ld.allow_figure_display = true
        )
      )
    )
  );

-- ── 3. Scoped Vector Figure Retrieval RPC ─────────────────────────────────────

CREATE OR REPLACE FUNCTION public.match_document_figures(
  query_embedding vector(768),
  filter_school_id uuid,
  filter_class_level int,
  filter_subject_name text,
  filter_academic_year text DEFAULT NULL,
  match_count int DEFAULT 6
)
RETURNS TABLE (
  id uuid,
  document_id uuid,
  document_title text,
  source_type text,
  source_authority text,
  class_level int,
  subject_name text,
  chapter_name text,
  page_number int,
  figure_label text,
  caption text,
  alt_text text,
  keywords text[],
  visual_type text,
  mime_type text,
  width int,
  height int,
  storage_path text,
  version int,
  similarity float
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    df.id,
    df.document_id,
    ld.title AS document_title,
    ld.source_type,
    ld.source_authority,
    df.class_level,
    df.subject_name,
    df.chapter_name,
    df.page_number,
    df.figure_label,
    df.caption,
    df.alt_text,
    df.keywords,
    df.visual_type,
    df.mime_type,
    df.width,
    df.height,
    df.storage_path,
    df.version,
    CASE
      WHEN df.embedding IS NOT NULL THEN 1 - (df.embedding <=> query_embedding)
      ELSE 0.0
    END AS similarity
  FROM public.document_figures df
  JOIN public.learning_documents ld ON ld.id = df.document_id
  WHERE df.school_id = filter_school_id
    AND df.class_level = filter_class_level
    AND lower(df.subject_name) = lower(filter_subject_name)
    AND df.approval_status = 'approved'
    AND ld.approval_status = 'approved'
    AND ld.processing_status = 'indexed'
    AND ld.archived_at IS NULL
    AND ld.allow_figure_display = true
    AND (filter_academic_year IS NULL OR df.academic_year = filter_academic_year)
  ORDER BY (df.embedding <=> query_embedding) NULLS LAST
  LIMIT match_count;
$$;

REVOKE ALL ON FUNCTION public.match_document_figures(vector, uuid, int, text, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_document_figures(vector, uuid, int, text, text, int)
  TO authenticated, service_role;
