import { Router } from 'express';
import {
  getConversations,
  createConversation,
  getConversation,
  getFlaggedConversations,
  getCorrectionDiagram,
  updateConversationChapter,
  updateConversationLanguage,
  deleteConversation,
} from '../controllers/conversation.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { z } from 'zod';

const router = Router();

// Accept real UUIDs in production OR demo-prefixed IDs in demo mode
const flexibleIdSchema = z.string().min(1).refine(
  (val) =>
    val.startsWith('demo-') ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val),
  { message: 'Invalid ID' }
);

const createSchema = z.object({
  subjectId: flexibleIdSchema,
  chapterId: z.string().min(1).optional(),
  language: z.enum(['auto', 'english', 'gujarati', 'hindi']).default('auto'),
  title: z.string().max(200).optional(),
});

const updateChapterSchema = z.object({
  chapterId: z.string().min(1),
  chapterName: z.string().min(1).optional(),
});

const updateLanguageSchema = z.object({
  language: z.enum(['auto', 'english', 'gujarati', 'hindi']),
});

router.get('/', requireAuth, requireRole('student'), getConversations);
router.get('/flagged', requireAuth, requireRole('teacher', 'admin'), getFlaggedConversations);
router.post('/', requireAuth, requireRole('student'), validate(createSchema), createConversation);
router.get('/:id', requireAuth, requireRole('student', 'teacher', 'admin'), getConversation);
router.get(
  '/:id/corrections/:correctionId/diagram',
  requireAuth,
  requireRole('student', 'teacher', 'admin'),
  getCorrectionDiagram
);
router.patch('/:id/chapter', requireAuth, requireRole('student'), validate(updateChapterSchema), updateConversationChapter);
router.patch('/:id/language', requireAuth, requireRole('student'), validate(updateLanguageSchema), updateConversationLanguage);
router.delete('/:id', requireAuth, requireRole('student'), deleteConversation);

export default router;
