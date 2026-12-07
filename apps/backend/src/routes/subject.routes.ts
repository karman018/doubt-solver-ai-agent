import { Router } from 'express';
import { getSubjects, getChapters } from '../controllers/subject.controller';
import { requireAuth } from '../middleware/auth.middleware';

const router = Router();

router.get('/', requireAuth, getSubjects);
router.get('/:id/chapters', requireAuth, getChapters);

export default router;
