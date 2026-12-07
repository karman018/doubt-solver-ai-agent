import { v4 as uuidv4 } from 'uuid';
import {
  isSchoolAdminRole,
  type BulkOperationItem,
  BulkOperationJob,
  BulkOperationStatus,
  BulkOperationType,
  PaginatedUsersMeta,
  SelectionSnapshotSummary,
  UserRole,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore, type DemoManagedUser } from '../demo/data';
import { recordAuditLog } from './audit.service';
import { userDeletionService, UserDeletionNotFoundError } from './user-deletion.service';
import { syncSupabaseUserActiveStatus } from './auth-status-sync.service';

const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const OPS_BATCH_SIZE = 20;
const DB_PAGE_CHUNK_SIZE = 1000;
const activeBulkOps = new Map<string, Promise<void>>();

export interface UserSearchFilters {
  search?: string;
  role?: 'student' | 'teacher' | 'school_admin' | 'admin' | 'all';
  classLevel?: 11 | 12;
  section?: string;
  isActive?: boolean;
  syntheticOnly?: boolean;
  page?: number;
  pageSize?: number;
}

export class BulkUserOpError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BulkUserOpError';
    this.statusCode = statusCode;
  }
}

function mapSupabaseProfileToAdminUser(
  row: Record<string, unknown>,
  emailFallback?: string
): DemoManagedUser {
  const sp = row.student_profiles as { class_level?: number } | Array<{ class_level?: number }> | null;
  const classLevel = Array.isArray(sp) ? sp[0]?.class_level : sp?.class_level;
  return {
    id: row.id as string,
    schoolId: row.school_id as string,
    email: (row.email as string | null) || emailFallback || '',
    fullName: row.full_name as string,
    role: row.role as UserRole,
    admissionNumber: (row.admission_number as string | null) ?? undefined,
    loginIdentifier: (row.login_identifier as string | null) ?? undefined,
    isSchoolIssuedIdentifier: Boolean(row.is_school_issued_identifier),
    classLevel: classLevel as 11 | 12 | undefined,
    section: (row.section as string | null) ?? undefined,
    academicYear: (row.academic_year as string | null) ?? undefined,
    assignedSubjects: Array.isArray(row.assigned_subjects)
      ? (row.assigned_subjects as string[])
      : undefined,
    assignedClasses: Array.isArray(row.assigned_classes)
      ? (row.assigned_classes as number[])
      : undefined,
    mustChangePassword: Boolean(row.must_change_password),
    isSynthetic: Boolean(row.is_synthetic),
    syntheticMarker: (row.synthetic_marker as string | null) ?? undefined,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at as string,
  };
}

function matchesFiltersInMemory(u: DemoManagedUser, filters: UserSearchFilters): boolean {
  if (filters.role && filters.role !== 'all' && u.role !== filters.role) return false;
  if (filters.classLevel !== undefined) {
    const matchesStudentClass = u.classLevel === filters.classLevel;
    const matchesTeacherClass = Array.isArray(u.assignedClasses) && u.assignedClasses.includes(filters.classLevel);
    if (!matchesStudentClass && !matchesTeacherClass) return false;
  }
  if (filters.section && filters.section.trim() !== '') {
    if ((u.section || '').toLowerCase() !== filters.section.trim().toLowerCase()) return false;
  }
  if (filters.isActive !== undefined && u.isActive !== filters.isActive) return false;
  if (filters.syntheticOnly && !u.isSynthetic) return false;
  if (filters.search && filters.search.trim() !== '') {
    const q = filters.search.trim().toLowerCase();
    const haystack = [u.fullName, u.email, u.admissionNumber, u.loginIdentifier, u.section]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

const EXTENDED_PROFILE_SELECT =
  'id, school_id, role, full_name, email, admission_number, login_identifier, is_school_issued_identifier, section, academic_year, assigned_subjects, assigned_classes, must_change_password, is_synthetic, synthetic_marker, is_active, created_at';

export function sanitizePostgrestFilterTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()*\\]/g, ' ')
    .replace(/[%_]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();
}

function applyCommonProfileFilters<T extends { eq: Function; ilike: Function; or: Function }>(
  query: T,
  schoolId: string,
  filters: UserSearchFilters,
  roleOverride?: 'student' | 'teacher'
): T {
  let q = query.eq('school_id', schoolId) as T;
  const effectiveRole = roleOverride ?? (filters.role && filters.role !== 'all' ? filters.role : undefined);
  if (effectiveRole) {
    if (effectiveRole === 'admin' || effectiveRole === 'school_admin') {
      q = (q as any).in('role', ['admin', 'school_admin']) as T;
    } else {
      q = q.eq('role', effectiveRole) as T;
    }
  }
  if (filters.isActive !== undefined) {
    q = q.eq('is_active', filters.isActive) as T;
  }
  if (filters.syntheticOnly) {
    q = q.eq('is_synthetic', true) as T;
  }
  if (filters.section && filters.section.trim() !== '') {
    const safeSec = sanitizePostgrestFilterTerm(filters.section);
    if (safeSec) {
      q = q.ilike('section', safeSec) as T;
    }
  }
  if (filters.search && filters.search.trim() !== '') {
    const safeSearch = sanitizePostgrestFilterTerm(filters.search);
    if (safeSearch) {
      q = q.or(
        `full_name.ilike.%${safeSearch}%,email.ilike.%${safeSearch}%,admission_number.ilike.%${safeSearch}%,login_identifier.ilike.%${safeSearch}%,section.ilike.%${safeSearch}%`
      ) as T;
    }
  }
  return q;
}

async function fetchPaginatedOrChunkedProfiles(
  buildQuery: (selectStr: string) => any,
  selectStr: string,
  usePagination: boolean,
  page: number,
  pageSize: number
): Promise<{ rows: Array<Record<string, unknown>>; total: number }> {
  if (usePagination) {
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const { data, count, error } = await buildQuery(selectStr)
      .order('created_at', { ascending: false })
      .range(from, to);
    if (error) throw error;
    const rows = (data || []) as Array<Record<string, unknown>>;
    return { rows, total: typeof count === 'number' ? count : rows.length };
  }

  const allRows: Array<Record<string, unknown>> = [];
  let total = 0;
  for (let offset = 0; offset < 50_000; offset += DB_PAGE_CHUNK_SIZE) {
    const { data, count, error } = await buildQuery(selectStr)
      .order('created_at', { ascending: false })
      .range(offset, offset + DB_PAGE_CHUNK_SIZE - 1);
    if (error) throw error;
    if (offset === 0 && typeof count === 'number') total = count;
    const chunk = (data || []) as Array<Record<string, unknown>>;
    allRows.push(...chunk);
    if (chunk.length < DB_PAGE_CHUNK_SIZE) break;
  }
  return { rows: allRows, total: total || allRows.length };
}

async function backfillMissingPageEmails(rows: Array<Record<string, unknown>>): Promise<Map<string, string>> {
  const emailById = new Map<string, string>();
  const missingIds = rows
    .filter((r) => !r.email && typeof r.id === 'string')
    .map((r) => r.id as string);
  if (missingIds.length === 0 || !supabase) return emailById;

  // Bounded per-page lookup (at most current page size) instead of full-school Auth listUsers scan
  for (const uid of missingIds.slice(0, 100)) {
    try {
      const { data } = await supabase.auth.admin.getUserById(uid);
      if (data?.user?.email) {
        emailById.set(uid, data.user.email);
      }
    } catch {
      // Ignore transient Auth lookup errors for optional fallback display
    }
  }
  return emailById;
}

export async function querySchoolUsers(
  schoolId: string,
  filters: UserSearchFilters = {}
): Promise<{ users: DemoManagedUser[]; pagination: PaginatedUsersMeta }> {
  const page = Math.max(1, filters.page || 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize || 25));
  const usePagination = filters.page !== undefined || filters.pageSize !== undefined;

  if (isDemoMode) {
    const filtered = demoStore.users
      .filter((u) => u.schoolId === schoolId && matchesFiltersInMemory(u, filters))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const slice = usePagination
      ? filtered.slice((page - 1) * pageSize, page * pageSize)
      : filtered;
    return {
      users: slice,
      pagination: {
        page: usePagination ? page : 1,
        pageSize: usePagination ? pageSize : Math.max(1, total),
        total,
        totalPages: usePagination ? totalPages : 1,
      },
    };
  }

  let rawRows: Array<Record<string, unknown>> = [];
  let total = 0;

  if (filters.classLevel !== undefined) {
    if (filters.role === 'admin') {
      return {
        users: [],
        pagination: {
          page: usePagination ? page : 1,
          pageSize: usePagination ? pageSize : 1,
          total: 0,
          totalPages: 1,
        },
      };
    }

    if (filters.role === 'student') {
      const res = await fetchPaginatedOrChunkedProfiles(
        (selectStr) =>
          applyCommonProfileFilters(
            supabase!.from('profiles').select(selectStr, { count: 'exact' }),
            schoolId,
            filters,
            'student'
          ).eq('student_profiles.class_level', filters.classLevel),
        `${EXTENDED_PROFILE_SELECT}, student_profiles!inner(class_level)`,
        usePagination,
        page,
        pageSize
      );
      rawRows = res.rows;
      total = res.total;
    } else if (filters.role === 'teacher') {
      const res = await fetchPaginatedOrChunkedProfiles(
        (selectStr) =>
          applyCommonProfileFilters(
            supabase!.from('profiles').select(selectStr, { count: 'exact' }),
            schoolId,
            filters,
            'teacher'
          ).contains('assigned_classes', [filters.classLevel]),
        `${EXTENDED_PROFILE_SELECT}, student_profiles(class_level)`,
        usePagination,
        page,
        pageSize
      );
      rawRows = res.rows;
      total = res.total;
    } else {
      // Combined student + teacher class-level view without scanning whole school:
      // pull only top `page * pageSize` (or chunked when unpaginated) from each indexed role branch.
      const windowLimit = page * pageSize - 1;
      const studentPromise = usePagination
        ? applyCommonProfileFilters(
            supabase!
              .from('profiles')
              .select(`${EXTENDED_PROFILE_SELECT}, student_profiles!inner(class_level)`, {
                count: 'exact',
              }),
            schoolId,
            filters,
            'student'
          )
            .eq('student_profiles.class_level', filters.classLevel)
            .order('created_at', { ascending: false })
            .range(0, windowLimit)
        : fetchPaginatedOrChunkedProfiles(
            (selectStr) =>
              applyCommonProfileFilters(
                supabase!.from('profiles').select(selectStr, { count: 'exact' }),
                schoolId,
                filters,
                'student'
              ).eq('student_profiles.class_level', filters.classLevel),
            `${EXTENDED_PROFILE_SELECT}, student_profiles!inner(class_level)`,
            false,
            1,
            pageSize
          );

      const teacherPromise = usePagination
        ? applyCommonProfileFilters(
            supabase!
              .from('profiles')
              .select(`${EXTENDED_PROFILE_SELECT}, student_profiles(class_level)`, {
                count: 'exact',
              }),
            schoolId,
            filters,
            'teacher'
          )
            .contains('assigned_classes', [filters.classLevel])
            .order('created_at', { ascending: false })
            .range(0, windowLimit)
        : fetchPaginatedOrChunkedProfiles(
            (selectStr) =>
              applyCommonProfileFilters(
                supabase!.from('profiles').select(selectStr, { count: 'exact' }),
                schoolId,
                filters,
                'teacher'
              ).contains('assigned_classes', [filters.classLevel]),
            `${EXTENDED_PROFILE_SELECT}, student_profiles(class_level)`,
            false,
            1,
            pageSize
          );

      const [studentRes, teacherRes] = await Promise.all([studentPromise, teacherPromise]);
      if ('error' in studentRes && studentRes.error) throw studentRes.error;
      if ('error' in teacherRes && teacherRes.error) throw teacherRes.error;

      const sRows = ('rows' in studentRes ? studentRes.rows : studentRes.data || []) as Array<
        Record<string, unknown>
      >;
      const tRows = ('rows' in teacherRes ? teacherRes.rows : teacherRes.data || []) as Array<
        Record<string, unknown>
      >;
      const sCount = 'rows' in studentRes ? studentRes.total : Number(studentRes.count || sRows.length);
      const tCount = 'rows' in teacherRes ? teacherRes.total : Number(teacherRes.count || tRows.length);

      const merged = [...sRows, ...tRows].sort(
        (a, b) =>
          new Date(String(b.created_at || 0)).getTime() -
          new Date(String(a.created_at || 0)).getTime()
      );
      total = sCount + tCount;
      rawRows = usePagination ? merged.slice((page - 1) * pageSize, page * pageSize) : merged;
    }
  } else {
    const res = await fetchPaginatedOrChunkedProfiles(
      (selectStr) =>
        applyCommonProfileFilters(
          supabase!.from('profiles').select(selectStr, { count: 'exact' }),
          schoolId,
          filters
        ),
      `${EXTENDED_PROFILE_SELECT}, student_profiles(class_level)`,
      usePagination,
      page,
      pageSize
    );
    rawRows = res.rows;
    total = res.total;
  }

  const emailById = await backfillMissingPageEmails(rawRows);
  const users = rawRows.map((r) => mapSupabaseProfileToAdminUser(r, emailById.get(r.id as string)));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return {
    users,
    pagination: {
      page: usePagination ? page : 1,
      pageSize: usePagination ? pageSize : Math.max(1, total),
      total,
      totalPages: usePagination ? totalPages : 1,
    },
  };
}

export async function createSelectionSnapshot(params: {
  schoolId: string;
  adminId: string;
  mode: 'ids' | 'filter';
  userIds?: string[];
  excludeIds?: string[];
  filters?: UserSearchFilters;
}): Promise<SelectionSnapshotSummary> {
  const excludeSet = new Set(params.excludeIds || []);
  let candidates: DemoManagedUser[] = [];

  if (params.mode === 'ids') {
    const requestedIds = Array.from(new Set((params.userIds || []).filter((id) => !excludeSet.has(id))));
    if (requestedIds.length > 0) {
      if (isDemoMode) {
        const requestedSet = new Set(requestedIds);
        candidates = demoStore.users.filter((u) => u.schoolId === params.schoolId && requestedSet.has(u.id));
      } else {
        for (let i = 0; i < requestedIds.length; i += 500) {
          const idChunk = requestedIds.slice(i, i + 500);
          const { data, error } = await supabase!
            .from('profiles')
            .select(`${EXTENDED_PROFILE_SELECT}, student_profiles(class_level)`)
            .eq('school_id', params.schoolId)
            .in('id', idChunk);
          if (error) throw error;
          candidates.push(
            ...((data || []) as Array<Record<string, unknown>>).map((r) =>
              mapSupabaseProfileToAdminUser(r)
            )
          );
        }
      }
    }
  } else {
    const { users: matchedUsers } = await querySchoolUsers(params.schoolId, {
      ...(params.filters || {}),
      page: undefined,
      pageSize: undefined,
    });
    candidates = matchedUsers.filter((u) => !excludeSet.has(u.id));
  }

  let excludedProtectedCount = 0;
  const selectable: DemoManagedUser[] = [];
  const roleCounts = { student: 0, teacher: 0, admin: 0 };

  for (const u of candidates) {
    // Self, school administrators, and platform owners are strictly protected from bulk disable/delete actions
    if (u.id === params.adminId || isSchoolAdminRole(u.role) || u.role === 'platform_owner') {
      excludedProtectedCount++;
      continue;
    }
    selectable.push(u);
    if (u.role === 'student') roleCounts.student++;
    else if (u.role === 'teacher') roleCounts.teacher++;
  }

  if (selectable.length === 0) {
    throw new BulkUserOpError(
      excludedProtectedCount > 0
        ? 'No eligible student or teacher accounts selected (admin and self accounts are protected).'
        : 'No matching users selected in your school.',
      400
    );
  }

  const snapshotId = uuidv4();
  const expiresAt = new Date(Date.now() + SNAPSHOT_TTL_MS).toISOString();
  const targetUserIds = selectable.map((u) => u.id);

  if (isDemoMode) {
    demoStore.selectionSnapshots.set(snapshotId, {
      id: snapshotId,
      schoolId: params.schoolId,
      createdBy: params.adminId,
      targetUserIds,
      totalSelected: selectable.length,
      excludedProtectedCount,
      roleCounts,
      expiresAt,
    });
  } else {
    const { error } = await supabase!.from('bulk_selection_snapshots').insert({
      id: snapshotId,
      school_id: params.schoolId,
      created_by: params.adminId,
      filter_summary: {
        mode: params.mode,
        filters: params.filters || {},
        excludedProtectedCount,
        roleCounts,
      },
      target_user_ids: targetUserIds,
      total_selected: selectable.length,
      expires_at: expiresAt,
    });
    if (error) {
      throw new BulkUserOpError(`Failed to create selection snapshot: ${error.message}`, 500);
    }
  }

  return {
    snapshotId,
    totalSelected: selectable.length,
    excludedProtectedCount,
    roleCounts,
    sampleNames: selectable.slice(0, 8).map((u) => u.fullName),
    expiresAt,
  };
}

async function resolveSnapshotTargets(params: {
  snapshotId?: string;
  userIds?: string[];
  schoolId: string;
  adminId: string;
}): Promise<DemoManagedUser[]> {
  let targetIds: string[];

  if (params.snapshotId) {
    if (isDemoMode) {
      const snap = demoStore.selectionSnapshots.get(params.snapshotId);
      if (!snap || snap.schoolId !== params.schoolId || snap.createdBy !== params.adminId) {
        throw new BulkUserOpError('Selection snapshot not found for your account/school.', 404);
      }
      if (Date.now() > new Date(snap.expiresAt).getTime()) {
        throw new BulkUserOpError('Selection snapshot has expired. Please re-select users.', 400);
      }
      targetIds = snap.targetUserIds;
    } else {
      const { data: snap } = await supabase!
        .from('bulk_selection_snapshots')
        .select('*')
        .eq('id', params.snapshotId)
        .eq('school_id', params.schoolId)
        .eq('created_by', params.adminId)
        .maybeSingle();
      if (!snap) {
        throw new BulkUserOpError('Selection snapshot not found for your account/school.', 404);
      }
      if (Date.now() > new Date(snap.expires_at as string).getTime()) {
        throw new BulkUserOpError('Selection snapshot has expired. Please re-select users.', 400);
      }
      targetIds = (snap.target_user_ids as string[]) || [];
    }
  } else if (Array.isArray(params.userIds) && params.userIds.length > 0) {
    targetIds = Array.from(new Set(params.userIds));
  } else {
    throw new BulkUserOpError('Provide a valid snapshotId or userIds array.', 400);
  }

  const { users: schoolUsers } = await querySchoolUsers(params.schoolId);
  const byId = new Map(schoolUsers.map((u) => [u.id, u]));

  // Strictly enforce server-side same-school + non-admin + non-owner + non-self filtering
  return targetIds
    .map((id) => byId.get(id))
    .filter((u): u is DemoManagedUser =>
      Boolean(u && u.id !== params.adminId && !isSchoolAdminRole(u.role) && u.role !== 'platform_owner')
    );
}

function mapSupabaseBulkOpRow(
  row: Record<string, unknown>,
  items?: BulkOperationItem[]
): BulkOperationJob {
  return {
    id: row.id as string,
    schoolId: row.school_id as string,
    createdBy: (row.created_by as string | null) ?? undefined,
    operationType: row.operation_type as BulkOperationType,
    status: row.status as BulkOperationStatus,
    totalTargets: Number(row.total_targets || 0),
    processedCount: Number(row.processed_count || 0),
    succeededCount: Number(row.succeeded_count || 0),
    failedCount: Number(row.failed_count || 0),
    skippedCount: Number(row.skipped_count || 0),
    lastError: (row.last_error as string | null) ?? undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    completedAt: (row.completed_at as string | null) ?? undefined,
    ...(items ? { items } : {}),
  };
}

async function persistBulkOpCounters(
  jobId: string,
  schoolId: string,
  patch: {
    status: BulkOperationStatus;
    processedCount: number;
    succeededCount: number;
    failedCount: number;
    skippedCount: number;
    lastError?: string;
    completedAt?: string;
  }
): Promise<void> {
  const now = new Date().toISOString();
  if (isDemoMode) {
    const job = demoStore.bulkOperationJobs.find((j) => j.id === jobId && j.schoolId === schoolId);
    if (job) {
      job.status = patch.status;
      job.processedCount = patch.processedCount;
      job.succeededCount = patch.succeededCount;
      job.failedCount = patch.failedCount;
      job.skippedCount = patch.skippedCount;
      job.lastError = patch.lastError;
      job.updatedAt = now;
      if (patch.completedAt) job.completedAt = patch.completedAt;
    }
    return;
  }

  await supabase!
    .from('bulk_operation_jobs')
    .update({
      status: patch.status,
      processed_count: patch.processedCount,
      succeeded_count: patch.succeededCount,
      failed_count: patch.failedCount,
      skipped_count: patch.skippedCount,
      last_error: patch.lastError ?? null,
      updated_at: now,
      ...(patch.completedAt ? { completed_at: patch.completedAt } : {}),
    })
    .eq('id', jobId)
    .eq('school_id', schoolId);
}

export async function executeBulkStatusOperation(params: {
  schoolId: string;
  adminId: string;
  actorRole: string;
  action: 'disable' | 'enable';
  snapshotId?: string;
  userIds?: string[];
}): Promise<BulkOperationJob> {
  const targets = await resolveSnapshotTargets({
    snapshotId: params.snapshotId,
    userIds: params.userIds,
    schoolId: params.schoolId,
    adminId: params.adminId,
  });

  if (targets.length === 0) {
    throw new BulkUserOpError('No eligible student or teacher accounts to update.', 400);
  }

  const jobId = uuidv4();
  const now = new Date().toISOString();
  const isActivating = params.action === 'enable';
  const existingDeletionJobs = isActivating
    ? await userDeletionService.listDeletionJobs(params.schoolId)
    : [];
  const blockedByDeletion = new Set(
    existingDeletionJobs
      .filter((j) => j.status === 'pending' || j.status === 'failed')
      .map((j) => j.targetUserId)
  );

  const items: BulkOperationItem[] = targets.map((t) => ({
    id: uuidv4(),
    targetUserId: t.id,
    targetName: t.fullName,
    targetRole: t.role,
    status: 'pending',
  }));

  const job: BulkOperationJob = {
    id: jobId,
    schoolId: params.schoolId,
    createdBy: params.adminId,
    operationType: params.action,
    status: 'processing',
    totalTargets: targets.length,
    processedCount: 0,
    succeededCount: 0,
    failedCount: 0,
    skippedCount: 0,
    createdAt: now,
    updatedAt: now,
    items,
  };

  if (isDemoMode) {
    demoStore.bulkOperationJobs.unshift(job);
    demoStore.bulkOperationItems.set(jobId, items);
  } else {
    const { error: jobErr } = await supabase!.from('bulk_operation_jobs').insert({
      id: jobId,
      school_id: params.schoolId,
      created_by: params.adminId,
      operation_type: params.action,
      status: 'processing',
      selection_snapshot_id: params.snapshotId ?? null,
      total_targets: targets.length,
    });
    if (jobErr) throw new BulkUserOpError(`Failed to initialize bulk job: ${jobErr.message}`, 500);

    for (let i = 0; i < items.length; i += 500) {
      const chunk = items.slice(i, i + 500);
      const { error: itemInsertErr } = await supabase!.from('bulk_operation_items').insert(
        chunk.map((it) => ({
          id: it.id,
          job_id: jobId,
          school_id: params.schoolId,
          target_user_id: it.targetUserId,
          target_name: it.targetName,
          target_role: it.targetRole,
          status: 'pending',
        }))
      );
      if (itemInsertErr) {
        throw new BulkUserOpError(
          `Failed to stage bulk delete items: ${itemInsertErr.message}`,
          500
        );
      }
    }
  }

  let processedCount = 0;
  let succeededCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < items.length; i += OPS_BATCH_SIZE) {
    const batch = items.slice(i, i + OPS_BATCH_SIZE);
    for (const item of batch) {
      if (isActivating && blockedByDeletion.has(item.targetUserId)) {
        item.status = 'skipped';
        item.errorMessage = 'Account has an incomplete permanent deletion job and cannot be enabled.';
        skippedCount++;
        processedCount++;
        if (!isDemoMode) {
          await supabase!
            .from('bulk_operation_items')
            .update({ status: 'skipped', error_message: item.errorMessage, updated_at: new Date().toISOString() })
            .eq('id', item.id);
        }
        continue;
      }

      try {
        if (isDemoMode) {
          const u = demoStore.users.find(
            (usr) => usr.id === item.targetUserId && usr.schoolId === params.schoolId
          );
          if (!u) throw new Error('User not found.');
          u.isActive = isActivating;
        } else {
          const syncRes = await syncSupabaseUserActiveStatus(supabase!, {
            schoolId: params.schoolId,
            targetUserId: item.targetUserId,
            isActive: isActivating,
            requireNonAdmin: true,
          });
          if (!syncRes.ok) {
            throw new Error(syncRes.error || 'Status update failed.');
          }
        }
        item.status = 'succeeded';
        succeededCount++;
        processedCount++;
        if (!isDemoMode) {
          await supabase!
            .from('bulk_operation_items')
            .update({ status: 'succeeded', error_message: null, updated_at: new Date().toISOString() })
            .eq('id', item.id);
        }
      } catch (err) {
        item.status = 'failed';
        item.errorMessage = err instanceof Error ? err.message : 'Status update failed.';
        failedCount++;
        processedCount++;
        if (!isDemoMode) {
          await supabase!
            .from('bulk_operation_items')
            .update({ status: 'failed', error_message: item.errorMessage, updated_at: new Date().toISOString() })
            .eq('id', item.id);
        }
      }
    }

    await persistBulkOpCounters(jobId, params.schoolId, {
      status: 'processing',
      processedCount,
      succeededCount,
      failedCount,
      skippedCount,
    });
  }

  const finalStatus: BulkOperationStatus =
    failedCount > 0 ? 'completed_with_errors' : 'completed';
  await persistBulkOpCounters(jobId, params.schoolId, {
    status: finalStatus,
    processedCount,
    succeededCount,
    failedCount,
    skippedCount,
    completedAt: new Date().toISOString(),
  });

  await recordAuditLog({
    schoolId: params.schoolId,
    actorId: params.adminId,
    actorRole: params.actorRole,
    action: isActivating ? 'users.bulk_enabled' : 'users.bulk_disabled',
    targetType: 'bulk_operation_job',
    targetId: jobId,
    metadata: { totalTargets: targets.length, succeededCount, failedCount, skippedCount },
  });

  return (await getBulkOperationJobById(jobId, params.schoolId))!;
}

export async function previewBulkDelete(params: {
  schoolId: string;
  adminId: string;
  snapshotId?: string;
  userIds?: string[];
}) {
  const targets = await resolveSnapshotTargets({
    snapshotId: params.snapshotId,
    userIds: params.userIds,
    schoolId: params.schoolId,
    adminId: params.adminId,
  });
  if (targets.length === 0) {
    throw new BulkUserOpError('No eligible student or teacher accounts selected for deletion.', 400);
  }
  const studentCount = targets.filter((t) => t.role === 'student').length;
  const teacherCount = targets.filter((t) => t.role === 'teacher').length;
  return {
    totalSelected: targets.length,
    studentCount,
    teacherCount,
    sampleUsers: targets.slice(0, 10).map((t) => ({
      id: t.id,
      fullName: t.fullName,
      role: t.role,
      classLevel: t.classLevel,
      admissionNumber: t.admissionNumber,
    })),
    affectedCategories: [
      ...(studentCount > 0
        ? [
            `${studentCount} student account(s): Supabase Auth accounts, profiles, conversations, messages, saved answers, notifications, private attachment files, and personal reports.`,
          ]
        : []),
      ...(teacherCount > 0
        ? [
            `${teacherCount} teacher account(s): Auth accounts & personal associations removed; school-owned approved educational modules safely reassigned to your administrator account.`,
          ]
        : []),
    ],
    requiredConfirmationText: `DELETE ${targets.length} ${targets.length === 1 ? 'USER' : 'USERS'}`,
  };
}

async function fetchAllBulkOpItems(
  jobId: string,
  schoolId: string
): Promise<BulkOperationItem[]> {
  if (isDemoMode) {
    return demoStore.bulkOperationItems.get(jobId) || [];
  }
  const allRows: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < 25_000; offset += DB_PAGE_CHUNK_SIZE) {
    const { data, error } = await supabase!
      .from('bulk_operation_items')
      .select('*')
      .eq('job_id', jobId)
      .eq('school_id', schoolId)
      .range(offset, offset + DB_PAGE_CHUNK_SIZE - 1);
    if (error) throw error;
    const chunk = (data || []) as Array<Record<string, unknown>>;
    allRows.push(...chunk);
    if (chunk.length < DB_PAGE_CHUNK_SIZE) break;
  }
  return allRows.map((r) => ({
    id: r.id as string,
    targetUserId: r.target_user_id as string,
    targetName: r.target_name as string,
    targetRole: r.target_role as UserRole,
    status: r.status as BulkOperationItem['status'],
    errorMessage: (r.error_message as string | null) ?? undefined,
    deletionJobId: (r.deletion_job_id as string | null) ?? undefined,
  }));
}

async function runBulkDeleteWorker(params: {
  jobId: string;
  schoolId: string;
  adminId: string;
  actorRole: string;
}): Promise<void> {
  let processedCount = 0;
  let succeededCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  try {
    const items = await fetchAllBulkOpItems(params.jobId, params.schoolId);

    for (const item of items) {
      if (item.status === 'succeeded') {
        succeededCount++;
        processedCount++;
      } else if (item.status === 'skipped') {
        skippedCount++;
        processedCount++;
      }
    }

    const pending = items.filter((i) => i.status === 'pending' || i.status === 'failed');
    for (let i = 0; i < pending.length; i += 10) {
      const batch = pending.slice(i, i + 10);
      for (const item of batch) {
        try {
          const delJob = await userDeletionService.executePermanentUserDeletion(
            item.targetUserId,
            params.adminId,
            params.schoolId
          );
          if (delJob.status !== 'completed') {
            throw new Error(delJob.errorMessage || 'Deletion did not reach verified completed state.');
          }
          item.status = 'succeeded';
          item.deletionJobId = delJob.id;
          item.errorMessage = undefined;
          succeededCount++;
          processedCount++;
          if (!isDemoMode) {
            await supabase!
              .from('bulk_operation_items')
              .update({
                status: 'succeeded',
                deletion_job_id: delJob.id,
                error_message: null,
                updated_at: new Date().toISOString(),
              })
              .eq('id', item.id);
          }
        } catch (err) {
          // Idempotent restart safety: if user deletion already completed right before process exit,
          // reconcile item to succeeded rather than leaving false failed status.
          let reconciledJobId: string | null = null;
          if (err instanceof UserDeletionNotFoundError) {
            const pastJobs = await userDeletionService.listDeletionJobs(params.schoolId);
            const completedPrior = pastJobs.find(
              (j) => j.targetUserId === item.targetUserId && j.status === 'completed'
            );
            if (completedPrior) {
              reconciledJobId = completedPrior.id;
            }
          }

          if (reconciledJobId) {
            item.status = 'succeeded';
            item.deletionJobId = reconciledJobId;
            item.errorMessage = undefined;
            succeededCount++;
            processedCount++;
            if (!isDemoMode) {
              await supabase!
                .from('bulk_operation_items')
                .update({
                  status: 'succeeded',
                  deletion_job_id: reconciledJobId,
                  error_message: null,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', item.id);
            }
          } else {
            item.status = 'failed';
            item.errorMessage = err instanceof Error ? err.message : 'Permanent deletion failed.';
            failedCount++;
            processedCount++;
            if (!isDemoMode) {
              await supabase!
                .from('bulk_operation_items')
                .update({
                  status: 'failed',
                  error_message: item.errorMessage,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', item.id);
            }
          }
        }
      }

      await persistBulkOpCounters(params.jobId, params.schoolId, {
        status: 'processing',
        processedCount,
        succeededCount,
        failedCount,
        skippedCount,
      });
    }

    const finalStatus: BulkOperationStatus =
      failedCount > 0 ? 'completed_with_errors' : 'completed';
    await persistBulkOpCounters(params.jobId, params.schoolId, {
      status: finalStatus,
      processedCount,
      succeededCount,
      failedCount,
      skippedCount,
      completedAt: new Date().toISOString(),
    });

    await recordAuditLog({
      schoolId: params.schoolId,
      actorId: params.adminId,
      actorRole: params.actorRole,
      action: 'users.bulk_deleted',
      targetType: 'bulk_operation_job',
      targetId: params.jobId,
      metadata: { succeededCount, failedCount, skippedCount },
    });
  } catch (err) {
    await persistBulkOpCounters(params.jobId, params.schoolId, {
      status: 'failed',
      processedCount,
      succeededCount,
      failedCount,
      skippedCount,
      lastError: err instanceof Error ? err.message : 'Bulk deletion failed.',
    });
  }
}

export async function startBulkDeleteOperation(params: {
  schoolId: string;
  adminId: string;
  actorRole: string;
  snapshotId?: string;
  userIds?: string[];
  confirmPermanentDelete: boolean;
  confirmText: string;
}): Promise<BulkOperationJob> {
  if (!params.confirmPermanentDelete) {
    throw new BulkUserOpError('Explicit permanent deletion confirmation is required.', 400);
  }

  const targets = await resolveSnapshotTargets({
    snapshotId: params.snapshotId,
    userIds: params.userIds,
    schoolId: params.schoolId,
    adminId: params.adminId,
  });

  if (targets.length === 0) {
    throw new BulkUserOpError('No eligible student or teacher accounts selected for deletion.', 400);
  }

  const expectedText = `DELETE ${targets.length} ${targets.length === 1 ? 'USER' : 'USERS'}`;
  if (params.confirmText.trim().toUpperCase() !== expectedText) {
    throw new BulkUserOpError(
      `Typed confirmation mismatch. Please type exactly "${expectedText}".`,
      400
    );
  }

  // Prevent duplicate concurrent destructive job on the same snapshot
  if (params.snapshotId) {
    if (isDemoMode) {
      const dup = demoStore.bulkOperationJobs.find(
        (j) =>
          j.schoolId === params.schoolId &&
          j.operationType === 'delete' &&
          (j.status === 'queued' || j.status === 'processing')
      );
      if (dup) return dup;
    } else {
      const { data: dup } = await supabase!
        .from('bulk_operation_jobs')
        .select('*')
        .eq('school_id', params.schoolId)
        .eq('selection_snapshot_id', params.snapshotId)
        .eq('operation_type', 'delete')
        .in('status', ['queued', 'processing'])
        .maybeSingle();
      if (dup) return mapSupabaseBulkOpRow(dup as Record<string, unknown>);
    }
  }

  const jobId = uuidv4();
  const now = new Date().toISOString();
  const items: BulkOperationItem[] = targets.map((t) => ({
    id: uuidv4(),
    targetUserId: t.id,
    targetName: t.fullName,
    targetRole: t.role,
    status: 'pending',
  }));

  const job: BulkOperationJob = {
    id: jobId,
    schoolId: params.schoolId,
    createdBy: params.adminId,
    operationType: 'delete',
    status: 'processing',
    totalTargets: targets.length,
    processedCount: 0,
    succeededCount: 0,
    failedCount: 0,
    skippedCount: 0,
    createdAt: now,
    updatedAt: now,
    items,
  };

  if (isDemoMode) {
    demoStore.bulkOperationJobs.unshift(job);
    demoStore.bulkOperationItems.set(jobId, items);
  } else {
    const { error: jobErr } = await supabase!.from('bulk_operation_jobs').insert({
      id: jobId,
      school_id: params.schoolId,
      created_by: params.adminId,
      operation_type: 'delete',
      status: 'processing',
      selection_snapshot_id: params.snapshotId ?? null,
      total_targets: targets.length,
    });
    if (jobErr) throw new BulkUserOpError(`Failed to initialize bulk delete job: ${jobErr.message}`, 500);

    for (let i = 0; i < items.length; i += 500) {
      const chunk = items.slice(i, i + 500);
      const { error: itemInsertErr } = await supabase!.from('bulk_operation_items').insert(
        chunk.map((it) => ({
          id: it.id,
          job_id: jobId,
          school_id: params.schoolId,
          target_user_id: it.targetUserId,
          target_name: it.targetName,
          target_role: it.targetRole,
          status: 'pending',
        }))
      );
      if (itemInsertErr) {
        throw new BulkUserOpError(
          `Failed to stage bulk delete items: ${itemInsertErr.message}`,
          500
        );
      }
    }
  }

  const worker = runBulkDeleteWorker({
    jobId,
    schoolId: params.schoolId,
    adminId: params.adminId,
    actorRole: params.actorRole,
  }).finally(() => activeBulkOps.delete(jobId));
  activeBulkOps.set(jobId, worker);

  return (await getBulkOperationJobById(jobId, params.schoolId))!;
}

export async function retryFailedBulkDelete(params: {
  jobId: string;
  schoolId: string;
  adminId: string;
  actorRole: string;
}): Promise<BulkOperationJob> {
  const existing = await getBulkOperationJobById(params.jobId, params.schoolId);
  if (!existing) throw new BulkUserOpError('Bulk operation job not found.', 404);
  if (existing.operationType !== 'delete') {
    throw new BulkUserOpError('Only bulk deletion jobs support failed-only retry.', 400);
  }
  if (existing.status === 'processing' || existing.status === 'queued') return existing;

  if (isDemoMode) {
    const items = demoStore.bulkOperationItems.get(params.jobId) || [];
    for (const it of items) {
      if (it.status === 'failed') {
        it.status = 'pending';
        it.errorMessage = undefined;
      }
    }
    const raw = demoStore.bulkOperationJobs.find((j) => j.id === params.jobId);
    if (raw) {
      raw.status = 'processing';
      raw.failedCount = 0;
    }
  } else {
    await supabase!
      .from('bulk_operation_items')
      .update({ status: 'pending', error_message: null, updated_at: new Date().toISOString() })
      .eq('job_id', params.jobId)
      .eq('school_id', params.schoolId)
      .eq('status', 'failed');
    await supabase!
      .from('bulk_operation_jobs')
      .update({ status: 'processing', failed_count: 0, updated_at: new Date().toISOString() })
      .eq('id', params.jobId)
      .eq('school_id', params.schoolId);
  }

  const worker = runBulkDeleteWorker(params).finally(() => activeBulkOps.delete(params.jobId));
  activeBulkOps.set(params.jobId, worker);
  return (await getBulkOperationJobById(params.jobId, params.schoolId))!;
}

export async function waitForBulkOperationJob(jobId: string): Promise<void> {
  const pending = activeBulkOps.get(jobId);
  if (pending) await pending;
}

export async function listBulkOperationJobs(schoolId: string): Promise<BulkOperationJob[]> {
  if (isDemoMode) {
    return demoStore.bulkOperationJobs.filter((j) => j.schoolId === schoolId);
  }
  try {
    const { data, error } = await supabase!
      .from('bulk_operation_jobs')
      .select('*')
      .eq('school_id', schoolId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error || !Array.isArray(data)) return [];
    return (data as Array<Record<string, unknown>>).map((r) => mapSupabaseBulkOpRow(r));
  } catch {
    return [];
  }
}

export async function getBulkOperationJobById(
  jobId: string,
  schoolId: string
): Promise<BulkOperationJob | null> {
  if (isDemoMode) {
    const found = demoStore.bulkOperationJobs.find((j) => j.id === jobId && j.schoolId === schoolId);
    if (!found) return null;
    return {
      ...found,
      items: demoStore.bulkOperationItems.get(jobId) || [],
    };
  }
  const { data: row } = await supabase!
    .from('bulk_operation_jobs')
    .select('*')
    .eq('id', jobId)
    .eq('school_id', schoolId)
    .maybeSingle();
  if (!row) return null;

  const items = await fetchAllBulkOpItems(jobId, schoolId);
  return mapSupabaseBulkOpRow(row as Record<string, unknown>, items);
}

/**
 * Recovers bulk operation jobs left in 'queued' or 'processing' across a server restart:
 * - Resumes interrupted permanent deletion batches idempotently via `runBulkDeleteWorker`.
 * - Finalizes interrupted synchronous status jobs safely with clear item-level error messages.
 */
export async function recoverInterruptedBulkOperationJobs(): Promise<{
  resumed: number;
  finalized: number;
}> {
  let resumed = 0;
  let finalized = 0;

  if (isDemoMode) {
    const interrupted = demoStore.bulkOperationJobs.filter(
      (j) => j.status === 'queued' || j.status === 'processing'
    );
    for (const job of interrupted) {
      if (job.operationType === 'delete') {
        if (!activeBulkOps.has(job.id) && job.createdBy) {
          const worker = runBulkDeleteWorker({
            jobId: job.id,
            schoolId: job.schoolId,
            adminId: job.createdBy,
            actorRole: 'admin',
          }).finally(() => activeBulkOps.delete(job.id));
          activeBulkOps.set(job.id, worker);
          resumed++;
        }
      } else {
        const items = demoStore.bulkOperationItems.get(job.id) || [];
        let succeeded = 0;
        let failed = 0;
        let skipped = 0;
        for (const it of items) {
          if (it.status === 'pending') {
            it.status = 'failed';
            it.errorMessage = 'Interrupted by server restart; please retry batch.';
          }
          if (it.status === 'succeeded') succeeded++;
          else if (it.status === 'failed') failed++;
          else if (it.status === 'skipped') skipped++;
        }
        job.status = succeeded > 0 && failed > 0 ? 'completed_with_errors' : 'failed';
        job.succeededCount = succeeded;
        job.failedCount = failed;
        job.skippedCount = skipped;
        job.processedCount = succeeded + failed + skipped;
        job.lastError = 'Interrupted by server restart; please retry remaining items.';
        job.completedAt = new Date().toISOString();
        job.updatedAt = job.completedAt;
        finalized++;
      }
    }
    return { resumed, finalized };
  }

  if (!supabase) return { resumed, finalized };

  try {
    const { data: stuckJobs, error } = await supabase
      .from('bulk_operation_jobs')
      .select('id, school_id, created_by, operation_type, status')
      .in('status', ['queued', 'processing'])
      .limit(50);

    if (error || !Array.isArray(stuckJobs)) return { resumed, finalized };

    for (const row of stuckJobs as Array<Record<string, unknown>>) {
      const jobId = String(row.id);
      const schoolId = String(row.school_id);
      const adminId = String(row.created_by);
      const opType = String(row.operation_type);

      if (opType === 'delete') {
        if (!activeBulkOps.has(jobId)) {
          const worker = runBulkDeleteWorker({
            jobId,
            schoolId,
            adminId,
            actorRole: 'admin',
          }).finally(() => activeBulkOps.delete(jobId));
          activeBulkOps.set(jobId, worker);
          resumed++;
        }
      } else {
        const now = new Date().toISOString();
        await supabase
          .from('bulk_operation_items')
          .update({
            status: 'failed',
            error_message: 'Interrupted by server restart; please retry batch.',
            updated_at: now,
          })
          .eq('job_id', jobId)
          .eq('school_id', schoolId)
          .eq('status', 'pending');

        const items = await fetchAllBulkOpItems(jobId, schoolId);
        const succeededCount = items.filter((i) => i.status === 'succeeded').length;
        const failedCount = items.filter((i) => i.status === 'failed').length;
        const skippedCount = items.filter((i) => i.status === 'skipped').length;
        const finalStatus: BulkOperationStatus =
          succeededCount > 0 && failedCount > 0 ? 'completed_with_errors' : 'failed';

        await persistBulkOpCounters(jobId, schoolId, {
          status: finalStatus,
          processedCount: succeededCount + failedCount + skippedCount,
          succeededCount,
          failedCount,
          skippedCount,
          lastError: 'Interrupted by server restart; please retry remaining items.',
          completedAt: now,
        });
        finalized++;
      }
    }
  } catch (err) {
    console.warn('[Bulk Op Recovery] Error scanning stuck jobs:', err instanceof Error ? err.message : 'Error');
  }

  return { resumed, finalized };
}

/**
 * Explicitly finds ONLY verified synthetic accounts (`is_synthetic === true` metadata flag —
 * NEVER classifies accounts by email prefix alone so real accounts can never be caught).
 */
export async function previewVerifiedSyntheticAccounts(schoolId: string) {
  const { users } = await querySchoolUsers(schoolId, { syntheticOnly: true });
  const eligible = users.filter(
    (u) => u.isSynthetic === true && !isSchoolAdminRole(u.role) && u.role !== 'platform_owner'
  );
  return {
    count: eligible.length,
    accounts: eligible.map((u) => ({
      id: u.id,
      fullName: u.fullName,
      email: u.email,
      role: u.role,
      syntheticMarker: u.syntheticMarker || 'tagged_synthetic',
    })),
  };
}

export async function cleanupVerifiedSyntheticAccounts(params: {
  schoolId: string;
  adminId: string;
  actorRole: string;
  confirmSyntheticCleanup: boolean;
}) {
  if (!params.confirmSyntheticCleanup) {
    throw new BulkUserOpError('Explicit synthetic cleanup confirmation is required.', 400);
  }
  const preview = await previewVerifiedSyntheticAccounts(params.schoolId);
  if (preview.count === 0) {
    return { deletedCount: 0, jobId: null };
  }
  const ids = preview.accounts.map((a) => a.id);
  const job = await startBulkDeleteOperation({
    schoolId: params.schoolId,
    adminId: params.adminId,
    actorRole: params.actorRole,
    userIds: ids,
    confirmPermanentDelete: true,
    confirmText: `DELETE ${ids.length} ${ids.length === 1 ? 'USER' : 'USERS'}`,
  });
  await recordAuditLog({
    schoolId: params.schoolId,
    actorId: params.adminId,
    actorRole: params.actorRole,
    action: 'users.synthetic_cleanup.started',
    targetType: 'bulk_operation_job',
    targetId: job.id,
    metadata: { syntheticCount: ids.length },
  });
  return { deletedCount: ids.length, jobId: job.id, job };
}
