-- Migration 008: Safe Permanent User Deletion Governance & FK Preservation
-- 1. Allows school-owned approved educational materials to be reassigned to an institutional
--    administrator without tripping client immutability triggers.
-- 2. Converts audit_logs.actor_id, teacher_corrections.teacher_id, learning_documents.uploaded_by,
--    and learning_documents.reviewed_by to ON DELETE SET NULL so permanent deletion of a teacher
--    or student never breaks FKs or deletes school-owned curriculum or audit history.
-- 3. Adds user_deletion_jobs table for idempotent Pending / Completed / Failed tracking and safe retries.

-- Update integrity trigger so privileged service_role workflows can reassign school-owned
-- learning_documents during teacher offboarding while still blocking client spoofing.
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

  IF NEW.school_id IS DISTINCT FROM OLD.school_id THEN
    RAISE EXCEPTION 'school_id cannot be modified';
  END IF;

  -- Authenticated client sessions may never rewrite uploaded_by;
  -- service_role may reassign ownership to a same-school admin when offboarding a teacher.
  IF NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    IF auth.role() = 'authenticated' THEN
      RAISE EXCEPTION 'uploaded_by cannot be modified';
    END IF;
    IF NEW.uploaded_by IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW.uploaded_by
        AND p.school_id = OLD.school_id
        AND p.role = 'admin'
    ) THEN
      RAISE EXCEPTION 'Reassigned document owner must be an administrator in the same school';
    END IF;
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
      IF auth.uid() IS NOT NULL AND auth.uid() = COALESCE(NEW.uploaded_by, OLD.uploaded_by) THEN
        RAISE EXCEPTION 'Uploaders cannot approve their own uploaded documents';
      END IF;
      IF NEW.reviewed_by IS NOT NULL AND NEW.reviewed_by = COALESCE(NEW.uploaded_by, OLD.uploaded_by) THEN
        RAISE EXCEPTION 'reviewed_by cannot equal uploaded_by';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Relax blocking NO ACTION foreign keys while preserving non-personal audit & institutional rows
ALTER TABLE public.learning_documents
  ALTER COLUMN uploaded_by DROP NOT NULL;

ALTER TABLE public.learning_documents
  DROP CONSTRAINT IF EXISTS learning_documents_uploaded_by_fkey,
  ADD CONSTRAINT learning_documents_uploaded_by_fkey
    FOREIGN KEY (uploaded_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.learning_documents
  DROP CONSTRAINT IF EXISTS learning_documents_reviewed_by_fkey,
  ADD CONSTRAINT learning_documents_reviewed_by_fkey
    FOREIGN KEY (reviewed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.teacher_corrections
  ALTER COLUMN teacher_id DROP NOT NULL;

ALTER TABLE public.teacher_corrections
  DROP CONSTRAINT IF EXISTS teacher_corrections_teacher_id_fkey,
  ADD CONSTRAINT teacher_corrections_teacher_id_fkey
    FOREIGN KEY (teacher_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.audit_logs
  ALTER COLUMN actor_id DROP NOT NULL;

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_actor_id_fkey,
  ADD CONSTRAINT audit_logs_actor_id_fkey
    FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Track idempotent account deletion jobs so partial failures stay locked & safely retryable
CREATE TABLE IF NOT EXISTS public.user_deletion_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  target_user_id uuid NOT NULL,
  target_role text NOT NULL CHECK (target_role IN ('student', 'teacher')),
  target_name text NOT NULL,
  requested_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  affected_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  steps_completed jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_user_deletion_jobs_school_created
  ON public.user_deletion_jobs (school_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_deletion_jobs_active_target
  ON public.user_deletion_jobs (school_id, target_user_id)
  WHERE status IN ('pending', 'failed');

ALTER TABLE public.user_deletion_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.user_deletion_jobs FROM authenticated;
GRANT SELECT ON public.user_deletion_jobs TO authenticated;

DROP POLICY IF EXISTS user_deletion_jobs_admin_select ON public.user_deletion_jobs;
CREATE POLICY user_deletion_jobs_admin_select
  ON public.user_deletion_jobs FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND public.app_current_user_role() = 'admin'
  );
