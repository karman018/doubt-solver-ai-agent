-- DoubtSolver AI — Migration 014: Durable Atomic AI Budget Ledger & Full Telemetry
-- Additive, idempotent migration preserving all historical tables, documents, and corrections.
-- Do NOT execute on live Supabase without explicit owner approval.

-- 1. Ensure token_usage carries full Phase 9 telemetry columns (idempotent across 013/014)
ALTER TABLE public.token_usage
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS difficulty text CHECK (difficulty IS NULL OR difficulty IN ('easy', 'medium', 'hard')),
  ADD COLUMN IF NOT EXISTS estimated_cost_usd numeric(12, 6),
  ADD COLUMN IF NOT EXISTS escalation_reason text,
  ADD COLUMN IF NOT EXISTS request_id text,
  ADD COLUMN IF NOT EXISTS latency_ms integer,
  ADD COLUMN IF NOT EXISTS status text CHECK (status IS NULL OR status IN ('succeeded', 'failed', 'strict_blocked', 'cancelled')),
  ADD COLUMN IF NOT EXISTS used_ocr boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS used_rag boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS retry_count integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS error_message text,
  ADD COLUMN IF NOT EXISTS is_estimated_cost boolean DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_token_usage_student_created
  ON public.token_usage (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_token_usage_school_created
  ON public.token_usage (school_id, created_at DESC);

-- 2. Durable atomic AI budget reservation ledger (prevents concurrent multi-instance bypass)
CREATE TABLE IF NOT EXISTS public.ai_budget_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_id text UNIQUE NOT NULL,
  day_key date NOT NULL DEFAULT (timezone('utc', now()))::date,
  month_key text NOT NULL DEFAULT to_char(timezone('utc', now()), 'YYYY-MM'),
  reserved_tokens integer NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  reserved_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (reserved_usd >= 0),
  actual_tokens integer CHECK (actual_tokens IS NULL OR actual_tokens >= 0),
  actual_usd numeric(12, 6) CHECK (actual_usd IS NULL OR actual_usd >= 0),
  status text NOT NULL CHECK (status IN ('reserved', 'reconciled', 'released', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_budget_res_day_status
  ON public.ai_budget_reservations (day_key, status);

CREATE INDEX IF NOT EXISTS idx_ai_budget_res_student_month
  ON public.ai_budget_reservations (student_id, month_key, status);

ALTER TABLE public.ai_budget_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_budget_reservations FROM anon, authenticated;

-- 3. Atomic pre-call budget check + reservation RPC (serializes concurrent turns cleanly via advisory locks)
CREATE OR REPLACE FUNCTION public.reserve_ai_budget(
  p_school_id uuid,
  p_student_id uuid,
  p_request_id text,
  p_reserve_tokens integer,
  p_reserve_usd numeric,
  p_school_daily_token_quota integer,
  p_student_daily_token_quota integer,
  p_student_monthly_token_quota integer,
  p_student_daily_question_quota integer,
  p_student_daily_usd_cap numeric,
  p_student_monthly_usd_cap numeric,
  p_global_daily_usd_cap numeric,
  p_max_student_concurrent integer DEFAULT 2
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_today date := (timezone('utc', now()))::date;
  v_month text := to_char(timezone('utc', now()), 'YYYY-MM');
  v_day_start timestamptz := date_trunc('day', timezone('utc', now()));
  v_month_start timestamptz := date_trunc('month', timezone('utc', now()));
  v_school_used_tokens bigint := 0;
  v_school_reserved_tokens bigint := 0;
  v_student_day_tokens bigint := 0;
  v_student_month_tokens bigint := 0;
  v_student_reserved_tokens bigint := 0;
  v_student_day_questions integer := 0;
  v_student_day_usd numeric := 0;
  v_student_month_usd numeric := 0;
  v_student_reserved_usd numeric := 0;
  v_student_concurrent integer := 0;
  v_global_day_usd numeric := 0;
  v_global_reserved_usd numeric := 0;
BEGIN
  -- Serialize reservation decisions per school and globally for daily USD checks
  PERFORM pg_advisory_xact_lock(hashtext('ai_budget_' || v_today::text));
  PERFORM pg_advisory_xact_lock(hashtext('ai_budget_' || p_student_id::text || '_' || v_today::text));

  -- Expire stale abandoned reservations older than 10 minutes automatically
  UPDATE public.ai_budget_reservations
  SET status = 'released', updated_at = now()
  WHERE status = 'reserved' AND created_at < now() - interval '10 minutes';

  SELECT COUNT(*) INTO v_student_concurrent
  FROM public.ai_budget_reservations
  WHERE student_id = p_student_id AND status = 'reserved';

  IF v_student_concurrent >= GREATEST(1, p_max_student_concurrent) THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'student_concurrency',
      'error', 'Too many simultaneous AI requests for this account. Please wait for your current answer to finish.'
    );
  END IF;

  SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) INTO v_school_used_tokens
  FROM public.token_usage
  WHERE school_id = p_school_id AND created_at >= v_day_start;

  SELECT COALESCE(SUM(reserved_tokens), 0) INTO v_school_reserved_tokens
  FROM public.ai_budget_reservations
  WHERE school_id = p_school_id AND day_key = v_today AND status = 'reserved';

  IF v_school_used_tokens + v_school_reserved_tokens + p_reserve_tokens > p_school_daily_token_quota THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'school',
      'error', 'Daily school AI token quota reached. Please ask your school administrator.'
    );
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN created_at >= v_day_start THEN prompt_tokens + completion_tokens ELSE 0 END), 0),
    COALESCE(SUM(prompt_tokens + completion_tokens), 0),
    COUNT(*) FILTER (WHERE created_at >= v_day_start),
    COALESCE(SUM(CASE WHEN created_at >= v_day_start THEN COALESCE(estimated_cost_usd, 0) ELSE 0 END), 0),
    COALESCE(SUM(COALESCE(estimated_cost_usd, 0)), 0)
  INTO
    v_student_day_tokens,
    v_student_month_tokens,
    v_student_day_questions,
    v_student_day_usd,
    v_student_month_usd
  FROM public.token_usage
  WHERE student_id = p_student_id AND created_at >= v_month_start;

  SELECT
    COALESCE(SUM(reserved_tokens), 0),
    COALESCE(SUM(reserved_usd), 0)
  INTO v_student_reserved_tokens, v_student_reserved_usd
  FROM public.ai_budget_reservations
  WHERE student_id = p_student_id AND day_key = v_today AND status = 'reserved';

  IF v_student_day_tokens + v_student_reserved_tokens + p_reserve_tokens > p_student_daily_token_quota THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'student',
      'error', 'Daily student AI fair-use token limit reached for today. Please resume tomorrow.'
    );
  END IF;

  IF p_student_monthly_token_quota > 0 AND v_student_month_tokens + v_student_reserved_tokens + p_reserve_tokens > p_student_monthly_token_quota THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'student_monthly',
      'error', 'Monthly student AI token quota reached. Please contact your school administrator.'
    );
  END IF;

  IF v_student_day_questions + v_student_concurrent >= p_student_daily_question_quota THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'student_questions',
      'error', 'Daily student question fair-use limit reached for today. Please resume tomorrow.'
    );
  END IF;

  IF p_student_daily_usd_cap > 0 AND v_student_day_usd + v_student_reserved_usd + p_reserve_usd > p_student_daily_usd_cap THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'student_budget',
      'error', 'Daily student AI cost guardrail reached.'
    );
  END IF;

  IF p_student_monthly_usd_cap > 0 AND v_student_month_usd + v_student_reserved_usd + p_reserve_usd > p_student_monthly_usd_cap THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'scope', 'student_monthly_budget',
      'error', 'Monthly student AI cost guardrail reached.'
    );
  END IF;

  IF p_global_daily_usd_cap > 0 THEN
    SELECT COALESCE(SUM(COALESCE(estimated_cost_usd, 0)), 0) INTO v_global_day_usd
    FROM public.token_usage
    WHERE created_at >= v_day_start;

    SELECT COALESCE(SUM(reserved_usd), 0) INTO v_global_reserved_usd
    FROM public.ai_budget_reservations
    WHERE day_key = v_today AND status = 'reserved';

    IF v_global_day_usd + v_global_reserved_usd + p_reserve_usd > p_global_daily_usd_cap THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'scope', 'platform_budget',
        'error', 'Daily platform AI spending budget ceiling reached. Please contact the platform owner.'
      );
    END IF;
  END IF;

  INSERT INTO public.ai_budget_reservations (
    school_id, student_id, request_id, day_key, month_key, reserved_tokens, reserved_usd, status
  )
  VALUES (
    p_school_id, p_student_id, p_request_id, v_today, v_month, p_reserve_tokens, p_reserve_usd, 'reserved'
  )
  ON CONFLICT (request_id) DO NOTHING;

  RETURN jsonb_build_object(
    'allowed', true,
    'requestId', p_request_id,
    'reservedTokens', p_reserve_tokens,
    'reservedUsd', p_reserve_usd
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_ai_budget(
  p_request_id text,
  p_status text,
  p_actual_tokens integer DEFAULT NULL,
  p_actual_usd numeric DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  UPDATE public.ai_budget_reservations
  SET
    status = CASE WHEN p_status IN ('reconciled', 'released', 'failed') THEN p_status ELSE 'released' END,
    actual_tokens = p_actual_tokens,
    actual_usd = p_actual_usd,
    updated_at = now()
  WHERE request_id = p_request_id AND status = 'reserved';
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_ai_budget(uuid, uuid, text, integer, numeric, integer, integer, integer, integer, numeric, numeric, numeric, integer) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_ai_budget(text, text, integer, numeric) FROM anon, authenticated;
