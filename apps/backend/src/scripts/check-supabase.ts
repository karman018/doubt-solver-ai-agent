/**
 * Strictly read-only Supabase connection check for staging / production setup.
 *
 * - NEVER logs, prints, or exposes any API keys or tokens.
 * - Performs ZERO writes, inserts, updates, deletes, or schema modifications.
 * - Supports both new Supabase keys (SUPABASE_PUBLISHABLE_KEY / SUPABASE_SECRET_KEY)
 *   and legacy keys (SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY).
 *
 * Run from apps/backend (after adding keys to apps/backend/.env):
 *   npm run check:supabase
 */
import 'dotenv/config';
import { createSupabasePublicClient, getSupabaseKeyConfig, supabase } from '../db/client';
import { inspectEnvironment } from '../config/env';

async function checkTableReadOnly(table: string): Promise<{ exists: boolean; detail: string }> {
  const { error, count, status } = await supabase!
    .from(table)
    .select('id', { count: 'exact' })
    .limit(1);

  if (!error) {
    return { exists: true, detail: `readable (${count ?? 0} rows)` };
  }
  const msg = error.message || '';
  if (
    status === 404 ||
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist')
  ) {
    return { exists: false, detail: `not migrated yet (HTTP ${status ?? error.code})` };
  }
  return { exists: false, detail: `query error (${error.code || status || 'unknown'}: ${msg})` };
}

async function main(): Promise<void> {
  const envReport = inspectEnvironment();
  const cfg = getSupabaseKeyConfig();
  let hostLabel = '(not set)';
  if (cfg.url) {
    try {
      hostLabel = new URL(cfg.url).host;
    } catch {
      hostLabel = '(invalid URL)';
    }
  }

  console.log('=== DoubtSolver AI — Read-Only Supabase Connection Check ===');
  console.log(`Target host         : ${hostLabel}`);
  console.log(`Publishable env var : ${cfg.publishableEnvVar ?? 'none'} (type=${cfg.publishableKeyType})`);
  console.log(`Secret env var      : ${cfg.secretEnvVar ?? 'none'} (type=${cfg.secretKeyType})`);
  console.log(`Key format          : ${envReport.supabaseKeyFormat}`);

  if (envReport.errors.length > 0) {
    for (const err of envReport.errors) {
      console.error(`FAIL (config): ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  if (!envReport.supabaseConfigured || !supabase || !cfg.url || !cfg.publishableKey) {
    console.error(
      'BLOCKED: Supabase credentials are not fully configured in apps/backend/.env yet.\n' +
        'Required vars: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (sb_publishable_...), SUPABASE_SECRET_KEY (sb_secret_...).\n' +
        '(Legacy fallback vars SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are also supported.)'
    );
    process.exitCode = 1;
    return;
  }

  // 1. Verify Publishable / Anon key read-only against Auth settings endpoint
  try {
    const authSettingsRes = await fetch(`${cfg.url.replace(/\/$/, '')}/auth/v1/settings`, {
      method: 'GET',
      headers: {
        apikey: cfg.publishableKey,
      },
    });
    if (!authSettingsRes.ok) {
      console.error(`FAIL (publishable key -> auth/v1/settings): HTTP ${authSettingsRes.status}`);
      process.exitCode = 1;
    } else {
      const publicClient = createSupabasePublicClient();
      const { error: pubErr } = await publicClient!.auth.getSession();
      if (pubErr) {
        console.error(`FAIL (publishable client auth check): ${pubErr.message}`);
        process.exitCode = 1;
      } else {
        console.log('PASS (publishable key): Auth service accepted publishable/anon key (read-only).');
      }
    }
  } catch (err) {
    console.error(
      `FAIL (publishable key network/auth check): ${err instanceof Error ? err.message : String(err)}`
    );
    process.exitCode = 1;
  }

  // 2. Verify Secret / Service Role key read-only via Auth Admin listUsers (page=1, perPage=1)
  try {
    const { data, error } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (error) {
      console.error(`FAIL (secret key -> auth.admin.listUsers): ${error.message}`);
      process.exitCode = 1;
    } else {
      console.log(
        `PASS (secret key): Backend Admin Auth check succeeded (read-only, sampled=${data.users.length}).`
      );
    }
  } catch (err) {
    console.error(
      `FAIL (secret key auth.admin check): ${err instanceof Error ? err.message : String(err)}`
    );
    process.exitCode = 1;
  }

  // 3. Read-only Storage buckets list
  try {
    const { data: buckets, error } = await supabase.storage.listBuckets();
    if (error) {
      console.warn(`WARN (storage.listBuckets): ${error.message}`);
    } else {
      const bucketNames = (buckets || []).map((b) => `${b.name}(${b.public ? 'public' : 'private'})`);
      const hasDoubtBucket = (buckets || []).some((b) => b.name === 'doubt-attachments');
      console.log(
        `PASS (storage): ${buckets?.length ?? 0} bucket(s) visible${
          bucketNames.length > 0 ? `: ${bucketNames.join(', ')}` : ''
        }. doubt-attachments=${hasDoubtBucket ? 'present' : 'missing (create private bucket before live image uploads)'}`
      );
    }
  } catch (err) {
    console.warn(`WARN (storage check): ${err instanceof Error ? err.message : String(err)}`);
  }

  // 4. Read-only table presence check (migrations 001 -> 002 -> 003 -> 004)
  const coreTables = ['schools', 'profiles', 'subjects', 'learning_documents', 'document_chunks', 'audit_logs'];
  let allTablesReadable = true;
  for (const tbl of coreTables) {
    const status = await checkTableReadOnly(tbl);
    if (!status.exists) allTablesReadable = false;
    console.log(`TABLE ${tbl.padEnd(20)}: ${status.detail}`);
  }

  // 5. Read-only check that Migration 004 revoked anonymous table access
  const pubClient = createSupabasePublicClient();
  if (pubClient) {
    const anonSchools = await pubClient.from('schools').select('id').limit(1);
    const anonCode = anonSchools.error?.code;
    const anonMsg = anonSchools.error?.message || '';
    const isNetworkErr = anonMsg.includes('fetch failed');
    const anonHardened = !isNetworkErr && (anonCode === '42501' || anonMsg.includes('permission denied'));
    console.log(
      `RLS 004 (anon denied) : ${
        isNetworkErr
          ? 'UNKNOWN (network blocked)'
          : anonHardened
            ? `PASS (${anonCode || '42501'})`
            : 'WARN — apply 004_security_hardening_rls.sql'
      }`
    );
  }

  if (!allTablesReadable) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[check-supabase error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
