import { classifySupabaseKey, getSupabaseKeyConfig } from '../db/client';

/**
 * Environment validation & production safety checks.
 * Ensures production deployments never silently fall back to insecure demo auth/DB
 * and never swap publishable/secret Supabase keys.
 */

export type SupabaseKeyFormat = 'new_api_keys' | 'legacy_jwt' | 'mixed' | 'none';

export interface EnvironmentReport {
  nodeEnv: string;
  isProduction: boolean;
  supabaseConfigured: boolean;
  supabaseKeyFormat: SupabaseKeyFormat;
  aiConfigured: boolean;
  aiProvider: string;
  errors: string[];
  warnings: string[];
}

function isRealValue(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== 'PASTE_NEW_KEY_HERE' &&
    !trimmed.startsWith('your-') &&
    !trimmed.includes('example.supabase.co')
  );
}

function detectSupabaseKeyFormat(
  pubType: ReturnType<typeof classifySupabaseKey>,
  secType: ReturnType<typeof classifySupabaseKey>
): SupabaseKeyFormat {
  if (pubType === 'missing' && secType === 'missing') return 'none';
  if (pubType === 'sb_publishable' && secType === 'sb_secret') return 'new_api_keys';
  if (pubType === 'legacy_jwt' && secType === 'legacy_jwt') return 'legacy_jwt';
  return 'mixed';
}

export function inspectEnvironment(): EnvironmentReport {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isProduction =
    nodeEnv === 'production' ||
    (process.env.REQUIRE_LIVE_SUPABASE || '').toLowerCase() === 'true';

  const sb = getSupabaseKeyConfig();
  const hasSwappedKeys =
    sb.publishableKeyType === 'sb_secret' || sb.secretKeyType === 'sb_publishable';

  const supabaseUrlValid = Boolean(
    sb.url && /^https?:\/\/[a-zA-Z0-9.-]+(:\d+)?(\/.*)?$/.test(sb.url)
  );

  const supabaseConfigured = Boolean(
    sb.url && supabaseUrlValid && sb.publishableKey && sb.secretKey && !hasSwappedKeys
  );
  const supabaseKeyFormat = detectSupabaseKeyFormat(sb.publishableKeyType, sb.secretKeyType);

  const geminiConfigured = false; // Gemini runtime support permanently removed
  const openaiConfigured = isRealValue(process.env.OPENAI_API_KEY);
  const customConfigured =
    isRealValue(process.env.CUSTOM_LLM_API_KEY) &&
    isRealValue(process.env.CUSTOM_LLM_BASE_URL);
  const configuredProviders = [
    ...(openaiConfigured ? ['openai'] : []),
    ...(customConfigured ? ['custom_openai'] : []),
    ...(geminiConfigured ? ['gemini'] : []),
  ];
  const aiProvider = configuredProviders.length > 1
    ? `multi(${configuredProviders.join('+')})`
    : configuredProviders[0] || 'demo';
  const aiConfigured = configuredProviders.length > 0;

  const errors: string[] = [];
  const warnings: string[] = [];

  if (sb.publishableKeyType === 'sb_secret') {
    errors.push(
      `Misconfigured Supabase key: ${sb.publishableEnvVar} contains a secret key (sb_secret_...). Move it to SUPABASE_SECRET_KEY (backend-only) and put the sb_publishable_... key in SUPABASE_PUBLISHABLE_KEY.`
    );
  }
  if (sb.secretKeyType === 'sb_publishable') {
    errors.push(
      `Misconfigured Supabase key: ${sb.secretEnvVar} contains a publishable key (sb_publishable_...). Put your backend-only sb_secret_... key in SUPABASE_SECRET_KEY.`
    );
  }
  if (sb.url && !supabaseUrlValid) {
    errors.push('SUPABASE_URL must be a valid http(s) URL (for example https://<project-ref>.supabase.co).');
  }

  if (isProduction) {
    if (!supabaseConfigured && !hasSwappedKeys) {
      errors.push(
        'Production startup blocked: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY), and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) must be configured (demo database/auth is disabled in production).'
      );
    }
    if (!aiConfigured) {
      errors.push(
        'Production startup blocked: OPENAI_API_KEY or CUSTOM_LLM_API_KEY must be configured (Gemini runtime is removed).'
      );
    }
    if (!isRealValue(process.env.FRONTEND_URL) || process.env.FRONTEND_URL?.includes('localhost')) {
      warnings.push(
        'FRONTEND_URL is missing or points to localhost in production; verify CORS origin configuration.'
      );
    }
  } else {
    if (!supabaseConfigured && !hasSwappedKeys) {
      warnings.push('Supabase credentials missing — running in Demo DB/Auth mode.');
    }
    if (!aiConfigured) {
      warnings.push('AI key missing — running in Demo AI mode.');
    }
  }

  return {
    nodeEnv,
    isProduction,
    supabaseConfigured,
    supabaseKeyFormat,
    aiConfigured,
    aiProvider,
    errors,
    warnings,
  };
}

export function validateEnvironmentOrThrow(): EnvironmentReport {
  const report = inspectEnvironment();
  if (report.errors.length > 0) {
    throw new Error(report.errors.join(' | '));
  }
  return report;
}
