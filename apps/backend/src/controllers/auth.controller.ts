import crypto from 'node:crypto';
import { Request, Response } from 'express';
import { normalizeCanonicalRole } from '@doubtsolver/shared';
import { supabase, isDemoMode, createSupabasePublicClient } from '../db/client';
import {
  DEMO_STUDENT,
  DEMO_TEACHER,
  DEMO_ADMIN,
  DEMO_PLATFORM_OWNER,
  DEMO_SCHOOL,
  demoStore,
} from '../demo/data';
import { mapProfileRow, mapSchoolRow } from '../db/mappers';
import { recordAuditLog } from '../services/audit.service';
import {
  markTokenIssuedOnLogin,
  revokeAccessToken,
  revokeUserTokensIssuedBefore,
} from '../services/token-revocation.service';

function extractJwtAmrMethods(token: string): string[] {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return [];
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      amr?: Array<string | { method?: string }>;
    };
    if (!Array.isArray(payload.amr)) return [];
    return payload.amr
      .map((entry) => (typeof entry === 'string' ? entry : entry?.method || ''))
      .filter(Boolean)
      .map((m) => m.toLowerCase());
  } catch {
    return [];
  }
}

export async function login(req: Request, res: Response) {
  const { email, identifier, password } = req.body as {
    email?: string;
    identifier?: string;
    password: string;
  };
  const rawLogin = (email || identifier || '').trim().toLowerCase();

  // ── Demo mode login (strictly disabled in production) ──────────────────────
  if (isDemoMode) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(503).json({
        success: false,
        error: 'Demo authentication is disabled in production. Configure Supabase credentials.',
      });
    }

    const demoAccounts: Record<string, typeof DEMO_STUDENT & { token: string }> = {
      'student@demo.school': { ...DEMO_STUDENT, token: 'demo-student-token-001' },
      'teacher@demo.school': { ...DEMO_TEACHER, token: 'demo-teacher-token-001' },
      'admin@demo.school': { ...DEMO_ADMIN, token: 'demo-admin-token-001' },
      'owner@demo.platform': { ...DEMO_PLATFORM_OWNER, token: 'demo-owner-token-001' },
    };

    const account = demoAccounts[rawLogin];
    if (account && password === 'demo1234') {
      const storeEntry = demoStore.users.find((u) => u.id === account.id);
      if (storeEntry && !storeEntry.isActive) {
        return res.status(403).json({ success: false, error: 'Account has been deactivated' });
      }
      if (account.role === 'platform_owner' && !demoStore.platformOwnerIds.has(account.id)) {
        return res.status(403).json({ success: false, error: 'Platform owner access is not authorized' });
      }
      const activeRole = storeEntry?.role || account.role;
      const activeSchoolId = storeEntry?.schoolId || account.schoolId;
      const activeSchool =
        demoStore.schools.find((s) => s.id === activeSchoolId) || {
          ...DEMO_SCHOOL,
          ...demoStore.schoolSettings,
        };
      const { token, ...profile } = account;
      const mergedProfile = storeEntry
        ? {
            ...profile,
            role: activeRole,
            canonicalRole: normalizeCanonicalRole(activeRole),
            schoolId: activeSchoolId,
            classLevel: storeEntry.classLevel,
            isActive: storeEntry.isActive,
            isAcademicReviewer: Boolean(storeEntry.isAcademicReviewer),
            permissions: storeEntry.permissions || [],
            assignedSubjects: storeEntry.assignedSubjects,
            assignedClasses: storeEntry.assignedClasses,
            mustChangePassword: Boolean(storeEntry.mustChangePassword),
          }
        : {
            ...profile,
            canonicalRole: normalizeCanonicalRole(account.role),
          };
      markTokenIssuedOnLogin(token);
      return res.json({
        success: true,
        data: {
          isDemo: true,
          session: { access_token: token, refresh_token: null, expires_at: null },
          user: { id: profile.id, email: rawLogin, profile: mergedProfile },
          school: activeSchool,
        },
        message: '⚠️ Demo mode: This is simulated data. Configure Supabase credentials for real authentication.',
      });
    }

    // Also allow dynamically imported / provisioned demo accounts by email, loginIdentifier, or unique admissionNumber
    const matchedDynamic = demoStore.users.find(
      (u) =>
        u.email.toLowerCase() === rawLogin ||
        u.loginIdentifier?.toLowerCase() === rawLogin ||
        u.admissionNumber?.toLowerCase() === rawLogin
    );
    if (matchedDynamic) {
      const expectedPwd = demoStore.demoPasswords.get(matchedDynamic.id);
      if (expectedPwd && expectedPwd === password) {
        if (!matchedDynamic.isActive) {
          return res.status(403).json({ success: false, error: 'Account has been deactivated' });
        }
        const matchedSchool =
          demoStore.schools.find((s) => s.id === matchedDynamic.schoolId) || {
            ...DEMO_SCHOOL,
            ...demoStore.schoolSettings,
          };
        const memberships = demoStore.schoolMemberships.filter(
          (m) => m.userId === matchedDynamic.id && m.isActive
        );
        const dynamicToken = `demo-user:${matchedDynamic.id}`;
        markTokenIssuedOnLogin(dynamicToken);
        return res.json({
          success: true,
          data: {
            isDemo: true,
            session: { access_token: dynamicToken, refresh_token: null, expires_at: null },
            user: {
              id: matchedDynamic.id,
              email: matchedDynamic.email,
              profile: {
                ...matchedDynamic,
                canonicalRole: normalizeCanonicalRole(matchedDynamic.role),
                memberships,
              },
            },
            school: matchedSchool,
          },
          message: '⚠️ Demo mode login succeeded.',
        });
      }
    }

    return res.status(401).json({
      success: false,
      error:
        'Invalid credentials. Demo accounts: student@demo.school / teacher@demo.school / admin@demo.school (demo1234).',
    });
  }

  // ── Real Supabase authentication ───────────────────────────────────────────
  try {
    const publicClient = createSupabasePublicClient();
    if (!publicClient) {
      return res.status(503).json({
        success: false,
        error: 'Supabase publishable/anon key is not configured on the backend',
      });
    }

    let resolvedEmail = rawLogin;
    if (!rawLogin.includes('@')) {
      const { data: byLoginId } = await supabase!
        .from('profiles')
        .select('email, school_id')
        .ilike('login_identifier', rawLogin)
        .limit(2);

      if (byLoginId && byLoginId.length === 1 && byLoginId[0]!.email) {
        resolvedEmail = (byLoginId[0]!.email as string).toLowerCase();
      } else {
        const { data: byAdm } = await supabase!
          .from('profiles')
          .select('email, school_id')
          .ilike('admission_number', rawLogin)
          .limit(2);

        if (byAdm && byAdm.length > 1) {
          return res.status(400).json({
            success: false,
            error:
              'Multiple schools share that admission number. Sign in with your school-issued Login ID or email.',
          });
        }
        if (byAdm && byAdm.length === 1 && byAdm[0]!.email) {
          resolvedEmail = (byAdm[0]!.email as string).toLowerCase();
        } else {
          return res.status(401).json({ success: false, error: 'Invalid login ID or password' });
        }
      }
    }

    const { data, error } = await publicClient.auth.signInWithPassword({
      email: resolvedEmail,
      password,
    });

    if (error || !data.user) {
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }

    const { data: profile, error: profileError } = await supabase!
      .from('profiles')
      .select('*, student_profiles(*)')
      .eq('id', data.user.id)
      .single();

    if (profileError || !profile) {
      return res.status(404).json({ success: false, error: 'User profile not found' });
    }

    if (!profile.is_active) {
      return res.status(403).json({ success: false, error: 'Account has been deactivated' });
    }

    const { data: school } = await supabase!
      .from('schools')
      .select('*')
      .eq('id', profile.school_id)
      .single();

    let memberships: Array<{ schoolId: string; role: string; permissions: string[]; isActive: boolean }> = [];
    try {
      const { data: memRows } = await supabase!
        .from('school_memberships')
        .select('school_id, role, permissions, is_active')
        .eq('user_id', data.user.id)
        .eq('is_active', true);
      memberships = (memRows || []).map((m: Record<string, unknown>) => ({
        schoolId: String(m.school_id),
        role: String(m.role),
        permissions: Array.isArray(m.permissions) ? (m.permissions as string[]) : [],
        isActive: Boolean(m.is_active),
      }));
    } catch { /* Graceful pre-011 fallback */ }

    const mappedProfile = mapProfileRow(profile as Record<string, unknown>);
    if (data.session?.access_token) {
      markTokenIssuedOnLogin(data.session.access_token);
    }

    return res.json({
      success: true,
      data: {
        session: {
          access_token: data.session?.access_token,
          refresh_token: data.session?.refresh_token,
          expires_at: data.session?.expires_at,
        },
        user: {
          id: data.user.id,
          email: data.user.email,
          profile: {
            ...mappedProfile,
            canonicalRole: normalizeCanonicalRole(String(mappedProfile.role)),
            memberships,
          },
        },
        school: school ? mapSchoolRow(school as Record<string, unknown>) : null,
      },
    });
  } catch (err) {
    console.error('[Auth login]', err);
    return res.status(500).json({ success: false, error: 'Login failed' });
  }
}

export async function refreshSession(req: Request, res: Response) {
  const { refreshToken } = req.body as { refreshToken?: string };
  if (isDemoMode) {
    return res.status(400).json({
      success: false,
      error: 'Session refresh is only applicable with live Supabase authentication.',
    });
  }
  if (!refreshToken) {
    return res.status(400).json({ success: false, error: 'refreshToken is required' });
  }
  try {
    const publicClient = createSupabasePublicClient();
    if (!publicClient) {
      return res.status(503).json({
        success: false,
        error: 'Supabase publishable/anon key is not configured on the backend',
      });
    }
    const { data, error } = await publicClient.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session || !data.user) {
      return res.status(401).json({ success: false, error: 'Invalid or expired refresh token' });
    }

    const { data: profile } = await supabase!
      .from('profiles')
      .select('is_active')
      .eq('id', data.user.id)
      .maybeSingle();
    if (!profile || !profile.is_active) {
      return res.status(403).json({ success: false, error: 'Account has been deactivated' });
    }

    return res.json({
      success: true,
      data: {
        session: {
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
          expires_at: data.session.expires_at,
        },
      },
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to refresh session' });
  }
}

export async function logout(req: Request, res: Response) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : undefined;

  if (token) {
    revokeAccessToken(token);
  }

  if (isDemoMode) {
    return res.json({ success: true, message: 'Logged out (demo mode)' });
  }

  try {
    if (token && supabase) {
      await supabase.auth.admin.signOut(token, 'global').catch(() => undefined);
    }
    const publicClient = createSupabasePublicClient(token);
    if (publicClient) {
      await publicClient.auth.signOut().catch(() => undefined);
    }
    return res.json({ success: true, message: 'Logged out successfully' });
  } catch (err) {
    console.warn('[Auth logout]', err instanceof Error ? err.message : 'Sign-out warning');
    return res.json({ success: true, message: 'Logged out' });
  }
}

export async function getMe(req: Request, res: Response) {
  if (isDemoMode) {
    const managed = demoStore.users.find((u) => u.id === req.user!.id);
    const activeSchoolId = managed?.schoolId || req.user!.schoolId;
    const activeSchool =
      demoStore.schools.find((s) => s.id === activeSchoolId) || {
        ...DEMO_SCHOOL,
        ...demoStore.schoolSettings,
      };
    const memberships = demoStore.schoolMemberships.filter(
      (m) => m.userId === req.user!.id && m.isActive
    );
    const profile = managed
      ? {
          id: managed.id,
          schoolId: managed.schoolId,
          role: managed.role,
          canonicalRole: normalizeCanonicalRole(managed.role),
          fullName: managed.fullName,
          email: managed.email,
          isActive: managed.isActive,
          isAcademicReviewer: Boolean(managed.isAcademicReviewer),
          permissions: managed.permissions || [],
          assignedSubjects: managed.assignedSubjects,
          assignedClasses: managed.assignedClasses,
          classLevel: managed.classLevel,
          loginIdentifier: managed.loginIdentifier,
          admissionNumber: managed.admissionNumber,
          mustChangePassword: Boolean(managed.mustChangePassword),
          memberships,
          school: activeSchool,
        }
      : {
          ...req.user,
          canonicalRole: normalizeCanonicalRole(req.user!.role),
          isActive: true,
          memberships,
          school: activeSchool,
        };

    return res.json({ success: true, data: { ...profile, isDemo: true } });
  }

  try {
    const { data: profile, error } = await supabase!
      .from('profiles')
      .select('*, student_profiles(*), schools(*)')
      .eq('id', req.user!.id)
      .single();

    if (error || !profile) {
      return res.status(404).json({ success: false, error: 'Profile not found' });
    }

    const mapped = mapProfileRow(profile as Record<string, unknown>);
    const schoolRaw = (profile as Record<string, unknown>).schools as Record<string, unknown> | null;
    let memberships: Array<{ schoolId: string; role: string; permissions: string[]; isActive: boolean }> = [];
    try {
      const { data: memRows } = await supabase!
        .from('school_memberships')
        .select('school_id, role, permissions, is_active')
        .eq('user_id', req.user!.id)
        .eq('is_active', true);
      memberships = (memRows || []).map((m: Record<string, unknown>) => ({
        schoolId: String(m.school_id),
        role: String(m.role),
        permissions: Array.isArray(m.permissions) ? (m.permissions as string[]) : [],
        isActive: Boolean(m.is_active),
      }));
    } catch { /* Pre-011 fallback */ }

    return res.json({
      success: true,
      data: {
        ...mapped,
        canonicalRole: normalizeCanonicalRole(String(mapped.role)),
        email: req.user!.email,
        authAal: req.user!.authAal,
        memberships,
        school: schoolRaw ? mapSchoolRow(schoolRaw) : null,
      },
    });
  } catch (err) {
    console.error('[Auth me]', err);
    return res.status(500).json({ success: false, error: 'Failed to fetch profile' });
  }
}

export async function updateMe(req: Request, res: Response) {
  const { classLevel, languagePreference } = req.body as {
    classLevel?: 11 | 12;
    languagePreference?: 'auto' | 'english' | 'gujarati' | 'hindi';
  };
  const userId = req.user!.id;

  if (isDemoMode) {
    const managed = demoStore.users.find((u) => u.id === userId);
    if (managed && req.user!.role === 'student' && classLevel !== undefined) {
      managed.classLevel = classLevel;
    }
    return res.json({
      success: true,
      data: {
        id: userId,
        classLevel: managed?.classLevel ?? classLevel,
        languagePreference: languagePreference ?? 'auto',
      },
    });
  }

  try {
    if (languagePreference !== undefined) {
      const { error: prefErr } = await supabase!
        .from('profiles')
        .update({ language_preference: languagePreference })
        .eq('id', userId);
      if (prefErr) throw prefErr;
    }

    if (req.user!.role === 'student' && classLevel !== undefined) {
      const { error: spErr } = await supabase!
        .from('student_profiles')
        .upsert({ id: userId, class_level: classLevel }, { onConflict: 'id' });
      if (spErr) throw spErr;
    }

    return res.json({
      success: true,
      data: {
        id: userId,
        ...(classLevel !== undefined ? { classLevel } : {}),
        ...(languagePreference !== undefined ? { languagePreference } : {}),
      },
    });
  } catch (err) {
    console.error('[Auth updateMe]', err);
    return res.status(500).json({ success: false, error: 'Failed to update profile preferences' });
  }
}

export function getAuthMode(_req: Request, res: Response) {
  return res.json({
    success: true,
    data: {
      demoMode: isDemoMode && process.env.NODE_ENV !== 'production',
    },
  });
}

export async function confirmRecoveryPassword(req: Request, res: Response) {
  const { accessToken, code, tokenHash, type = 'recovery', newPassword } = req.body as {
    accessToken?: string;
    code?: string;
    tokenHash?: string;
    type?: 'recovery' | 'invite' | 'signup';
    newPassword: string;
  };

  if (isDemoMode) {
    return res.status(400).json({
      success: false,
      error: 'Recovery link confirmation is only available with live Supabase authentication.',
    });
  }

  try {
    const publicClient = createSupabasePublicClient();
    if (!publicClient) {
      return res.status(503).json({
        success: false,
        error: 'Supabase publishable key is not configured on the backend',
      });
    }

    let userId: string | undefined;

    if (tokenHash) {
      const { data: otpData, error: otpErr } = await publicClient.auth.verifyOtp({
        token_hash: tokenHash,
        type,
      });
      if (otpErr || !otpData.user) {
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired recovery link. Ask your administrator for a new reset.',
        });
      }
      userId = otpData.user.id;
    } else if (code) {
      const { data: exchData, error: exchErr } = await publicClient.auth.exchangeCodeForSession(code);
      if (exchErr || !exchData.user) {
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired recovery authorization code.',
        });
      }
      userId = exchData.user.id;
    } else if (accessToken) {
      const {
        data: { user },
        error,
      } = await publicClient.auth.getUser(accessToken);

      if (error || !user) {
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired recovery link. Ask your administrator for a new reset.',
        });
      }

      // P1 security fix: refuse ordinary login session JWTs unless JWT AMR includes recovery/otp
      const amrMethods = extractJwtAmrMethods(accessToken);
      const isRecoveryAmr =
        amrMethods.includes('recovery') || amrMethods.includes('otp') || amrMethods.includes('invite');
      if (!isRecoveryAmr) {
        return res.status(403).json({
          success: false,
          error: 'Recovery confirmation requires a valid password recovery or invitation link.',
        });
      }
      userId = user.id;
    }

    if (!userId) {
      return res.status(400).json({
        success: false,
        error: 'Missing recovery token or verification code.',
      });
    }

    const { data: profile } = await supabase!
      .from('profiles')
      .select('id, school_id, role, is_active')
      .eq('id', userId)
      .maybeSingle();

    if (!profile || !profile.is_active) {
      return res.status(403).json({
        success: false,
        error: 'Account is missing or has been deactivated.',
      });
    }

    const { error: updateErr } = await supabase!.auth.admin.updateUserById(userId, {
      password: newPassword,
      email_confirm: true,
    });
    if (updateErr) {
      return res.status(400).json({ success: false, error: updateErr.message });
    }

    revokeUserTokensIssuedBefore(userId);

    await recordAuditLog({
      schoolId: profile.school_id as string,
      actorId: userId,
      actorRole: profile.role as string,
      action: 'user.password_recovered',
      targetType: 'user',
      targetId: userId,
    });

    return res.json({
      success: true,
      message: 'Password updated successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    console.error('[Auth recovery confirm]', err);
    return res.status(500).json({ success: false, error: 'Failed to update password' });
  }
}

export async function changePassword(req: Request, res: Response) {
  const { currentPassword, newPassword } = req.body as {
    currentPassword: string;
    newPassword: string;
  };
  const userId = req.user!.id;
  const schoolId = req.user!.schoolId;

  if (isDemoMode) {
    const managed = demoStore.users.find((u) => u.id === userId && u.schoolId === schoolId);
    const storedPwd = demoStore.demoPasswords.get(userId) || 'demo1234';
    if (storedPwd !== currentPassword) {
      return res.status(401).json({ success: false, error: 'Current password is incorrect.' });
    }
    demoStore.demoPasswords.set(userId, newPassword);
    if (managed) {
      managed.mustChangePassword = false;
      managed.credentialVersion = (managed.credentialVersion || 1) + 1;
    }
    await recordAuditLog({
      schoolId,
      actorId: userId,
      actorRole: req.user!.role,
      action: 'user.password_changed',
      targetType: 'user',
      targetId: userId,
    });
    return res.json({
      success: true,
      data: { mustChangePassword: false },
      message: 'Password updated successfully.',
    });
  }

  try {
    const publicClient = createSupabasePublicClient();
    if (!publicClient) {
      return res.status(503).json({
        success: false,
        error: 'Supabase publishable key is not configured on the backend',
      });
    }

    const { data: verifySignIn, error: verifyErr } = await publicClient.auth.signInWithPassword({
      email: req.user!.email,
      password: currentPassword,
    });
    if (verifyErr || !verifySignIn.user || verifySignIn.user.id !== userId) {
      return res.status(401).json({ success: false, error: 'Current password is incorrect.' });
    }

    const { error: updErr } = await supabase!.auth.admin.updateUserById(userId, {
      password: newPassword,
      email_confirm: true,
    });
    if (updErr) {
      return res.status(400).json({ success: false, error: updErr.message });
    }

    await supabase!
      .from('profiles')
      .update({ must_change_password: false })
      .eq('id', userId)
      .eq('school_id', schoolId);

    revokeUserTokensIssuedBefore(userId);
    const activeToken = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : undefined;
    if (activeToken) {
      markTokenIssuedOnLogin(activeToken);
    }

    await recordAuditLog({
      schoolId,
      actorId: userId,
      actorRole: req.user!.role,
      action: 'user.password_changed',
      targetType: 'user',
      targetId: userId,
    });

    return res.json({
      success: true,
      data: { mustChangePassword: false },
      message: 'Password updated successfully.',
    });
  } catch (err) {
    console.error('[Auth changePassword]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to change password' });
  }
}

export async function switchSchoolContext(req: Request, res: Response) {
  const { schoolId } = req.body as { schoolId: string };
  const userId = req.user!.id;

  if (req.user!.role === 'platform_owner') {
    return res.status(400).json({
      success: false,
      error: 'Platform owner manages all schools directly from the Platform Owner portal.',
    });
  }

  if (isDemoMode) {
    const membership = demoStore.schoolMemberships.find(
      (m) => m.userId === userId && m.schoolId === schoolId && m.isActive
    );
    const managed = demoStore.users.find((u) => u.id === userId);
    if (!membership || !managed) {
      return res.status(403).json({
        success: false,
        error: 'You do not have an active authorized membership in the target school.',
      });
    }
    const targetSchool = demoStore.schools.find((s) => s.id === schoolId);
    if (!targetSchool || targetSchool.status === 'suspended') {
      return res.status(403).json({
        success: false,
        error: 'Target school is unavailable or suspended.',
      });
    }
    managed.schoolId = schoolId;
    managed.role = membership.role;
    managed.permissions = membership.permissions;
    managed.isAcademicReviewer = membership.permissions.includes('academic_reviewer');
    await recordAuditLog({
      schoolId,
      actorId: userId,
      actorRole: membership.role,
      action: 'auth.school_context_switched',
      targetType: 'school',
      targetId: schoolId,
    });
    return res.json({
      success: true,
      data: {
        schoolId,
        role: managed.role,
        canonicalRole: normalizeCanonicalRole(managed.role),
        permissions: managed.permissions,
        school: targetSchool,
      },
    });
  }

  try {
    const { data: membership, error: memErr } = await supabase!
      .from('school_memberships')
      .select('school_id, role, permissions, is_active')
      .eq('user_id', userId)
      .eq('school_id', schoolId)
      .eq('is_active', true)
      .maybeSingle();

    if (memErr || !membership) {
      return res.status(403).json({
        success: false,
        error: 'You do not have an active authorized membership in the target school.',
      });
    }

    const { data: targetSchool } = await supabase!
      .from('schools')
      .select('*')
      .eq('id', schoolId)
      .maybeSingle();
    if (!targetSchool || targetSchool.status === 'suspended') {
      return res.status(403).json({
        success: false,
        error: 'Target school is unavailable or suspended.',
      });
    }

    const perms = Array.isArray(membership.permissions)
      ? (membership.permissions as string[])
      : [];
    const { error: updErr } = await supabase!
      .from('profiles')
      .update({
        school_id: schoolId,
        role: String(membership.role),
        permissions: perms,
        is_academic_reviewer: perms.includes('academic_reviewer'),
      })
      .eq('id', userId);
    if (updErr) throw updErr;

    await recordAuditLog({
      schoolId,
      actorId: userId,
      actorRole: String(membership.role),
      action: 'auth.school_context_switched',
      targetType: 'school',
      targetId: schoolId,
    });

    return res.json({
      success: true,
      data: {
        schoolId,
        role: membership.role,
        canonicalRole: normalizeCanonicalRole(String(membership.role)),
        permissions: perms,
        school: mapSchoolRow(targetSchool as Record<string, unknown>),
      },
    });
  } catch (err) {
    console.error('[Auth switchSchoolContext]', err instanceof Error ? err.message : 'Error');
    return res.status(500).json({ success: false, error: 'Failed to switch school context' });
  }
}

export async function signup(req: Request, res: Response) {
  if ((process.env.ALLOW_PUBLIC_SIGNUP || 'true').toLowerCase() === 'false') {
    return res.status(403).json({
      success: false,
      error: 'Public student signup is disabled on this deployment.',
    });
  }

  const { fullName, email, password, classLevel = 11 } = req.body as {
    fullName: string;
    email: string;
    password: string;
    classLevel?: 11 | 12;
  };
  const normalizedEmail = email.trim().toLowerCase();
  const safeClass: 11 | 12 = classLevel === 12 ? 12 : 11;

  if (isDemoMode) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(503).json({
        success: false,
        error: 'Demo signup is disabled in production. Configure Supabase credentials.',
      });
    }
    const exists = demoStore.users.some((u) => u.email.toLowerCase() === normalizedEmail);
    if (exists) {
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }
    const newId = `demo-stu-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const newUser = {
      id: newId,
      email: normalizedEmail,
      fullName: fullName.trim(),
      role: 'student' as const,
      schoolId: DEMO_SCHOOL.id,
      classLevel: safeClass,
      languagePreference: 'auto' as const,
      isActive: true,
      mustChangePassword: false,
      createdAt: nowIso,
    };
    demoStore.users.push(newUser);
    demoStore.demoPasswords.set(newId, password);
    const token = `demo-user:${newId}`;
    markTokenIssuedOnLogin(token);

    return res.status(201).json({
      success: true,
      data: {
        isDemo: true,
        session: { access_token: token, refresh_token: null, expires_at: null },
        user: {
          id: newId,
          email: normalizedEmail,
          profile: {
            ...newUser,
            canonicalRole: normalizeCanonicalRole('student'),
            memberships: [],
          },
        },
        school: { ...DEMO_SCHOOL, ...demoStore.schoolSettings },
      },
      message: 'Student account created cleanly in Demo Mode.',
    });
  }

  try {
    const publicClient = createSupabasePublicClient();
    if (!publicClient || !supabase) {
      return res.status(503).json({
        success: false,
        error: 'Supabase authentication is not configured on the backend.',
      });
    }

    const { data: existingProfile } = await supabase
      .from('profiles')
      .select('id')
      .ilike('email', normalizedEmail)
      .maybeSingle();
    if (existingProfile) {
      return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
    }

    let { data: defaultSchool } = await supabase
      .from('schools')
      .select('*')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!defaultSchool) {
      const { data: createdSchool, error: sErr } = await supabase
        .from('schools')
        .insert({ name: 'DoubtSolver Academic Workspace', board: 'GSEB', medium: 'English', status: 'active' })
        .select('*')
        .single();
      if (sErr || !createdSchool) throw sErr || new Error('Failed to create default academic workspace');
      defaultSchool = createdSchool;
    }

    const { data: authCreated, error: createErr } = await supabase.auth.admin.createUser({
      email: normalizedEmail,
      password,
      email_confirm: true,
    });
    if (createErr || !authCreated.user) {
      const msg = createErr?.message || 'Unable to create user account.';
      const status = /already/i.test(msg) ? 409 : 400;
      return res.status(status).json({ success: false, error: msg });
    }

    const userId = authCreated.user.id;
    const schoolId = String(defaultSchool.id);
    const { error: profErr } = await supabase.from('profiles').insert({
      id: userId,
      school_id: schoolId,
      role: 'student',
      full_name: fullName.trim(),
      email: normalizedEmail,
      language_preference: 'auto',
      is_active: true,
      must_change_password: false,
    });
    if (profErr) throw profErr;

    await supabase.from('student_profiles').insert({
      id: userId,
      class_level: safeClass,
    });

    const { data: signedIn, error: signErr } = await publicClient.auth.signInWithPassword({
      email: normalizedEmail,
      password,
    });
    if (signErr || !signedIn.session) {
      return res.status(201).json({
        success: true,
        message: 'Account created cleanly. Please sign in with your email and password.',
      });
    }

    markTokenIssuedOnLogin(signedIn.session.access_token);
    return res.status(201).json({
      success: true,
      data: {
        isDemo: false,
        session: {
          access_token: signedIn.session.access_token,
          refresh_token: signedIn.session.refresh_token,
          expires_at: signedIn.session.expires_at ?? null,
        },
        user: {
          id: userId,
          email: normalizedEmail,
          profile: {
            id: userId,
            email: normalizedEmail,
            schoolId,
            role: 'student',
            canonicalRole: normalizeCanonicalRole('student'),
            fullName: fullName.trim(),
            classLevel: safeClass,
            languagePreference: 'auto',
            isActive: true,
            mustChangePassword: false,
            memberships: [],
          },
        },
        school: mapSchoolRow(defaultSchool as Record<string, unknown>),
      },
    });
  } catch (err) {
    console.error('[Auth signup]', err instanceof Error ? err.message : 'Signup error');
    return res.status(500).json({ success: false, error: 'Failed to register student account.' });
  }
}
