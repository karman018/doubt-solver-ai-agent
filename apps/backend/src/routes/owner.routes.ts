import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePlatformOwner } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import {
  assignOwnerSchoolAdmin,
  createOwnerSchool,
  getOwnerAiConfig,
  getOwnerAiVersions,
  getOwnerAuditLogs,
  getOwnerHealth,
  getOwnerOverview,
  getOwnerSchoolAdmins,
  getOwnerSchools,
  patchOwnerAiConfig,
  patchOwnerSchool,
  postOwnerAiRollback,
  replaceOwnerSchoolAdmin,
  revealOwnerCredentialSlip,
  revokeOwnerSchoolAdmin,
} from '../controllers/owner.controller';

const router = Router();

const registerSchoolSchema = z.object({
  name: z.string().min(2).max(150),
  board: z.string().min(2).max(40).optional(),
  medium: z.enum(['English', 'Gujarati', 'Hindi']).optional(),
  schoolCode: z.string().min(2).max(16).optional(),
  academicYear: z.string().min(4).max(20).optional(),
  planTier: z.enum(['pilot_v1', 'standard', 'enterprise']).optional(),
  licensedStudentLimit: z.number().int().min(1).max(50000).optional(),
  maxDailyQuotaTokens: z.number().int().min(1000).max(50_000_000).optional(),
  maxStudentDailyQuestions: z.number().int().min(1).max(1000).optional(),
  maxStudentDailyImages: z.number().int().min(0).max(500).optional(),
  initialAdminEmail: z.string().email().optional(),
  initialAdminName: z.string().min(2).max(120).optional(),
});

const patchSchoolSchema = z.object({
  status: z.enum(['active', 'suspended', 'onboarding']).optional(),
  suspendedReason: z.string().max(300).optional(),
  aiPaused: z.boolean().optional(),
  planTier: z.enum(['pilot_v1', 'standard', 'enterprise']).optional(),
  licensedStudentLimit: z.number().int().min(1).max(50000).optional(),
  maxDailyQuotaTokens: z.number().int().min(1000).max(50_000_000).optional(),
  dailyQuotaTokens: z.number().int().min(1000).max(50_000_000).optional(),
  maxStudentDailyQuestions: z.number().int().min(1).max(1000).optional(),
  maxStudentDailyImages: z.number().int().min(0).max(500).optional(),
  featureFlags: z.record(z.boolean()).optional(),
  subscriptionMeta: z.record(z.unknown()).optional(),
});

const assignAdminSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2).max(120),
});

const replaceAdminSchema = z.object({
  previousUserId: z.string().min(1),
  replacementEmail: z.string().email(),
  replacementFullName: z.string().min(2).max(120),
});

const patchAiConfigSchema = z.object({
  activeModel: z.string().min(3).max(80).optional(),
  fallbackEnabled: z.boolean().optional(),
  fallbackModel: z.string().max(80).nullable().optional(),
  easyModel: z.enum(['gpt-6-luna', 'gpt-4o-mini', 'gpt-5.4-nano']).optional(),
  easyReasoningEffort: z.enum(['none', 'low', 'medium']).optional(),
  easyMaxOutputTokens: z.number().int().min(256).max(4096).optional(),
  blockGeminiChatFallback: z.boolean().optional(),
  pilotGeminiDisabled: z.boolean().optional(),
  localOcrOnly: z.boolean().optional(),
  disableHardEscalation: z.boolean().optional(),
  globalDailyUsdBudget: z.number().min(0).max(500).optional(),
  temperature: z.number().min(0).max(1.2).optional(),
  maxOutputTokens: z.number().int().min(256).max(8192).optional(),
  maxInputLengthChars: z.number().int().min(500).max(20000).optional(),
  connectTimeoutMs: z.number().int().min(3000).max(60000).optional(),
  firstTokenTimeoutMs: z.number().int().min(5000).max(90000).optional(),
  streamIdleTimeoutMs: z.number().int().min(5000).max(90000).optional(),
  httpTimeoutMs: z.number().int().min(10000).max(120000).optional(),
  maxRetries: z.number().int().min(0).max(4).optional(),
  defaultVisualMode: z
    .enum(['source_first', 'source_only', 'conceptual_fallback_allowed'])
    .optional(),
  groundingPolicy: z
    .enum(['school_configurable', 'always_strict', 'disabled_strict'])
    .optional(),
  globalSystemInstructions: z.string().min(10).max(4000).optional(),
  aiKillSwitchEnabled: z.boolean().optional(),
  globalDailySchoolTokenCeiling: z.number().int().min(10000).max(50_000_000).optional(),
  globalDailyStudentTokenCeiling: z.number().int().min(1000).max(1_000_000).optional(),
  globalDailyStudentQuestionCeiling: z.number().int().min(1).max(1000).optional(),
  globalDailyStudentImageCeiling: z.number().int().min(0).max(500).optional(),
  featureFlags: z
    .object({
      bulkImportEnabled: z.boolean().optional(),
      figureRagEnabled: z.boolean().optional(),
      imageQuestionsEnabled: z.boolean().optional(),
      visualExplanationsEnabled: z.boolean().optional(),
    })
    .optional(),
  changeReason: z.string().max(300).optional(),
  confirmCostIncrease: z.boolean().optional(),
});

router.use(requireAuth, requirePlatformOwner());

router.get('/overview', getOwnerOverview);
router.get('/schools', getOwnerSchools);
router.post('/schools', requirePlatformOwner({ requireMfaWhenConfigured: true }), validate(registerSchoolSchema), createOwnerSchool);
router.patch('/schools/:schoolId', requirePlatformOwner({ requireMfaWhenConfigured: true }), validate(patchSchoolSchema), patchOwnerSchool);
router.get('/schools/:schoolId/admins', getOwnerSchoolAdmins);
router.post('/schools/:schoolId/admins', requirePlatformOwner({ requireMfaWhenConfigured: true }), validate(assignAdminSchema), assignOwnerSchoolAdmin);
router.post('/schools/:schoolId/admins/replace', requirePlatformOwner({ requireMfaWhenConfigured: true }), validate(replaceAdminSchema), replaceOwnerSchoolAdmin);
router.delete('/schools/:schoolId/admins/:userId', requirePlatformOwner({ requireMfaWhenConfigured: true }), revokeOwnerSchoolAdmin);
router.post('/credential-slips/:slipId/reveal', requirePlatformOwner({ requireMfaWhenConfigured: true }), revealOwnerCredentialSlip);

router.get('/ai-config', getOwnerAiConfig);
router.patch('/ai-config', requirePlatformOwner({ requireMfaWhenConfigured: true }), validate(patchAiConfigSchema), patchOwnerAiConfig);
router.get('/ai-config/versions', getOwnerAiVersions);
router.post('/ai-config/rollback/:versionNumber', requirePlatformOwner({ requireMfaWhenConfigured: true }), postOwnerAiRollback);

router.get('/health', getOwnerHealth);
router.get('/audit-logs', getOwnerAuditLogs);

export default router;
