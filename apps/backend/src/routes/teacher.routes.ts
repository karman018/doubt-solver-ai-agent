import { NextFunction, Request, Response, Router } from 'express';
import multer, { MulterError } from 'multer';
import {
  getFlaggedForReview,
  submitTeacherReview,
  getAggregatedDoubtInsights,
} from '../controllers/teacher.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { MAX_CORRECTION_DIAGRAM_BYTES } from '../services/report-review.service';
import { z } from 'zod';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CORRECTION_DIAGRAM_BYTES,
    files: 1,
    fields: 20,
  },
});

function handleOptionalDiagramUpload(req: Request, res: Response, next: NextFunction) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    return next();
  }
  upload.single('diagram')(req, res, (err: unknown) => {
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'Corrected diagram must be 5 MB or smaller.',
        });
      }
      return res.status(400).json({
        success: false,
        error: `Upload error: ${err.message}`,
      });
    }
    if (err) {
      return res.status(400).json({ success: false, error: 'Invalid diagram upload.' });
    }
    return next();
  });
}

const optionalBoolean = z.preprocess((val) => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    if (val.toLowerCase() === 'true') return true;
    if (val.toLowerCase() === 'false') return false;
  }
  return undefined;
}, z.boolean().optional());

const optionalInt = z.preprocess((val) => {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isInteger(parsed)) return parsed;
  }
  return undefined;
}, z.number().int().positive().optional());

const reviewSchema = z.object({
  action: z
    .enum(['start_review', 'save_draft', 'send_feedback', 'resolve', 'reopen'])
    .optional(),
  status: z.enum(['approved_as_is', 'corrected']).optional(),
  issueCategory: z
    .enum([
      'wrong_explanation',
      'wrong_figure',
      'incorrect_formula',
      'incorrect_citation',
      'incomplete_answer',
      'other',
    ])
    .optional(),
  mistakeExplanation: z.string().max(4000).optional(),
  correctedExplanation: z.string().max(5000).optional(),
  followupRecommendation: z.string().max(2000).optional(),
  remainingContentVerified: optionalBoolean,
  expectedVersion: optionalInt,
  removeCorrectionDiagram: optionalBoolean,
  correctionDiagramCaption: z.string().max(300).optional(),
  reportId: z.string().max(120).optional(),
});

router.get('/flagged', requireAuth, requireRole('teacher', 'admin'), getFlaggedForReview);
router.post(
  '/flagged/:conversationId/:messageId/review',
  requireAuth,
  requireRole('teacher', 'admin'),
  handleOptionalDiagramUpload,
  validate(reviewSchema),
  submitTeacherReview
);
router.get('/insights', requireAuth, requireRole('teacher', 'admin'), getAggregatedDoubtInsights);

export default router;
