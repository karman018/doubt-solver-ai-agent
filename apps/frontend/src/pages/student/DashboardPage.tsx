import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Atom, ChevronRight, Loader2, AlertCircle, BookOpen, Zap, Globe } from 'lucide-react';
import { subjectApi, conversationApi, authApi } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { useChatStore, type ChatLanguage } from '../../store/chatStore';
import { SUBJECT_ICONS } from '../../lib/utils';

const LANGUAGE_OPTIONS: Array<{ value: ChatLanguage; label: string }> = [
  { value: 'auto', label: 'Auto Detect' },
  { value: 'english', label: 'English' },
  { value: 'gujarati', label: 'ગુજરાતી (Gujarati)' },
  { value: 'hindi', label: 'हिंदी (Hindi)' },
];

export default function DashboardPage() {
  const navigate = useNavigate();
  const { user, school, updateClassLevel } = useAuthStore();
  const { selection, setSelection } = useChatStore();
  const queryClient = useQueryClient();

  const allowedClasses = (school?.allowedClasses?.length ? school.allowedClasses : [11, 12]) as Array<11 | 12>;
  const initialClass = (user?.classLevel && allowedClasses.includes(user.classLevel as 11 | 12)
    ? user.classLevel
    : allowedClasses[0]) as 11 | 12;

  const [classLevel, setClassLevelState] = useState<11 | 12>(initialClass);

  const {
    data: subjectsData,
    isLoading: loadingSubjects,
    isError: subjectsError,
    refetch: refetchSubjects,
  } = useQuery({
    queryKey: ['subjects', classLevel],
    queryFn: () => subjectApi.list(classLevel),
    select: (res) => res.data.data,
  });

  const createConversation = useMutation({
    mutationFn: (data: { subjectId: string; language?: string; title?: string }) =>
      conversationApi.create(data),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      navigate(`/chat/${res.data.data.id}`);
    },
  });

  function handleClassChange(cls: 11 | 12) {
    setClassLevelState(cls);
    updateClassLevel(cls);
    authApi.updateMe({ classLevel: cls }).catch(() => {
      // ignore offline/demo errors
    });
  }

  function handleSubjectSelect(subjectId: string, subjectName: string) {
    setSelection({
      classLevel,
      subjectId,
      subjectName,
      chapterId: null,
      chapterName: null,
    });
    updateClassLevel(classLevel);
    createConversation.mutate({
      subjectId,
      language: selection.language,
      title: `Class ${classLevel} ${subjectName}`,
    });
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-8">
        {/* Welcome */}
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-blue-500 to-teal-500 flex items-center justify-center">
              <Atom size={20} className="text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900">
                Hello, {user?.fullName?.split(' ')[0] || 'Student'}! 👋
              </h1>
              <p className="text-sm text-gray-500">What would you like to learn today?</p>
            </div>
          </div>
        </div>

        {/* Class selector */}
        <div className="mb-6">
          <p className="text-sm font-semibold text-gray-700 mb-3">Select your class</p>
          <div className="flex gap-3">
            {allowedClasses.map((cls) => (
              <button
                key={cls}
                onClick={() => handleClassChange(cls)}
                className={`flex-1 py-3 px-4 rounded-xl border-2 font-semibold text-sm transition-all ${
                  classLevel === cls
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300'
                }`}
              >
                Class {cls}
              </button>
            ))}
          </div>
        </div>

        {/* Language selector */}
        <div className="mb-6">
          <div className="flex items-center gap-1.5 mb-3">
            <Globe size={15} className="text-gray-500" />
            <p className="text-sm font-semibold text-gray-700">Preferred explanation language</p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {LANGUAGE_OPTIONS.map((lang) => (
              <button
                key={lang.value}
                type="button"
                onClick={() => setSelection({ language: lang.value })}
                className={`py-2 px-3 rounded-xl border text-xs font-medium transition-all ${
                  selection.language === lang.value
                    ? 'border-teal-500 bg-teal-50 text-teal-700'
                    : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300'
                }`}
              >
                {lang.label}
              </button>
            ))}
          </div>
        </div>

        {/* Subject cards */}
        <div className="mb-6">
          <p className="text-sm font-semibold text-gray-700 mb-3">Choose a subject to start</p>

          {loadingSubjects ? (
            <div className="grid grid-cols-2 gap-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-24 rounded-2xl shimmer" />
              ))}
            </div>
          ) : subjectsError ? (
            <div className="text-center py-8 bg-red-50 rounded-2xl border border-red-100 p-4">
              <AlertCircle size={24} className="mx-auto mb-2 text-red-500" />
              <p className="text-sm text-red-700 font-medium">Could not load subjects</p>
              <button
                type="button"
                onClick={() => refetchSubjects()}
                className="mt-3 px-3.5 py-1.5 bg-red-600 text-white rounded-xl text-xs font-medium hover:bg-red-700"
              >
                Retry
              </button>
            </div>
          ) : subjectsData?.length === 0 ? (
            <div className="text-center py-8 text-gray-400">
              <BookOpen size={32} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm">No subjects configured for Class {classLevel}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {subjectsData?.map((subject: { id: string; name: string; classLevel: number }) => (
                <button
                  key={subject.id}
                  onClick={() => handleSubjectSelect(subject.id, subject.name)}
                  disabled={createConversation.isPending}
                  className="relative group p-5 bg-white rounded-2xl border border-gray-100 hover:border-blue-200 hover:shadow-md transition-all text-left disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  <div className="text-3xl mb-2">{SUBJECT_ICONS[subject.name] || '📚'}</div>
                  <div className="font-semibold text-gray-900 text-sm">{subject.name}</div>
                  <div className="text-xs text-gray-400 mt-0.5">Class {subject.classLevel}</div>

                  {createConversation.isPending &&
                  selection.subjectId === subject.id ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-white/80 rounded-2xl">
                      <Loader2 size={20} className="animate-spin text-blue-500" />
                    </div>
                  ) : (
                    <ChevronRight
                      size={16}
                      className="absolute top-4 right-4 text-gray-300 group-hover:text-blue-400 transition-colors"
                    />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {createConversation.isError && (
          <div className="flex items-center gap-2 text-red-600 text-sm bg-red-50 p-3 rounded-xl">
            <AlertCircle size={16} />
            Failed to start conversation. Please try again.
          </div>
        )}

        {/* Quick tips */}
        <div className="mt-8 p-4 bg-gradient-to-r from-blue-50 to-teal-50 rounded-2xl border border-blue-100">
          <div className="flex items-center gap-2 mb-3">
            <Zap size={16} className="text-blue-500" />
            <p className="text-sm font-semibold text-blue-700">Quick tips</p>
          </div>
          <ul className="space-y-1.5 text-sm text-gray-600">
            <li>• Ask in English or Gujarati — both work</li>
            <li>• Upload a photo of your textbook question</li>
            <li>• Request "explain simply" or "solve step by step"</li>
            <li>• Ask follow-up questions in the same chat</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
