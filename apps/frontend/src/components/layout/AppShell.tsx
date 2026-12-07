import { useEffect, useState } from 'react';
import Sidebar from './Sidebar';
import NotificationBell from './NotificationBell';
import { Menu } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';

interface Props {
  children: React.ReactNode;
}

export default function AppShell({ children }: Props) {
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const { user, school } = useAuthStore();

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < 768) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return (
    <div className="flex h-screen bg-gray-50 overflow-hidden">
      {/* Mobile drawer backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/30 md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <div
        className={`${
          sidebarOpen
            ? 'fixed inset-y-0 left-0 z-40 w-64 shadow-xl md:static md:shadow-none'
            : 'hidden md:block md:w-16'
        } sidebar-transition flex-shrink-0 overflow-hidden bg-white`}
      >
        <Sidebar collapsed={!sidebarOpen} />
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top bar */}
        <header className="h-14 bg-white border-b border-gray-100 flex items-center justify-between px-4 gap-3 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              aria-label="Toggle navigation sidebar"
              className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 transition-colors"
            >
              <Menu size={18} />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500 to-teal-500 flex items-center justify-center flex-shrink-0">
                <span className="text-white text-xs font-bold">DS</span>
              </div>
              <span className="font-semibold text-gray-800 text-sm truncate">DoubtSolver AI</span>
              {school && (
                <>
                  <span className="text-gray-300 hidden sm:inline">·</span>
                  <span className="text-xs text-gray-500 truncate hidden sm:inline">{school.name}</span>
                </>
              )}
            </div>
          </div>

          {user && <NotificationBell userId={user.id} />}
        </header>

        {/* Page content */}
        <main className="flex-1 overflow-hidden">
          {children}
        </main>
      </div>
    </div>
  );
}
