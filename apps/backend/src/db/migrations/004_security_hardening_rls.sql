-- DoubtSolver AI — Migration 004: Least-Privilege Grants, Operation-Specific RLS & Integrity Guards
-- Safe, non-destructive, idempotent corrective migration for already-provisioned databases (001-003).

-- ── 1. Security-Definer Context Helpers (prevents profiles RLS recursion & checks is_active) ──

CREATE OR REPLACE FUNCTION public.app_current_user_school_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT school_id
  FROM public.profiles
  WHERE id = auth.uid() AND is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.app_current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role
  FROM public.profiles
  WHERE id = auth.uid() AND is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.app_message_belongs_to_conversation(
  p_message_id uuid,
  p_conversation_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.messages m
    JOIN public.conversations c ON c.id = m.conversation_id
    WHERE m.id = p_message_id
      AND m.conversation_id = p_conversation_id
      AND c.student_id = auth.uid()
      AND c.school_id = public.app_current_user_school_id()
  );
$$;

REVOKE ALL ON FUNCTION public.app_current_user_school_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.app_current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.app_message_belongs_to_conversation(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.app_current_user_school_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_current_user_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_message_belongs_to_conversation(uuid, uuid) TO authenticated, service_role;

-- ── 2. Revoke Broad CRUD Grants & Re-Apply Least-Privilege Table Grants ──────

REVOKE ALL ON SCHEMA public FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA public TO authenticated, service_role;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

-- Service role (Express backend) retains full administrative access
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres, service_role;
GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres, service_role;

-- Authenticated JWT least-privilege grants (defense in depth alongside RLS)
GRANT SELECT ON public.schools TO authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT SELECT ON public.student_profiles TO authenticated;
GRANT SELECT ON public.subjects TO authenticated;
GRANT SELECT ON public.chapters TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversations TO authenticated;
GRANT SELECT, INSERT ON public.messages TO authenticated;
GRANT UPDATE (is_flagged) ON public.messages TO authenticated;
GRANT SELECT, INSERT ON public.message_attachments TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.saved_answers TO authenticated;
GRANT SELECT, INSERT ON public.answer_feedback TO authenticated;
-- token_usage: no authenticated access (server-managed only)
GRANT SELECT ON public.audit_logs TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.learning_documents TO authenticated;
GRANT UPDATE (approval_status, reviewed_by, reviewed_at, reviewer_notes, source_authority, source_edition)
  ON public.learning_documents TO authenticated;
-- document_chunks: read-only approved chunks for authenticated; writes reserved for backend service_role
GRANT SELECT ON public.document_chunks TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.curriculum_topics TO authenticated;
GRANT UPDATE (approval_status, syllabus_status) ON public.curriculum_topics TO authenticated;
GRANT SELECT, INSERT ON public.teacher_corrections TO authenticated;

-- Re-grant RPC & RLS helper execution to authenticated & service_role only (never anon)
GRANT EXECUTE ON FUNCTION public.app_current_user_school_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_current_user_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_message_belongs_to_conversation(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.match_document_chunks(vector, uuid, int, text, text, int)
  TO authenticated, service_role;

-- ── 3. Drop Broad FOR ALL / Legacy Policies ──────────────────────────────────

DROP POLICY IF EXISTS "Students manage own conversations" ON public.conversations;
DROP POLICY IF EXISTS "Students access own conversation messages" ON public.messages;
DROP POLICY IF EXISTS "Students manage own saved answers" ON public.saved_answers;
DROP POLICY IF EXISTS "Students manage own attachments" ON public.message_attachments;
DROP POLICY IF EXISTS "Students submit own feedback" ON public.answer_feedback;
DROP POLICY IF EXISTS "School members view approved learning documents" ON public.learning_documents;
DROP POLICY IF EXISTS "School members view approved chunks" ON public.document_chunks;
DROP POLICY IF EXISTS "School staff manage own school documents" ON public.learning_documents;
DROP POLICY IF EXISTS "School staff review teacher corrections" ON public.teacher_corrections;
DROP POLICY IF EXISTS "School members view school curriculum topics" ON public.curriculum_topics;
DROP POLICY IF EXISTS "School admins view own school audit logs" ON public.audit_logs;

-- Ensure RLS is enabled on every public table
ALTER TABLE public.schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.answer_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.token_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.curriculum_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_corrections ENABLE ROW LEVEL SECURITY;

-- ── 4. Operation-Specific Policies ────────────────────────────────────────────

-- schools (authenticated users see only their active school)
DROP POLICY IF EXISTS "schools_select_own" ON public.schools;
CREATE POLICY "schools_select_own"
  ON public.schools FOR SELECT TO authenticated
  USING (id = public.app_current_user_school_id());

-- profiles (users read own profile; school admin reads own school profiles; no client writes)
DROP POLICY IF EXISTS "profiles_select_self_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_self_or_admin"
  ON public.profiles FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR (
      public.app_current_user_role() = 'admin'
      AND school_id = public.app_current_user_school_id()
    )
  );

-- student_profiles (students read own row; school admin reads own school students)
DROP POLICY IF EXISTS "student_profiles_select_self_or_admin" ON public.student_profiles;
CREATE POLICY "student_profiles_select_self_or_admin"
  ON public.student_profiles FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR (
      public.app_current_user_role() = 'admin'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = student_profiles.id
          AND p.school_id = public.app_current_user_school_id()
      )
    )
  );

-- subjects & chapters (scoped strictly to active school)
DROP POLICY IF EXISTS "subjects_select_school" ON public.subjects;
CREATE POLICY "subjects_select_school"
  ON public.subjects FOR SELECT TO authenticated
  USING (school_id = public.app_current_user_school_id());

DROP POLICY IF EXISTS "chapters_select_school" ON public.chapters;
CREATE POLICY "chapters_select_school"
  ON public.chapters FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.subjects s
      WHERE s.id = chapters.subject_id
        AND s.school_id = public.app_current_user_school_id()
    )
  );

-- conversations (strict student + school + subject/chapter ownership)
DROP POLICY IF EXISTS "conversations_select_own" ON public.conversations;
CREATE POLICY "conversations_select_own"
  ON public.conversations FOR SELECT TO authenticated
  USING (
    student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  );

DROP POLICY IF EXISTS "conversations_insert_own" ON public.conversations;
CREATE POLICY "conversations_insert_own"
  ON public.conversations FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() = 'student'
    AND student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
    AND EXISTS (
      SELECT 1 FROM public.subjects s
      WHERE s.id = conversations.subject_id
        AND s.school_id = public.app_current_user_school_id()
    )
    AND (
      chapter_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.chapters ch
        WHERE ch.id = conversations.chapter_id
          AND ch.subject_id = conversations.subject_id
      )
    )
  );

DROP POLICY IF EXISTS "conversations_update_own" ON public.conversations;
CREATE POLICY "conversations_update_own"
  ON public.conversations FOR UPDATE TO authenticated
  USING (
    student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  )
  WITH CHECK (
    student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  );

DROP POLICY IF EXISTS "conversations_delete_own" ON public.conversations;
CREATE POLICY "conversations_delete_own"
  ON public.conversations FOR DELETE TO authenticated
  USING (
    student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  );

-- messages (students read own conversation; can ONLY insert user messages without spoofing grounding/assistant; can ONLY flag assistant messages)
DROP POLICY IF EXISTS "messages_select_own" ON public.messages;
CREATE POLICY "messages_select_own"
  ON public.messages FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  );

DROP POLICY IF EXISTS "messages_insert_student_user_only" ON public.messages;
CREATE POLICY "messages_insert_student_user_only"
  ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() = 'student'
    AND role = 'user'
    AND is_flagged = false
    AND grounding_status IS NULL
    AND citations = '[]'::jsonb
    AND token_count IS NULL
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
    AND (
      reply_to_message_id IS NULL
      OR public.app_message_belongs_to_conversation(reply_to_message_id, messages.conversation_id)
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

DROP POLICY IF EXISTS "messages_flag_own_assistant_only" ON public.messages;
CREATE POLICY "messages_flag_own_assistant_only"
  ON public.messages FOR UPDATE TO authenticated
  USING (
    role = 'assistant'
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  )
  WITH CHECK (
    role = 'assistant'
    AND is_flagged = true
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  );

-- message_attachments (strict path prefix + conversation/message ownership)
DROP POLICY IF EXISTS "attachments_select_own" ON public.message_attachments;
CREATE POLICY "attachments_select_own"
  ON public.message_attachments FOR SELECT TO authenticated
  USING (
    student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
  );

DROP POLICY IF EXISTS "attachments_insert_own_scoped_path" ON public.message_attachments;
CREATE POLICY "attachments_insert_own_scoped_path"
  ON public.message_attachments FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() = 'student'
    AND student_id = auth.uid()
    AND school_id = public.app_current_user_school_id()
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = message_attachments.conversation_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
    AND EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_attachments.message_id
        AND m.conversation_id = message_attachments.conversation_id
        AND m.role = 'user'
    )
    AND storage_path LIKE (school_id::text || '/' || conversation_id::text || '/%')
    AND storage_path NOT LIKE '%..%'
  );

-- saved_answers (operation-specific)
DROP POLICY IF EXISTS "saved_answers_select_own" ON public.saved_answers;
CREATE POLICY "saved_answers_select_own"
  ON public.saved_answers FOR SELECT TO authenticated
  USING (student_id = auth.uid());

DROP POLICY IF EXISTS "saved_answers_insert_own" ON public.saved_answers;
CREATE POLICY "saved_answers_insert_own"
  ON public.saved_answers FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() = 'student'
    AND student_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.messages m
      JOIN public.conversations c ON c.id = m.conversation_id
      WHERE m.id = message_id
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  );

DROP POLICY IF EXISTS "saved_answers_delete_own" ON public.saved_answers;
CREATE POLICY "saved_answers_delete_own"
  ON public.saved_answers FOR DELETE TO authenticated
  USING (student_id = auth.uid());

-- answer_feedback (operation-specific)
DROP POLICY IF EXISTS "answer_feedback_select_own" ON public.answer_feedback;
CREATE POLICY "answer_feedback_select_own"
  ON public.answer_feedback FOR SELECT TO authenticated
  USING (student_id = auth.uid());

DROP POLICY IF EXISTS "answer_feedback_insert_own" ON public.answer_feedback;
CREATE POLICY "answer_feedback_insert_own"
  ON public.answer_feedback FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() = 'student'
    AND student_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.messages m
      JOIN public.conversations c ON c.id = m.conversation_id
      WHERE m.id = message_id
        AND m.role = 'assistant'
        AND c.student_id = auth.uid()
        AND c.school_id = public.app_current_user_school_id()
    )
  );

-- audit_logs (admin read-only in own school; no client inserts/updates/deletes)
DROP POLICY IF EXISTS "audit_logs_select_admin_school" ON public.audit_logs;
CREATE POLICY "audit_logs_select_admin_school"
  ON public.audit_logs FOR SELECT TO authenticated
  USING (
    public.app_current_user_role() = 'admin'
    AND school_id = public.app_current_user_school_id()
  );

-- learning_documents (pending-only inserts; strict non-self-approval updates)
DROP POLICY IF EXISTS "learning_docs_select_school" ON public.learning_documents;
CREATE POLICY "learning_docs_select_school"
  ON public.learning_documents FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND (
      approval_status = 'approved'
      OR public.app_current_user_role() IN ('teacher', 'admin')
    )
  );

DROP POLICY IF EXISTS "learning_docs_insert_pending_staff" ON public.learning_documents;
CREATE POLICY "learning_docs_insert_pending_staff"
  ON public.learning_documents FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND uploaded_by = auth.uid()
    AND approval_status = 'pending'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
  );

DROP POLICY IF EXISTS "learning_docs_review_non_self" ON public.learning_documents;
CREATE POLICY "learning_docs_review_non_self"
  ON public.learning_documents FOR UPDATE TO authenticated
  USING (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND uploaded_by <> auth.uid()
  )
  WITH CHECK (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND uploaded_by <> auth.uid()
    AND (
      approval_status <> 'approved'
      OR (reviewed_by = auth.uid() AND reviewed_at IS NOT NULL)
    )
  );

DROP POLICY IF EXISTS "learning_docs_delete_staff" ON public.learning_documents;
CREATE POLICY "learning_docs_delete_staff"
  ON public.learning_documents FOR DELETE TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND (
      public.app_current_user_role() = 'admin'
      OR (public.app_current_user_role() = 'teacher' AND uploaded_by = auth.uid())
    )
  );

-- document_chunks (read-only approved chunks in own school)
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
    )
  );

-- curriculum_topics (operation-specific)
DROP POLICY IF EXISTS "curriculum_topics_select_school" ON public.curriculum_topics;
CREATE POLICY "curriculum_topics_select_school"
  ON public.curriculum_topics FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND (
      approval_status = 'approved'
      OR public.app_current_user_role() IN ('teacher', 'admin')
    )
  );

DROP POLICY IF EXISTS "curriculum_topics_insert_staff" ON public.curriculum_topics;
CREATE POLICY "curriculum_topics_insert_staff"
  ON public.curriculum_topics FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND (
      approval_status = 'pending'
      OR public.app_current_user_role() = 'admin'
    )
  );

DROP POLICY IF EXISTS "curriculum_topics_update_admin" ON public.curriculum_topics;
CREATE POLICY "curriculum_topics_update_admin"
  ON public.curriculum_topics FOR UPDATE TO authenticated
  USING (
    public.app_current_user_role() = 'admin'
    AND school_id = public.app_current_user_school_id()
  )
  WITH CHECK (
    public.app_current_user_role() = 'admin'
    AND school_id = public.app_current_user_school_id()
  );

DROP POLICY IF EXISTS "curriculum_topics_delete_admin" ON public.curriculum_topics;
CREATE POLICY "curriculum_topics_delete_admin"
  ON public.curriculum_topics FOR DELETE TO authenticated
  USING (
    public.app_current_user_role() = 'admin'
    AND school_id = public.app_current_user_school_id()
  );

-- teacher_corrections (teachers/admins only, strictly for flagged assistant messages in own school)
DROP POLICY IF EXISTS "teacher_corrections_select_staff" ON public.teacher_corrections;
CREATE POLICY "teacher_corrections_select_staff"
  ON public.teacher_corrections FOR SELECT TO authenticated
  USING (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
  );

DROP POLICY IF EXISTS "teacher_corrections_insert_flagged_only" ON public.teacher_corrections;
CREATE POLICY "teacher_corrections_insert_flagged_only"
  ON public.teacher_corrections FOR INSERT TO authenticated
  WITH CHECK (
    public.app_current_user_role() IN ('teacher', 'admin')
    AND school_id = public.app_current_user_school_id()
    AND teacher_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.messages m
      JOIN public.conversations c ON c.id = m.conversation_id
      WHERE m.id = message_id
        AND c.id = conversation_id
        AND c.school_id = public.app_current_user_school_id()
        AND m.role = 'assistant'
        AND m.is_flagged = true
    )
  );

-- ── 5. Database Triggers for Immutable Ownership & Non-Self-Approval ──────────

CREATE OR REPLACE FUNCTION public.guard_learning_documents_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.approval_status IS DISTINCT FROM 'pending' AND auth.role() = 'authenticated' THEN
      RAISE EXCEPTION 'Uploaded documents must start with pending approval status';
    END IF;
    RETURN NEW;
  END IF;

  -- Preserve uploader and school provenance across updates
  IF NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    RAISE EXCEPTION 'uploaded_by cannot be modified';
  END IF;
  IF NEW.school_id IS DISTINCT FROM OLD.school_id THEN
    RAISE EXCEPTION 'school_id cannot be modified';
  END IF;

  -- Enforce non-self-approval even against crafted direct API calls
  IF NEW.approval_status = 'approved' THEN
    IF auth.uid() IS NOT NULL AND auth.uid() = OLD.uploaded_by THEN
      RAISE EXCEPTION 'Uploaders cannot approve their own uploaded documents';
    END IF;
    IF NEW.reviewed_by IS NOT NULL AND NEW.reviewed_by = OLD.uploaded_by THEN
      RAISE EXCEPTION 'reviewed_by cannot equal uploaded_by';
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

CREATE OR REPLACE FUNCTION public.guard_conversations_immutable_owner()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.student_id IS DISTINCT FROM OLD.student_id OR NEW.school_id IS DISTINCT FROM OLD.school_id THEN
    RAISE EXCEPTION 'Conversation ownership cannot be transferred';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_conversations_owner ON public.conversations;
CREATE TRIGGER trg_guard_conversations_owner
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_conversations_immutable_owner();

-- Ensure private storage bucket stays non-public
INSERT INTO storage.buckets (id, name, public)
VALUES ('doubt-attachments', 'doubt-attachments', false)
ON CONFLICT (id) DO UPDATE SET public = false;
