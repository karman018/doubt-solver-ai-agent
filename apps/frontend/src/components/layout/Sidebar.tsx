import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  LayoutDashboard,
  MessageSquarePlus,
  History,
  Bookmark,
  FlaskConical,
  User,
  LogOut,
  Atom,
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { logoutSession } from '../../services/api';
import { cn } from '../../lib/utils';

interface Props {
  collapsed: boolean;
}

const NAV_ITEMS = [
  { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/chat/new', icon: MessageSquarePlus, label: 'New Doubt' },
  { to: '/history', icon: History, label: 'History' },
  { to: '/saved', icon: Bookmark, label: 'Saved' },
  { to: '/practice', icon: FlaskConical, label: 'Practice' },
];

export default function Sidebar({ collapsed }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();

  async function handleLogout() {
    await logoutSession(queryClient);
    navigate('/login');
  }

  return (
    <div className="h-full bg-white border-r border-gray-100 flex flex-col py-4 overflow-hidden">
      {/* Logo */}
      <div className={cn('px-4 mb-6', collapsed && 'px-2')}>
        {!collapsed ? (
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 to-teal-500 flex items-center justify-center flex-shrink-0">
              <Atom size={16} className="text-white" />
            </div>
            <div>
              <p className="font-bold text-gray-900 text-sm leading-none">DoubtSolver</p>
              <p className="text-xs text-teal-600 font-medium">AI Tutor</p>
            </div>
          </div>
        ) : (
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 to-teal-500 flex items-center justify-center mx-auto">
            <Atom size={16} className="text-white" />
          </div>
        )}
      </div>

      {/* Nav items */}
      <nav className="flex-1 px-2 space-y-1">
        {NAV_ITEMS.map(({ to, icon: Icon, label }) => {
          const active = location.pathname === to || (to !== '/' && location.pathname.startsWith(to));
          return (
            <Link
              key={to}
              to={to}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-150',
                active
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900',
                collapsed && 'justify-center px-2'
              )}
            >
              <Icon size={18} className="flex-shrink-0" />
              {!collapsed && <span>{label}</span>}
            </Link>
          );
        })}
      </nav>

      {/* User + Logout */}
      <div className={cn('px-2 pt-4 border-t border-gray-100 space-y-1', collapsed && 'px-2')}>
        <div
          className={cn(
            'flex items-center gap-3 px-3 py-2.5 rounded-xl',
            collapsed && 'justify-center px-2'
          )}
        >
          <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-400 to-teal-400 flex items-center justify-center flex-shrink-0">
            <User size={14} className="text-white" />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="text-xs font-semibold text-gray-900 truncate">{user?.fullName}</p>
              <p className="text-xs text-gray-400 capitalize">{user?.role}</p>
            </div>
          )}
        </div>
        <button
          onClick={handleLogout}
          className={cn(
            'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-gray-500 hover:bg-red-50 hover:text-red-600 transition-colors',
            collapsed && 'justify-center px-2'
          )}
        >
          <LogOut size={16} />
          {!collapsed && <span>Logout</span>}
        </button>
      </div>
    </div>
  );
}
