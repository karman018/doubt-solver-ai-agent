-- Migration 009: Teacher Report Review Workflow, Corrected Diagram Assets & Student In-App Notifications

-- 1. Extend teacher_corrections with full workflow states, issue classification,
--    teacher-supplied corrected diagram metadata, explicit partial-verification flag,
--    and optimistic concurrency versioning.
ALTER TABLE public.teacher_corrections
  ADD COLUMN IF NOT EXISTS report_id uuid,
  ADD COLUMN IF NOT EXISTS teacher_name text,
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'resolved'
    CHECK (review_status IN ('pending', 'in_review', 'resolved', 'reopened')),
  ADD COLUMN IF NOT EXISTS issue_category text NOT NULL DEFAULT 'wrong_explanation'
    CHECK (issue_category IN (
      'wrong_explanation',
      'wrong_figure',
      'incorrect_formula',
      'incorrect_citation',
      'incomplete_answer',
      'other'
    )),
  ADD COLUMN IF NOT EXISTS mistake_explanation text,
  ADD COLUMN IF NOT EXISTS followup_recommendation text,
  ADD COLUMN IF NOT EXISTS remaining_content_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS correction_diagram_path text,
  ADD COLUMN IF NOT EXISTS correction_diagram_mime text,
  ADD COLUMN IF NOT EXISTS correction_diagram_caption text,
  ADD COLUMN IF NOT EXISTS is_draft boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS sent_to_student_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS reopened_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_teacher_corrections_convo_msg
  ON public.teacher_corrections (conversation_id, message_id);

-- Allow students to view sent (non-draft) teacher corrections on their own conversations only
DROP POLICY IF EXISTS teacher_corrections_student_select ON public.teacher_corrections;
CREATE POLICY teacher_corrections_student_select
  ON public.teacher_corrections FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND is_draft = false
    AND sent_to_student_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = teacher_corrections.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  );

-- 2. Immutable Review Action History (retained across Reopen / Resolve transitions)
CREATE TABLE IF NOT EXISTS public.report_review_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  correction_id uuid NOT NULL REFERENCES public.teacher_corrections(id) ON DELETE CASCADE,
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  reviewer_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('start_review', 'save_draft', 'send_feedback', 'resolve', 'reopen')),
  review_status text NOT NULL CHECK (review_status IN ('pending', 'in_review', 'resolved', 'reopened')),
  issue_category text,
  mistake_explanation text,
  corrected_explanation text,
  remaining_content_verified boolean NOT NULL DEFAULT false,
  version int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_report_review_history_msg
  ON public.report_review_history (message_id, created_at DESC);

ALTER TABLE public.report_review_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_review_history FROM authenticated;
GRANT SELECT ON public.report_review_history TO authenticated;

DROP POLICY IF EXISTS report_review_history_teacher_select ON public.report_review_history;
CREATE POLICY report_review_history_teacher_select
  ON public.report_review_history FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND public.app_current_user_role() IN ('teacher', 'admin')
  );

-- 3. Persistent Student In-App Notifications (email-independent, deduplicated on retry)
CREATE TABLE IF NOT EXISTS public.user_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('report_correction')),
  title text NOT NULL,
  body text NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  correction_id uuid REFERENCES public.teacher_corrections(id) ON DELETE SET NULL,
  subject_name text,
  dedup_key text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notifications_dedup
  ON public.user_notifications (recipient_user_id, dedup_key);

CREATE INDEX IF NOT EXISTS idx_user_notifications_recipient_created
  ON public.user_notifications (recipient_user_id, is_read, created_at DESC);

ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_notifications FROM authenticated;
GRANT SELECT, UPDATE (is_read, read_at) ON public.user_notifications TO authenticated;

DROP POLICY IF EXISTS user_notifications_recipient_select ON public.user_notifications;
CREATE POLICY user_notifications_recipient_select
  ON public.user_notifications FOR SELECT TO authenticated
  USING (
    recipient_user_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  );

DROP POLICY IF EXISTS user_notifications_recipient_update ON public.user_notifications;
CREATE POLICY user_notifications_recipient_update
  ON public.user_notifications FOR UPDATE TO authenticated
  USING (
    recipient_user_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  )
  WITH CHECK (
    recipient_user_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  );
