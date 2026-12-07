import type { SupabaseClient } from '@supabase/supabase-js';

export interface SyncUserStatusParams {
  schoolId: string;
  targetUserId: string;
  isActive: boolean;
  requireNonAdmin?: boolean;
}

export interface SyncUserStatusResult {
  ok: boolean;
  statusCode?: number;
  error?: string;
  rolledBack?: boolean;
  profile?: {
    id: string;
    school_id: string;
    role: string;
    full_name: string;
    is_active: boolean;
    created_at: string;
  };
}

/**
 * Updates `profiles.is_active` and synchronizes Supabase Auth ban state atomically.
 * If Auth synchronization returns an error or throws, rolls back `profiles.is_active`
 * so database state and Auth sessions never silently diverge.
 */
export async function syncSupabaseUserActiveStatus(
  client: SupabaseClient,
  params: SyncUserStatusParams
): Promise<SyncUserStatusResult> {
  let fetchQuery = client
    .from('profiles')
    .select('id, school_id, role, full_name, is_active, created_at')
    .eq('id', params.targetUserId)
    .eq('school_id', params.schoolId);

  if (params.requireNonAdmin) {
    fetchQuery = fetchQuery.not('role', 'in', '(admin,school_admin,platform_owner)');
  }

  const { data: existing, error: fetchErr } = await fetchQuery.maybeSingle();
  if (fetchErr) {
    return { ok: false, statusCode: 500, error: fetchErr.message };
  }
  if (!existing) {
    return { ok: false, statusCode: 404, error: 'User not found' };
  }

  const previousIsActive = Boolean(existing.is_active);

  const { data: updated, error: updErr } = await client
    .from('profiles')
    .update({ is_active: params.isActive })
    .eq('id', params.targetUserId)
    .eq('school_id', params.schoolId)
    .select('id, school_id, role, full_name, is_active, created_at')
    .single();

  if (updErr || !updated) {
    return {
      ok: false,
      statusCode: 500,
      error: updErr?.message || 'Failed to update profile status',
    };
  }

  let authSyncError: string | null = null;
  try {
    const { error: authErr } = await client.auth.admin.updateUserById(params.targetUserId, {
      ban_duration: params.isActive ? 'none' : '876000h',
    });
    if (authErr) {
      authSyncError = authErr.message || 'Authentication account status update failed.';
    }
  } catch (err) {
    authSyncError =
      err instanceof Error ? err.message : 'Authentication account status update failed.';
  }

  if (authSyncError) {
    const { error: rollbackErr } = await client
      .from('profiles')
      .update({ is_active: previousIsActive })
      .eq('id', params.targetUserId)
      .eq('school_id', params.schoolId);

    return {
      ok: false,
      statusCode: 502,
      rolledBack: !rollbackErr,
      error: `Failed to synchronize authentication account status: ${authSyncError}`,
    };
  }

  return {
    ok: true,
    profile: {
      id: String(updated.id),
      school_id: String(updated.school_id),
      role: String(updated.role),
      full_name: String(updated.full_name),
      is_active: Boolean(updated.is_active),
      created_at: String(updated.created_at),
    },
  };
}
