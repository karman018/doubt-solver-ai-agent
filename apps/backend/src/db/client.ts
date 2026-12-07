import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type SupabaseKeyType = 'sb_publishable' | 'sb_secret' | 'legacy_jwt' | 'unknown' | 'missing';

export interface SupabaseKeyConfig {
  url: string | undefined;
  publishableKey: string | undefined;
  secretKey: string | undefined;
  publishableEnvVar: 'SUPABASE_PUBLISHABLE_KEY' | 'SUPABASE_ANON_KEY' | null;
  secretEnvVar: 'SUPABASE_SECRET_KEY' | 'SUPABASE_SERVICE_ROLE_KEY' | null;
  publishableKeyType: SupabaseKeyType;
  secretKeyType: SupabaseKeyType;
}

function normalizeEnvValue(val: string | undefined): string | undefined {
  const trimmed = val?.trim();
  if (
    !trimmed ||
    trimmed === 'PASTE_NEW_KEY_HERE' ||
    trimmed.startsWith('your-') ||
    trimmed.includes('example.supabase.co')
  ) {
    return undefined;
  }
  return trimmed;
}

export function classifySupabaseKey(key: string | undefined): SupabaseKeyType {
  if (!key) return 'missing';
  if (key.startsWith('sb_publishable_')) return 'sb_publishable';
  if (key.startsWith('sb_secret_')) return 'sb_secret';
  if (key.startsWith('eyJ')) return 'legacy_jwt';
  return 'unknown';
}

export function getSupabaseKeyConfig(): SupabaseKeyConfig {
  const url = normalizeEnvValue(process.env.SUPABASE_URL);

  const rawPublishable = normalizeEnvValue(process.env.SUPABASE_PUBLISHABLE_KEY);
  const rawAnon = normalizeEnvValue(process.env.SUPABASE_ANON_KEY);
  const publishableKey = rawPublishable ?? rawAnon;
  const publishableEnvVar = rawPublishable
    ? 'SUPABASE_PUBLISHABLE_KEY'
    : rawAnon
      ? 'SUPABASE_ANON_KEY'
      : null;

  const rawSecret = normalizeEnvValue(process.env.SUPABASE_SECRET_KEY);
  const rawServiceRole = normalizeEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const secretKey = rawSecret ?? rawServiceRole;
  const secretEnvVar = rawSecret
    ? 'SUPABASE_SECRET_KEY'
    : rawServiceRole
      ? 'SUPABASE_SERVICE_ROLE_KEY'
      : null;

  return {
    url,
    publishableKey,
    secretKey,
    publishableEnvVar,
    secretEnvVar,
    publishableKeyType: classifySupabaseKey(publishableKey),
    secretKeyType: classifySupabaseKey(secretKey),
  };
}

const config = getSupabaseKeyConfig();
const secretKeyIsSwappedPublishable = config.secretKeyType === 'sb_publishable';

if (!config.url || !config.secretKey) {
  console.warn(
    '[DB] SUPABASE_URL or SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY not set. Running in demo mode — database operations will return mock data.'
  );
} else if (secretKeyIsSwappedPublishable) {
  console.error(
    `[DB] Invalid configuration: ${config.secretEnvVar} contains a publishable key (sb_publishable_...). Use your Supabase secret key on the backend only.`
  );
}

/**
 * Privileged backend-only Supabase client (sb_secret_... or legacy service_role JWT).
 * Never expose this client or its key to the frontend.
 * Supports both new Supabase secret keys (sb_secret_...) and legacy service_role JWTs
 * via @supabase/supabase-js >=2.x.
 */
export const supabase: SupabaseClient | null =
  config.url && config.secretKey && !secretKeyIsSwappedPublishable
    ? createClient(config.url, config.secretKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      })
    : null;

/**
 * Create an unprivileged Supabase client using the publishable / anon key
 * (sb_publishable_... or legacy anon JWT) for end-user auth operations
 * (signInWithPassword, refreshSession, getUser(token)).
 * Never mutates the privileged backend singleton client.
 */
export function createSupabasePublicClient(accessToken?: string): SupabaseClient | null {
  const current = getSupabaseKeyConfig();
  if (!current.url || !current.publishableKey || current.publishableKeyType === 'sb_secret') {
    return null;
  }

  return createClient(current.url, current.publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    ...(accessToken
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        }
      : {}),
  });
}

export const isDemoMode = !supabase;
