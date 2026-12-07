import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { History, MessageSquare, Trash2, Clock, ChevronRight, AlertCircle, RotateCcw } from 'lucide-react';
import { conversationApi } from '../../services/api';
import { formatRelativeTime, SUBJECT_ICONS } from '../../lib/utils';
import { Conversation } from '@doubtsolver/shared';

export default function HistoryPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['conversations'],
    queryFn: () => conversationApi.list(),
    select: (res) => res.data.data as Conversation[],
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => conversationApi.delete(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  });

  function handleDelete(id: string, title: string) {
    if (!window.confirm(`Delete conversation "${title}"? This removes all messages and uploaded photos in it.`)) {
      return;
    }
    deleteMutation.mutate(id);
  }

  if (isLoading) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="max-w-2xl mx-auto px-6 py-8">
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-20 rounded-2xl shimmer" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center px-6">
          <AlertCircle size={32} className="mx-auto mb-3 text-red-400" />
          <p className="text-sm font-medium text-gray-700">Failed to load conversation history</p>
          <button
            onClick={() => refetch()}
            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 transition-colors"
          >
            <RotateCcw size={14} />
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-2xl mx-auto px-6 py-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-9 h-9 rounded-xl bg-blue-50 flex items-center justify-center">
            <History size={18} className="text-blue-600" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-gray-900">Conversation History</h1>
            <p className="text-sm text-gray-500">{data?.length || 0} conversations</p>
          </div>
        </div>

        {data?.length === 0 ? (
          <div className="text-center py-12">
            <MessageSquare size={40} className="mx-auto mb-3 text-gray-200" />
            <p className="text-gray-500 font-medium">No conversations yet</p>
            <p className="text-sm text-gray-400 mt-1">Start learning to see your history here</p>
            <button
              onClick={() => navigate('/')}
              className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 transition-colors"
            >
              Start a Doubt Session
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {data?.map((convo) => {
              const raw = convo as Conversation & { updated_at?: string };
              const subjectName = raw.subject?.name || raw.subjectName || raw.subjects?.name;
              const classLevel = raw.subject?.classLevel || raw.classLevel || raw.subjects?.class_level;
              const updatedAt = raw.updatedAt || raw.updated_at || new Date().toISOString();

              return (
                <div
                  key={convo.id}
                  className="group bg-white rounded-2xl border border-gray-100 hover:border-blue-200 hover:shadow-sm transition-all"
                >
                  <div className="flex items-center gap-3 p-4">
                    <span className="text-xl flex-shrink-0">
                      {SUBJECT_ICONS[subjectName || ''] || '📚'}
                    </span>
                    <div
                      className="flex-1 min-w-0 cursor-pointer"
                      onClick={() => navigate(`/chat/${convo.id}`)}
                    >
                      <p className="text-sm font-semibold text-gray-900 truncate">{convo.title}</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        {subjectName && (
                          <span className="text-xs text-blue-600 font-medium">{subjectName}</span>
                        )}
                        {classLevel && (
                          <span className="text-xs text-gray-400">· Class {classLevel}</span>
                        )}
                        <span className="flex items-center gap-1 text-xs text-gray-400">
                          <Clock size={10} />
                          {formatRelativeTime(updatedAt)}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 sm:opacity-75 sm:group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={() => handleDelete(convo.id, convo.title)}
                        disabled={deleteMutation.isPending}
                        aria-label={`Delete ${convo.title}`}
                        className="p-2 rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-500 transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
                      <button
                        onClick={() => navigate(`/chat/${convo.id}`)}
                        className="p-2 rounded-lg text-gray-400 hover:bg-blue-50 hover:text-blue-500 transition-colors"
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
