import { Router, Request, Response, NextFunction } from 'express';
import multer, { MulterError } from 'multer';
import { z } from 'zod';
import {
  listDocuments,
  getMaterialCoverage,
  uploadDocument,
  previewDocument,
  getDocumentFigure,
  reprocessDocument,
  updateDocumentApproval,
  archiveDocument,
  deleteDocument,
  listCurriculumTopics,
  addCurriculumTopic,
  updateCurriculumTopicApproval,
} from '../controllers/document.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';

const router = Router();

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 20,
  },
});

function handleOptionalMultipartUpload(req: Request, res: Response, next: NextFunction) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    return next();
  }

  upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'Document exceeds maximum allowed file size of 10MB.',
        });
      }
      return res.status(400).json({
        success: false,
        error: `Upload error: ${err.message}`,
      });
    }
    if (err instanceof Error) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next();
  });
}

const uploadSchema = z.object({
  title: z.string().min(2).max(200),
  classLevel: z.coerce.number().refine((v): v is 11 | 12 => v === 11 || v === 12, {
    message: 'classLevel must be 11 or 12',
  }),
  subjectName: z.enum(['Physics', 'Chemistry', 'Mathematics', 'Biology']),
  chapterName: z.string().max(200).optional(),
  language: z.enum(['english', 'gujarati', 'hindi']).optional().default('english'),
  academicYear: z.string().min(4).max(20).optional(),
  sourceType: z.enum([
    'ncert_textbook',
    'gseb_syllabus',
    'teacher_notes',
    'verified_solutions',
    'school_material',
  ]),
  sourceAuthority: z.string().min(2).max(160).optional(),
  sourceUrl: z.string().url().max(400).optional().or(z.literal('')),
  sourceEdition: z.string().min(2).max(80).optional(),
  mimeType: z.enum(['application/pdf', 'text/plain', 'text/markdown']).optional(),
  fileBase64: z.string().min(4).max(15_000_000).optional(),
  allowNewVersion: z.preprocess(
    (v) => (v === 'true' ? true : v === 'false' ? false : v),
    z.boolean().optional().default(false)
  ),
});

const approvalSchema = z.object({
  approvalStatus: z.enum(['pending', 'approved', 'rejected', 'archived']),
  reviewerNotes: z.string().max(500).optional(),
  sourceAuthority: z.string().min(2).max(160).optional(),
  sourceEdition: z.string().min(2).max(80).optional(),
});

const topicApprovalSchema = z.object({
  approvalStatus: z.enum(['pending', 'approved', 'rejected']),
  syllabusStatus: z.enum(['included', 'excluded', 'optional_advanced']).optional(),
});

const curriculumTopicSchema = z.object({
  board: z.string().max(40).optional(),
  curriculumBasis: z.string().max(40).optional(),
  academicYear: z.string().max(20).optional(),
  classLevel: z.union([z.literal(11), z.literal(12)]),
  subjectName: z.enum(['Physics', 'Chemistry', 'Mathematics', 'Biology']),
  chapterName: z.string().min(1).max(200),
  topic: z.string().min(1).max(200),
  language: z.enum(['english', 'gujarati', 'hindi']).optional(),
  syllabusStatus: z.enum(['included', 'excluded', 'optional_advanced']).optional(),
  sourceDocumentId: z.string().optional(),
});

router.get('/coverage', requireAuth, requireRole('teacher', 'admin'), getMaterialCoverage);
router.get('/curriculum', requireAuth, requireRole('teacher', 'admin'), listCurriculumTopics);
router.post('/curriculum', requireAuth, requireRole('teacher', 'admin'), validate(curriculumTopicSchema), addCurriculumTopic);
router.patch('/curriculum/:id/approval', requireAuth, requireRole('admin'), validate(topicApprovalSchema), updateCurriculumTopicApproval);

router.get('/figures/:id', requireAuth, requireRole('student', 'teacher', 'admin'), getDocumentFigure);

router.get('/', requireAuth, requireRole('teacher', 'admin'), listDocuments);
router.post(
  '/',
  requireAuth,
  requireRole('teacher'),
  handleOptionalMultipartUpload,
  validate(uploadSchema),
  uploadDocument
);
router.get('/:id/preview', requireAuth, requireRole('teacher', 'admin'), previewDocument);
router.post('/:id/reprocess', requireAuth, requireRole('teacher', 'admin'), reprocessDocument);
router.patch('/:id/approval', requireAuth, requireRole('teacher', 'admin'), validate(approvalSchema), updateDocumentApproval);
router.post('/:id/archive', requireAuth, requireRole('teacher', 'admin'), archiveDocument);
router.delete('/:id', requireAuth, requireRole('teacher', 'admin'), deleteDocument);

export default router;
