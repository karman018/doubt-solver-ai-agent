import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck } from 'lucide-react';
import type { StudentNotification } from '@doubtsolver/shared';
import { notificationApi } from '../../services/api';
import { formatRelativeTime } from '../../lib/utils';

interface NotificationBellProps {
  userId: string;
  initialData?: { notifications: StudentNotification[]; unreadCount: number };
}

export default function NotificationBell({ userId, initialData }: NotificationBellProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: notifData } = useQuery({
    queryKey: ['notifications', userId],
    queryFn: () => notificationApi.list(),
    select: (res) =>
      res.data.data as { notifications: StudentNotification[]; unreadCount: number },
    enabled: Boolean(userId) && !initialData,
    refetchInterval: 30_000,
  });

  const resolvedData = initialData ?? notifData;
  const notifications = resolvedData?.notifications || [];
  const unreadCount = resolvedData?.unreadCount || 0;

  const markReadMutation = useMutation({
    mutationFn: (id: string) => notificationApi.markRead(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications', userId] });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => notificationApi.markAllRead(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications', userId] });
    },
  });

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  function handleOpenNotification(n: StudentNotification) {
    if (!n.isRead) {
      markReadMutation.mutate(n.id);
    }
    setNotifOpen(false);
    navigate(`/chat/${n.conversationId}`, {
      state: { highlightMessageId: n.messageId },
    });
  }

  return (
    <div className="relative flex-shrink-0" ref={notifRef}>
      <button
        type="button"
        onClick={() => setNotifOpen((v) => !v)}
        aria-label="Notifications"
        className="relative p-2 rounded-lg text-gray-600 hover:bg-gray-100 transition-colors"
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {notifOpen && (
        <div className="absolute right-0 mt-2 w-80 max-w-[90vw] bg-white border border-gray-200 rounded-xl shadow-lg z-50 overflow-hidden">
          <div className="px-3 py-2.5 border-b border-gray-100 flex items-center justify-between bg-gray-50/70">
            <span className="text-xs font-semibold text-gray-800">
              Notifications {unreadCount > 0 ? `(${unreadCount} unread)` : ''}
            </span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => markAllReadMutation.mutate()}
                className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:text-blue-700 font-medium"
              >
                <CheckCheck size={12} />
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto divide-y divide-gray-100">
            {notifications.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-gray-400">
                No notifications yet.
              </div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => handleOpenNotification(n)}
                  className={`w-full text-left px-3 py-2.5 hover:bg-blue-50/50 transition-colors flex items-start gap-2.5 ${
                    !n.isRead ? 'bg-blue-50/30' : 'bg-white'
                  }`}
                >
                  <span
                    className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
                      !n.isRead ? 'bg-blue-600' : 'bg-transparent'
                    }`}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-gray-900 line-clamp-1">
                      {n.title}
                    </p>
                    <p className="text-[11px] text-gray-600 mt-0.5 line-clamp-2">
                      {n.body}
                    </p>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-[10px] text-blue-600 font-medium">
                        View correction
                      </span>
                      <span className="text-[10px] text-gray-400">
                        {formatRelativeTime(n.createdAt)}
                      </span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
