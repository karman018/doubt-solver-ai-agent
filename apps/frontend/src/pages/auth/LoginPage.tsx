import { useState, useEffect, FormEvent } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { Atom, Eye, EyeOff, AlertCircle, Loader2 } from 'lucide-react';
import { authApi } from '../../services/api';
import { useAuthStore } from '../../store/authStore';

interface RecoveryState {
  accessToken?: string;
  code?: string;
  tokenHash?: string;
  type: 'recovery' | 'invite' | 'signup';
}

export default function LoginPage() {
  const navigate = useNavigate();
  const { user, setAuth } = useAuthStore();
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [fullName, setFullName] = useState('');
  const [classLevel, setClassLevel] = useState<11 | 12>(11);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [recoveryState, setRecoveryState] = useState<RecoveryState | null>(null);
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [isDemoMode, setIsDemoMode] = useState<boolean | null>(null);

  useEffect(() => {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    const hashParams = new URLSearchParams(hash);
    const searchParams = new URLSearchParams(window.location.search);
    const rawType = (hashParams.get('type') || searchParams.get('type') || 'recovery') as
      | 'recovery'
      | 'invite'
      | 'signup';
    const allowedType =
      rawType === 'invite' || rawType === 'signup' || rawType === 'recovery' ? rawType : 'recovery';

    const accessToken = hashParams.get('access_token');
    const code = searchParams.get('code');
    const tokenHash = searchParams.get('token_hash');

    if (accessToken && (hashParams.get('type') === 'recovery' || hashParams.get('type') === 'invite' || hashParams.get('type') === 'signup')) {
      setRecoveryState({ accessToken, type: allowedType });
      window.history.replaceState(null, '', window.location.pathname);
    } else if (code) {
      setRecoveryState({ code, type: allowedType });
      window.history.replaceState(null, '', window.location.pathname);
    } else if (tokenHash) {
      setRecoveryState({ tokenHash, type: allowedType });
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    let active = true;
    authApi
      .mode()
      .then((res) => {
        if (active) setIsDemoMode(Boolean(res.data?.data?.demoMode));
      })
      .catch(() => {
        if (active) setIsDemoMode(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Only auto-redirect logged-in users when NOT completing a recovery/invite confirmation link
  if (user && !recoveryState) {
    const normalizedRole = user.role === 'admin' ? 'school_admin' : user.role;
    if (normalizedRole === 'platform_owner') return <Navigate to="/owner" replace />;
    if (user.role === 'teacher') return <Navigate to="/teacher" replace />;
    if (normalizedRole === 'school_admin') return <Navigate to="/admin" replace />;
    return <Navigate to="/" replace />;
  }

  async function handleRecoverySubmit(e: FormEvent) {
    e.preventDefault();
    if (!recoveryState || recoveryPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const res = await authApi.confirmRecovery({
        accessToken: recoveryState.accessToken,
        code: recoveryState.code,
        tokenHash: recoveryState.tokenHash,
        type: recoveryState.type,
        newPassword: recoveryPassword,
      });
      setNotice(res.data?.message || 'Password updated. You can now sign in.');
      setRecoveryState(null);
      setRecoveryPassword('');
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Could not update password from recovery link.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res =
        authMode === 'signup'
          ? await authApi.signup({ fullName, email, password, classLevel })
          : await authApi.login(email, password);
      const { data } = res.data;
      if (!data?.session?.access_token) {
        setNotice(res.data?.message || 'Account created cleanly. Please sign in.');
        setAuthMode('login');
        return;
      }

      setAuth(
        {
          id: data.user.profile.id,
          email: data.user.email,
          role: data.user.profile.role,
          canonicalRole: data.user.profile.canonicalRole,
          schoolId: data.user.profile.schoolId || data.school?.id,
          fullName: data.user.profile.fullName,
          classLevel: data.user.profile.classLevel,
          mustChangePassword: Boolean(data.user.profile.mustChangePassword),
          isDemo: data.isDemo,
          isAcademicReviewer: Boolean(data.user.profile.isAcademicReviewer),
          permissions: Array.isArray(data.user.profile.permissions) ? data.user.profile.permissions : [],
          assignedSubjects: Array.isArray(data.user.profile.assignedSubjects) ? data.user.profile.assignedSubjects : [],
          assignedClasses: Array.isArray(data.user.profile.assignedClasses) ? data.user.profile.assignedClasses : [],
          memberships: Array.isArray(data.user.profile.memberships) ? data.user.profile.memberships : [],
        },
        data.session.access_token,
        data.school,
        data.session.refresh_token ?? null
      );

      // Role-based redirect
      const role = data.user.profile.role;
      if (role === 'platform_owner') navigate('/owner');
      else if (role === 'teacher') navigate('/teacher');
      else if (role === 'admin' || role === 'school_admin') navigate('/admin');
      else navigate('/');
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Login failed. Please try again.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  function fillDemo(role: 'student' | 'teacher' | 'admin' | 'owner') {
    const accounts = {
      student: { email: 'student@demo.school', password: 'demo1234' },
      teacher: { email: 'teacher@demo.school', password: 'demo1234' },
      admin: { email: 'admin@demo.school', password: 'demo1234' },
      owner: { email: 'owner@demo.platform', password: 'demo1234' },
    };
    setEmail(accounts[role].email);
    setPassword(accounts[role].password);
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-teal-50 flex">
      {/* Left panel — branding */}
      <div className="hidden lg:flex lg:w-1/2 bg-gradient-to-br from-blue-600 to-teal-600 text-white p-12 flex-col justify-between">
        <div>
          <div className="flex items-center gap-3 mb-12">
            <div className="w-10 h-10 bg-white/20 rounded-2xl flex items-center justify-center">
              <Atom size={22} />
            </div>
            <span className="text-xl font-bold">DoubtSolver AI</span>
          </div>

          <h1 className="text-4xl font-bold mb-4 leading-tight">
            Your Personal<br />
            AI Science Tutor
          </h1>
          <p className="text-blue-100 text-lg mb-8">
            Get instant, step-by-step explanations for GSEB Class 11 & 12 Physics, Chemistry, Mathematics, and Biology.
          </p>

          <div className="space-y-4">
            {[
              { icon: '⚛️', text: 'Physics & Chemistry explained simply' },
              { icon: '📐', text: 'Step-by-step numerical solutions' },
              { icon: '🌐', text: 'Ask in English or Gujarati' },
              { icon: '📚', text: 'GSEB/NCERT aligned curriculum' },
            ].map(({ icon, text }) => (
              <div key={text} className="flex items-center gap-3">
                <span className="text-xl">{icon}</span>
                <span className="text-blue-100">{text}</span>
              </div>
            ))}
          </div>
        </div>

        <p className="text-blue-200 text-sm">
          Built for Gujarat schools · Powered by AI · Available 24/7
        </p>
      </div>

      {/* Right panel — login form */}
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md">
          {/* Mobile logo */}
          <div className="lg:hidden flex items-center gap-2 mb-8 justify-center">
            <div className="w-9 h-9 bg-gradient-to-br from-blue-500 to-teal-500 rounded-xl flex items-center justify-center">
              <Atom size={18} className="text-white" />
            </div>
            <span className="text-xl font-bold text-gray-900">DoubtSolver AI</span>
          </div>

          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-8">
            <h2 className="text-2xl font-bold text-gray-900 mb-1">
              {authMode === 'signup' ? 'Create student account' : 'Welcome back'}
            </h2>
            <p className="text-gray-500 text-sm mb-4">
              {authMode === 'signup'
                ? 'Start solving GSEB Class 11 & 12 Science doubts with Gemini'
                : 'Sign in to continue learning'}
            </p>
            {!recoveryState && (
              <div className="grid grid-cols-2 gap-1 p-1 mb-5 bg-gray-100 rounded-xl text-xs font-medium">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setError('');
                  }}
                  className={`py-1.5 rounded-lg transition-colors ${
                    authMode === 'login' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('signup');
                    setError('');
                  }}
                  className={`py-1.5 rounded-lg transition-colors ${
                    authMode === 'signup' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'
                  }`}
                >
                  Student Sign Up
                </button>
              </div>
            )}

            {notice && (
              <div className="mb-4 flex items-start gap-2 bg-green-50 text-green-700 rounded-xl p-3 text-sm">
                <p>{notice}</p>
              </div>
            )}

            {error && (
              <div className="mb-4 flex items-start gap-2 bg-red-50 text-red-700 rounded-xl p-3 text-sm">
                <AlertCircle size={16} className="mt-0.5 flex-shrink-0" />
                <p>{error}</p>
              </div>
            )}

            {recoveryState ? (
              <form onSubmit={handleRecoverySubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    {recoveryState.type === 'invite' || recoveryState.type === 'signup'
                      ? 'Set Account Password (from invite link)'
                      : 'Set New Password (from recovery email)'}
                  </label>
                  <input
                    type="password"
                    value={recoveryPassword}
                    onChange={(e) => setRecoveryPassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    required
                    placeholder="Minimum 8 characters"
                    className="w-full px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex-1 py-2.5 bg-gradient-to-r from-blue-600 to-teal-600 text-white rounded-xl font-medium text-sm disabled:opacity-70"
                  >
                    {loading ? 'Updating...' : 'Update Password'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRecoveryState(null);
                      setRecoveryPassword('');
                    }}
                    className="px-4 py-2.5 bg-gray-100 text-gray-700 rounded-xl text-sm font-medium"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {authMode === 'signup' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">
                      Full Name
                    </label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required
                      minLength={2}
                      placeholder="Your name"
                      className="w-full px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">
                      Class
                    </label>
                    <select
                      value={classLevel}
                      onChange={(e) => setClassLevel(Number(e.target.value) === 12 ? 12 : 11)}
                      className="w-full px-4 py-2.5 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value={11}>Class 11 Science</option>
                      <option value={12}>Class 12 Science</option>
                    </select>
                  </div>
                </>
              )}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  {authMode === 'signup' ? 'Email Address' : 'Email or School Login ID'}
                </label>
                <input
                  type={authMode === 'signup' ? 'email' : 'text'}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  required
                  placeholder={authMode === 'signup' ? 'student@example.com' : 'you@school.edu or school login ID'}
                  className="w-full px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all placeholder-gray-400"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-sm font-medium text-gray-700">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowForgotHelp((v) => !v)}
                    className="text-xs text-blue-600 hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                    minLength={authMode === 'signup' ? 8 : 6}
                    required
                    placeholder="••••••••"
                    className="w-full px-4 py-2.5 pr-11 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all placeholder-gray-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              {showForgotHelp && (
                <div className="p-3 bg-amber-50 border border-amber-100 rounded-xl text-xs text-amber-800">
                  Self-service password reset emails are not enabled until your school connects custom SMTP in Supabase Auth. Ask your school administrator to set a temporary password via <strong>Admin Dashboard &rarr; Set / Reset Password</strong>.
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 bg-gradient-to-r from-blue-600 to-teal-600 text-white rounded-xl font-medium text-sm hover:from-blue-700 hover:to-teal-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-all disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    {authMode === 'signup' ? 'Creating account...' : 'Signing in...'}
                  </>
                ) : (
                  authMode === 'signup' ? 'Create Account' : 'Sign In'
                )}
              </button>
            </form>
            )}

            {/* Demo credentials (hidden unless backend explicitly reports demoMode === true) */}
            {isDemoMode === true ? (
              <div className="mt-6 p-4 bg-amber-50 rounded-xl border border-amber-100">
                <p className="text-xs font-semibold text-amber-800 mb-2">
                  🎯 Demo Mode — Try instantly:
                </p>
                <div className="flex gap-2 flex-wrap">
                  {(['student', 'teacher', 'admin', 'owner'] as const).map((role) => (
                    <button
                      key={role}
                      type="button"
                      onClick={() => fillDemo(role)}
                      className="text-xs px-3 py-1.5 bg-white border border-amber-200 rounded-lg text-amber-700 hover:bg-amber-100 transition-colors capitalize font-medium"
                    >
                      {role === 'owner' ? 'Platform Owner' : role}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-amber-600 mt-2">Password: demo1234</p>
              </div>
            ) : (
              <div className="mt-6 p-3.5 bg-blue-50 rounded-xl border border-blue-100 text-xs text-blue-800">
                Connected to live Supabase Auth. Sign in with your school email and password (students and teachers are provisioned from the Admin Dashboard).
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
