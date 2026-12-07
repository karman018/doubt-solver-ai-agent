import { Request, Response } from 'express';
import { isSchoolAdminRole } from '@doubtsolver/shared';
import { supabase, isDemoMode } from '../db/client';
import { demoStore } from '../demo/data';
import { extractFlaggedReviewMessages } from '../services/privacy.util';
import { isUuid } from '../middleware/validate.middleware';

export async function getAttachment(req: Request, res: Response) {
  const attachmentId = req.params['id'] as string;
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const userSchoolId = req.user!.schoolId;

  if (isDemoMode) {
    const att = demoStore.attachments.get(attachmentId);
    if (!att) {
      return res.status(404).json({ success: false, error: 'Attachment not found' });
    }

    // Student can only read their own attachments within their school
    if (userRole === 'student' && (att.studentId !== userId || att.schoolId !== userSchoolId)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    // Teachers/admins can only access within their school AND only if this attachment
    // belongs to the specific student question associated with a flagged AI response.
    if (userRole === 'teacher' || isSchoolAdminRole(userRole)) {
      if (att.schoolId !== userSchoolId) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
      const convo = demoStore.conversations.find((c) => c.id === att.conversationId);
      const scoped = convo ? extractFlaggedReviewMessages(convo.messages) : [];
      if (!scoped.some((m) => m.id === att.messageId || m.referenceAttachmentId === att.id)) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
    }

    res.setHeader('Content-Type', att.mimeType);
    res.setHeader('Content-Length', String(att.sizeBytes));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(att.buffer);
  }

  if (!isUuid(attachmentId)) {
    return res.status(404).json({ success: false, error: 'Attachment not found' });
  }

  try {
    const { data: att, error } = await supabase!
      .from('message_attachments')
      .select('id, school_id, student_id, conversation_id, message_id, mime_type, size_bytes, storage_path')
      .eq('id', attachmentId)
      .single();

    if (error || !att) {
      return res.status(404).json({ success: false, error: 'Attachment not found' });
    }

    if (userRole === 'student' && (att.student_id !== userId || att.school_id !== userSchoolId)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    if (userRole === 'teacher' || isSchoolAdminRole(userRole)) {
      if (att.school_id !== userSchoolId) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
      const { data: msgs, error: msgsErr } = await supabase!
        .from('messages')
        .select('id, role, is_flagged, reply_to_message_id, reference_attachment_id')
        .eq('conversation_id', att.conversation_id)
        .order('created_at', { ascending: true });

      if (msgsErr) throw msgsErr;
      const scoped = extractFlaggedReviewMessages(msgs || []);
      if (
        !scoped.some(
          (m: { id: string; reference_attachment_id?: string | null }) =>
            m.id === att.message_id || m.reference_attachment_id === att.id
        )
      ) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
    }

    const { data: fileBlob, error: dlError } = await supabase!.storage
      .from('doubt-attachments')
      .download(att.storage_path);

    if (dlError || !fileBlob) {
      return res.status(404).json({ success: false, error: 'Attachment file unavailable' });
    }

    const arrayBuffer = await fileBlob.arrayBuffer();
    res.setHeader('Content-Type', att.mime_type);
    res.setHeader('Content-Length', String(arrayBuffer.byteLength));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(Buffer.from(arrayBuffer));
  } catch (err) {
    console.error('[Attachment GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load attachment' });
  }
}
