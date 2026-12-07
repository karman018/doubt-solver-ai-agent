import { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { isSchoolAdminRole } from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';
import { isUuid } from '../middleware/validate.middleware';
import { ragService, DocumentAuthorizationError, DocumentPayloadTooLargeError } from '../services/rag/rag.service';
import { recordAuditLog } from '../services/audit.service';
import {
  hasAcademicReviewerAuthority,
  hasSchoolAdminAuthority,
  isWithinTeacherScope,
} from '../services/role-permissions.util';

export async function listDocuments(req: Request, res: Response) {
  try {
    const docs = await ragService.listDocuments(req.user!.schoolId);
    const filtered =
      req.user!.role === 'teacher'
        ? docs.filter((d) => isWithinTeacherScope(req.user, d.subjectName, d.classLevel))
        : docs;
    return res.json({ success: true, data: filtered });
  } catch (err) {
    console.error('[Documents GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to load documents' });
  }
}

export async function getMaterialCoverage(req: Request, res: Response) {
  try {
    const requestedYear =
      typeof req.query.academicYear === 'string' && req.query.academicYear.trim()
        ? req.query.academicYear.trim()
        : undefined;
    const coverage = await ragService.getMaterialCoverage(
      req.user!.schoolId,
      req.user!.role === 'teacher'
        ? {
            assignedSubjects: req.user!.assignedSubjects,
            assignedClasses: req.user!.assignedClasses,
            permissions: req.user!.permissions,
          }
        : undefined,
      requestedYear
    );
    return res.json({ success: true, data: coverage });
  } catch (err) {
    console.error('[Documents COVERAGE GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to compute material coverage' });
  }
}

function resolveMimeType(rawMime: string | undefined, fileName?: string): string | undefined {
  if (rawMime && ['application/pdf', 'text/plain', 'text/markdown'].includes(rawMime)) {
    return rawMime;
  }
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.txt')) return 'text/plain';
  return rawMime;
}

export async function uploadDocument(req: Request, res: Response) {
  const {
    title,
    classLevel,
    subjectName,
    chapterName,
    language = 'english',
    academicYear,
    sourceType,
    sourceAuthority,
    sourceUrl,
    sourceEdition,
    mimeType: bodyMimeType,
    fileBase64,
    allowNewVersion = false,
  } = req.body as {
    title: string;
    classLevel: 11 | 12;
    subjectName: string;
    chapterName?: string;
    language?: string;
    academicYear?: string;
    sourceType: 'ncert_textbook' | 'gseb_syllabus' | 'teacher_notes' | 'verified_solutions' | 'school_material';
    sourceAuthority?: string;
    sourceUrl?: string;
    sourceEdition?: string;
    mimeType?: string;
    fileBase64?: string;
    allowNewVersion?: boolean;
  };

  try {
    let fileBuffer: Buffer;
    let resolvedMime: string | undefined;

    if (req.file) {
      fileBuffer = req.file.buffer;
      resolvedMime = resolveMimeType(bodyMimeType || req.file.mimetype, req.file.originalname);
    } else if (fileBase64) {
      const base64Clean = fileBase64.includes(';base64,')
        ? fileBase64.split(';base64,')[1]
        : fileBase64;
      fileBuffer = Buffer.from(base64Clean, 'base64');
      resolvedMime = resolveMimeType(bodyMimeType);
    } else {
      return res.status(400).json({
        success: false,
        error: 'Document file is required (multipart file or fileBase64).',
      });
    }

    if (!resolvedMime || !['application/pdf', 'text/plain', 'text/markdown'].includes(resolvedMime)) {
      return res.status(400).json({
        success: false,
        error: 'Unsupported document type. Upload PDF, TXT, or Markdown.',
      });
    }

    if (req.user!.role === 'teacher' && !isWithinTeacherScope(req.user, subjectName, Number(classLevel))) {
      return res.status(403).json({
        success: false,
        error: `Teachers may only upload materials for their assigned subjects/classes (${(req.user!.assignedSubjects || []).join(', ')}).`,
      });
    }

    // Uploaded documents ALWAYS start as 'pending' — never auto-approved on upload.
    const result = await ragService.ingestDocument({
      schoolId: req.user!.schoolId,
      uploadedBy: req.user!.id,
      uploadedByRole: req.user!.role,
      classLevel: Number(classLevel) as 11 | 12,
      subjectName,
      chapterName,
      language,
      academicYear: academicYear?.trim() || undefined,
      title,
      sourceType,
      sourceAuthority: sourceAuthority?.trim() || undefined,
      sourceUrl: sourceUrl?.trim() || undefined,
      sourceEdition: sourceEdition?.trim() || undefined,
      mimeType: resolvedMime,
      fileBuffer,
      allowNewVersion,
    });

    if (result.duplicate) {
      return res.status(409).json({
        success: false,
        error: 'An identical version of this document is already uploaded.',
        data: result.document,
      });
    }

    await recordAuditLog({
      schoolId: req.user!.schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'document.uploaded',
      targetType: 'learning_document',
      targetId: result.document.id,
      metadata: {
        title: result.document.title,
        sourceType: result.document.sourceType,
        version: result.document.version,
        processingStatus: result.document.processingStatus,
        chunkCount: result.document.chunkCount,
      },
    });

    return res.status(201).json({
      success: true,
      data: result.document,
      embeddingProvider: result.embeddingProvider,
    });
  } catch (err) {
    if (err instanceof DocumentPayloadTooLargeError) {
      return res.status(413).json({ success: false, error: err.message });
    }
    const message = err instanceof Error ? err.message : 'Failed to ingest document';
    return res.status(400).json({ success: false, error: message });
  }
}

export async function previewDocument(req: Request, res: Response) {
  const docId = req.params['id'] as string;
  if (!isDemoMode && !isUuid(docId)) {
    return res.status(404).json({ success: false, error: 'Document not found' });
  }
  try {
    const preview = await ragService.getDocumentPreview(docId, req.user!.schoolId);
    if (!preview) {
      return res.status(404).json({ success: false, error: 'Document not found' });
    }
    if (
      req.user!.role === 'teacher' &&
      !isWithinTeacherScope(req.user, preview.document.subjectName, preview.document.classLevel)
    ) {
      return res.status(403).json({
        success: false,
        error: 'Teachers may only preview materials within their assigned subjects and classes.',
      });
    }
    return res.json({ success: true, data: preview });
  } catch (err) {
    console.error('[Document PREVIEW]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load document preview' });
  }
}

export async function getDocumentFigure(req: Request, res: Response) {
  const figureId = req.params['id'] as string;
  if (!isDemoMode && !isUuid(figureId)) {
    return res.status(404).json({ success: false, error: 'Figure not found' });
  }
  try {
    const result = await ragService.getAuthorizedFigureBinary(
      figureId,
      req.user!.schoolId,
      req.user!.role
    );
    if (!result) {
      return res.status(404).json({ success: false, error: 'Figure not found' });
    }
    if (result === 'forbidden') {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    res.setHeader('Content-Type', result.mimeType || 'image/png');
    res.setHeader('Content-Length', String(result.buffer.byteLength));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(result.buffer);
  } catch (err) {
    console.error('[Document FIGURE GET]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to load figure' });
  }
}

export async function reprocessDocument(req: Request, res: Response) {
  const docId = req.params['id'] as string;
  if (!isDemoMode && !isUuid(docId)) {
    return res.status(404).json({ success: false, error: 'Document not found' });
  }
  try {
    const targetDoc = await ragService.getDocumentMetadataById(docId, req.user!.schoolId);
    if (!targetDoc) {
      return res.status(404).json({ success: false, error: 'Document not found' });
    }
    if (req.user!.role === 'teacher') {
      if (!isWithinTeacherScope(req.user, targetDoc.subjectName, targetDoc.classLevel)) {
        return res.status(403).json({
          success: false,
          error: 'Teachers may only reprocess materials within their assigned subjects and classes.',
        });
      }
      if (targetDoc.uploadedBy !== req.user!.id) {
        return res.status(403).json({
          success: false,
          error: 'Teachers can only reprocess documents they uploaded themselves.',
        });
      }
      if (targetDoc.approvalStatus === 'approved' || targetDoc.approvalStatus === 'archived') {
        return res.status(403).json({
          success: false,
          error: 'Approved or archived institutional materials cannot be reprocessed by teachers.',
        });
      }
    }

    const updated = await ragService.reprocessDocument(docId, req.user!.schoolId);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Document not found' });
    }
    await recordAuditLog({
      schoolId: req.user!.schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'document.reprocessed',
      targetType: 'learning_document',
      targetId: docId,
      metadata: {
        title: updated.title,
        processingStatus: updated.processingStatus,
        indexingVersion: updated.indexingVersion,
        chunkCount: updated.chunkCount,
      },
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to reprocess document';
    return res.status(400).json({ success: false, error: message });
  }
}

export async function updateDocumentApproval(req: Request, res: Response) {
  const docId = req.params['id'] as string;
  if (!isDemoMode && !isUuid(docId)) {
    return res.status(404).json({ success: false, error: 'Document not found' });
  }
  const { approvalStatus, reviewerNotes, sourceAuthority, sourceEdition } = req.body as {
    approvalStatus: 'approved' | 'rejected' | 'pending' | 'archived';
    reviewerNotes?: string;
    sourceAuthority?: string;
    sourceEdition?: string;
  };

  try {
    if (req.user!.role === 'teacher') {
      const docs = await ragService.listDocuments(req.user!.schoolId);
      const targetDoc = docs.find((d) => d.id === docId);
      if (targetDoc && !isWithinTeacherScope(req.user, targetDoc.subjectName, targetDoc.classLevel)) {
        return res.status(403).json({
          success: false,
          error: 'Reviewers and teachers can only review materials within their assigned subjects and classes.',
        });
      }
    }

    const updated = await ragService.updateDocumentApproval(docId, req.user!.schoolId, approvalStatus, {
      reviewedBy: req.user!.id,
      reviewerRole: req.user!.role,
      isAcademicReviewer: req.user!.isAcademicReviewer,
      reviewerNotes: reviewerNotes?.trim() || undefined,
      sourceAuthority: sourceAuthority?.trim() || undefined,
      sourceEdition: sourceEdition?.trim() || undefined,
    });
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Document not found' });
    }
    await recordAuditLog({
      schoolId: req.user!.schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: `document.${approvalStatus}`,
      targetType: 'learning_document',
      targetId: docId,
      metadata: { title: updated.title, sourceType: updated.sourceType },
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    if (err instanceof DocumentAuthorizationError) {
      return res.status(403).json({ success: false, error: err.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to update document status' });
  }
}

export async function archiveDocument(req: Request, res: Response) {
  if (!hasSchoolAdminAuthority(req.user) && !hasAcademicReviewerAuthority(req.user)) {
    return res.status(403).json({
      success: false,
      error: 'Only designated Academic Reviewers or School Administrators may archive materials.',
    });
  }
  req.body = { approvalStatus: 'archived', reviewerNotes: req.body?.reviewerNotes };
  return updateDocumentApproval(req, res);
}

export async function deleteDocument(req: Request, res: Response) {
  const docId = req.params['id'] as string;
  if (!isDemoMode && !isUuid(docId)) {
    return res.status(404).json({ success: false, error: 'Document not found' });
  }
  try {
    const targetDoc = await ragService.getDocumentMetadataById(docId, req.user!.schoolId);
    if (!targetDoc) {
      return res.status(404).json({ success: false, error: 'Document not found' });
    }

    if (!hasSchoolAdminAuthority(req.user)) {
      if (!isWithinTeacherScope(req.user, targetDoc.subjectName, targetDoc.classLevel)) {
        return res.status(403).json({
          success: false,
          error: 'You are only permitted to manage drafts within your assigned subjects and classes.',
        });
      }
      if (targetDoc.uploadedBy !== req.user!.id) {
        return res.status(403).json({
          success: false,
          error: 'Teachers cannot delete materials uploaded by another teacher or administrator.',
        });
      }
      if (targetDoc.approvalStatus === 'approved' || targetDoc.approvalStatus === 'archived') {
        return res.status(403).json({
          success: false,
          error: 'Approved or archived institutional materials cannot be permanently deleted by teachers. Request an administrator to archive it instead.',
        });
      }
      if (
        targetDoc.sourceType === 'ncert_textbook' ||
        targetDoc.sourceType === 'gseb_syllabus'
      ) {
        return res.status(403).json({
          success: false,
          error: 'Official NCERT/GSEB materials require School Administrator authorization to delete.',
        });
      }
    }

    const referencedInEvidence = await ragService.isDocumentReferencedInEvidence(
      docId,
      req.user!.schoolId
    );
    if (referencedInEvidence) {
      return res.status(409).json({
        success: false,
        error:
          'This document is referenced by historical reported-answer evidence and cannot be hard-deleted. Archive it instead to exclude it from student answers.',
      });
    }

    const deleted = await ragService.deleteDocument(docId, req.user!.schoolId);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Document not found' });
    }
    await recordAuditLog({
      schoolId: req.user!.schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'document.deleted',
      targetType: 'learning_document',
      targetId: docId,
      metadata: {
        title: targetDoc.title,
        approvalStatus: targetDoc.approvalStatus,
        sourceType: targetDoc.sourceType,
      },
    });
    return res.json({ success: true, message: 'Document deleted' });
  } catch (err) {
    console.error('[Document DELETE]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to delete document' });
  }
}

export async function listCurriculumTopics(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  if (isDemoMode) {
    return res.json({
      success: true,
      data: demoStore.curriculumTopics.filter((t) => t.schoolId === schoolId),
    });
  }

  try {
    const { data, error } = await supabase!
      .from('curriculum_topics')
      .select('*')
      .eq('school_id', schoolId)
      .order('class_level')
      .order('subject_name');

    if (error) throw error;
    const mapped = (data || []).map((r: Record<string, unknown>) => ({
      id: r.id,
      schoolId: r.school_id,
      board: r.board,
      curriculumBasis: r.curriculum_basis,
      academicYear: r.academic_year,
      classLevel: r.class_level,
      subjectName: r.subject_name,
      chapterName: r.chapter_name,
      topic: r.topic,
      language: r.language,
      syllabusStatus: r.syllabus_status,
      sourceDocumentId: r.source_document_id,
      approvalStatus: r.approval_status,
      createdAt: r.created_at,
    }));
    return res.json({ success: true, data: mapped });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch curriculum topics' });
  }
}

export async function addCurriculumTopic(req: Request, res: Response) {
  const schoolId = req.user!.schoolId;
  const {
    board = 'GSEB',
    curriculumBasis = 'NCERT',
    academicYear,
    classLevel,
    subjectName,
    chapterName,
    topic,
    language = 'english',
    syllabusStatus = 'included',
    sourceDocumentId,
  } = req.body;

  const resolvedAcademicYear =
    (typeof academicYear === 'string' && academicYear.trim()) ||
    (await ragService.resolveSchoolAcademicYear(schoolId));
  const initialStatus = isSchoolAdminRole(req.user!.role) ? ('approved' as const) : ('pending' as const);

  if (isDemoMode) {
    const entry = {
      id: uuidv4(),
      schoolId,
      board,
      curriculumBasis,
      academicYear: resolvedAcademicYear,
      classLevel,
      subjectName,
      chapterName,
      topic,
      language,
      syllabusStatus,
      sourceDocumentId,
      approvalStatus: initialStatus,
      createdAt: new Date().toISOString(),
    };
    demoStore.curriculumTopics.push(entry);
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'curriculum_topic.created',
      targetType: 'curriculum_topic',
      targetId: entry.id,
      metadata: { subjectName, classLevel, chapterName, syllabusStatus, approvalStatus: initialStatus },
    });
    return res.status(201).json({ success: true, data: entry });
  }

  try {
    const { data, error } = await supabase!
      .from('curriculum_topics')
      .insert({
        id: uuidv4(),
        school_id: schoolId,
        board,
        curriculum_basis: curriculumBasis,
        academic_year: resolvedAcademicYear,
        class_level: classLevel,
        subject_name: subjectName,
        chapter_name: chapterName,
        topic,
        language,
        syllabus_status: syllabusStatus,
        source_document_id: sourceDocumentId || null,
        approval_status: initialStatus,
      })
      .select()
      .single();

    if (error) throw error;
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: 'curriculum_topic.created',
      targetType: 'curriculum_topic',
      targetId: data.id as string,
      metadata: { subjectName, classLevel, chapterName, syllabusStatus, approvalStatus: initialStatus },
    });
    return res.status(201).json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to save curriculum topic' });
  }
}

export async function updateCurriculumTopicApproval(req: Request, res: Response) {
  const topicId = req.params['id'] as string;
  const { approvalStatus, syllabusStatus } = req.body as {
    approvalStatus: 'pending' | 'approved' | 'rejected';
    syllabusStatus?: 'included' | 'excluded' | 'optional_advanced';
  };
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const topic = demoStore.curriculumTopics.find((t) => t.id === topicId && t.schoolId === schoolId);
    if (!topic) {
      return res.status(404).json({ success: false, error: 'Curriculum topic not found' });
    }
    topic.approvalStatus = approvalStatus;
    if (syllabusStatus) topic.syllabusStatus = syllabusStatus;
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: `curriculum_topic.${approvalStatus}`,
      targetType: 'curriculum_topic',
      targetId: topicId,
    });
    return res.json({ success: true, data: topic });
  }

  if (!isUuid(topicId)) {
    return res.status(404).json({ success: false, error: 'Curriculum topic not found' });
  }

  try {
    const updatePayload: Record<string, unknown> = { approval_status: approvalStatus };
    if (syllabusStatus) updatePayload.syllabus_status = syllabusStatus;

    const { data, error } = await supabase!
      .from('curriculum_topics')
      .update(updatePayload)
      .eq('id', topicId)
      .eq('school_id', schoolId)
      .select()
      .single();

    if (error || !data) {
      return res.status(404).json({ success: false, error: 'Curriculum topic not found' });
    }
    await recordAuditLog({
      schoolId,
      actorId: req.user!.id,
      actorRole: req.user!.role,
      action: `curriculum_topic.${approvalStatus}`,
      targetType: 'curriculum_topic',
      targetId: topicId,
    });
    return res.json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to update curriculum topic' });
  }
}
