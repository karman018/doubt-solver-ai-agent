import { Router } from 'express';
import { sendMessage, ocrPreviewMessage, getMessages, flagMessage, submitMessageFeedback } from '../controllers/message.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';

const router = Router();

const sendMessageSchema = z.object({
  content: z.string().max(10000).optional().default(''),
  explanationMode: z.enum(['simple', 'detailed', 'steps', 'exam', 'practice']).optional().default('detailed'),
  imageBase64: z.string().max(8_000_000).optional(),
  language: z.enum(['auto', 'english', 'gujarati', 'hindi']).optional(),
  referenceMessageId: z.string().max(100).optional(),
  referenceAttachmentId: z.string().max(100).optional(),
  clientRequestId: z.string().max(120).optional(),
});

const ocrPreviewSchema = z.object({
  imageBase64: z.string().min(20).max(8_000_000),
  language: z.enum(['auto', 'english', 'gujarati', 'hindi']).optional(),
});

const feedbackSchema = z.object({
  feedbackType: z.enum(['incorrect', 'unclear', 'helpful']),
  reportCategory: z
    .enum([
      'incorrect_explanation',
      'incorrect_figure',
      'incorrect_citation',
      'wrong_formula',
      'incomplete_explanation',
      'other',
    ])
    .optional(),
  comment: z.string().max(500).optional(),
});

// Primary per-student rate limit (identified by authenticated user ID) + secondary IP abuse shield
const aiRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: Number(process.env.AI_RATE_LIMIT_PER_HOUR) || 30,
  keyGenerator: (req) => req.user?.id || req.ip || 'unknown',
  message: { success: false, error: 'AI request limit reached (30/hour). Please try again later.' },
  skip: (req) => !req.user, // Only rate limit authenticated users
});

const ipAbuseRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:
    process.env.NODE_ENV === 'test'
      ? 2000
      : Number(process.env.IP_ABUSE_LIMIT_PER_15M) || 200,
  keyGenerator: (req) => req.ip || 'unknown',
  message: { success: false, error: 'Too many requests from this network address.' },
});

router.post('/:id/messages', requireAuth, requireRole('student'), ipAbuseRateLimit, aiRateLimit, validate(sendMessageSchema), sendMessage);
router.post('/:id/ocr-preview', requireAuth, requireRole('student'), ipAbuseRateLimit, aiRateLimit, validate(ocrPreviewSchema), ocrPreviewMessage);
router.get('/:id/messages', requireAuth, requireRole('student', 'teacher', 'admin'), getMessages);
router.patch('/:id/messages/:messageId/flag', requireAuth, requireRole('student'), flagMessage);
router.post('/:id/messages/:messageId/feedback', requireAuth, requireRole('student'), validate(feedbackSchema), submitMessageFeedback);

export default router;
