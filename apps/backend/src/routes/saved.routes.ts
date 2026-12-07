import { Router } from 'express';
import { getSaved, saveAnswer, deleteSaved } from '../controllers/saved.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { z } from 'zod';

const router = Router();

const saveAnswerSchema = z.object({
  messageId: z.string().min(1, 'messageId is required'),
  note: z.string().max(500).optional(),
});

router.get('/', requireAuth, requireRole('student'), getSaved);
router.post('/', requireAuth, requireRole('student'), validate(saveAnswerSchema), saveAnswer);
router.delete('/:id', requireAuth, requireRole('student'), deleteSaved);

export default router;
