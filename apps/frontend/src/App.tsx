import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import LoginPage from './pages/auth/LoginPage';
import DashboardPage from './pages/student/DashboardPage';
import ChatPage from './pages/student/ChatPage';
import HistoryPage from './pages/student/HistoryPage';
import SavedPage from './pages/student/SavedPage';
import PracticePage from './pages/student/PracticePage';
import TeacherDashboard from './pages/teacher/TeacherDashboard';
import AdminDashboard from './pages/admin/AdminDashboard';
import PlatformOwnerDashboard from './pages/owner/PlatformOwnerDashboard';
import ProtectedRoute from './components/auth/ProtectedRoute';
import AppShell from './components/layout/AppShell';

function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public routes */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/reset-password" element={<LoginPage />} />
        <Route path="/auth/callback" element={<LoginPage />} />

        {/* Student routes */}
        <Route
          path="/"
          element={
            <ProtectedRoute allowedRoles={['student']}>
              <AppShell>
                <DashboardPage />
              </AppShell>
            </ProtectedRoute>
          }
        />
        <Route
          path="/chat/:conversationId"
          element={
            <ProtectedRoute allowedRoles={['student']}>
              <AppShell>
                <ChatPage />
              </AppShell>
            </ProtectedRoute>
          }
        />
        <Route
          path="/chat/new"
          element={
            <ProtectedRoute allowedRoles={['student']}>
              <AppShell>
                <DashboardPage />
              </AppShell>
            </ProtectedRoute>
          }
        />
        <Route
          path="/history"
          element={
            <ProtectedRoute allowedRoles={['student']}>
              <AppShell>
                <HistoryPage />
              </AppShell>
            </ProtectedRoute>
          }
        />
        <Route
          path="/saved"
          element={
            <ProtectedRoute allowedRoles={['student']}>
              <AppShell>
                <SavedPage />
              </AppShell>
            </ProtectedRoute>
          }
        />
        <Route
          path="/practice"
          element={
            <ProtectedRoute allowedRoles={['student']}>
              <AppShell>
                <PracticePage />
              </AppShell>
            </ProtectedRoute>
          }
        />

        {/* Teacher routes */}
        <Route
          path="/teacher"
          element={
            <ProtectedRoute allowedRoles={['teacher']}>
              <TeacherDashboard />
            </ProtectedRoute>
          }
        />

        {/* Admin routes */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRoles={['admin', 'school_admin']}>
              <AdminDashboard />
            </ProtectedRoute>
          }
        />

        {/* Platform Owner routes */}
        <Route
          path="/owner"
          element={
            <ProtectedRoute allowedRoles={['platform_owner']}>
              <PlatformOwnerDashboard />
            </ProtectedRoute>
          }
        />

        {/* Catch-all */}
        <Route path="*" element={<RoleRedirect />} />
      </Routes>
    </BrowserRouter>
  );
}

function RoleRedirect() {
  const { user } = useAuthStore();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'platform_owner') return <Navigate to="/owner" replace />;
  if (user.role === 'teacher') return <Navigate to="/teacher" replace />;
  if (user.role === 'admin' || user.role === 'school_admin') return <Navigate to="/admin" replace />;
  return <Navigate to="/" replace />;
}

export default App;
