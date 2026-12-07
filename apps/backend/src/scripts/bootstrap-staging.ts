/**
 * Secure one-time idempotent Supabase staging bootstrap script.
 *
 * Provisions:
 * - School record (configured academic_year, GSEB board)
 * - Initial admin profile (links existing auth admin or creates one if ADMIN_EMAIL is set)
 * - Staging teacher accounts (2 teachers for non-self-approval workflow)
 * - Synthetic Class 11 & Class 12 student accounts
 * - Class 11 & 12 subjects (8) + GSEB chapters (126) + approved chapter curriculum mappings
 *
 * Security:
 * - NEVER hardcodes real passwords or privileged keys in source code.
 * - Uses runtime-generated CSPRNG passwords unless supplied via env vars.
 * - Passwords are NEVER printed unless --show-generated-passwords is explicitly passed by operator.
 *
 * Run from apps/backend:
 *   npm run bootstrap:staging
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { GSEB_CHAPTERS, SUBJECTS, getDefaultAcademicYear } from '@doubtsolver/shared';
import { supabase } from '../db/client';

function randomStrongPassword(): string {
  return `Ds!${crypto.randomBytes(12).toString('base64url')}9`;
}

async function findAuthUserByEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  for (let page = 1; page <= 20; page++) {
    const { data: listed, error: listErr } = await supabase!.auth.admin.listUsers({
      page,
      perPage: 1000,
    });
    if (listErr) throw listErr;
    const users = listed?.users || [];
    const match = users.find((u) => u.email?.toLowerCase() === normalized);
    if (match) return match;
    if (users.length < 1000) break;
  }
  return undefined;
}

async function ensureAuthUserAndProfile(opts: {
  email: string;
  password: string;
  fullName: string;
  role: 'admin' | 'teacher' | 'student';
  schoolId: string;
  classLevel?: 11 | 12;
  allowCreate: boolean;
  isSynthetic?: boolean;
  syntheticMarker?: string;
}): Promise<{ id: string; created: boolean }> {
  const existing = await findAuthUserByEmail(opts.email);

  let userId: string;
  let created = false;
  if (existing) {
    userId = existing.id;
  } else {
    if (!opts.allowCreate) {
      throw new Error(`Existing auth user not found for ${opts.email}`);
    }
    const { data: createdAuth, error: createErr } = await supabase!.auth.admin.createUser({
      email: opts.email,
      password: opts.password,
      email_confirm: true,
    });
    if (createErr || !createdAuth.user) {
      throw createErr || new Error(`Failed to create user ${opts.email}`);
    }
    userId = createdAuth.user.id;
    created = true;
  }

  const { data: existingProfile } = await supabase!
    .from('profiles')
    .select('id, school_id, role')
    .eq('id', userId)
    .maybeSingle();

  if (existingProfile) {
    if (existingProfile.school_id !== opts.schoolId) {
      throw new Error(
        `Refusing to reassign existing account ${opts.email} from school ${existingProfile.school_id} into ${opts.schoolId}`
      );
    }
  } else {
    const { error: profErr } = await supabase!.from('profiles').insert({
      id: userId,
      school_id: opts.schoolId,
      role: opts.role,
      full_name: opts.fullName,
      language_preference: 'auto',
      is_active: true,
    });
    if (profErr) throw profErr;

    if (opts.isSynthetic) {
      try {
        await supabase!
          .from('profiles')
          .update({
            email: opts.email.toLowerCase(),
            is_synthetic: true,
            synthetic_marker: opts.syntheticMarker || 'bootstrap-staging',
          })
          .eq('id', userId);
      } catch {
        /* Optional Migration 010 synthetic columns */
      }
    }
  }

  if (opts.role === 'student') {
    const { data: existingSp } = await supabase!
      .from('student_profiles')
      .select('id')
      .eq('id', userId)
      .maybeSingle();
    if (!existingSp) {
      const { error: spErr } = await supabase!.from('student_profiles').insert({
        id: userId,
        class_level: opts.classLevel || 11,
      });
      if (spErr) throw spErr;
    }
  }

  return { id: userId, created };
}

async function main(): Promise<void> {
  if (!supabase) {
    console.error('BLOCKED: Live Supabase credentials are not configured in apps/backend/.env.');
    process.exitCode = 1;
    return;
  }

  const args = process.argv.slice(2);
  const showPasswords = args.includes('--show-generated-passwords');
  const approveBaseline = args.includes('--approve-baseline');
  const schoolName = (process.env.STAGING_SCHOOL_NAME || 'GSEB Science Pilot School').trim();
  const explicitSchoolId = process.env.STAGING_SCHOOL_ID?.trim();
  const academicYear = (process.env.STAGING_ACADEMIC_YEAR || getDefaultAcademicYear()).trim();

  // 1. Ensure named school record safely (never hijack another school)
  let schoolQuery = supabase
    .from('schools')
    .select('id, name, academic_year')
    .limit(1);
  schoolQuery = explicitSchoolId
    ? schoolQuery.eq('id', explicitSchoolId)
    : schoolQuery.eq('name', schoolName);
  const { data: existingSchools, error: schoolLookupErr } = await schoolQuery;
  if (schoolLookupErr) throw schoolLookupErr;

  let schoolId: string;
  if (existingSchools && existingSchools.length > 0) {
    schoolId = existingSchools[0].id as string;
    console.log(`School reused     : ${existingSchools[0].name} (academic_year=${existingSchools[0].academic_year})`);
  } else {
    const { data: insertedSchool, error: insertSchoolErr } = await supabase
      .from('schools')
      .insert({
        name: schoolName,
        board: 'GSEB',
        medium: 'English',
        academic_year: academicYear,
        strict_grounded_mode: false,
        allowed_classes: [11, 12],
      })
      .select('id, name, academic_year')
      .single();
    if (insertSchoolErr || !insertedSchool) throw insertSchoolErr || new Error('Failed to create school');
    schoolId = insertedSchool.id as string;
    console.log(`School created    : ${insertedSchool.name} (academic_year=${insertedSchool.academic_year})`);
  }

  // 2. Ensure initial Admin exists (reuse existing admin profile or bootstrap from ADMIN_EMAIL)
  const { data: existingAdmins } = await supabase
    .from('profiles')
    .select('id, full_name')
    .eq('school_id', schoolId)
    .eq('role', 'admin')
    .eq('is_active', true)
    .limit(1);

  if (existingAdmins && existingAdmins.length > 0) {
    console.log(`Admin verified    : existing admin profile (${existingAdmins[0].full_name})`);
  } else {
    const adminEmail = process.env.STAGING_ADMIN_EMAIL?.trim();
    if (!adminEmail) {
      throw new Error(
        'No existing admin profile found and STAGING_ADMIN_EMAIL is not set. Create the first admin in Supabase Auth or set STAGING_ADMIN_EMAIL.'
      );
    }
    const adminPwd = process.env.STAGING_ADMIN_PASSWORD || randomStrongPassword();
    const res = await ensureAuthUserAndProfile({
      email: adminEmail,
      password: adminPwd,
      fullName: 'School Admin',
      role: 'admin',
      schoolId,
      allowCreate: true,
    });
    console.log(
      `Admin bootstrapped: ${adminEmail} (created=${res.created}${showPasswords && res.created ? `, password=${adminPwd}` : ''})`
    );
  }

  // 3. Ensure 2 staging teachers (enables independent non-self-approval workflow)
  const teacherSpecs = [
    {
      email: process.env.STAGING_TEACHER_EMAIL || 'staging.teacher.author@doubtsolver.local',
      fullName: 'Staging Science Teacher',
      envPwd: process.env.STAGING_TEACHER_PASSWORD,
    },
    {
      email: process.env.STAGING_REVIEWER_EMAIL || 'staging.teacher.reviewer@doubtsolver.local',
      fullName: 'Staging Curriculum Reviewer',
      envPwd: process.env.STAGING_REVIEWER_PASSWORD,
    },
  ];

  for (const t of teacherSpecs) {
    const pwd = t.envPwd || randomStrongPassword();
    const res = await ensureAuthUserAndProfile({
      email: t.email,
      password: pwd,
      fullName: t.fullName,
      role: 'teacher',
      schoolId,
      allowCreate: true,
      isSynthetic: true,
      syntheticMarker: 'bootstrap-staging',
    });
    console.log(
      `Teacher ensured   : ${t.email} (created=${res.created}${showPasswords && res.created ? `, password=${pwd}` : ''})`
    );
  }

  // 4. Ensure synthetic Class 11 & Class 12 student accounts
  const studentSpecs: Array<{ email: string; fullName: string; classLevel: 11 | 12; envPwd?: string }> = [
    {
      email: process.env.STAGING_STUDENT11_EMAIL || 'staging.student11@doubtsolver.local',
      fullName: 'Synthetic Student (Class 11)',
      classLevel: 11,
      envPwd: process.env.STAGING_STUDENT_PASSWORD,
    },
    {
      email: process.env.STAGING_STUDENT12_EMAIL || 'staging.student12@doubtsolver.local',
      fullName: 'Synthetic Student (Class 12)',
      classLevel: 12,
      envPwd: process.env.STAGING_STUDENT_PASSWORD,
    },
  ];

  for (const s of studentSpecs) {
    const pwd = s.envPwd || randomStrongPassword();
    const res = await ensureAuthUserAndProfile({
      email: s.email,
      password: pwd,
      fullName: s.fullName,
      role: 'student',
      classLevel: s.classLevel,
      schoolId,
      allowCreate: true,
      isSynthetic: true,
      syntheticMarker: 'bootstrap-staging',
    });
    console.log(
      `Student ensured   : ${s.email} (class=${s.classLevel}, created=${res.created}${showPasswords && res.created ? `, password=${pwd}` : ''})`
    );
  }

  // 5. Seed Class 11/12 subjects, chapters, and approved chapter curriculum mappings
  const activeAcademicYear =
    (existingSchools?.[0]?.academic_year as string | undefined) || academicYear;
  const parsedSyllabusYear = parseInt(activeAcademicYear.slice(0, 4), 10) || 2025;
  const baselineApprovalStatus = approveBaseline ? 'approved' : 'pending';

  let subjectCount = 0;
  let chapterCount = 0;
  let topicMappingCount = 0;

  for (const subjectName of SUBJECTS) {
    for (const classLevel of [11, 12] as const) {
      const { data: existingSub } = await supabase
        .from('subjects')
        .select('id')
        .eq('school_id', schoolId)
        .eq('name', subjectName)
        .eq('class_level', classLevel)
        .maybeSingle();

      let subjectId = existingSub?.id as string | undefined;
      if (!subjectId) {
        const { data: insertedSub, error: subErr } = await supabase
          .from('subjects')
          .insert({
            school_id: schoolId,
            name: subjectName,
            class_level: classLevel,
            is_active: true,
          })
          .select('id')
          .single();
        if (subErr || !insertedSub) throw subErr || new Error(`Failed subject ${subjectName}`);
        subjectId = insertedSub.id as string;
      }
      subjectCount += 1;

      const chapters = GSEB_CHAPTERS[subjectName]?.[classLevel] || [];
      const { data: existingChaps } = await supabase
        .from('chapters')
        .select('name')
        .eq('subject_id', subjectId);
      const existingChapSet = new Set((existingChaps || []).map((c: { name: string }) => c.name));

      const missingChaps = chapters
        .map((name, idx) => ({
          subject_id: subjectId,
          name,
          chapter_number: idx + 1,
          syllabus_year: parsedSyllabusYear,
        }))
        .filter((c) => !existingChapSet.has(c.name));

      if (missingChaps.length > 0) {
        const { error: chErr } = await supabase.from('chapters').insert(missingChaps);
        if (chErr) throw chErr;
      }
      chapterCount += chapters.length;

      // Seed chapter mappings as pending unless explicitly approved (never claim unreviewed chapters as official)
      const { data: existingMappings } = await supabase
        .from('curriculum_topics')
        .select('chapter_name, topic')
        .eq('school_id', schoolId)
        .eq('academic_year', activeAcademicYear)
        .eq('class_level', classLevel)
        .eq('subject_name', subjectName);

      const existingMapKeys = new Set(
        (existingMappings || []).map(
          (m: { chapter_name: string; topic: string }) => `${m.chapter_name}::${m.topic}`
        )
      );

      const missingMappings = chapters
        .filter((ch) => !existingMapKeys.has(`${ch}::${ch} (Core Chapter)`))
        .map((ch) => ({
          id: uuidv4(),
          school_id: schoolId,
          board: 'GSEB',
          curriculum_basis: 'NCERT',
          academic_year: activeAcademicYear,
          class_level: classLevel,
          subject_name: subjectName,
          chapter_name: ch,
          topic: `${ch} (Core Chapter)`,
          language: 'english',
          syllabus_status: 'included',
          approval_status: baselineApprovalStatus,
        }));

      if (missingMappings.length > 0) {
        const { error: mapErr } = await supabase.from('curriculum_topics').insert(missingMappings);
        if (mapErr) throw mapErr;
      }
      topicMappingCount += chapters.length;
    }
  }

  console.log(
    `Curriculum ready  : ${subjectCount} subjects, ${chapterCount} chapters, ${topicMappingCount} ${baselineApprovalStatus} chapter mappings (year=${activeAcademicYear}).`
  );
}

main().catch((err) => {
  console.error('[bootstrap-staging error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
