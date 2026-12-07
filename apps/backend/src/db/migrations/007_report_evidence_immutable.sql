-- Migration 007: Immutable Report Evidence Snapshots & Structured Report Categories
-- Preserves exact historical visual evidence, citations, and timestamps at report time,
-- independent of later document archival or source replacement.

ALTER TABLE answer_feedback
  ADD COLUMN IF NOT EXISTS report_category text
    CHECK (report_category IN (
      'incorrect_explanation',
      'incorrect_figure',
      'incorrect_citation',
      'wrong_formula',
      'incomplete_explanation',
      'other'
    ));

CREATE TABLE IF NOT EXISTS reported_answer_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  question_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  question_content text,
  question_image_url text,
  answer_content text NOT NULL,
  answer_created_at timestamptz NOT NULL,
  grounding_status text CHECK (grounding_status IN ('approved_school_sources', 'general_ai', 'unverified')),
  citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  visuals jsonb NOT NULL DEFAULT '[]'::jsonb,
  report_category text NOT NULL DEFAULT 'incorrect_explanation'
    CHECK (report_category IN (
      'incorrect_explanation',
      'incorrect_figure',
      'incorrect_citation',
      'wrong_formula',
      'incomplete_explanation',
      'other'
    )),
  report_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reported_evidence_school_created
  ON reported_answer_evidence(school_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reported_evidence_message
  ON reported_answer_evidence(message_id, created_at DESC);

ALTER TABLE reported_answer_evidence ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON reported_answer_evidence FROM authenticated;
GRANT SELECT, INSERT ON reported_answer_evidence TO authenticated;

DROP POLICY IF EXISTS reported_evidence_insert_own ON reported_answer_evidence;
CREATE POLICY reported_evidence_insert_own ON reported_answer_evidence
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
    AND EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = reported_answer_evidence.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  );

DROP POLICY IF EXISTS reported_evidence_select_teacher_admin ON reported_answer_evidence;
CREATE POLICY reported_evidence_select_teacher_admin ON reported_answer_evidence
  FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND (public.app_current_user_role() IN ('teacher', 'admin') OR student_id = auth.uid())
  );
