import { Request, Response } from 'express';
import { supabase, isDemoMode } from '../db/client';
import { DEMO_SCHOOL, DEMO_SUBJECTS, demoStore, findDemoSubject, getDemoChapters } from '../demo/data';
import { mapChapterRow, mapSubjectRow } from '../db/mappers';
import { isUuid } from '../middleware/validate.middleware';

export async function getSubjects(req: Request, res: Response) {
  const rawClassLevel = req.query.classLevel as string | undefined;
  let classLevel: number | undefined;
  if (rawClassLevel !== undefined) {
    classLevel = Number(rawClassLevel);
    if (!Number.isInteger(classLevel) || (classLevel !== 11 && classLevel !== 12)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid classLevel. Must be 11 or 12.',
      });
    }
  }

  if (isDemoMode) {
    if (req.user!.schoolId !== DEMO_SCHOOL.id) {
      return res.json({ success: true, data: [] });
    }
    const allowedClasses = demoStore.schoolSettings.allowedClasses || [11, 12];
    const activeSubjects = new Set(demoStore.schoolSettings.activeSubjects || []);
    const subjects = DEMO_SUBJECTS.filter(
      (s) =>
        s.isActive &&
        allowedClasses.includes(s.classLevel) &&
        (activeSubjects.size === 0 || activeSubjects.has(s.name)) &&
        (!classLevel || s.classLevel === classLevel)
    );
    return res.json({ success: true, data: subjects });
  }

  try {
    let query = supabase!
      .from('subjects')
      .select('*')
      .eq('school_id', req.user!.schoolId)
      .eq('is_active', true);

    if (classLevel) {
      query = query.eq('class_level', classLevel);
    }

    const { data, error } = await query.order('name');
    if (error) throw error;

    return res.json({
      success: true,
      data: (data || []).map((r) => mapSubjectRow(r as Record<string, unknown>)),
    });
  } catch (err) {
    console.error('[Subjects GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch subjects' });
  }
}

export async function getChapters(req: Request, res: Response) {
  const subjectId = req.params['id'] as string;

  if (isDemoMode) {
    const subject = findDemoSubject(subjectId);
    if (!subject || subject.schoolId !== req.user!.schoolId) {
      return res.status(404).json({ success: false, error: 'Subject not found' });
    }

    return res.json({ success: true, data: getDemoChapters(subjectId) });
  }

  if (!isUuid(subjectId)) {
    return res.status(404).json({ success: false, error: 'Subject not found' });
  }

  try {
    // Verify subject belongs to the user's school and is active before returning chapters
    const { data: subject } = await supabase!
      .from('subjects')
      .select('id')
      .eq('id', subjectId)
      .eq('school_id', req.user!.schoolId)
      .eq('is_active', true)
      .single();

    if (!subject) {
      return res.status(404).json({ success: false, error: 'Subject not found' });
    }

    const { data, error } = await supabase!
      .from('chapters')
      .select('*')
      .eq('subject_id', subjectId)
      .order('chapter_number');

    if (error) throw error;
    return res.json({
      success: true,
      data: (data || []).map((r) => mapChapterRow(r as Record<string, unknown>)),
    });
  } catch (err) {
    console.error('[Chapters GET]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch chapters' });
  }
}
