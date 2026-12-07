import { Request, Response } from 'express';
import { isSchoolAdminRole } from '@doubtsolver/shared';
import { supabase, isDemoMode } from '../db/client';
import { demoStore, findDemoSubject, findDemoChapter } from '../demo/data';
import { extractFlaggedReviewMessages } from '../services/privacy.util';
import { mapAttachmentRow, mapConversationRow, mapMessageRow } from '../db/mappers';
import { getSentCorrectionsForConversation } from '../services/report-review.service';
import { isUuid } from '../middleware/validate.middleware';
import { v4 as uuidv4 } from 'uuid';

export async function getConversations(req: Request, res: Response) {
  const studentId = req.user!.id;
  const schoolId = req.user!.schoolId;
  const rawLimit = Number(req.query['limit']);
  const rawOffset = Number(req.query['offset']);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

  if (isDemoMode) {
    const convos = demoStore.conversations
      .filter((c) => c.studentId === studentId && c.schoolId === schoolId)
      .map(({ messages: _, ...c }) => ({
        ...c,
        subject: { name: c.subjectName, classLevel: c.classLevel },
      }))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(offset, offset + limit);

    return res.json({ success: true, data: convos });
  }

  try {
    // Filter by both student_id AND school_id for defense in depth
    const { data, error } = await supabase!
      .from('conversations')
      .select('*, subjects(name, class_level), chapters(name)')
      .eq('student_id', studentId)
      .eq('school_id', schoolId)
      .order('updated_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) throw error;
    return res.json({
      success: true,
      data: (data || []).map((r) => mapConversationRow(r as Record<string, unknown>)),
    });
  } catch (err) {
    console.error('[Conversations GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch conversations' });
  }
}

export async function createConversation(req: Request, res: Response) {
  const { subjectId, chapterId, language = 'auto', title } = req.body;
  const studentId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const subject = findDemoSubject(subjectId);
    const allowedClasses = demoStore.schoolSettings.allowedClasses || [11, 12];
    const activeSubjects = demoStore.schoolSettings.activeSubjects || [];
    if (
      !subject ||
      !subject.isActive ||
      subject.schoolId !== schoolId ||
      !allowedClasses.includes(subject.classLevel) ||
      (activeSubjects.length > 0 && !activeSubjects.includes(subject.name))
    ) {
      return res.status(404).json({ success: false, error: 'Subject not found' });
    }

    let chapterName: string | undefined;
    if (chapterId) {
      const chapter = findDemoChapter(subjectId, chapterId);
      if (!chapter) {
        return res.status(404).json({ success: false, error: 'Chapter not found for this subject' });
      }
      chapterName = chapter.name;
    }

    const convo = {
      id: uuidv4(),
      studentId,
      schoolId,
      subjectId,
      // Store subject name and classLevel explicitly — single source of truth
      subjectName: subject.name,
      classLevel: subject.classLevel,
      chapterId: chapterId || undefined,
      chapterName,
      title: title || `Class ${subject.classLevel} ${subject.name}`,
      language,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };

    demoStore.conversations.push(convo);
    const { messages: _, ...convoData } = convo;
    return res.status(201).json({
      success: true,
      data: {
        ...convoData,
        subject: { name: subject.name, classLevel: subject.classLevel },
      },
    });
  }

  try {
    // Verify subject belongs to this school — prevents using another school's subject ID
    const { data: subject } = await supabase!
      .from('subjects')
      .select('id, name, class_level')
      .eq('id', subjectId)
      .eq('school_id', schoolId)
      .eq('is_active', true)
      .single();

    if (!subject) {
      return res.status(404).json({ success: false, error: 'Subject not found' });
    }

    // If chapterId provided, verify it belongs to the subject
    if (chapterId) {
      const { data: chapter } = await supabase!
        .from('chapters')
        .select('id')
        .eq('id', chapterId)
        .eq('subject_id', subjectId)
        .single();

      if (!chapter) {
        return res.status(404).json({ success: false, error: 'Chapter not found for this subject' });
      }
    }

    const { data, error } = await supabase!
      .from('conversations')
      .insert({
        id: uuidv4(),
        student_id: studentId,
        school_id: schoolId,
        subject_id: subjectId,
        chapter_id: chapterId || null,
        title: title || `Class ${subject.class_level} ${subject.name}`,
        language,
      })
      .select('*, subjects(name, class_level), chapters(name)')
      .single();

    if (error) throw error;
    return res.status(201).json({
      success: true,
      data: mapConversationRow(data as Record<string, unknown>),
    });
  } catch (err) {
    console.error('[Conversations CREATE]', err);
    return res.status(500).json({ success: false, error: 'Failed to create conversation' });
  }
}

export async function getConversation(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const userId = req.user!.id;
  const userSchoolId = req.user!.schoolId;

  if (isDemoMode) {
    const convo = demoStore.conversations.find((c) => c.id === conversationId);
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    // Students can only access their own within their school
    if (convo.schoolId !== userSchoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    if (req.user!.role === 'student' && convo.studentId !== userId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const sentCorrections = await getSentCorrectionsForConversation(conversationId, userSchoolId);
    const messagesWithCorrections = convo.messages.map((m) => ({
      ...m,
      teacherCorrection: m.role === 'assistant' ? (sentCorrections.get(m.id) ?? null) : undefined,
    }));
    // Teachers/admins can only access conversations in their school AND only if flagged for review,
    // and only see the flagged response + its relevant student question (minimum necessary context).
    if (req.user!.role === 'teacher' || isSchoolAdminRole(req.user!.role)) {
      const scopedMessages = extractFlaggedReviewMessages(messagesWithCorrections);
      if (scopedMessages.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Private student conversations cannot be accessed unless flagged for review',
        });
      }
      return res.json({
        success: true,
        data: {
          id: convo.id,
          schoolId: convo.schoolId,
          subjectId: convo.subjectId,
          subjectName: convo.subjectName,
          classLevel: convo.classLevel,
          chapterId: convo.chapterId,
          chapterName: convo.chapterName,
          language: convo.language,
          messages: scopedMessages,
        },
      });
    }
    return res.json({
      success: true,
      data: { ...convo, messages: messagesWithCorrections },
    });
  }

  if (!isUuid(conversationId)) {
    return res.status(404).json({ success: false, error: 'Conversation not found' });
  }

  try {
    // Always scope by school_id first
    const { data: convo, error } = await supabase!
      .from('conversations')
      .select('*, subjects(name, class_level), chapters(name)')
      .eq('id', conversationId)
      .eq('school_id', userSchoolId) // ← enforce school boundary for everyone
      .single();

    if (error || !convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    // Students can only read their own conversations
    if (req.user!.role === 'student' && convo.student_id !== userId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    // Fetch bounded messages & attachment metadata for this conversation
    const [{ data: messages, error: msgErr }, { data: attachments }] = await Promise.all([
      supabase!
        .from('messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: true })
        .limit(200),
      supabase!
        .from('message_attachments')
        .select('id, message_id, mime_type, size_bytes')
        .eq('conversation_id', conversationId)
        .eq('school_id', userSchoolId),
    ]);

    if (msgErr) throw msgErr;

    const attByMsg = new Map<string, ReturnType<typeof mapAttachmentRow>>();
    for (const att of attachments || []) {
      const rec = att as Record<string, unknown>;
      attByMsg.set(rec.message_id as string, mapAttachmentRow(rec));
    }

    const sentCorrections = await getSentCorrectionsForConversation(conversationId, userSchoolId);
    const mappedMessages = (messages || []).map((m) => {
      const rec = m as Record<string, unknown>;
      const base = mapMessageRow(rec, attByMsg.get(rec.id as string) ?? null);
      return {
        ...base,
        teacherCorrection: base.role === 'assistant' ? (sentCorrections.get(base.id) ?? null) : undefined,
      };
    });

    if (req.user!.role === 'teacher' || isSchoolAdminRole(req.user!.role)) {
      const scopedMessages = extractFlaggedReviewMessages(mappedMessages);
      if (scopedMessages.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Private student conversations cannot be accessed unless flagged for review',
        });
      }
      const mappedConvo = mapConversationRow(convo as Record<string, unknown>, scopedMessages);
      return res.json({
        success: true,
        data: {
          id: mappedConvo.id,
          schoolId: mappedConvo.schoolId,
          subjectId: mappedConvo.subjectId,
          subjectName: mappedConvo.subjectName,
          classLevel: mappedConvo.classLevel,
          chapterId: mappedConvo.chapterId,
          chapterName: mappedConvo.chapterName,
          language: mappedConvo.language,
          messages: scopedMessages,
        },
      });
    }

    return res.json({
      success: true,
      data: mapConversationRow(convo as Record<string, unknown>, mappedMessages),
    });
  } catch (err) {
    console.error('[Conversations GET ONE]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch conversation' });
  }
}

export async function getFlaggedConversations(req: Request, res: Response) {
  const userSchoolId = req.user!.schoolId;

  if (isDemoMode) {
    const flaggedItems = demoStore.conversations
      .filter((c) => c.schoolId === userSchoolId && c.messages.some((m) => m.isFlagged))
      .map((c) => ({
        conversationId: c.id,
        subjectName: c.subjectName,
        classLevel: c.classLevel,
        chapterName: c.chapterName,
        flaggedMessages: extractFlaggedReviewMessages(c.messages).map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          isFlagged: m.isFlagged,
          explanationMode: m.explanationMode,
          groundingStatus: m.groundingStatus,
          citations: m.citations,
          visuals: m.visuals,
          createdAt: m.createdAt,
        })),
      }));

    return res.json({ success: true, data: flaggedItems });
  }

  try {
    const { data: flaggedRows, error } = await supabase!
      .from('messages')
      .select('conversation_id, conversations!inner(id, school_id, subjects(name, class_level), chapters(name))')
      .eq('is_flagged', true)
      .eq('conversations.school_id', userSchoolId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;
    const convoIds = Array.from(
      new Set((flaggedRows || []).map((r: { conversation_id: string }) => r.conversation_id))
    );
    if (convoIds.length === 0) {
      return res.json({ success: true, data: [] });
    }

    const { data: allMsgs, error: msgsErr } = await supabase!
      .from('messages')
      .select('id, conversation_id, role, content, explanation_mode, is_flagged, reply_to_message_id, reference_attachment_id, grounding_status, citations, visuals, created_at')
      .in('conversation_id', convoIds)
      .order('created_at', { ascending: true });
    if (msgsErr) throw msgsErr;

    const msgsByConvo = new Map<string, Array<Record<string, unknown>>>();
    for (const m of allMsgs || []) {
      const rec = m as Record<string, unknown>;
      const cid = rec.conversation_id as string;
      const list = msgsByConvo.get(cid) || [];
      list.push(rec);
      msgsByConvo.set(cid, list);
    }

    const normalized = convoIds.map((convoId) => {
      const meta = (flaggedRows || []).find(
        (r: { conversation_id: string }) => r.conversation_id === convoId
      ) as {
        conversations?: {
          subjects?: { name?: string; class_level?: number } | null;
          chapters?: { name?: string } | null;
        };
      } | undefined;
      const scoped = extractFlaggedReviewMessages(
        (msgsByConvo.get(convoId) || []) as Array<{
          id: string;
          role: string;
          is_flagged?: boolean;
          reply_to_message_id?: string | null;
          content: string;
          explanation_mode?: string | null;
          grounding_status?: string | null;
          citations?: unknown[] | null;
          visuals?: unknown[] | null;
          created_at: string;
        }>
      );
      return {
        conversationId: convoId,
        subjectName: meta?.conversations?.subjects?.name,
        classLevel: meta?.conversations?.subjects?.class_level,
        chapterName: meta?.conversations?.chapters?.name,
        flaggedMessages: scoped.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          isFlagged: Boolean(m.is_flagged),
          explanationMode: m.explanation_mode ?? undefined,
          groundingStatus: m.grounding_status ?? undefined,
          citations: Array.isArray(m.citations) ? m.citations : undefined,
          visuals: Array.isArray(m.visuals) ? m.visuals : undefined,
          createdAt: m.created_at,
        })),
      };
    });
    return res.json({ success: true, data: normalized });
  } catch (err) {
    console.error('[Flagged GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch flagged items' });
  }
}

export async function updateConversationChapter(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const { chapterId } = req.body as { chapterId: string; chapterName?: string };
  const userId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const convo = demoStore.conversations.find(
      (c) => c.id === conversationId && c.studentId === userId
    );
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    const chapter = findDemoChapter(convo.subjectId, chapterId);
    if (!chapter) {
      return res.status(404).json({ success: false, error: 'Chapter not found for this subject' });
    }
    convo.chapterId = chapter.id;
    convo.chapterName = chapter.name;
    convo.updatedAt = new Date().toISOString();
    return res.json({ success: true, data: { chapterId: chapter.id, chapterName: chapter.name } });
  }

  if (!isUuid(conversationId) || !isUuid(chapterId)) {
    return res.status(404).json({ success: false, error: 'Conversation or chapter not found' });
  }

  try {
    const { data: convo } = await supabase!
      .from('conversations')
      .select('id, student_id, school_id, subject_id')
      .eq('id', conversationId)
      .eq('student_id', userId)
      .eq('school_id', schoolId)
      .single();

    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    // Verify chapter belongs to the conversation's subject
    const { data: chapter } = await supabase!
      .from('chapters')
      .select('id, name')
      .eq('id', chapterId)
      .eq('subject_id', convo.subject_id)
      .single();

    if (!chapter) {
      return res.status(404).json({ success: false, error: 'Chapter not found for this subject' });
    }

    const { error: updateErr } = await supabase!
      .from('conversations')
      .update({ chapter_id: chapterId, updated_at: new Date().toISOString() })
      .eq('id', conversationId)
      .eq('student_id', userId)
      .eq('school_id', schoolId);

    if (updateErr) throw updateErr;
    return res.json({ success: true, data: { chapterId: chapter.id, chapterName: chapter.name } });
  } catch (err) {
    console.error('[Conversation Chapter PATCH]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to update chapter' });
  }
}

export async function updateConversationLanguage(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const { language } = req.body as { language: 'auto' | 'english' | 'gujarati' | 'hindi' };
  const userId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const convo = demoStore.conversations.find(
      (c) => c.id === conversationId && c.studentId === userId
    );
    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    convo.language = language;
    convo.updatedAt = new Date().toISOString();
    return res.json({ success: true, data: { language } });
  }

  if (!isUuid(conversationId)) {
    return res.status(404).json({ success: false, error: 'Conversation not found' });
  }

  try {
    const { data: convo } = await supabase!
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('student_id', userId)
      .eq('school_id', schoolId)
      .single();

    if (!convo) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    const { error } = await supabase!
      .from('conversations')
      .update({ language, updated_at: new Date().toISOString() })
      .eq('id', conversationId)
      .eq('student_id', userId)
      .eq('school_id', schoolId);

    if (error) throw error;
    return res.json({ success: true, data: { language } });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to update language' });
  }
}

export async function deleteConversation(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const userId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const idx = demoStore.conversations.findIndex(
      (c) => c.id === conversationId && c.studentId === userId
    );
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }
    const deletedMsgIds = new Set(demoStore.conversations[idx].messages.map((m) => m.id));
    demoStore.conversations.splice(idx, 1);
    demoStore.savedAnswers = demoStore.savedAnswers.filter((s) => !deletedMsgIds.has(s.messageId));
    for (const [attId, att] of demoStore.attachments.entries()) {
      if (att.conversationId === conversationId) {
        demoStore.attachments.delete(attId);
      }
    }
    return res.json({ success: true, message: 'Deleted' });
  }

  if (!isUuid(conversationId)) {
    return res.status(404).json({ success: false, error: 'Conversation not found' });
  }

  try {
    // Gather storage paths BEFORE deleting DB rows so private attachment objects are also removed
    const { data: attachments } = await supabase!
      .from('message_attachments')
      .select('storage_path')
      .eq('conversation_id', conversationId)
      .eq('student_id', userId)
      .eq('school_id', schoolId);

    const { data: deletedRows, error } = await supabase!
      .from('conversations')
      .delete()
      .eq('id', conversationId)
      .eq('student_id', userId)
      .eq('school_id', schoolId)
      .select('id');

    if (error) throw error;
    if (!deletedRows || deletedRows.length === 0) {
      return res.status(404).json({ success: false, error: 'Conversation not found' });
    }

    const storagePaths = (attachments || [])
      .map((a: { storage_path?: string }) => a.storage_path)
      .filter((p): p is string => Boolean(p));
    if (storagePaths.length > 0) {
      await supabase!.storage.from('doubt-attachments').remove(storagePaths);
    }

    return res.json({ success: true, message: 'Conversation deleted' });
  } catch (err) {
    console.error('[Conversations DELETE]', err);
    return res.status(500).json({ success: false, error: 'Failed to delete conversation' });
  }
}

export async function getCorrectionDiagram(req: Request, res: Response) {
  const conversationId = req.params['id'] as string;
  const correctionId = req.params['correctionId'] as string;
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const userSchoolId = req.user!.schoolId;

  if (isDemoMode) {
    const asset = demoStore.correctionDiagramFiles.get(correctionId);
    const convo = demoStore.conversations.find((c) => c.id === conversationId);
    const corr = demoStore.teacherCorrections.find(
      (tc) => tc.id === correctionId && tc.conversationId === conversationId
    );
    if (!asset || !convo || !corr || asset.conversationId !== conversationId) {
      return res.status(404).json({ success: false, error: 'Corrected diagram not found' });
    }
    if (convo.schoolId !== userSchoolId || asset.schoolId !== userSchoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    if (userRole === 'student') {
      if (convo.studentId !== userId || corr.isDraft || !corr.sentToStudentAt) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
    }
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(asset.buffer);
  }

  if (!isUuid(conversationId) || !isUuid(correctionId)) {
    return res.status(404).json({ success: false, error: 'Corrected diagram not found' });
  }

  try {
    const { data: corr } = await supabase!
      .from('teacher_corrections')
      .select(
        'id, school_id, conversation_id, correction_diagram_path, correction_diagram_mime, is_draft, sent_to_student_at, conversations!inner(student_id, school_id)'
      )
      .eq('id', correctionId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (!corr || !corr.correction_diagram_path) {
      return res.status(404).json({ success: false, error: 'Corrected diagram not found' });
    }
    const conv = corr.conversations as unknown as { student_id: string; school_id: string };
    if (corr.school_id !== userSchoolId || conv.school_id !== userSchoolId) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    if (userRole === 'student') {
      if (conv.student_id !== userId || Boolean(corr.is_draft) || !corr.sent_to_student_at) {
        return res.status(403).json({ success: false, error: 'Access denied' });
      }
    }

    const { data: blob, error } = await supabase!.storage
      .from('learning-materials')
      .download(corr.correction_diagram_path as string);

    if (error || !blob) {
      return res.status(404).json({ success: false, error: 'Corrected diagram file unavailable' });
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    res.setHeader('Content-Type', (corr.correction_diagram_mime as string | null) || 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(buffer);
  } catch (err) {
    console.error('[Correction Diagram GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load corrected diagram' });
  }
}
