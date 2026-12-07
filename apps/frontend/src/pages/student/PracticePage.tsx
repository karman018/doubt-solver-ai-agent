import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, ArrowRight, BookOpen, Loader2, AlertCircle } from 'lucide-react';
import { subjectApi, conversationApi, authApi } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { useChatStore } from '../../store/chatStore';
import { SUBJECT_ICONS } from '../../lib/utils';

export default function PracticePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, updateClassLevel } = useAuthStore();
  const { selection, setSelection } = useChatStore();

  const [classLevel, setClassLevel] = useState<11 | 12>(
    (user?.classLevel as 11 | 12) || (selection.classLevel as 11 | 12) || 11
  );
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string>('');
  const [topicHint, setTopicHint] = useState('');
  const [startingSubjectId, setStartingSubjectId] = useState<string | null>(null);

  const { data: subjects, isLoading, isError: subjectsError, refetch: refetchSubjects } = useQuery({
    queryKey: ['subjects', classLevel],
    queryFn: () => subjectApi.list(classLevel),
    select: (res) => res.data.data as Array<{ id: string; name: string; classLevel: number }>,
  });

  const { data: chapters, isLoading: loadingChapters } = useQuery({
    queryKey: ['chapters', selectedSubjectId],
    queryFn: () => subjectApi.chapters(selectedSubjectId!),
    select: (res) => res.data.data as Array<{ id: string; name: string; chapterNumber: number }>,
    enabled: !!selectedSubjectId,
  });

  const startPractice = useMutation({
    mutationFn: (vars: {
      subjectId: string;
      subjectName: string;
      chapterId?: string;
      chapterName?: string;
    }) =>
      conversationApi.create({
        subjectId: vars.subjectId,
        chapterId: vars.chapterId,
        language: selection.language,
        title: `Practice: Class ${classLevel} ${vars.subjectName}`,
      }),
    onSuccess: (res, vars) => {
      setStartingSubjectId(null);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      const chapterPart = vars.chapterName ? ` from the chapter "${vars.chapterName}"` : '';
      const topicPart = topicHint.trim() ? ` focusing on "${topicHint.trim()}"` : '';
      const initialPrompt = `Give me one Class ${classLevel} ${vars.subjectName} practice question${chapterPart}${topicPart}. Do not show the solution yet — let me try solving it first.`;

      navigate(`/chat/${res.data.data.id}`, {
        state: {
          initialMode: 'practice',
          initialPrompt,
        },
      });
    },
    onError: () => {
      setStartingSubjectId(null);
    },
  });

  function handleStart(subject: { id: string; name: string }) {
    setStartingSubjectId(subject.id);
    setSelection({ classLevel, subjectId: subject.id, subjectName: subject.name, chapterId: null, chapterName: null });
    updateClassLevel(classLevel);
    authApi.updateMe({ classLevel }).catch(() => {/* ignore */});
    const chosenChapter =
      selectedSubjectId === subject.id && selectedChapterId
        ? chapters?.find((c) => c.id === selectedChapterId)
        : undefined;

    startPractice.mutate({
      subjectId: subject.id,
      subjectName: subject.name,
      chapterId: chosenChapter?.id,
      chapterName: chosenChapter?.name,
    });
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-2xl mx-auto px-6 py-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-9 h-9 rounded-xl bg-purple-50 flex items-center justify-center">
            <FlaskConical size={18} className="text-purple-600" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-gray-900">Practice Questions</h1>
            <p className="text-sm text-gray-500">
              Get a question, try solving it, and receive step-by-step tutor feedback
            </p>
          </div>
        </div>

        {/* Class selector */}
        <div className="flex gap-3 mb-5">
          {([11, 12] as const).map((cls) => (
            <button
              key={cls}
              onClick={() => {
                setClassLevel(cls);
                setSelectedSubjectId(null);
                setSelectedChapterId('');
              }}
              className={`flex-1 py-2.5 px-4 rounded-xl border-2 font-semibold text-sm transition-all ${
                classLevel === cls
                  ? 'border-purple-500 bg-purple-50 text-purple-700'
                  : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300'
              }`}
            >
              Class {cls}
            </button>
          ))}
        </div>

        {/* Optional topic input */}
        <div className="mb-5">
          <label className="block text-xs font-semibold text-gray-600 mb-1.5">
            Optional topic or concept
          </label>
          <input
            type="text"
            value={topicHint}
            onChange={(e) => setTopicHint(e.target.value)}
            placeholder="e.g., Newton's laws, Mole concept, Integration, Mitosis..."
            className="w-full px-3.5 py-2.5 bg-white border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent"
          />
        </div>

        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3, 4].map((i) => <div key={i} className="h-16 rounded-2xl shimmer" />)}
          </div>
        ) : subjectsError ? (
          <div className="text-center py-8 bg-red-50 border border-red-100 rounded-2xl p-4">
            <AlertCircle size={24} className="mx-auto mb-2 text-red-500" />
            <p className="text-sm text-red-700 font-medium">Failed to load practice subjects</p>
            <button
              type="button"
              onClick={() => refetchSubjects()}
              className="mt-3 px-3.5 py-1.5 bg-red-600 text-white rounded-xl text-xs font-medium hover:bg-red-700"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {subjects?.map((subject) => {
              const isExpanded = selectedSubjectId === subject.id;
              const isStartingThis = startPractice.isPending && startingSubjectId === subject.id;
              return (
                <div
                  key={subject.id}
                  className="bg-white rounded-2xl border border-gray-100 hover:border-purple-200 transition-all overflow-hidden"
                >
                  <div className="flex items-center gap-4 p-4">
                    <span className="text-2xl">{SUBJECT_ICONS[subject.name] || '📚'}</span>
                    <div
                      className="flex-1 cursor-pointer"
                      onClick={() => {
                        setSelectedSubjectId(isExpanded ? null : subject.id);
                        setSelectedChapterId('');
                      }}
                    >
                      <p className="font-semibold text-gray-900">{subject.name}</p>
                      <p className="text-xs text-gray-400">
                        Class {subject.classLevel} · Click to choose chapter or start directly
                      </p>
                    </div>
                    <button
                      onClick={() => handleStart(subject)}
                      disabled={startPractice.isPending}
                      className="flex items-center gap-1.5 px-3.5 py-2 bg-purple-600 text-white rounded-xl text-xs font-medium hover:bg-purple-700 transition-colors disabled:opacity-60"
                    >
                      {isStartingThis ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <>
                          <span>Start</span>
                          <ArrowRight size={14} />
                        </>
                      )}
                    </button>
                  </div>

                  {isExpanded && loadingChapters && (
                    <div className="px-4 pb-3 pt-2 border-t border-gray-50 text-xs text-gray-400">
                      Loading chapters...
                    </div>
                  )}

                  {isExpanded && !loadingChapters && chapters && chapters.length > 0 && (
                    <div className="px-4 pb-4 pt-2 border-t border-gray-50 bg-gray-50/50">
                      <label className="block text-xs font-medium text-gray-600 mb-1.5">
                        Select chapter (optional)
                      </label>
                      <select
                        value={selectedChapterId}
                        onChange={(e) => setSelectedChapterId(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-xs text-gray-700 focus:outline-none focus:ring-2 focus:ring-purple-500"
                      >
                        <option value="">Any chapter from Class {classLevel} {subject.name}</option>
                        {chapters.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.chapterNumber}. {ch.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {startPractice.isError && (
          <div className="mt-4 flex items-center gap-2 text-red-600 text-sm bg-red-50 p-3 rounded-xl">
            <AlertCircle size={16} />
            Failed to start practice session. Please try again.
          </div>
        )}

        <div className="mt-8 p-4 bg-purple-50 rounded-2xl border border-purple-100">
          <div className="flex items-center gap-2 mb-2">
            <BookOpen size={15} className="text-purple-500" />
            <p className="text-sm font-semibold text-purple-700">How practice works</p>
          </div>
          <p className="text-sm text-purple-600">
            The tutor gives you one question first without spoiling the answer. Send your attempt (or ask for a hint), and DoubtSolver AI will check your steps, explain mistakes, and offer another problem.
          </p>
        </div>
      </div>
    </div>
  );
}
