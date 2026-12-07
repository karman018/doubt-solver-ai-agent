import { Router } from 'express';
import { getAttachment } from '../controllers/attachment.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';

const router = Router();

router.get('/:id', requireAuth, requireRole('student', 'teacher', 'admin'), getAttachment);

export default router;
