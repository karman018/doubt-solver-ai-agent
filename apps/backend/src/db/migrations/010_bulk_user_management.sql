-- Migration 010: School-Scale Bulk User Management, Durable Import Jobs,
-- Bulk Operations, School-Issued Login Identifiers & Synthetic Test Governance

-- 1. Extend schools with optional short school_code used for concise school-issued login IDs
ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS school_code text;

-- 2. Extend profiles with indexed login/academic/governance metadata (zero plaintext passwords)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS admission_number text,
  ADD COLUMN IF NOT EXISTS login_identifier text,
  ADD COLUMN IF NOT EXISTS is_school_issued_identifier boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS section text,
  ADD COLUMN IF NOT EXISTS academic_year text,
  ADD COLUMN IF NOT EXISTS guardian_contact text,
  ADD COLUMN IF NOT EXISTS assigned_subjects text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS assigned_classes int[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS credential_version int NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_synthetic boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS synthetic_marker text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_school_admission
  ON public.profiles (school_id, lower(admission_number))
  WHERE admission_number IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_login_identifier
  ON public.profiles (lower(login_identifier))
  WHERE login_identifier IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_school_role_active
  ON public.profiles (school_id, role, is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_profiles_school_email
  ON public.profiles (school_id, lower(email))
  WHERE email IS NOT NULL;

-- 3. Durable Bulk User Import Jobs (survives browser refresh & backend restarts)
CREATE TABLE IF NOT EXISTS public.user_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_role text NOT NULL CHECK (target_role IN ('student', 'teacher')),
  file_name text NOT NULL,
  file_format text NOT NULL CHECK (file_format IN ('csv', 'xlsx')),
  idempotency_key text NOT NULL,
  duplicate_mode text NOT NULL DEFAULT 'skip_existing'
    CHECK (duplicate_mode IN ('create_only', 'skip_existing', 'update_permitted')),
  academic_year text,
  status text NOT NULL DEFAULT 'preview'
    CHECK (status IN ('preview', 'queued', 'processing', 'completed', 'completed_with_errors', 'failed')),
  total_rows int NOT NULL DEFAULT 0,
  valid_rows int NOT NULL DEFAULT 0,
  invalid_rows int NOT NULL DEFAULT 0,
  existing_rows int NOT NULL DEFAULT 0,
  duplicate_rows int NOT NULL DEFAULT 0,
  estimated_new int NOT NULL DEFAULT 0,
  processed_rows int NOT NULL DEFAULT 0,
  created_count int NOT NULL DEFAULT 0,
  updated_count int NOT NULL DEFAULT 0,
  skipped_count int NOT NULL DEFAULT 0,
  failed_count int NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_import_jobs_school_idempotency
  ON public.user_import_jobs (school_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_user_import_jobs_school_created
  ON public.user_import_jobs (school_id, created_at DESC);

ALTER TABLE public.user_import_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_import_jobs FROM authenticated;
GRANT SELECT ON public.user_import_jobs TO authenticated;

DROP POLICY IF EXISTS user_import_jobs_admin_select ON public.user_import_jobs;
CREATE POLICY user_import_jobs_admin_select
  ON public.user_import_jobs FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND public.app_current_user_role() = 'admin'
  );

-- 4. Row-Level Staging & Results (never stores plaintext passwords)
CREATE TABLE IF NOT EXISTS public.user_import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.user_import_jobs(id) ON DELETE CASCADE,
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  row_number int NOT NULL,
  raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  normalized_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_status text NOT NULL CHECK (
    row_status IN (
      'valid_new',
      'valid_existing',
      'invalid',
      'duplicate_in_file',
      'created',
      'updated',
      'skipped',
      'failed'
    )
  ),
  validation_errors text[] NOT NULL DEFAULT '{}',
  error_message text,
  created_user_id uuid,
  login_identifier text,
  credential_dispatched_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_import_rows_job_status_row
  ON public.user_import_rows (job_id, row_status, row_number);

ALTER TABLE public.user_import_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_import_rows FROM authenticated;
GRANT SELECT ON public.user_import_rows TO authenticated;

DROP POLICY IF EXISTS user_import_rows_admin_select ON public.user_import_rows;
CREATE POLICY user_import_rows_admin_select
  ON public.user_import_rows FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND public.app_current_user_role() = 'admin'
  );

-- 5. Server-Validated Cross-Page Selection Snapshots
CREATE TABLE IF NOT EXISTS public.bulk_selection_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  filter_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_user_ids uuid[] NOT NULL DEFAULT '{}',
  total_selected int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bulk_selection_snapshots_school
  ON public.bulk_selection_snapshots (school_id, expires_at DESC);

ALTER TABLE public.bulk_selection_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bulk_selection_snapshots FROM authenticated;

-- 6. Bulk Disable / Enable / Delete Jobs & Item Statuses
CREATE TABLE IF NOT EXISTS public.bulk_operation_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  operation_type text NOT NULL CHECK (operation_type IN ('disable', 'enable', 'delete')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'completed_with_errors', 'failed')),
  selection_snapshot_id uuid,
  total_targets int NOT NULL DEFAULT 0,
  processed_count int NOT NULL DEFAULT 0,
  succeeded_count int NOT NULL DEFAULT 0,
  failed_count int NOT NULL DEFAULT 0,
  skipped_count int NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_bulk_operation_jobs_school_created
  ON public.bulk_operation_jobs (school_id, created_at DESC);

ALTER TABLE public.bulk_operation_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bulk_operation_jobs FROM authenticated;
GRANT SELECT ON public.bulk_operation_jobs TO authenticated;

DROP POLICY IF EXISTS bulk_operation_jobs_admin_select ON public.bulk_operation_jobs;
CREATE POLICY bulk_operation_jobs_admin_select
  ON public.bulk_operation_jobs FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND public.app_current_user_role() = 'admin'
  );

CREATE TABLE IF NOT EXISTS public.bulk_operation_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.bulk_operation_jobs(id) ON DELETE CASCADE,
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  target_user_id uuid NOT NULL,
  target_name text NOT NULL,
  target_role text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'skipped', 'failed')),
  error_message text,
  deletion_job_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bulk_operation_items_job_status
  ON public.bulk_operation_items (job_id, status);

ALTER TABLE public.bulk_operation_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bulk_operation_items FROM authenticated;
GRANT SELECT ON public.bulk_operation_items TO authenticated;

DROP POLICY IF EXISTS bulk_operation_items_admin_select ON public.bulk_operation_items;
CREATE POLICY bulk_operation_items_admin_select
  ON public.bulk_operation_items FOR SELECT TO authenticated
  USING (
    school_id = public.app_current_user_school_id()
    AND public.app_current_user_role() = 'admin'
  );
