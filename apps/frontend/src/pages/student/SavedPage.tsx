import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Trash2, BookOpen, ExternalLink, AlertCircle, RotateCcw } from 'lucide-react';
import { savedApi } from '../../services/api';
import { formatRelativeTime } from '../../lib/utils';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

interface SavedItem {
  id: string;
  createdAt?: string;
  created_at?: string;
  conversationId?: string;
  note?: string;
  message?: {
    content: string;
    conversationId?: string;
    conversation?: {
      title?: string;
      subjectName?: string;
      classLevel?: number;
    };
  } | null;
  messages?: {
    content: string;
    conversation_id?: string;
    conversations?: { title?: string };
  } | null;
}

export default function SavedPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['saved'],
    queryFn: () => savedApi.list(),
    select: (res) => res.data.data,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => savedApi.delete(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['saved'] }),
  });

  if (isLoading) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="max-w-2xl mx-auto px-6 py-8 space-y-3">
          {[1, 2, 3].map((i) => <div key={i} className="h-32 rounded-2xl shimmer" />)}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center px-6">
          <AlertCircle size={32} className="mx-auto mb-3 text-red-400" />
          <p className="text-sm font-medium text-gray-700">Failed to load saved answers</p>
          <button
            onClick={() => refetch()}
            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium hover:bg-teal-700 transition-colors"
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
          <div className="w-9 h-9 rounded-xl bg-teal-50 flex items-center justify-center">
            <Bookmark size={18} className="text-teal-600" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-gray-900">Saved Answers</h1>
            <p className="text-sm text-gray-500">{data?.length || 0} saved explanations</p>
          </div>
        </div>

        {data?.length === 0 ? (
          <div className="text-center py-12">
            <BookOpen size={40} className="mx-auto mb-3 text-gray-200" />
            <p className="text-gray-500 font-medium">No saved answers yet</p>
            <p className="text-sm text-gray-400 mt-1">
              Save helpful AI explanations to review them anytime
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {data?.map((saved: SavedItem) => {
              const msgObj = saved.message || saved.messages;
              const content = msgObj?.content;
              const conversationId =
                saved.conversationId ||
                saved.message?.conversationId ||
                saved.messages?.conversation_id;
              const conversationTitle =
                saved.message?.conversation?.title ||
                saved.messages?.conversations?.title;
              const createdAt = saved.createdAt || saved.created_at || new Date().toISOString();

              return (
                <div
                  key={saved.id}
                  className="bg-white rounded-2xl border border-gray-100 p-4 group hover:border-teal-200 transition-all"
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Bookmark size={13} className="text-teal-500 flex-shrink-0" />
                      {conversationTitle && (
                        <span className="text-xs font-medium text-gray-700 truncate">
                          {conversationTitle}
                        </span>
                      )}
                      <span className="text-xs text-gray-400 flex-shrink-0">
                        {formatRelativeTime(createdAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {conversationId && (
                        <button
                          onClick={() => navigate(`/chat/${conversationId}`)}
                          className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg text-blue-600 hover:bg-blue-50 transition-colors"
                          title="Open original conversation"
                        >
                          <ExternalLink size={12} />
                          <span>Open chat</span>
                        </button>
                      )}
                      <button
                        onClick={() => {
                          if (window.confirm('Remove this answer from Saved Answers?')) {
                            deleteMutation.mutate(saved.id);
                          }
                        }}
                        aria-label="Delete saved answer"
                        className="sm:opacity-75 sm:group-hover:opacity-100 p-1.5 rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-500 transition-all"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  {saved.note && (
                    <p className="text-xs font-medium text-teal-700 bg-teal-50 px-2 py-1 rounded-lg mb-2">
                      📌 {saved.note}
                    </p>
                  )}

                  {content && (
                    <div>
                      <div
                        className={`prose-chat text-sm ${
                          expandedIds[saved.id] ? '' : 'max-h-48 overflow-hidden'
                        }`}
                      >
                        <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
                          {content}
                        </ReactMarkdown>
                      </div>
                      {content.length > 350 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedIds((prev) => ({ ...prev, [saved.id]: !prev[saved.id] }))
                          }
                          className="mt-1.5 text-xs text-teal-700 font-medium hover:underline"
                        >
                          {expandedIds[saved.id] ? 'Show less' : 'Expand full explanation'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
