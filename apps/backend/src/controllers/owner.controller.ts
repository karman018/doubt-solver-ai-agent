import { Request, Response } from 'express';
import { APPROVED_EASY_MODELS, APPROVED_GEMINI_MODELS } from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';
import { isUuid } from '../middleware/validate.middleware';
import { credentialSlipService } from '../services/credential-slip.service';
import {
  getPlatformAiSettings,
  getProviderKeyStatus,
  listPlatformAiConfigVersions,
  PlatformConfigValidationError,
  rollbackPlatformAiConfig,
  updatePlatformAiSettings,
} from '../services/platform-config.service';
import {
  assignOrCreateSchoolAdmin,
  getPlatformHealthSummary,
  getPlatformOverviewData,
  listPlatformSchools,
  listSchoolAdministrators,
  PlatformOwnerError,
  registerSchoolByOwner,
  replaceSchoolAdminByOwner,
  revokeSchoolAdminByOwner,
  updateSchoolGovernanceByOwner,
} from '../services/platform-owner.service';

export async function getOwnerOverview(_req: Request, res: Response) {
  try {
    const data = await getPlatformOverviewData();
    return res.json({ success: true, data });
  } catch (err) {
    console.error('[Owner Overview GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load platform overview' });
  }
}

export async function getOwnerSchools(_req: Request, res: Response) {
  try {
    const schools = await listPlatformSchools();
    return res.json({ success: true, data: schools });
  } catch (err) {
    console.error('[Owner Schools GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to list schools' });
  }
}

export async function createOwnerSchool(req: Request, res: Response) {
  try {
    const result = await registerSchoolByOwner({
      actorId: req.user!.id,
      actorSchoolId: req.user!.schoolId,
      ...req.body,
    });
    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    if (err instanceof PlatformOwnerError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    console.error('[Owner School POST]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to register school' });
  }
}

export async function patchOwnerSchool(req: Request, res: Response) {
  const schoolId = req.params['schoolId'] as string;
  if (!isDemoMode && !isUuid(schoolId)) {
    return res.status(404).json({ success: false, error: 'School not found' });
  }
  try {
    const updated = await updateSchoolGovernanceByOwner({
      actorId: req.user!.id,
      targetSchoolId: schoolId,
      ...req.body,
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    if (err instanceof PlatformOwnerError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    console.error('[Owner School PATCH]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to update school governance' });
  }
}

export async function getOwnerSchoolAdmins(req: Request, res: Response) {
  const schoolId = req.params['schoolId'] as string;
  if (!isDemoMode && !isUuid(schoolId)) {
    return res.status(404).json({ success: false, error: 'School not found' });
  }
  try {
    const admins = await listSchoolAdministrators(schoolId);
    return res.json({ success: true, data: admins });
  } catch (err) {
    if (err instanceof PlatformOwnerError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to load school administrators' });
  }
}

export async function replaceOwnerSchoolAdmin(req: Request, res: Response) {
  const schoolId = req.params['schoolId'] as string;
  if (!isDemoMode && !isUuid(schoolId)) {
    return res.status(404).json({ success: false, error: 'School not found' });
  }
  try {
    const result = await replaceSchoolAdminByOwner({
      actorId: req.user!.id,
      actorSchoolId: req.user!.schoolId,
      targetSchoolId: schoolId,
      previousUserId: req.body.previousUserId,
      replacementEmail: req.body.replacementEmail,
      replacementFullName: req.body.replacementFullName,
    });
    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    if (err instanceof PlatformOwnerError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to replace school admin' });
  }
}

export async function assignOwnerSchoolAdmin(req: Request, res: Response) {
  const schoolId = req.params['schoolId'] as string;
  if (!isDemoMode && !isUuid(schoolId)) {
    return res.status(404).json({ success: false, error: 'School not found' });
  }
  try {
    const result = await assignOrCreateSchoolAdmin({
      actorId: req.user!.id,
      actorSchoolId: req.user!.schoolId,
      targetSchoolId: schoolId,
      email: req.body.email,
      fullName: req.body.fullName,
    });
    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    if (err instanceof PlatformOwnerError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    console.error('[Owner School Admin POST]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to assign school admin' });
  }
}

export async function revokeOwnerSchoolAdmin(req: Request, res: Response) {
  const schoolId = req.params['schoolId'] as string;
  const userId = req.params['userId'] as string;
  if (!isDemoMode && (!isUuid(schoolId) || !isUuid(userId))) {
    return res.status(404).json({ success: false, error: 'School admin not found' });
  }
  try {
    await revokeSchoolAdminByOwner({
      actorId: req.user!.id,
      targetSchoolId: schoolId,
      targetUserId: userId,
    });
    return res.json({ success: true, message: 'School administrator privileges revoked cleanly.' });
  } catch (err) {
    if (err instanceof PlatformOwnerError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to revoke school admin' });
  }
}

export async function revealOwnerCredentialSlip(req: Request, res: Response) {
  const slipId = req.params['slipId'] as string;
  const result = credentialSlipService.revealAndConsume({
    slipId,
    schoolId: req.user!.schoolId,
    adminId: req.user!.id,
  });
  if (result.status !== 'ok') {
    return res.status(result.status === 'forbidden' ? 403 : 404).json({
      success: false,
      error:
        result.status === 'expired'
          ? 'One-time credential slip expired.'
          : result.status === 'forbidden'
            ? 'You are not authorized to view this credential slip.'
            : 'Credential slip not found or already revealed.',
    });
  }
  return res.json({ success: true, data: result.slip });
}

export async function getOwnerAiConfig(_req: Request, res: Response) {
  try {
    const [settings, versions] = await Promise.all([
      getPlatformAiSettings(),
      listPlatformAiConfigVersions(30),
    ]);
    return res.json({
      success: true,
      data: {
        settings,
        approvedModels: APPROVED_GEMINI_MODELS,
        approvedEasyModels: APPROVED_EASY_MODELS,
        providerKeyStatus: getProviderKeyStatus(),
        versions,
      },
    });
  } catch (err) {
    console.error('[Owner AI Config GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load AI Control Center' });
  }
}

export async function patchOwnerAiConfig(req: Request, res: Response) {
  try {
    const result = await updatePlatformAiSettings({
      actorId: req.user!.id,
      actorName: req.user!.fullName,
      schoolId: req.user!.schoolId,
      patch: req.body,
    });
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof PlatformConfigValidationError) {
      return res.status(err.statusCode).json({
        success: false,
        requiresCostConfirmation: Boolean(err.requiresCostConfirmation),
        error: err.message,
      });
    }
    console.error('[Owner AI Config PATCH]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to save AI configuration' });
  }
}

export async function getOwnerAiVersions(_req: Request, res: Response) {
  try {
    const versions = await listPlatformAiConfigVersions(50);
    return res.json({ success: true, data: versions });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to load config history' });
  }
}

export async function postOwnerAiRollback(req: Request, res: Response) {
  const verNum = Number(req.params['versionNumber']);
  if (!Number.isInteger(verNum) || verNum < 1) {
    return res.status(400).json({ success: false, error: 'Invalid versionNumber' });
  }
  try {
    const result = await rollbackPlatformAiConfig({
      versionNumber: verNum,
      actorId: req.user!.id,
      actorName: req.user!.fullName,
      schoolId: req.user!.schoolId,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
    });
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof PlatformConfigValidationError) {
      return res.status(err.statusCode).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to roll back AI configuration' });
  }
}

export async function getOwnerHealth(_req: Request, res: Response) {
  try {
    const data = await getPlatformHealthSummary();
    return res.json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to inspect platform health' });
  }
}

export async function getOwnerAuditLogs(_req: Request, res: Response) {
  if (isDemoMode) {
    return res.json({
      success: true,
      data: demoStore.auditLogs.slice(0, 100),
    });
  }
  try {
    const { data, error } = await supabase!
      .from('audit_logs')
      .select('id, school_id, actor_id, actor_role, action, target_type, target_id, metadata, created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    const mapped = (data || []).map((r: Record<string, unknown>) => ({
      id: r.id,
      schoolId: r.school_id,
      actorId: r.actor_id,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id ?? undefined,
      metadata: (r.metadata as Record<string, unknown>) || {},
      createdAt: r.created_at,
    }));
    return res.json({ success: true, data: mapped });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to load platform audit logs' });
  }
}
