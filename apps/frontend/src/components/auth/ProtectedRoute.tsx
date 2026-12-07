import { FormEvent, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { AlertCircle, KeyRound, Loader2 } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { authApi } from '../../services/api';

interface Props {
  children: React.ReactNode;
  allowedRoles: string[];
}

export default function ProtectedRoute({ children, allowedRoles }: Props) {
  const { user, token, clearAuth, setAuth, refreshToken } = useAuthStore();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  useEffect(() => {
    if (!token) return;
    let active = true;
    authApi
      .me()
      .then((res) => {
        if (!active) return;
        const me = res.data?.data;
        if (!me) return;
        if (me.isActive === false) {
          clearAuth();
          return;
        }
        setAuth(
          {
            id: me.id,
            email: me.email || user?.email || '',
            role: me.role,
            canonicalRole: me.canonicalRole || user?.canonicalRole,
            schoolId: me.schoolId,
            fullName: me.fullName,
            classLevel: me.classLevel ?? user?.classLevel,
            mustChangePassword: Boolean(me.mustChangePassword),
            isDemo: Boolean(me.isDemo),
            isAcademicReviewer: Boolean(me.isAcademicReviewer),
            permissions: Array.isArray(me.permissions) ? me.permissions : user?.permissions,
            assignedSubjects: Array.isArray(me.assignedSubjects) ? me.assignedSubjects : user?.assignedSubjects,
            assignedClasses: Array.isArray(me.assignedClasses) ? me.assignedClasses : user?.assignedClasses,
            memberships: Array.isArray(me.memberships) ? me.memberships : user?.memberships,
          },
          token,
          me.school || useAuthStore.getState().school,
          refreshToken
        );
      })
      .catch(() => {
        // 401/403 already handled cleanly by Axios response interceptor
      });
    return () => {
      active = false;
    };
  }, [token]); // validate once per session token change

  if (!user || !token) {
    return <Navigate to="/login" replace />;
  }

  const normalizedRole = user.role === 'admin' ? 'school_admin' : user.role;
  const isRoleAllowed = allowedRoles.some((allowed) => {
    const normAllowed = allowed === 'admin' ? 'school_admin' : allowed;
    return normAllowed === normalizedRole || allowed === user.role;
  });

  if (!isRoleAllowed) {
    // Redirect to appropriate dashboard
    if (normalizedRole === 'platform_owner') return <Navigate to="/owner" replace />;
    if (user.role === 'teacher') return <Navigate to="/teacher" replace />;
    if (normalizedRole === 'school_admin') return <Navigate to="/admin" replace />;
    return <Navigate to="/" replace />;
  }

  if (user.mustChangePassword) {
    async function handleForcePasswordChange(e: FormEvent) {
      e.preventDefault();
      if (newPassword.length < 8) {
        setPwError('New password must be at least 8 characters.');
        return;
      }
      if (newPassword !== confirmPassword) {
        setPwError('New passwords do not match.');
        return;
      }
      setPwError('');
      setSavingPw(true);
      try {
        await authApi.changePassword(currentPassword, newPassword);
        setAuth(
          { ...user!, mustChangePassword: false },
          token!,
          useAuthStore.getState().school,
          refreshToken
        );
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      } catch (err: unknown) {
        const msg =
          (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
          'Could not update password.';
        setPwError(msg);
      } finally {
        setSavingPw(false);
      }
    }

    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-2xl border border-gray-200 shadow-sm p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <KeyRound size={18} />
            </div>
            <div>
              <h1 className="text-base font-bold text-gray-900">Change Your Temporary Password</h1>
              <p className="text-xs text-gray-500">
                First-login security check for {user.fullName}
              </p>
            </div>
          </div>

          {pwError && (
            <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
              <AlertCircle size={14} className="mt-0.5 flex-shrink-0" />
              <span>{pwError}</span>
            </div>
          )}

          <form onSubmit={handleForcePasswordChange} className="space-y-3 text-xs">
            <div>
              <label className="block font-medium text-gray-700 mb-1">Temporary Password</label>
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                className="w-full px-3 py-2 border border-gray-200 rounded-xl"
              />
            </div>
            <div>
              <label className="block font-medium text-gray-700 mb-1">New Personal Password (min 8 chars)</label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                minLength={8}
                required
                className="w-full px-3 py-2 border border-gray-200 rounded-xl"
              />
            </div>
            <div>
              <label className="block font-medium text-gray-700 mb-1">Confirm New Password</label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                minLength={8}
                required
                className="w-full px-3 py-2 border border-gray-200 rounded-xl"
              />
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="submit"
                disabled={savingPw}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 disabled:opacity-60"
              >
                {savingPw && <Loader2 size={14} className="animate-spin" />}
                Save Password &amp; Continue
              </button>
              <button
                type="button"
                onClick={() => clearAuth()}
                className="px-3 py-2.5 bg-gray-100 text-gray-700 rounded-xl font-medium"
              >
                Sign out
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
