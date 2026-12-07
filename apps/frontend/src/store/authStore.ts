import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface AuthUser {
  id: string;
  email: string;
  role: string;
  canonicalRole?: string;
  schoolId: string;
  fullName: string;
  classLevel?: number;
  mustChangePassword?: boolean;
  isDemo?: boolean;
  isAcademicReviewer?: boolean;
  permissions?: string[];
  assignedSubjects?: string[];
  assignedClasses?: number[];
  memberships?: Array<{
    schoolId: string;
    role: string;
    permissions: string[];
    isActive: boolean;
  }>;
}

interface AuthStore {
  user: AuthUser | null;
  token: string | null;
  refreshToken: string | null;
  school: {
    id: string;
    name: string;
    board: string;
    academicYear?: string;
    strictGroundedMode?: boolean;
    allowedClasses?: number[];
    activeSubjects?: string[];
    dailyQuotaTokens?: number;
  } | null;
  setAuth: (
    user: AuthUser,
    token: string,
    school: AuthStore['school'],
    refreshToken?: string | null
  ) => void;
  setTokens: (token: string, refreshToken?: string | null) => void;
  clearAuth: () => void;
  updateClassLevel: (classLevel: number) => void;
}

export const useAuthStore = create<AuthStore>()(
  persist(
    (set) => ({
      user: null,
      token: null,
      refreshToken: null,
      school: null,
      setAuth: (user, token, school, refreshToken = null) =>
        set({ user, token, school, refreshToken }),
      setTokens: (token, refreshToken) =>
        set((state) => ({
          token,
          refreshToken: refreshToken !== undefined ? refreshToken : state.refreshToken,
        })),
      clearAuth: () => {
        set({ user: null, token: null, refreshToken: null, school: null });
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.removeItem('doubtsolver-auth');
          }
        } catch {
          // Ignore storage errors in restricted environments
        }
      },
      updateClassLevel: (classLevel) =>
        set((state) => ({
          user: state.user ? { ...state.user, classLevel } : null,
        })),
    }),
    {
      name: 'doubtsolver-auth',
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        refreshToken: state.refreshToken,
        school: state.school,
      }),
    }
  )
);
