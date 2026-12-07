import { Request, Response } from 'express';
import {
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/report-review.service';
import { isDemoMode } from '../db/client';
import { isUuid } from '../middleware/validate.middleware';

export async function getNotifications(req: Request, res: Response) {
  try {
    const result = await listUserNotifications({
      userId: req.user!.id,
      schoolId: req.user!.schoolId,
    });
    return res.json({ success: true, data: result });
  } catch (err) {
    console.error('[Notifications GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load notifications' });
  }
}

export async function markOneNotificationRead(req: Request, res: Response) {
  const notificationId = req.params['id'] as string;
  if (!isDemoMode && !isUuid(notificationId)) {
    return res.status(404).json({ success: false, error: 'Notification not found' });
  }

  try {
    const outcome = await markNotificationRead({
      notificationId,
      userId: req.user!.id,
      schoolId: req.user!.schoolId,
    });
    if (!outcome.found) {
      return res.status(404).json({ success: false, error: 'Notification not found' });
    }
    if (outcome.forbidden) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    return res.json({ success: true, data: { id: notificationId, isRead: true } });
  } catch (err) {
    console.error('[Notifications PATCH read]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to mark notification read' });
  }
}

export async function markAllRead(req: Request, res: Response) {
  try {
    const updatedCount = await markAllNotificationsRead({
      userId: req.user!.id,
      schoolId: req.user!.schoolId,
    });
    return res.json({ success: true, data: { updatedCount } });
  } catch (err) {
    console.error('[Notifications POST read-all]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to mark notifications read' });
  }
}
