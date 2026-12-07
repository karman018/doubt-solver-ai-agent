import { Request, Response, NextFunction } from 'express';
import { isSchoolAdminRole, normalizeCanonicalRole, type CanonicalRole } from '@doubtsolver/shared';
import { createSupabasePublicClient, isDemoMode } from '../db/client';
import {
  DEMO_STUDENT,
  DEMO_TEACHER,
  DEMO_ADMIN,
  DEMO_PLATFORM_OWNER,
  demoStore,
} from '../demo/data';
import { isUserRevokedInMemory } from '../services/user-deletion.service';
import { getSchoolOperationalState } from '../services/role-permissions.util';
import {
  isAccessTokenRevoked,
  isUserTokenIssuedBeforeRevocation,
} from '../services/token-revocation.service';

// Augment Express Request
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        role: string;
        canonicalRole?: CanonicalRole;
        schoolId: string;
        fullName: string;
        mustChangePassword?: boolean;
        isAcademicReviewer?: boolean;
        permissions?: string[];
        assignedSubjects?: string[];
        assignedClasses?: number[];
        authAal?: string;
      };
    }
  }
}

function extractJwtAal(token: string): string | undefined {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return undefined;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      aal?: string;
    };
    return typeof payload.aal === 'string' ? payload.aal.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

function isPasswordChangeAllowedRoute(req: Request): boolean {
  const rawPath = `${req.baseUrl || ''}${req.path || ''}` || (req.originalUrl || '').split('?')[0];
  const normalized = rawPath.replace(/\/+$/, '');
  const method = (req.method || 'GET').toUpperCase();
  if (normalized === '/api/v1/auth/me' && method === 'GET') return true;
  if (normalized === '/api/v1/auth/change-password' && method === 'POST') return true;
  if (normalized === '/api/v1/auth/logout' && method === 'POST') return true;
  if (normalized === '/api/v1/auth/refresh' && method === 'POST') return true;
  return false;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'No authorization token provided' });
  }

  const token = authHeader.slice(7).trim();

  if (isAccessTokenRevoked(token)) {
    return res.status(401).json({
      success: false,
      error: 'Session has been logged out or revoked. Please sign in again.',
    });
  }

  // ── Demo mode ─────────────────────────────────────────────────────────────
  // isDemoMode is only true when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are
  // both absent, meaning no real database is configured. Additionally, demo
  // tokens are rejected in production (NODE_ENV === 'production') as a
  // defense-in-depth measure, even if someone accidentally leaves Supabase
  // unconfigured on a public server.
  if (isDemoMode) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(401).json({
        success: false,
        error: 'Demo authentication is disabled in production. Configure Supabase credentials.',
      });
    }

    const demoTokenMap: Record<string, typeof DEMO_STUDENT> = {
      'demo-student-token-001': DEMO_STUDENT,
      'demo-teacher-token-001': DEMO_TEACHER,
      'demo-admin-token-001': DEMO_ADMIN,
      'demo-owner-token-001': DEMO_PLATFORM_OWNER,
    };

    const matchedDemo = demoTokenMap[token];
    if (matchedDemo) {
      if (isUserRevokedInMemory(matchedDemo.id)) {
        return res.status(401).json({ success: false, error: 'Account has been permanently deleted' });
      }
      if (isUserTokenIssuedBeforeRevocation(matchedDemo.id, token)) {
        return res.status(401).json({
          success: false,
          error: 'Session expired or invalidated by security update. Please sign in again.',
        });
      }
      const storeEntry = demoStore.users.find((u) => u.id === matchedDemo.id);
      if (storeEntry && !storeEntry.isActive) {
        return res.status(403).json({ success: false, error: 'Account has been deactivated' });
      }
      const role = storeEntry?.role || matchedDemo.role;
      if (role === 'platform_owner' && !demoStore.platformOwnerIds.has(matchedDemo.id)) {
        return res.status(403).json({ success: false, error: 'Unauthorized platform owner account' });
      }
      const mustChangePassword = Boolean(storeEntry?.mustChangePassword);
      if (mustChangePassword && !isPasswordChangeAllowedRoute(req)) {
        return res.status(403).json({
          success: false,
          code: 'PASSWORD_CHANGE_REQUIRED',
          error: 'You must change your temporary password before accessing this resource.',
        });
      }
      const schoolId = storeEntry?.schoolId || matchedDemo.schoolId;
      if (role !== 'platform_owner' && !isPasswordChangeAllowedRoute(req)) {
        const schoolState = await getSchoolOperationalState(schoolId);
        if (schoolState?.status === 'suspended') {
          return res.status(403).json({
            success: false,
            code: 'SCHOOL_SUSPENDED',
            error:
              schoolState.suspendedReason ||
              'Your school account is currently suspended. Contact the platform administrator.',
          });
        }
      }
      req.user = {
        ...matchedDemo,
        role,
        canonicalRole: normalizeCanonicalRole(role),
        schoolId,
        mustChangePassword,
        isAcademicReviewer: Boolean(storeEntry?.isAcademicReviewer),
        permissions: storeEntry?.permissions || [],
        assignedSubjects: storeEntry?.assignedSubjects,
        assignedClasses: storeEntry?.assignedClasses,
      };
      return next();
    }

    // Dynamically provisioned / isolated test actors in demo mode (strictly blocked in production above)
    if (token.startsWith('demo-user:')) {
      const uid = token.slice('demo-user:'.length);
      if (isUserRevokedInMemory(uid)) {
        return res.status(401).json({ success: false, error: 'Account has been permanently deleted' });
      }
      if (isUserTokenIssuedBeforeRevocation(uid, token)) {
        return res.status(401).json({
          success: false,
          error: 'Session expired or invalidated by security update. Please sign in again.',
        });
      }
      const entry = demoStore.users.find((u) => u.id === uid);
      if (!entry) {
        return res.status(401).json({ success: false, error: 'User profile not found' });
      }
      if (!entry.isActive) {
        return res.status(403).json({ success: false, error: 'Account has been deactivated' });
      }
      if (entry.role === 'platform_owner' && !demoStore.platformOwnerIds.has(entry.id)) {
        return res.status(403).json({ success: false, error: 'Unauthorized platform owner account' });
      }
      const mustChangePassword = Boolean(entry.mustChangePassword);
      if (mustChangePassword && !isPasswordChangeAllowedRoute(req)) {
        return res.status(403).json({
          success: false,
          code: 'PASSWORD_CHANGE_REQUIRED',
          error: 'You must change your temporary password before accessing this resource.',
        });
      }
      if (entry.role !== 'platform_owner' && !isPasswordChangeAllowedRoute(req)) {
        const schoolState = await getSchoolOperationalState(entry.schoolId);
        if (schoolState?.status === 'suspended') {
          return res.status(403).json({
            success: false,
            code: 'SCHOOL_SUSPENDED',
            error:
              schoolState.suspendedReason ||
              'Your school account is currently suspended. Contact the platform administrator.',
          });
        }
      }
      req.user = {
        id: entry.id,
        email: entry.email,
        role: entry.role,
        canonicalRole: normalizeCanonicalRole(entry.role),
        schoolId: entry.schoolId,
        fullName: entry.fullName,
        mustChangePassword,
        isAcademicReviewer: Boolean(entry.isAcademicReviewer),
        permissions: entry.permissions || [],
        assignedSubjects: entry.assignedSubjects,
        assignedClasses: entry.assignedClasses,
      };
      return next();
    }

    // Isolated secondary actors strictly for automated security/privacy tests
    if (process.env.NODE_ENV === 'test') {
      if (token === 'demo-student-token-002') {
        req.user = {
          id: 'demo-student-002',
          email: 'student2@demo.school',
          role: 'student',
          schoolId: 'demo-school-001',
          fullName: 'Student Two (Test)',
        };
        return next();
      }
      if (token === 'demo-teacher-token-other-school') {
        req.user = {
          id: 'demo-teacher-002',
          email: 'teacher@other.school',
          role: 'teacher',
          schoolId: 'demo-school-002',
          fullName: 'Other School Teacher (Test)',
          assignedSubjects: ['Physics', 'Chemistry', 'Mathematics', 'Biology'],
          assignedClasses: [11, 12],
          permissions: ['all_subjects'],
        };
        return next();
      }
    }
    return res.status(401).json({ success: false, error: 'Invalid demo token' });
  }

  // ── Real Supabase JWT verification ──────────────────────────────────────────
  try {
    // Create an unprivileged per-request client using the publishable/anon key so
    // Supabase Auth validates the end-user JWT server-side without sharing sessions.
    const userClient = createSupabasePublicClient();
    if (!userClient) {
      return res.status(503).json({
        success: false,
        error: 'Supabase publishable/anon key is not configured on the backend',
      });
    }
    const {
      data: { user },
      error,
    } = await userClient.auth.getUser(token);

    if (error || !user) {
      return res.status(401).json({ success: false, error: 'Invalid or expired token' });
    }

    if (isUserRevokedInMemory(user.id)) {
      return res.status(401).json({ success: false, error: 'Account has been permanently deleted' });
    }
    if (isUserTokenIssuedBeforeRevocation(user.id, token)) {
      return res.status(401).json({
        success: false,
        error: 'Session expired or invalidated by security update. Please sign in again.',
      });
    }

    // Fetch profile using the service-role client (profile is not public)
    const { supabase } = await import('../db/client');
    let profile: Record<string, unknown> | null = null;
    let profileError: unknown = null;

    const extProf = await supabase!
      .from('profiles')
      .select(
        'id, role, school_id, full_name, is_active, must_change_password, is_academic_reviewer, permissions, assigned_subjects, assigned_classes'
      )
      .eq('id', user.id)
      .single();

    if (extProf.error && extProf.error.message?.toLowerCase().includes('column')) {
      const baseProf = await supabase!
        .from('profiles')
        .select('id, role, school_id, full_name, is_active, must_change_password, assigned_subjects, assigned_classes')
        .eq('id', user.id)
        .single();
      profile = baseProf.data as Record<string, unknown> | null;
      profileError = baseProf.error;
    } else {
      profile = extProf.data as Record<string, unknown> | null;
      profileError = extProf.error;
    }

    if (profileError || !profile) {
      return res.status(401).json({ success: false, error: 'User profile not found' });
    }

    if (!profile.is_active) {
      return res.status(403).json({ success: false, error: 'Account has been deactivated' });
    }

    const role = String(profile.role);
    if (role === 'platform_owner') {
      const { data: ownerEntry } = await supabase!
        .from('platform_owners')
        .select('user_id, is_active')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .maybeSingle();
      if (!ownerEntry) {
        return res.status(403).json({
          success: false,
          error: 'Platform owner privilege requires explicit platform_owners verification.',
        });
      }
    }

    const mustChangePassword = Boolean(profile.must_change_password);
    if (mustChangePassword && !isPasswordChangeAllowedRoute(req)) {
      return res.status(403).json({
        success: false,
        code: 'PASSWORD_CHANGE_REQUIRED',
        error: 'You must change your temporary password before accessing this resource.',
      });
    }

    const schoolId = String(profile.school_id);
    if (role !== 'platform_owner' && !isPasswordChangeAllowedRoute(req)) {
      const schoolState = await getSchoolOperationalState(schoolId);
      if (schoolState?.status === 'suspended') {
        return res.status(403).json({
          success: false,
          code: 'SCHOOL_SUSPENDED',
          error:
            schoolState.suspendedReason ||
            'Your school account is currently suspended. Contact the platform administrator.',
        });
      }
    }

    req.user = {
      id: user.id,
      email: user.email || '',
      role,
      canonicalRole: normalizeCanonicalRole(role),
      schoolId,
      fullName: String(profile.full_name),
      mustChangePassword,
      isAcademicReviewer:
        profile.is_academic_reviewer !== undefined
          ? Boolean(profile.is_academic_reviewer)
          : undefined,
      permissions: Array.isArray(profile.permissions) ? (profile.permissions as string[]) : [],
      assignedSubjects: Array.isArray(profile.assigned_subjects)
        ? (profile.assigned_subjects as string[])
        : undefined,
      assignedClasses: Array.isArray(profile.assigned_classes)
        ? (profile.assigned_classes as number[])
        : undefined,
      authAal: extractJwtAal(token),
    };

    return next();
  } catch (err) {
    console.error('[Auth]', err);
    return res.status(500).json({ success: false, error: 'Authentication failed' });
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Not authenticated' });
    }
    const directMatch = roles.includes(req.user.role);
    const adminAliasMatch =
      (roles.includes('admin') || roles.includes('school_admin')) &&
      isSchoolAdminRole(req.user.role);
    if (!directMatch && !adminAliasMatch) {
      return res.status(403).json({ success: false, error: 'Insufficient permissions' });
    }
    return next();
  };
}

export function requirePlatformOwner(options?: { requireMfaWhenConfigured?: boolean }) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Not authenticated' });
    }
    if (req.user.role !== 'platform_owner') {
      return res.status(403).json({
        success: false,
        error: 'Platform owner authorization required.',
      });
    }
    if (
      options?.requireMfaWhenConfigured &&
      process.env.PLATFORM_OWNER_MFA_REQUIRED === 'true' &&
      !isDemoMode &&
      req.user.authAal !== 'aal2'
    ) {
      return res.status(403).json({
        success: false,
        code: 'MFA_REQUIRED',
        error: 'Multi-factor verification (AAL2) is required for this privileged owner action.',
      });
    }
    return next();
  };
}
