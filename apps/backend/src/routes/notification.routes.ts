import { Router } from 'express';
import {
  getNotifications,
  markAllRead,
  markOneNotificationRead,
} from '../controllers/notification.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';

const router = Router();

router.get('/', requireAuth, requireRole('student', 'teacher', 'admin'), getNotifications);
router.patch('/:id/read', requireAuth, requireRole('student', 'teacher', 'admin'), markOneNotificationRead);
router.post('/read-all', requireAuth, requireRole('student', 'teacher', 'admin'), markAllRead);

export default router;
