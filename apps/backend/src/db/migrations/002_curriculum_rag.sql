-- DoubtSolver AI — Migration 002: Curriculum, RAG (pgvector), Citations & Pilot Admin/Teacher Tables

CREATE EXTENSION IF NOT EXISTS vector;

-- Extend schools with academic year, grounded mode & allowed classes
ALTER TABLE schools
  ADD COLUMN IF NOT EXISTS academic_year text NOT NULL DEFAULT '2025-2026',
  ADD COLUMN IF NOT EXISTS strict_grounded_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allowed_classes int[] NOT NULL DEFAULT '{11,12}';

-- Extend messages with school source grounding status, citations, and exact Q/A follow-up links
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS grounding_status text CHECK (grounding_status IN ('approved_school_sources', 'general_ai', 'unverified')),
  ADD COLUMN IF NOT EXISTS citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reply_to_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reference_attachment_id uuid REFERENCES message_attachments(id) ON DELETE SET NULL;

-- Versioned curriculum topics (GSEB + NCERT basis, syllabus inclusion tracking)
CREATE TABLE IF NOT EXISTS curriculum_topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  board text NOT NULL DEFAULT 'GSEB',
  curriculum_basis text NOT NULL DEFAULT 'NCERT',
  academic_year text NOT NULL DEFAULT '2025-2026',
  class_level int NOT NULL CHECK (class_level IN (11, 12)),
  subject_name text NOT NULL,
  chapter_name text NOT NULL,
  topic text NOT NULL,
  language text NOT NULL DEFAULT 'english',
  syllabus_status text NOT NULL DEFAULT 'included' CHECK (syllabus_status IN ('included', 'excluded', 'optional_advanced')),
  source_document_id uuid,
  approval_status text NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Authorized learning documents (NCERT/GSEB syllabus, teacher notes, verified solutions)
CREATE TABLE IF NOT EXISTS learning_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  uploaded_by uuid NOT NULL REFERENCES profiles(id),
  board text NOT NULL DEFAULT 'GSEB',
  curriculum_basis text NOT NULL DEFAULT 'NCERT',
  academic_year text NOT NULL DEFAULT '2025-2026',
  class_level int NOT NULL CHECK (class_level IN (11, 12)),
  subject_id uuid REFERENCES subjects(id),
  subject_name text NOT NULL,
  chapter_id uuid REFERENCES chapters(id),
  chapter_name text,
  language text NOT NULL DEFAULT 'english',
  title text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('ncert_textbook', 'gseb_syllabus', 'teacher_notes', 'verified_solutions', 'school_material')),
  source_authority text,
  source_url text,
  source_edition text,
  uploaded_by_role text,
  reviewed_by uuid REFERENCES profiles(id),
  reviewed_at timestamptz,
  reviewer_notes text,
  version int NOT NULL DEFAULT 1,
  content_hash text NOT NULL,
  mime_type text NOT NULL,
  size_bytes int NOT NULL,
  processing_status text NOT NULL DEFAULT 'pending' CHECK (processing_status IN ('pending', 'processing', 'indexed', 'needs_ocr', 'failed')),
  approval_status text NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  chunk_count int NOT NULL DEFAULT 0,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Vector chunks (768-dim compatible with Gemini gemini-embedding-001)
CREATE TABLE IF NOT EXISTS document_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES learning_documents(id) ON DELETE CASCADE,
  school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  academic_year text NOT NULL DEFAULT '2025-2026',
  class_level int NOT NULL CHECK (class_level IN (11, 12)),
  subject_name text NOT NULL,
  chapter_name text,
  section_title text,
  topic text,
  language text NOT NULL DEFAULT 'english',
  page_number int,
  chunk_index int NOT NULL,
  chunk_text text NOT NULL,
  embedding vector(768) NOT NULL,
  approval_status text NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Teacher corrections / approvals for reported answers
CREATE TABLE IF NOT EXISTS teacher_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES profiles(id),
  corrected_explanation text,
  status text NOT NULL CHECK (status IN ('approved_as_is', 'corrected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes for fast filtered vector retrieval and deduplication
CREATE INDEX IF NOT EXISTS idx_learning_docs_school_scope
  ON learning_documents (school_id, class_level, subject_name, approval_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_docs_dedup
  ON learning_documents (school_id, academic_year, class_level, subject_name, content_hash, version);
CREATE INDEX IF NOT EXISTS idx_doc_chunks_scope
  ON document_chunks (school_id, class_level, subject_name, approval_status);
CREATE INDEX IF NOT EXISTS idx_doc_chunks_document
  ON document_chunks (document_id);
CREATE INDEX IF NOT EXISTS idx_curriculum_topics_scope
  ON curriculum_topics (school_id, academic_year, class_level, subject_name);

-- Scoped pgvector similarity RPC (never leaks across schools or unapproved docs)
CREATE OR REPLACE FUNCTION match_document_chunks(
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
LANGUAGE sql STABLE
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
  FROM document_chunks dc
  JOIN learning_documents ld ON ld.id = dc.document_id
  WHERE dc.school_id = filter_school_id
    AND dc.class_level = filter_class_level
    AND lower(dc.subject_name) = lower(filter_subject_name)
    AND dc.approval_status = 'approved'
    AND ld.approval_status = 'approved'
    AND ld.processing_status = 'indexed'
    AND (filter_academic_year IS NULL OR dc.academic_year = filter_academic_year)
  ORDER BY dc.embedding <=> query_embedding
  LIMIT match_count;
$$;

-- RLS policies
ALTER TABLE curriculum_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_corrections ENABLE ROW LEVEL SECURITY;

CREATE POLICY "School members view approved learning documents"
  ON learning_documents FOR SELECT
  USING (
    approval_status = 'approved'
    AND EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND p.school_id = learning_documents.school_id
    )
  );

CREATE POLICY "School members view approved chunks"
  ON document_chunks FOR SELECT
  USING (
    approval_status = 'approved'
    AND EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND p.school_id = document_chunks.school_id
    )
  );

CREATE POLICY "School staff manage own school documents"
  ON learning_documents FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND p.school_id = learning_documents.school_id
        AND p.role IN ('teacher', 'admin')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND p.school_id = learning_documents.school_id
        AND p.role IN ('teacher', 'admin')
    )
  );

CREATE POLICY "School staff review teacher corrections"
  ON teacher_corrections FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid()
        AND p.school_id = teacher_corrections.school_id
        AND p.role IN ('teacher', 'admin')
    )
  );

CREATE POLICY "School members view school curriculum topics"
  ON curriculum_topics FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = auth.uid() AND p.school_id = curriculum_topics.school_id
    )
  );

-- Private storage bucket for student question images (never public)
INSERT INTO storage.buckets (id, name, public)
VALUES ('doubt-attachments', 'doubt-attachments', false)
ON CONFLICT (id) DO UPDATE SET public = false;
