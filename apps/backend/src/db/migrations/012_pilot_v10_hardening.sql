-- DoubtSolver AI — Migration 012: Version 10 Role Hardening, Teacher Scope Backfill & Owner DB Aggregation
-- Additive, idempotent, non-destructive migration built on top of Migrations 001–011.
-- IMPORTANT: Requires explicit owner approval before executing on live Supabase.

-- ── 1. Safe Legacy Teacher Scope Migration (Default-Deny Readiness) ───────────
-- Preserves access ONLY for existing pre-012 teachers that had empty assignment arrays
-- by granting explicit 'all_subjects' permission. New teachers created post-012 default
-- to empty arrays WITHOUT 'all_subjects' until explicitly scoped by School Admin.

UPDATE public.profiles
SET permissions = ARRAY(
  SELECT DISTINCT elem
  FROM unnest(COALESCE(permissions, '{}') || ARRAY['all_subjects']) AS elem
)
WHERE role = 'teacher'
  AND COALESCE(array_length(assigned_subjects, 1), 0) = 0
  AND COALESCE(array_length(assigned_classes, 1), 0) = 0
  AND NOT ('all_subjects' = ANY(COALESCE(permissions, '{}')));

UPDATE public.school_memberships sm
SET permissions = p.permissions,
    updated_at = now()
FROM public.profiles p
WHERE sm.user_id = p.id
  AND sm.school_id = p.school_id
  AND p.role = 'teacher'
  AND 'all_subjects' = ANY(COALESCE(p.permissions, '{}'))
  AND NOT ('all_subjects' = ANY(COALESCE(sm.permissions, '{}')));

-- ── 2. Server-Side DB Aggregation RPC for Platform Owner Analytics ─────────────

CREATE OR REPLACE FUNCTION public.get_platform_school_usage_summary(
  p_day_since timestamptz,
  p_week_since timestamptz
)
RETURNS TABLE (
  school_id uuid,
  prompt_tokens bigint,
  completion_tokens bigint,
  daily_tokens bigint,
  today_questions bigint,
  weekly_questions bigint,
  total_requests bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    tu.school_id,
    COALESCE(SUM(tu.prompt_tokens), 0)::bigint AS prompt_tokens,
    COALESCE(SUM(tu.completion_tokens), 0)::bigint AS completion_tokens,
    COALESCE(SUM(CASE WHEN tu.created_at >= p_day_since THEN tu.prompt_tokens + tu.completion_tokens ELSE 0 END), 0)::bigint AS daily_tokens,
    COALESCE(COUNT(*) FILTER (WHERE tu.created_at >= p_day_since), 0)::bigint AS today_questions,
    COALESCE(COUNT(*) FILTER (WHERE tu.created_at >= p_week_since), 0)::bigint AS weekly_questions,
    COALESCE(COUNT(*), 0)::bigint AS total_requests
  FROM public.token_usage tu
  GROUP BY tu.school_id;
$$;

REVOKE ALL ON FUNCTION public.get_platform_school_usage_summary(timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_platform_school_usage_summary(timestamptz, timestamptz)
  TO service_role;

-- ── 3. Document Deletion Integrity Trigger Guard (Protect Institutional Material) ─

CREATE OR REPLACE FUNCTION public.guard_learning_documents_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  actor_role text;
BEGIN
  IF auth.role() = 'authenticated' THEN
    actor_role := COALESCE(public.app_current_user_role(), '');
    IF actor_role NOT IN ('admin', 'school_admin') THEN
      IF OLD.uploaded_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Teachers cannot delete materials uploaded by other staff members.';
      END IF;
      IF OLD.approval_status IN ('approved', 'archived') THEN
        RAISE EXCEPTION 'Approved or archived institutional materials cannot be hard-deleted by teachers; request archiving instead.';
      END IF;
      IF OLD.source_type IN ('ncert_textbook', 'gseb_syllabus') THEN
        RAISE EXCEPTION 'Official NCERT/GSEB materials require administrator governance for deletion.';
      END IF;
    END IF;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_learning_documents_delete ON public.learning_documents;
CREATE TRIGGER trg_guard_learning_documents_delete
  BEFORE DELETE ON public.learning_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_learning_documents_delete();
