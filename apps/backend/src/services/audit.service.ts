import { v4 as uuidv4 } from 'uuid';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';

export interface AuditLogInput {
  schoolId: string;
  actorId: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Records governance and security-sensitive administrative/reviewer actions
 * without ever storing private student doubt messages or secrets.
 */
export async function recordAuditLog(entry: AuditLogInput): Promise<void> {
  const safeMeta = entry.metadata ?? {};
  if (isDemoMode) {
    demoStore.auditLogs.unshift({
      id: uuidv4(),
      schoolId: entry.schoolId,
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      metadata: safeMeta,
      createdAt: new Date().toISOString(),
    });
    if (demoStore.auditLogs.length > 500) demoStore.auditLogs.length = 500;
    return;
  }

  try {
    const { error } = await supabase!.from('audit_logs').insert({
      id: uuidv4(),
      school_id: entry.schoolId,
      actor_id: entry.actorId,
      actor_role: entry.actorRole,
      action: entry.action,
      target_type: entry.targetType,
      target_id: entry.targetId ?? null,
      metadata: safeMeta,
    });
    if (error) {
      console.error('[AuditLog] Failed to persist audit entry:', error.message);
    }
  } catch (err) {
    console.error('[AuditLog] Failed to persist audit entry:', err instanceof Error ? err.message : 'DB error');
  }
}
