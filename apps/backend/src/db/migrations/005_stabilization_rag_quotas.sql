-- DoubtSolver AI — Migration 005: Official-Source DB Authorization, Lifecycle Tracking & Persistent School Quotas
-- Additive, idempotent, non-destructive migration built on top of Migrations 001–004.

-- ── 1. Persist School Quota & Subject Configuration in Database ───────────────

ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS daily_quota_tokens int NOT NULL DEFAULT 500000
    CHECK (daily_quota_tokens >= 1000 AND daily_quota_tokens <= 50000000),
  ADD COLUMN IF NOT EXISTS active_subjects text[] NOT NULL DEFAULT '{Physics,Chemistry,Mathematics,Biology}';

-- ── 2. Private Bucket & Lifecycle Fields for Curriculum Documents ─────────────

INSERT INTO storage.buckets (id, name, public)
VALUES ('learning-materials', 'learning-materials', false)
ON CONFLICT (id) DO UPDATE SET public = false;

ALTER TABLE public.learning_documents
  ADD COLUMN IF NOT EXISTS storage_path text,
  ADD COLUMN IF NOT EXISTS indexing_version int NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS replaced_by_document_id uuid REFERENCES public.learning_documents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DO $$
DECLARE
  c_name text;
BEGIN
  -- Expand processing_status check constraint cleanly to support 'queued'
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'learning_documents'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%processing_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.learning_documents DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;

  ALTER TABLE public.learning_documents
    ADD CONSTRAINT chk_learning_documents_processing_status
    CHECK (processing_status IN ('pending', 'queued', 'processing', 'indexed', 'needs_ocr', 'failed'));

  -- Expand approval_status check constraint cleanly on learning_documents to support 'archived'
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'learning_documents'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%approval_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.learning_documents DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;

  ALTER TABLE public.learning_documents
    ADD CONSTRAINT chk_learning_documents_approval_status
    CHECK (approval_status IN ('pending', 'approved', 'rejected', 'archived'));

  -- Expand approval_status check constraint cleanly on document_chunks to support 'archived'
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'document_chunks'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%approval_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.document_chunks DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;

  ALTER TABLE public.document_chunks
    ADD CONSTRAINT chk_document_chunks_approval_status
    CHECK (approval_status IN ('pending', 'approved', 'rejected', 'archived'));
END;
$$;

-- ── 3. Performance Indexes for Pilot Scale & Daily Quota Queries ──────────────

CREATE INDEX IF NOT EXISTS idx_learning_docs_active_school
  ON public.learning_documents (school_id, academic_year, class_level, subject_name)
  WHERE approval_status = 'approved' AND processing_status = 'indexed' AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_token_usage_school_created
  ON public.token_usage (school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_token_usage_student_created
  ON public.token_usage (student_id, created_at DESC);

-- ── 4. Accurate Daily Token Usage Aggregation RPCs (no 1000-row PostgREST cap) ─

CREATE OR REPLACE FUNCTION public.get_school_daily_token_usage(
  p_school_id uuid,
  p_since timestamptz
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0)::bigint
  FROM public.token_usage
  WHERE school_id = p_school_id
    AND created_at >= p_since;
$$;

CREATE OR REPLACE FUNCTION public.get_student_daily_token_usage(
  p_student_id uuid,
  p_since timestamptz
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0)::bigint
  FROM public.token_usage
  WHERE student_id = p_student_id
    AND created_at >= p_since;
$$;

REVOKE ALL ON FUNCTION public.get_school_daily_token_usage(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_student_daily_token_usage(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_school_daily_token_usage(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_student_daily_token_usage(uuid, timestamptz) TO service_role;

-- ── 5. Harden Direct Data API Document & Chunk Authorization (Defects B & C) ──

DROP POLICY IF EXISTS "learning_docs_review_non_self" ON public.learning_documents;
CREATE POLICY "learning_docs_review_non_self"
  ON public.learning_documents FOR UPDATE TO authenticated
  USING (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND (
      public.app_current_user_role() = 'admin'
      OR (
        uploaded_by <> auth.uid()
        AND source_type NOT IN ('ncert_textbook', 'gseb_syllabus')
      )
    )
  )
  WITH CHECK (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND (
      approval_status <> 'approved'
      OR (
        processing_status = 'indexed'
        AND reviewed_by = auth.uid()
        AND reviewed_at IS NOT NULL
        AND (
          public.app_current_user_role() = 'admin'
          OR (
            uploaded_by <> auth.uid()
            AND source_type NOT IN ('ncert_textbook', 'gseb_syllabus')
          )
        )
      )
    )
  );

DROP POLICY IF EXISTS "document_chunks_select_approved_school" ON public.document_chunks;
CREATE POLICY "document_chunks_select_approved_school"
  ON public.document_chunks FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND approval_status = 'approved'
    AND EXISTS (
      SELECT 1 FROM public.learning_documents ld
      WHERE ld.id = document_chunks.document_id
        AND ld.school_id = document_chunks.school_id
        AND ld.approval_status = 'approved'
        AND ld.processing_status = 'indexed'
        AND ld.archived_at IS NULL
    )
  );

CREATE OR REPLACE FUNCTION public.guard_learning_documents_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  actor_role text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF auth.role() = 'authenticated' THEN
      IF NEW.approval_status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION 'Uploaded documents must start with pending approval status';
      END IF;
      IF COALESCE(NEW.chunk_count, 0) <> 0 THEN
        RAISE EXCEPTION 'chunk_count cannot be spoofed during client insert';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Preserve uploader, source_type (for non-admins), and school provenance across updates
  IF NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    RAISE EXCEPTION 'uploaded_by cannot be modified';
  END IF;
  IF NEW.school_id IS DISTINCT FROM OLD.school_id THEN
    RAISE EXCEPTION 'school_id cannot be modified';
  END IF;

  actor_role := COALESCE(public.app_current_user_role(), '');

  IF auth.role() = 'authenticated' AND actor_role <> 'admin' THEN
    IF NEW.source_type IS DISTINCT FROM OLD.source_type THEN
      RAISE EXCEPTION 'Only school administrators may reclassify document source_type';
    END IF;
    IF OLD.source_type IN ('ncert_textbook', 'gseb_syllabus') AND (
      NEW.approval_status IS DISTINCT FROM OLD.approval_status
      OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
    ) THEN
      RAISE EXCEPTION 'Official NCERT textbook and GSEB syllabus documents require administrator governance';
    END IF;
  END IF;

  IF NEW.approval_status = 'approved' THEN
    IF OLD.processing_status IS DISTINCT FROM 'indexed' AND NEW.processing_status IS DISTINCT FROM 'indexed' THEN
      RAISE EXCEPTION 'Only cleanly indexed documents may be approved';
    END IF;
    IF COALESCE(NEW.chunk_count, OLD.chunk_count, 0) <= 0 THEN
      RAISE EXCEPTION 'Documents with zero indexed chunks cannot be approved';
    END IF;
    IF auth.role() = 'authenticated' AND actor_role <> 'admin' THEN
      IF auth.uid() IS NOT NULL AND auth.uid() = OLD.uploaded_by THEN
        RAISE EXCEPTION 'Uploaders cannot approve their own uploaded documents';
      END IF;
      IF NEW.reviewed_by IS NOT NULL AND NEW.reviewed_by = OLD.uploaded_by THEN
        RAISE EXCEPTION 'reviewed_by cannot equal uploaded_by';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_learning_documents ON public.learning_documents;
CREATE TRIGGER trg_guard_learning_documents
  BEFORE INSERT OR UPDATE ON public.learning_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_learning_documents_integrity();

-- ── 6. Update pgvector Retrieval RPC to Exclude Archived / Unindexed Materials ──

CREATE OR REPLACE FUNCTION public.match_document_chunks(
  query_embedding vector(768),
  filter_school_id uuid,
  filter_class_level int,
  filter_subject_name text,
  filter_academic_year text DEFAULT NULL,
  match_count int DEFAULT 5
)
RETURNS TABLE (
  id uuid,
  document_id uuid,
  document_title text,
  source_type text,
  source_authority text,
  source_edition text,
  academic_year text,
  class_level int,
  subject_name text,
  chapter_name text,
  section_title text,
  page_number int,
  chunk_text text,
  similarity float
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    dc.id,
    dc.document_id,
    ld.title AS document_title,
    ld.source_type,
    ld.source_authority,
    ld.source_edition,
    dc.academic_year,
    dc.class_level,
    dc.subject_name,
    dc.chapter_name,
    dc.section_title,
    dc.page_number,
    dc.chunk_text,
    1 - (dc.embedding <=> query_embedding) AS similarity
  FROM public.document_chunks dc
  JOIN public.learning_documents ld ON ld.id = dc.document_id
  WHERE dc.school_id = filter_school_id
    AND dc.class_level = filter_class_level
    AND lower(dc.subject_name) = lower(filter_subject_name)
    AND dc.approval_status = 'approved'
    AND ld.approval_status = 'approved'
    AND ld.processing_status = 'indexed'
    AND ld.archived_at IS NULL
    AND (filter_academic_year IS NULL OR dc.academic_year = filter_academic_year)
  ORDER BY dc.embedding <=> query_embedding
  LIMIT match_count;
$$;

GRANT EXECUTE ON FUNCTION public.match_document_chunks(vector, uuid, int, text, text, int)
  TO authenticated, service_role;
