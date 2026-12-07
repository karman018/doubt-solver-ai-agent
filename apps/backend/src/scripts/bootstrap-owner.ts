/**
 * Secure one-time CLI provisioner for the sole Founder / PLATFORM_OWNER account.
 *
 * Security rules:
 * - Never hardcodes any real owner email or password.
 * - Requires explicit operator environment variables:
 *     OWNER_BOOTSTRAP_EMAIL
 *     OWNER_BOOTSTRAP_PASSWORD (min 12 chars if creating new Auth user)
 *     OWNER_BOOTSTRAP_NAME (optional, defaults to 'Platform Founder')
 * - Registers the user explicitly in BOTH `profiles (role='platform_owner')` AND
 *   `platform_owners` allowlist table.
 *
 * Run only after Migration 011 is applied (with owner approval):
 *   npm run bootstrap:owner --workspace=apps/backend
 */
import 'dotenv/config';
import { supabase } from '../db/client';

async function main() {
  if (!supabase) {
    console.error('[bootstrap:owner] Live Supabase credentials are required.');
    process.exit(1);
  }

  const email = (process.env.OWNER_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
  const password = process.env.OWNER_BOOTSTRAP_PASSWORD || '';
  const fullName = (process.env.OWNER_BOOTSTRAP_NAME || 'Platform Founder').trim();

  if (!email || !email.includes('@')) {
    console.error('[bootstrap:owner] Set OWNER_BOOTSTRAP_EMAIL to a valid founder email address.');
    process.exit(1);
  }
  if (password && password.length < 12) {
    console.error('[bootstrap:owner] OWNER_BOOTSTRAP_PASSWORD must be at least 12 characters.');
    process.exit(1);
  }

  // Ensure an anchor platform/primary school exists for profiles.school_id FK compatibility
  const { data: existingSchool } = await supabase
    .from('schools')
    .select('id, name')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  let anchorSchoolId = existingSchool?.id as string | undefined;
  if (!anchorSchoolId) {
    const { data: createdSchool, error: sErr } = await supabase
      .from('schools')
      .insert({
        name: 'DoubtSolver Platform Anchor',
        board: 'GSEB',
        medium: 'English',
        status: 'active',
        plan_tier: 'enterprise',
      })
      .select('id')
      .single();
    if (sErr || !createdSchool) throw sErr || new Error('Failed to create anchor school');
    anchorSchoolId = createdSchool.id as string;
  }

  // Look up existing auth user or create a new confirmed user
  const { data: listRes, error: listErr } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listErr) throw listErr;
  let ownerAuth = (listRes?.users || []).find((u) => (u.email || '').toLowerCase() === email);

  if (!ownerAuth) {
    if (!password) {
      console.error(
        '[bootstrap:owner] Account does not exist yet. Provide OWNER_BOOTSTRAP_PASSWORD (>= 12 chars).'
      );
      process.exit(1);
    }
    const { data: created, error: createErr } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (createErr || !created.user) throw createErr || new Error('Failed to create Auth owner');
    ownerAuth = created.user;
  } else if (password) {
    const { error: updErr } = await supabase.auth.admin.updateUserById(ownerAuth.id, {
      password,
      email_confirm: true,
    });
    if (updErr) throw updErr;
  }

  // Insert explicit allowlist record BEFORE setting profiles.role = 'platform_owner' (required by DB trigger)
  const { error: allowErr } = await supabase.from('platform_owners').upsert(
    {
      user_id: ownerAuth.id,
      provisioned_by: 'cli_bootstrap_owner',
      notes: `Provisioned for ${email}`,
      is_active: true,
    },
    { onConflict: 'user_id' }
  );
  if (allowErr) throw allowErr;

  const { error: profErr } = await supabase.from('profiles').upsert(
    {
      id: ownerAuth.id,
      school_id: anchorSchoolId,
      role: 'platform_owner',
      full_name: fullName,
      email,
      is_active: true,
      must_change_password: false,
    },
    { onConflict: 'id' }
  );
  if (profErr) throw profErr;

  console.log(`PASS: Verified PLATFORM_OWNER provisioned cleanly (userId=${ownerAuth.id}, email=${email}).`);
  console.log('Security recommendation: Enable TOTP MFA on this account in Supabase Auth / Owner Security panel.');
}

main().catch((err) => {
  console.error('[bootstrap:owner] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
