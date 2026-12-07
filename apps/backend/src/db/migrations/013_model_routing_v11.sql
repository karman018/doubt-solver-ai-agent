-- DoubtSolver AI — Migration 013: Multi-Model Routing Telemetry & OpenAI Easy Tier Governance
-- Additive, idempotent, non-destructive migration built on top of Migrations 001–012.
-- IMPORTANT: Requires explicit owner approval before executing on live Supabase.

-- 1. Allow auditing actual per-answer difficulty, provider, estimated cost, and escalation reason
ALTER TABLE public.token_usage
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS difficulty text CHECK (difficulty IS NULL OR difficulty IN ('easy', 'medium', 'hard')),
  ADD COLUMN IF NOT EXISTS estimated_cost_usd numeric(12, 6),
  ADD COLUMN IF NOT EXISTS escalation_reason text;

-- 2. Track embedding vector space metadata cleanly alongside documents for safe future re-embedding
ALTER TABLE public.learning_documents
  ADD COLUMN IF NOT EXISTS embedding_provider text DEFAULT 'gemini',
  ADD COLUMN IF NOT EXISTS embedding_model text DEFAULT 'gemini-embedding-001',
  ADD COLUMN IF NOT EXISTS embedding_dimensions integer DEFAULT 768;

-- 3. Expand platform_ai_settings active_provider / active_model constraints if switching primary DB columns
ALTER TABLE public.platform_ai_settings
  DROP CONSTRAINT IF EXISTS platform_ai_settings_active_provider_check;

ALTER TABLE public.platform_ai_settings
  ADD CONSTRAINT platform_ai_settings_active_provider_check
  CHECK (active_provider IN ('gemini', 'openai', 'custom_openai'));
