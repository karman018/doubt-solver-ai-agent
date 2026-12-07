import { NextFunction, Request, Response, Router } from 'express';
import multer, { MulterError } from 'multer';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { MAX_IMPORT_FILE_BYTES } from '../services/bulk-import.service';
import {
  getAdminOverview,
  updateSchoolSettings,
  listSchoolUsers,
  createSchoolUser,
  updateSchoolUserStatus,
  updateSchoolUserPermissions,
  resetSchoolUserPassword,
  previewSchoolUserDeletion,
  listSchoolUserDeletions,
  deleteSchoolUser,
  getAuditLogs,
  getOperationHistory,
  downloadImportTemplate,
  previewUserImport,
  executeUserImport,
  listUserImportJobs,
  getUserImportJob,
  retryUserImportJob,
  downloadUserImportErrorReport,
  reissueUserImportCredentials,
  revealCredentialSlip,
  createUserSelectionSnapshot,
  executeBulkUserStatus,
  previewBulkUserDelete,
  executeBulkUserDelete,
  listBulkOperations,
  getBulkOperation,
  retryBulkOperation,
  previewSyntheticAccounts,
  cleanupSyntheticAccounts,
} from '../controllers/admin.controller';

const router = Router();

const uploadSpreadsheet = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMPORT_FILE_BYTES,
    files: 1,
    fields: 10,
  },
});

function handleImportFileUpload(req: Request, res: Response, next: NextFunction) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    return res.status(400).json({
      success: false,
      error: 'Upload must use multipart/form-data with a CSV or XLSX file.',
    });
  }
  uploadSpreadsheet.single('file')(req, res, (err: unknown) => {
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'Spreadsheet exceeds maximum 15 MB limit.',
        });
      }
      return res.status(400).json({ success: false, error: `Upload error: ${err.message}` });
    }
    if (err) {
      return res.status(400).json({ success: false, error: 'Invalid spreadsheet upload.' });
    }
    return next();
  });
}

const settingsSchema = z.object({
  name: z.string().min(2).max(150).optional(),
  medium: z.enum(['English', 'Gujarati', 'Hindi']).optional(),
  academicYear: z.string().min(4).max(20).optional(),
  strictGroundedMode: z.boolean().optional(),
  allowedClasses: z.array(z.union([z.literal(11), z.literal(12)])).min(1).optional(),
  activeSubjects: z.array(z.enum(['Physics', 'Chemistry', 'Mathematics', 'Biology'])).min(1).optional(),
  dailyQuotaTokens: z.number().int().min(1000).max(50_000_000).optional(),
});

const createUserSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2).max(120),
  role: z.enum(['student', 'teacher']),
  classLevel: z.union([z.literal(11), z.literal(12)]).optional(),
  password: z.string().min(8).max(100).optional(),
  sendInvite: z.boolean().optional().default(true),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().min(8).max(100).optional(),
  generateTemporary: z.boolean().optional(),
});

const statusSchema = z.object({
  isActive: z.boolean(),
});

const permissionsSchema = z.object({
  isAcademicReviewer: z.boolean().optional(),
  allSubjectsAuthorized: z.boolean().optional(),
  assignedSubjects: z.array(z.enum(['Physics', 'Chemistry', 'Mathematics', 'Biology'])).optional(),
  assignedClasses: z.array(z.union([z.literal(11), z.literal(12)])).optional(),
});

const deleteConfirmSchema = z.object({
  confirmPermanentDelete: z.literal(true),
});

const executeImportSchema = z.object({
  duplicateMode: z.enum(['create_only', 'skip_existing', 'update_permitted']).optional(),
});

const selectionSnapshotSchema = z.object({
  mode: z.enum(['ids', 'filter']),
  userIds: z.array(z.string().min(1)).max(15000).optional(),
  excludeIds: z.array(z.string().min(1)).max(1000).optional(),
  filters: z
    .object({
      search: z.string().max(120).optional(),
      role: z.enum(['student', 'teacher', 'admin', 'all']).optional(),
      classLevel: z.union([z.literal(11), z.literal(12)]).optional(),
      section: z.string().max(40).optional(),
      isActive: z.boolean().optional(),
      syntheticOnly: z.boolean().optional(),
    })
    .optional(),
});

const bulkStatusSchema = z
  .object({
    action: z.enum(['disable', 'enable']),
    snapshotId: z.string().min(1).optional(),
    userIds: z.array(z.string().min(1)).max(5000).optional(),
  })
  .refine((v) => Boolean(v.snapshotId || (v.userIds && v.userIds.length > 0)), {
    message: 'snapshotId or userIds is required.',
  });

const bulkDeletePreviewSchema = z
  .object({
    snapshotId: z.string().min(1).optional(),
    userIds: z.array(z.string().min(1)).max(5000).optional(),
  })
  .refine((v) => Boolean(v.snapshotId || (v.userIds && v.userIds.length > 0)), {
    message: 'snapshotId or userIds is required.',
  });

const bulkDeleteConfirmSchema = z
  .object({
    snapshotId: z.string().min(1).optional(),
    userIds: z.array(z.string().min(1)).max(5000).optional(),
    confirmPermanentDelete: z.literal(true),
    confirmText: z.string().min(3).max(80),
  })
  .refine((v) => Boolean(v.snapshotId || (v.userIds && v.userIds.length > 0)), {
    message: 'snapshotId or userIds is required.',
  });

const syntheticCleanupSchema = z.object({
  confirmSyntheticCleanup: z.literal(true),
});

router.get('/stats', requireAuth, requireRole('admin'), getAdminOverview);
router.get('/overview', requireAuth, requireRole('admin'), getAdminOverview);
router.patch('/settings', requireAuth, requireRole('admin'), validate(settingsSchema), updateSchoolSettings);

// Bulk import templates, preview, jobs & error reports
router.get('/users/templates/:role', requireAuth, requireRole('admin'), downloadImportTemplate);
router.post('/users/import-preview', requireAuth, requireRole('admin'), handleImportFileUpload, previewUserImport);
router.get('/users/import-jobs', requireAuth, requireRole('admin'), listUserImportJobs);
router.get('/users/import-jobs/:jobId', requireAuth, requireRole('admin'), getUserImportJob);
router.get('/users/import-jobs/:jobId/error-report', requireAuth, requireRole('admin'), downloadUserImportErrorReport);
router.post('/users/import-jobs/:jobId/execute', requireAuth, requireRole('admin'), validate(executeImportSchema), executeUserImport);
router.post('/users/import-jobs/:jobId/retry', requireAuth, requireRole('admin'), retryUserImportJob);
router.post('/users/import-jobs/:jobId/reissue-credentials', requireAuth, requireRole('admin'), reissueUserImportCredentials);
router.post('/credential-slips/:slipId/reveal', requireAuth, requireRole('admin'), revealCredentialSlip);

// Bulk user selection, status toggles, bulk deletion & synthetic cleanup
router.post('/users/selection-snapshot', requireAuth, requireRole('admin'), validate(selectionSnapshotSchema), createUserSelectionSnapshot);
router.post('/users/bulk-status', requireAuth, requireRole('admin'), validate(bulkStatusSchema), executeBulkUserStatus);
router.post('/users/bulk-delete-preview', requireAuth, requireRole('admin'), validate(bulkDeletePreviewSchema), previewBulkUserDelete);
router.post('/users/bulk-delete', requireAuth, requireRole('admin'), validate(bulkDeleteConfirmSchema), executeBulkUserDelete);
router.get('/users/bulk-operations', requireAuth, requireRole('admin'), listBulkOperations);
router.get('/users/bulk-operations/:jobId', requireAuth, requireRole('admin'), getBulkOperation);
router.post('/users/bulk-operations/:jobId/retry', requireAuth, requireRole('admin'), retryBulkOperation);
router.get('/users/synthetic-preview', requireAuth, requireRole('admin'), previewSyntheticAccounts);
router.post('/users/synthetic-cleanup', requireAuth, requireRole('admin'), validate(syntheticCleanupSchema), cleanupSyntheticAccounts);

// Single-user management & deletion governance
router.get('/users', requireAuth, requireRole('admin'), listSchoolUsers);
router.post('/users', requireAuth, requireRole('admin'), validate(createUserSchema), createSchoolUser);
router.post('/users/:id/reset-password', requireAuth, requireRole('admin'), validate(resetPasswordSchema), resetSchoolUserPassword);
router.patch('/users/:id/status', requireAuth, requireRole('admin'), validate(statusSchema), updateSchoolUserStatus);
router.patch('/users/:id/permissions', requireAuth, requireRole('admin'), validate(permissionsSchema), updateSchoolUserPermissions);
router.get('/users/:id/delete-preview', requireAuth, requireRole('admin'), previewSchoolUserDeletion);
router.delete('/users/:id', requireAuth, requireRole('admin'), validate(deleteConfirmSchema), deleteSchoolUser);
router.get('/user-deletions', requireAuth, requireRole('admin'), listSchoolUserDeletions);

router.get('/audit-logs', requireAuth, requireRole('admin'), getAuditLogs);
router.get('/operation-history', requireAuth, requireRole('admin'), getOperationHistory);

export default router;
