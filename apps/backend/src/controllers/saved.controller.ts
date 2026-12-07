import { Request, Response } from 'express';
import { supabase, isDemoMode } from '../db/client';
import { demoStore } from '../demo/data';
import { isUuid } from '../middleware/validate.middleware';
import { v4 as uuidv4 } from 'uuid';

export async function getSaved(req: Request, res: Response) {
  const studentId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    // Join saved answers with message content from the in-memory demo store
    const saved = demoStore.savedAnswers
      .filter((s) => s.studentId === studentId)
      .map((s) => {
        let messageContent: string | undefined;
        let conversationId: string | undefined;
        let conversationTitle: string | undefined;
        let subjectName: string | undefined;
        let classLevel: number | undefined;

        for (const convo of demoStore.conversations) {
          if (convo.studentId !== studentId || convo.schoolId !== schoolId) continue;
          const msg = convo.messages.find((m) => m.id === s.messageId);
          if (msg) {
            messageContent = msg.content;
            conversationId = convo.id;
            conversationTitle = convo.title;
            subjectName = convo.subjectName;
            classLevel = convo.classLevel;
            break;
          }
        }

        return {
          id: s.id,
          studentId: s.studentId,
          messageId: s.messageId,
          conversationId,
          note: s.note,
          createdAt: s.createdAt,
          message: messageContent
            ? {
                content: messageContent,
                conversationId,
                createdAt: s.createdAt,
                conversation: { title: conversationTitle, subjectName, classLevel },
              }
            : null,
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return res.json({ success: true, data: saved });
  }

  try {
    const { data, error } = await supabase!
      .from('saved_answers')
      .select(`
        id,
        student_id,
        message_id,
        note,
        created_at,
        messages!inner (
          id,
          conversation_id,
          content,
          created_at,
          conversations!inner ( id, title, student_id, school_id, subjects(name, class_level) )
        )
      `)
      .eq('student_id', studentId)
      .eq('messages.conversations.student_id', studentId)
      .eq('messages.conversations.school_id', schoolId)
      .order('created_at', { ascending: false });

    if (error) throw error;

    // Normalize snake_case DB rows to consistent camelCase shape matching demo mode
    const normalized = (data || []).map((row: Record<string, unknown>) => {
      const msg = row.messages as {
        id: string;
        conversation_id: string;
        content: string;
        created_at: string;
        conversations?: {
          id: string;
          title: string;
          subjects?: { name?: string; class_level?: number } | null;
        };
      } | null;

      return {
        id: row.id as string,
        studentId: row.student_id as string,
        messageId: row.message_id as string,
        conversationId: msg?.conversation_id,
        note: (row.note as string | null) ?? undefined,
        createdAt: row.created_at as string,
        message: msg
          ? {
              content: msg.content,
              conversationId: msg.conversation_id,
              createdAt: msg.created_at,
              conversation: {
                title: msg.conversations?.title,
                subjectName: msg.conversations?.subjects?.name,
                classLevel: msg.conversations?.subjects?.class_level,
              },
            }
          : null,
      };
    });

    return res.json({ success: true, data: normalized });
  } catch (err) {
    console.error('[Saved GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch saved answers' });
  }
}

export async function saveAnswer(req: Request, res: Response) {
  const { messageId, note } = req.body as { messageId: string; note?: string };
  const studentId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (!messageId) {
    return res.status(400).json({ success: false, error: 'messageId is required' });
  }

  if (isDemoMode) {
    // Check if the message exists in any conversation and verify ownership + school
    let ownedByStudent = false;
    let existsInOtherScope = false;
    for (const convo of demoStore.conversations) {
      if (convo.messages.some((m) => m.id === messageId)) {
        if (convo.studentId === studentId && convo.schoolId === schoolId) {
          ownedByStudent = true;
        } else {
          existsInOtherScope = true;
        }
        break;
      }
    }
    if (!ownedByStudent) {
      if (existsInOtherScope) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
      return res.status(404).json({ success: false, error: 'Message not found' });
    }

    // Avoid duplicate saves
    if (demoStore.savedAnswers.some((s) => s.messageId === messageId && s.studentId === studentId)) {
      return res.status(409).json({ success: false, error: 'Already saved' });
    }

    const saved = {
      id: uuidv4(),
      studentId,
      messageId,
      note: note || undefined,
      createdAt: new Date().toISOString(),
    };
    demoStore.savedAnswers.push(saved);
    return res.status(201).json({ success: true, data: saved });
  }

  if (!isUuid(messageId)) {
    return res.status(404).json({ success: false, error: 'Message not found' });
  }

  try {
    // Verify the message belongs to this student's conversation AND school
    const { data: msg } = await supabase!
      .from('messages')
      .select('id, conversations!inner(student_id, school_id)')
      .eq('id', messageId)
      .single();

    if (!msg) {
      return res.status(404).json({ success: false, error: 'Message not found' });
    }

    const conv = msg.conversations as unknown as { student_id: string; school_id: string } | null;
    if (!conv || conv.student_id !== studentId || conv.school_id !== schoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    // Avoid duplicate saves
    const { data: existing } = await supabase!
      .from('saved_answers')
      .select('id')
      .eq('student_id', studentId)
      .eq('message_id', messageId)
      .maybeSingle();

    if (existing) {
      return res.status(409).json({ success: false, error: 'Already saved' });
    }

    const { data, error } = await supabase!
      .from('saved_answers')
      .insert({ id: uuidv4(), student_id: studentId, message_id: messageId, note: note || null })
      .select()
      .single();

    if (error) {
      if ((error as { code?: string }).code === '23505') {
        return res.status(409).json({ success: false, error: 'Already saved' });
      }
      throw error;
    }

    return res.status(201).json({
      success: true,
      data: {
        id: data.id,
        studentId: data.student_id,
        messageId: data.message_id,
        note: (data.note as string | null) ?? undefined,
        createdAt: data.created_at,
      },
    });
  } catch (err) {
    console.error('[Saved POST]', err);
    return res.status(500).json({ success: false, error: 'Failed to save answer' });
  }
}

export async function deleteSaved(req: Request, res: Response) {
  const id = req.params['id'] as string;
  const studentId = req.user!.id;

  if (isDemoMode) {
    const idx = demoStore.savedAnswers.findIndex(
      (s) => s.id === id && s.studentId === studentId
    );
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Saved answer not found' });
    }
    demoStore.savedAnswers.splice(idx, 1);
    return res.json({ success: true });
  }

  if (!isUuid(id)) {
    return res.status(404).json({ success: false, error: 'Saved answer not found' });
  }

  try {
    const { data: deleted, error } = await supabase!
      .from('saved_answers')
      .delete()
      .eq('id', id)
      .eq('student_id', studentId)
      .select('id');

    if (error) throw error;
    if (!deleted || deleted.length === 0) {
      return res.status(404).json({ success: false, error: 'Saved answer not found' });
    }
    return res.json({ success: true });
  } catch (err) {
    console.error('[Saved DELETE]', err);
    return res.status(500).json({ success: false, error: 'Failed to delete saved answer' });
  }
}
