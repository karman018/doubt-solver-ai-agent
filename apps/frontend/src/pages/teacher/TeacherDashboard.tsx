import { useState, ChangeEvent, FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  GraduationCap,
  Upload,
  Flag,
  TrendingUp,
  LogOut,
  Trash2,
  CheckCircle,
  AlertCircle,
  FileText,
  Loader2,
  Eye,
  RotateCcw,
  Archive,
  BookOpen,
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { documentApi, logoutSession, teacherApi } from '../../services/api';
import ReportedAnswerReviewCard, { type FlaggedMsgItem } from '../../components/teacher/ReportedAnswerReviewCard';
import DocumentPreviewModal, { type DocumentPreviewData } from '../../components/curriculum/DocumentPreviewModal';
import {
  GSEB_CHAPTERS,
  SUBJECTS,
  type LearningDocument,
  type MaterialCoverageSummary,
  type ReportEvidenceSnapshot,
  type ReportReviewHistoryItem,
  type ReportWorkflowStatus,
  type TeacherReviewEntry,
} from '@doubtsolver/shared';

type TeacherTab = 'documents' | 'flagged' | 'insights';
type FlaggedFilter = 'queue' | 'resolved' | 'all';

export default function TeacherDashboard() {
  const { user, school } = useAuthStore();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<TeacherTab>('documents');
  const [title, setTitle] = useState('');
  const [classLevel, setClassLevel] = useState<11 | 12>(11);
  const [subjectName, setSubjectName] = useState('Physics');
  const [chapterName, setChapterName] = useState('');
  const [customChapterName, setCustomChapterName] = useState('');
  const [sourceType, setSourceType] = useState('teacher_notes');
  const [sourceAuthority, setSourceAuthority] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceEdition, setSourceEdition] = useState('');
  const [language, setLanguage] = useState('english');
  const [allowNewVersion, setAllowNewVersion] = useState(false);
  const [conflictDocExists, setConflictDocExists] = useState(false);
  const [fileInfo, setFileInfo] = useState<{ name: string; mimeType: string; file: File } | null>(null);
  const [uploadMsg, setUploadMsg] = useState('');
  const [uploadErr, setUploadErr] = useState('');
  const [rejectDrafts, setRejectDrafts] = useState<Record<string, string>>({});
  const [rejectingDocId, setRejectingDocId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<DocumentPreviewData | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [flaggedFilter, setFlaggedFilter] = useState<FlaggedFilter>('queue');
  const [coverageFilter, setCoverageFilter] = useState<'all' | 'missing' | 'covered'>('all');

  const availableChapters = GSEB_CHAPTERS[subjectName]?.[classLevel] || [];

  async function handleLogout() {
    await logoutSession(queryClient);
    navigate('/login');
  }

  const { data: docs, isLoading: loadingDocs, isError: docsError } = useQuery({
    queryKey: ['teacher-documents'],
    queryFn: () => documentApi.list(),
    select: (res) => res.data.data as LearningDocument[],
  });

  const { data: materialCoverage } = useQuery({
    queryKey: ['teacher-coverage'],
    queryFn: () => documentApi.coverage(),
    select: (res) => res.data.data as MaterialCoverageSummary,
  });

  const { data: flaggedItems, isLoading: loadingFlagged, isError: flaggedError } = useQuery({
    queryKey: ['teacher-flagged'],
    queryFn: () => teacherApi.flagged('all'),
    select: (res) =>
      res.data.data as Array<{
        conversationId: string;
        subjectName?: string;
        classLevel?: number;
        chapterName?: string;
        messages: FlaggedMsgItem[];
        reportEvidences?: ReportEvidenceSnapshot[];
        corrections: TeacherReviewEntry[];
        reviewHistory?: ReportReviewHistoryItem[];
      }>,
  });

  const { data: insights, isLoading: loadingInsights, isError: insightsError } = useQuery({
    queryKey: ['teacher-insights'],
    queryFn: () => teacherApi.insights(),
    select: (res) =>
      res.data.data as Array<{
        subjectName: string;
        classLevel: number;
        chapterName: string;
        doubtCount: number;
        flaggedCount: number;
      }>,
  });

  const resolvedChapter =
    chapterName === '__custom__' ? customChapterName.trim() : chapterName.trim();

  const uploadMutation = useMutation({
    mutationFn: (forceNewVersion: boolean) =>
      documentApi.upload({
        title: title.trim(),
        classLevel,
        subjectName,
        chapterName: resolvedChapter || undefined,
        sourceType,
        sourceAuthority: sourceAuthority.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        sourceEdition: sourceEdition.trim() || undefined,
        language,
        mimeType: fileInfo!.mimeType,
        file: fileInfo!.file,
        allowNewVersion: forceNewVersion,
      }),
    onSuccess: (res) => {
      const doc = res.data.data as LearningDocument;
      setUploadErr('');
      setConflictDocExists(false);
      if (doc.processingStatus === 'needs_ocr') {
        setUploadMsg('Uploaded, but this PDF appears scanned and requires OCR before indexing.');
      } else {
        setUploadMsg(
          `Uploaded "${doc.title}" v${doc.version} (${doc.chunkCount} chunks). Status: Pending Reviewer Approval before student retrieval.`
        );
      }
      setTitle('');
      setChapterName('');
      setCustomChapterName('');
      setSourceAuthority('');
      setSourceUrl('');
      setSourceEdition('');
      setAllowNewVersion(false);
      setFileInfo(null);
      queryClient.invalidateQueries({ queryKey: ['teacher-documents'] });
      queryClient.invalidateQueries({ queryKey: ['teacher-coverage'] });
    },
    onError: (err: unknown) => {
      setUploadMsg('');
      const resp = (err as { response?: { status?: number; data?: { error?: string } } })?.response;
      if (resp?.status === 409) {
        setConflictDocExists(true);
      }
      setUploadErr(resp?.data?.error || 'Failed to upload document.');
    },
  });

  const reprocessMutation = useMutation({
    mutationFn: (id: string) => documentApi.reprocess(id),
    onSuccess: (res) => {
      const doc = res.data.data as LearningDocument;
      setUploadErr('');
      setUploadMsg(`Reprocessed "${doc.title}" (${doc.processingStatus}, ${doc.chunkCount} chunks).`);
      queryClient.invalidateQueries({ queryKey: ['teacher-documents'] });
      queryClient.invalidateQueries({ queryKey: ['teacher-coverage'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUploadErr(msg || 'Failed to reprocess document.');
    },
  });

  const deleteDocMutation = useMutation({
    mutationFn: (id: string) => documentApi.delete(id),
    onSuccess: () => {
      setUploadErr('');
      queryClient.invalidateQueries({ queryKey: ['teacher-documents'] });
      queryClient.invalidateQueries({ queryKey: ['teacher-coverage'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUploadErr(msg || 'Failed to delete document.');
    },
  });

  const approvalMutation = useMutation({
    mutationFn: ({
      id,
      status,
      reviewerNotes,
    }: {
      id: string;
      status: 'approved' | 'rejected' | 'pending' | 'archived';
      reviewerNotes?: string;
    }) => documentApi.updateApproval(id, status, reviewerNotes ? { reviewerNotes } : undefined),
    onSuccess: () => {
      setUploadErr('');
      setRejectingDocId(null);
      queryClient.invalidateQueries({ queryKey: ['teacher-documents'] });
      queryClient.invalidateQueries({ queryKey: ['teacher-coverage'] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUploadErr(msg || 'Only authorized independent reviewers or admins can change this status.');
    },
  });

  async function handleOpenPreview(docId: string) {
    setLoadingPreview(true);
    setPreviewData(null);
    try {
      const res = await documentApi.preview(docId);
      setPreviewData(res.data.data as DocumentPreviewData);
    } catch {
      setUploadErr('Failed to load document chunk preview.');
    } finally {
      setLoadingPreview(false);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadErr('');
    setConflictDocExists(false);
    const lowerName = file.name.toLowerCase();
    const mimeType =
      file.type && ['application/pdf', 'text/plain', 'text/markdown'].includes(file.type)
        ? file.type
        : lowerName.endsWith('.md')
        ? 'text/markdown'
        : lowerName.endsWith('.txt')
        ? 'text/plain'
        : lowerName.endsWith('.pdf')
        ? 'application/pdf'
        : '';

    if (!['application/pdf', 'text/plain', 'text/markdown'].includes(mimeType)) {
      setUploadErr('Please upload a PDF, TXT, or Markdown file.');
      e.target.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setUploadErr('File size must be under 10MB.');
      e.target.value = '';
      return;
    }
    setFileInfo({ name: file.name, mimeType, file });
    if (!title) setTitle(file.name.replace(/\.[^.]+$/, ''));
    e.target.value = '';
  }

  function handleUploadSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !fileInfo) return;
    uploadMutation.mutate(allowNewVersion);
  }

  const { pendingFlaggedCount, resolvedFlaggedCount } = (flaggedItems || []).reduce(
    (acc, item) => {
      const flaggedMsgs = item.messages.filter((m) => m.isFlagged && m.role === 'assistant');
      for (const m of flaggedMsgs) {
        const corr = item.corrections.find((c) => c.messageId === m.id);
        const status: ReportWorkflowStatus = corr?.reviewStatus || 'pending';
        if (status === 'resolved') {
          acc.resolvedFlaggedCount += 1;
        } else {
          acc.pendingFlaggedCount += 1;
        }
      }
      return acc;
    },
    { pendingFlaggedCount: 0, resolvedFlaggedCount: 0 }
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-gradient-to-br from-green-500 to-teal-500 rounded-xl flex items-center justify-center">
            <GraduationCap size={16} className="text-white" />
          </div>
          <div>
            <p className="font-bold text-gray-900 text-sm">DoubtSolver AI</p>
            <p className="text-xs text-gray-400">{school?.name || 'Teacher Portal'}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-600">{user?.fullName}</span>
          <button
            onClick={handleLogout}
            className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-red-600 transition-colors"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <div className="max-w-4xl mx-auto px-6 py-8">
        <div className="mb-6">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-gray-900">Teacher Dashboard</h1>
            {user?.isAcademicReviewer && (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                Designated Academic Reviewer / HOD
              </span>
            )}
          </div>
          <p className="text-sm text-gray-500">
            Scope:{' '}
            {user?.permissions?.includes('all_subjects')
              ? 'All Science Subjects'
              : user?.assignedSubjects && user.assignedSubjects.length > 0
                ? user.assignedSubjects.join(', ')
                : 'No Subjects Assigned Yet (Contact School Admin)'}{' '}
            · Class{' '}
            {user?.assignedClasses && user.assignedClasses.length > 0
              ? user.assignedClasses.join(' & ')
              : user?.permissions?.includes('all_subjects')
                ? '11 & 12'
                : 'Unassigned'}{' '}
            · Manage materials, track chapter coverage, and review student reports
          </p>
        </div>

        {/* Navigation cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          {[
            {
              key: 'documents' as const,
              icon: Upload,
              label: 'Upload Documents',
              desc: `${docs?.length || 0} school materials`,
              bgClass: 'bg-blue-50',
              textClass: 'text-blue-600',
            },
            {
              key: 'flagged' as const,
              icon: Flag,
              label: 'Reported Answers',
              desc: `${pendingFlaggedCount} pending review`,
              bgClass: 'bg-red-50',
              textClass: 'text-red-600',
            },
            {
              key: 'insights' as const,
              icon: TrendingUp,
              label: 'Doubt Trends',
              desc: 'Aggregated topic counts',
              bgClass: 'bg-green-50',
              textClass: 'text-green-600',
            },
          ].map(({ key, icon: Icon, label, desc, bgClass, textClass }) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`bg-white rounded-2xl border p-5 text-left transition-all ${
                tab === key ? 'border-blue-500 ring-2 ring-blue-100' : 'border-gray-100 hover:border-gray-200'
              }`}
            >
              <div className={`w-10 h-10 rounded-xl ${bgClass} flex items-center justify-center mb-3`}>
                <Icon size={18} className={textClass} />
              </div>
              <p className="font-semibold text-gray-900 text-sm">{label}</p>
              <p className="text-xs text-gray-400 mt-0.5">{desc}</p>
            </button>
          ))}
        </div>

        {tab === 'documents' && (
          <div className="space-y-6">
            <form onSubmit={handleUploadSubmit} className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-gray-900">Upload Study Material (PDF / TXT / MD · Starts Pending Review)</h2>

              {uploadErr && (
                <div className="flex items-center justify-between gap-2 text-xs text-red-600 bg-red-50 p-3 rounded-xl">
                  <div className="flex items-center gap-2">
                    <AlertCircle size={14} /> {uploadErr}
                  </div>
                  {conflictDocExists && fileInfo && (
                    <button
                      type="button"
                      onClick={() => uploadMutation.mutate(true)}
                      disabled={uploadMutation.isPending}
                      className="px-2.5 py-1 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700"
                    >
                      Upload as New Version
                    </button>
                  )}
                </div>
              )}
              {uploadMsg && (
                <div className="flex items-center gap-2 text-xs text-green-700 bg-green-50 p-3 rounded-xl">
                  <CheckCircle size={14} /> {uploadMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Document title (e.g. Class 11 Laws of Motion Notes)"
                  required
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                />
                <select
                  value={chapterName}
                  onChange={(e) => setChapterName(e.target.value)}
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                >
                  <option value="">All Chapters / General</option>
                  {availableChapters.map((ch) => (
                    <option key={ch} value={ch}>{ch}</option>
                  ))}
                  <option value="__custom__">Custom chapter / topic name...</option>
                </select>
                {chapterName === '__custom__' && (
                  <input
                    type="text"
                    value={customChapterName}
                    onChange={(e) => setCustomChapterName(e.target.value)}
                    placeholder="Enter custom chapter name"
                    className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm sm:col-span-2"
                  />
                )}
                <select
                  value={classLevel}
                  onChange={(e) => {
                    setClassLevel(Number(e.target.value) as 11 | 12);
                    setChapterName('');
                  }}
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                >
                  <option value={11}>Class 11</option>
                  <option value={12}>Class 12</option>
                </select>
                <select
                  value={subjectName}
                  onChange={(e) => {
                    setSubjectName(e.target.value);
                    setChapterName('');
                  }}
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                >
                  {SUBJECTS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value)}
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                >
                  <option value="teacher_notes">Teacher Notes</option>
                  <option value="ncert_textbook">NCERT Textbook (Admin Approval)</option>
                  <option value="gseb_syllabus">GSEB Syllabus Document (Admin Approval)</option>
                  <option value="verified_solutions">Verified Question Solutions</option>
                  <option value="school_material">School Material</option>
                </select>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                >
                  <option value="english">English</option>
                  <option value="gujarati">Gujarati</option>
                  <option value="hindi">Hindi</option>
                </select>
                <input
                  type="text"
                  value={sourceAuthority}
                  onChange={(e) => setSourceAuthority(e.target.value)}
                  placeholder="Source Authority / Publisher (e.g. GSEB Official, School Physics Dept)"
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                />
                <input
                  type="text"
                  value={sourceEdition}
                  onChange={(e) => setSourceEdition(e.target.value)}
                  placeholder="Edition / Publication Year (optional, e.g. 2025 Reprint)"
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm"
                />
                <input
                  type="url"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="Official Reference URL (optional)"
                  className="px-3.5 py-2 border border-gray-200 rounded-xl text-sm sm:col-span-2"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="file"
                    accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                    onChange={handleFileChange}
                    className="text-xs text-gray-600"
                  />
                  {fileInfo && <span className="text-xs text-blue-600 font-medium">{fileInfo.name}</span>}
                  <label className="flex items-center gap-1.5 text-xs text-gray-600">
                    <input
                      type="checkbox"
                      checked={allowNewVersion}
                      onChange={(e) => setAllowNewVersion(e.target.checked)}
                    />
                    Replace / allow new version
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={uploadMutation.isPending || !fileInfo || !title.trim()}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-medium hover:bg-blue-700 disabled:opacity-50"
                >
                  {uploadMutation.isPending && <Loader2 size={14} className="animate-spin" />}
                  Upload & Index
                </button>
              </div>
            </form>

            {/* Material Coverage Overview */}
            {materialCoverage && (
              <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                      <BookOpen size={15} className="text-blue-600" />
                      Chapter Material Coverage ({materialCoverage.academicYear})
                    </h3>
                    <p className="text-xs text-gray-500">
                      Missing uploads are shown honestly as &ldquo;No Uploaded Material Yet&rdquo; (never marked Out of Syllabus).
                    </p>
                  </div>
                  <div className="flex gap-1 text-xs">
                    {(
                      [
                        { id: 'all', label: 'All Chapters' },
                        { id: 'missing', label: 'Missing Material' },
                        { id: 'covered', label: 'Covered' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setCoverageFilter(f.id)}
                        className={`px-2.5 py-1 rounded-lg font-medium ${
                          coverageFilter === f.id
                            ? 'bg-blue-600 text-white'
                            : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 bg-blue-50/70 rounded-xl">
                    <div className="text-blue-700">Uploaded / Indexed</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.totalDocuments} / {materialCoverage.totals.indexedDocuments}
                    </div>
                  </div>
                  <div className="p-3 bg-emerald-50/70 rounded-xl">
                    <div className="text-emerald-700">Approved Materials</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.approvedDocuments}
                    </div>
                  </div>
                  <div className="p-3 bg-amber-50/70 rounded-xl">
                    <div className="text-amber-800">Pending / Failed</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.pendingReviewDocuments} /{' '}
                      {materialCoverage.totals.failedOrNeedsOcrDocuments}
                    </div>
                  </div>
                  <div className="p-3 bg-gray-100 rounded-xl">
                    <div className="text-gray-600">No Uploaded Material Yet</div>
                    <div className="text-lg font-bold text-gray-900">
                      {materialCoverage.totals.chaptersWithMissingMaterial} /{' '}
                      {materialCoverage.totals.totalStandardChapters} ch
                    </div>
                  </div>
                </div>

                <div className="max-h-48 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-xl text-xs">
                  {materialCoverage.chapters
                    .filter((ch) =>
                      coverageFilter === 'missing'
                        ? ch.statusLabel === 'No Uploaded Material Yet'
                        : coverageFilter === 'covered'
                          ? ch.statusLabel === 'Covered (Approved)'
                          : true
                    )
                    .slice(0, 35)
                    .map((ch) => (
                      <div
                        key={`${ch.classLevel}-${ch.subjectName}-${ch.chapterName}`}
                        className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <span className="font-medium text-gray-900">
                            Class {ch.classLevel} {ch.subjectName}
                          </span>{' '}
                          · <span className="text-gray-600">{ch.chapterName}</span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            ch.statusLabel === 'Covered (Approved)'
                              ? 'bg-emerald-50 text-emerald-700'
                              : ch.statusLabel === 'Pending Review'
                                ? 'bg-amber-50 text-amber-800'
                                : ch.statusLabel === 'Processing Failed / Needs OCR'
                                  ? 'bg-red-50 text-red-700'
                                  : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {ch.statusLabel}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            )}

            <div className="bg-white rounded-2xl border border-gray-100 p-6">
              <h3 className="text-sm font-semibold text-gray-900 mb-3">School Curriculum Materials</h3>
              {loadingDocs ? (
                <p className="text-xs text-gray-400">Loading documents...</p>
              ) : docsError ? (
                <p className="text-xs text-red-600">Failed to load documents list.</p>
              ) : !docs || docs.length === 0 ? (
                <p className="text-xs text-gray-400">No documents uploaded yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {docs.map((doc) => {
                    const isSelfUpload = doc.uploadedBy === user?.id;
                    const needsAdminApproval =
                      doc.sourceType === 'ncert_textbook' || doc.sourceType === 'gseb_syllabus';
                    return (
                      <div key={doc.id} className="p-3 rounded-xl border border-gray-100 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <FileText size={16} className="text-blue-500 flex-shrink-0" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-gray-900 truncate">
                                {doc.title}{' '}
                                <span className="text-xs text-gray-400">
                                  v{doc.version} · idx#{doc.indexingVersion || 1}
                                </span>
                              </p>
                              <p className="text-xs text-gray-500">
                                Class {doc.classLevel} {doc.subjectName} · {doc.academicYear} · {doc.language} · {doc.sourceType} ·{' '}
                                <span
                                  className={
                                    doc.processingStatus === 'indexed'
                                      ? 'text-blue-700'
                                      : doc.processingStatus === 'failed' || doc.processingStatus === 'needs_ocr'
                                      ? 'text-red-600 font-medium'
                                      : 'text-amber-700'
                                  }
                                >
                                  {doc.processingStatus}
                                </span>{' '}
                                ({doc.chunkCount} chunks) ·{' '}
                                <span
                                  className={
                                    doc.approvalStatus === 'approved'
                                      ? 'text-emerald-700 font-medium'
                                      : doc.approvalStatus === 'archived'
                                      ? 'text-gray-500 font-medium'
                                      : doc.approvalStatus === 'rejected'
                                      ? 'text-red-600 font-medium'
                                      : 'text-amber-700 font-medium'
                                  }
                                >
                                  {doc.approvalStatus}
                                </span>
                                {doc.sourceAuthority ? ` · ${doc.sourceAuthority}` : ''}
                              </p>
                              {doc.errorMessage && (
                                <p className="text-xs text-red-600 mt-0.5">{doc.errorMessage}</p>
                              )}
                              {doc.reviewerNotes && (
                                <p className="text-xs text-amber-700 mt-0.5">Note: {doc.reviewerNotes}</p>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
                            <button
                              type="button"
                              onClick={() => handleOpenPreview(doc.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-gray-100 text-gray-700 hover:bg-gray-200 rounded-lg"
                              title="Inspect extracted text chunks"
                            >
                              <Eye size={12} />
                              Preview
                            </button>
                            {isSelfUpload && doc.approvalStatus !== 'approved' && doc.approvalStatus !== 'archived' && (
                              <button
                                type="button"
                                onClick={() => reprocessMutation.mutate(doc.id)}
                                disabled={reprocessMutation.isPending}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-lg"
                                title="Reprocess and re-index your pending draft"
                              >
                                <RotateCcw size={12} />
                                Reprocess
                              </button>
                            )}
                            {doc.approvalStatus !== 'approved' && doc.approvalStatus !== 'archived' && doc.processingStatus === 'indexed' && (
                              isSelfUpload ? (
                                <span className="px-2 py-1 text-[11px] bg-amber-50 text-amber-700 rounded-lg">
                                  Needs peer review
                                </span>
                              ) : needsAdminApproval ? (
                                <span className="px-2 py-1 text-[11px] bg-purple-50 text-purple-700 rounded-lg">
                                  Admin approval only
                                </span>
                              ) : !user?.isAcademicReviewer ? (
                                <span className="px-2 py-1 text-[11px] bg-gray-100 text-gray-600 rounded-lg">
                                  Academic Reviewer required
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => approvalMutation.mutate({ id: doc.id, status: 'approved' })}
                                  className="px-2 py-1 text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg"
                                >
                                  Approve
                                </button>
                              )
                            )}
                            {doc.approvalStatus === 'rejected' && (
                              <button
                                type="button"
                                onClick={() => approvalMutation.mutate({ id: doc.id, status: 'pending' })}
                                className="px-2 py-1 text-xs bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-lg"
                              >
                                Resubmit
                              </button>
                            )}
                            {doc.approvalStatus !== 'rejected' && doc.approvalStatus !== 'archived' && !needsAdminApproval && user?.isAcademicReviewer && (
                              <button
                                type="button"
                                onClick={() => setRejectingDocId(rejectingDocId === doc.id ? null : doc.id)}
                                className="px-2 py-1 text-xs bg-amber-50 text-amber-700 hover:bg-amber-100 rounded-lg"
                              >
                                Reject
                              </button>
                            )}
                            {doc.approvalStatus === 'approved' && !needsAdminApproval && user?.isAcademicReviewer && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (window.confirm(`Archive "${doc.title}"? Archived files stay in history but are excluded from student answers.`)) {
                                    approvalMutation.mutate({ id: doc.id, status: 'archived' });
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-gray-100 text-gray-700 hover:bg-gray-200 rounded-lg"
                              >
                                <Archive size={12} />
                                Archive
                              </button>
                            )}
                            {isSelfUpload &&
                              doc.approvalStatus !== 'approved' &&
                              doc.approvalStatus !== 'archived' &&
                              !needsAdminApproval && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (window.confirm(`Delete your draft "${doc.title}" permanently?`)) {
                                      deleteDocMutation.mutate(doc.id);
                                    }
                                  }}
                                  aria-label={`Delete ${doc.title}`}
                                  className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg"
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                          </div>
                        </div>
                        {rejectingDocId === doc.id && (
                          <div className="flex gap-2 items-center pt-1">
                            <input
                              type="text"
                              value={rejectDrafts[doc.id] || ''}
                              onChange={(e) => setRejectDrafts((p) => ({ ...p, [doc.id]: e.target.value }))}
                              placeholder="Reason for rejection (optional)"
                              className="flex-1 px-2.5 py-1 border border-amber-200 rounded-lg text-xs"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                approvalMutation.mutate({
                                  id: doc.id,
                                  status: 'rejected',
                                  reviewerNotes: rejectDrafts[doc.id],
                                })
                              }
                              className="px-3 py-1 bg-amber-600 text-white rounded-lg text-xs font-medium"
                            >
                              Confirm Reject
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'flagged' && (
          <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-gray-900">
                Reported AI Responses (Minimal Privacy-Scoped View)
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { key: 'queue' as const, label: `Pending Queue (${pendingFlaggedCount})` },
                  { key: 'resolved' as const, label: `Resolved / Review History (${resolvedFlaggedCount})` },
                  { key: 'all' as const, label: `All (${pendingFlaggedCount + resolvedFlaggedCount})` },
                ].map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFlaggedFilter(key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      flaggedFilter === key
                        ? 'bg-blue-600 text-white'
                        : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {loadingFlagged ? (
              <p className="text-xs text-gray-400">Loading flagged items...</p>
            ) : flaggedError ? (
              <p className="text-xs text-red-600">Failed to load reported responses.</p>
            ) : (() => {
              const filteredConversations = (flaggedItems || [])
                .map((item) => {
                  const flaggedMsgs = item.messages.filter((m) => m.isFlagged && m.role === 'assistant');
                  const matchingMsgs = flaggedMsgs.filter((m) => {
                    const corr = item.corrections.find((c) => c.messageId === m.id);
                    const status: ReportWorkflowStatus = corr?.reviewStatus || 'pending';
                    if (flaggedFilter === 'queue') return status !== 'resolved';
                    if (flaggedFilter === 'resolved') return status === 'resolved';
                    return true;
                  });
                  return { item, matchingMsgs };
                })
                .filter(({ matchingMsgs }) => matchingMsgs.length > 0);

              if (filteredConversations.length === 0) {
                return (
                  <p className="text-xs text-gray-400">
                    {flaggedFilter === 'queue'
                      ? 'No pending or active reported responses in the review queue.'
                      : flaggedFilter === 'resolved'
                      ? 'No resolved reports in review history yet.'
                      : 'No reported responses to review.'}
                  </p>
                );
              }

              return filteredConversations.map(({ item, matchingMsgs }) => {
                const msgById = new Map(item.messages.map((m) => [m.id, m]));
                return (
                  <div key={item.conversationId} className="border border-gray-100 rounded-xl p-4 space-y-4">
                    <p className="text-xs font-semibold text-blue-600">
                      Class {item.classLevel} {item.subjectName}
                      {item.chapterName ? ` · ${item.chapterName}` : ''}
                    </p>
                    {matchingMsgs.map((flaggedMsg) => {
                      const flaggedIdx = item.messages.findIndex((m) => m.id === flaggedMsg.id);
                      let questionMsg = flaggedMsg.replyToMessageId
                        ? msgById.get(flaggedMsg.replyToMessageId)
                        : undefined;
                      if (!questionMsg || questionMsg.role !== 'user') {
                        questionMsg = undefined;
                        for (let j = flaggedIdx - 1; j >= 0; j--) {
                          if (item.messages[j].role === 'user') {
                            questionMsg = item.messages[j];
                            break;
                          }
                        }
                      }
                      const existingCorrection = item.corrections.find((c) => c.messageId === flaggedMsg.id);
                      const evidence = item.reportEvidences?.find((ev) => ev.messageId === flaggedMsg.id);
                      const history = (item.reviewHistory || []).filter(
                        (h) => h.messageId === flaggedMsg.id
                      );
                      return (
                        <ReportedAnswerReviewCard
                          key={flaggedMsg.id}
                          conversationId={item.conversationId}
                          flaggedMsg={flaggedMsg}
                          questionText={evidence?.questionContent || questionMsg?.content}
                          questionImg={evidence?.questionImageUrl || questionMsg?.imageUrl}
                          evidence={evidence}
                          existingCorrection={existingCorrection}
                          history={history}
                          onReviewUpdated={() =>
                            queryClient.invalidateQueries({ queryKey: ['teacher-flagged'] })
                          }
                        />
                      );
                    })}
                  </div>
                );
              });
            })()}
          </div>
        )}

        {tab === 'insights' && (
          <div className="bg-white rounded-2xl border border-gray-100 p-6">
            <h2 className="text-sm font-semibold text-gray-900 mb-3">
              Aggregated Difficult-Topic Insights (Anonymized)
            </h2>
            {loadingInsights ? (
              <p className="text-xs text-gray-400">Loading insights...</p>
            ) : insightsError ? (
              <p className="text-xs text-red-600">Failed to load topic insights.</p>
            ) : !insights || insights.length === 0 ? (
              <p className="text-xs text-gray-400">No student doubt activity recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {insights.map((row, idx) => (
                  <div key={idx} className="flex items-center justify-between p-3 rounded-xl border border-gray-100 text-xs">
                    <div>
                      <p className="font-semibold text-gray-900">
                        Class {row.classLevel} {row.subjectName} — {row.chapterName}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-gray-600">
                      <span>{row.doubtCount} questions</span>
                      <span className="text-red-600">{row.flaggedCount} flagged</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <DocumentPreviewModal
        preview={previewData}
        loading={loadingPreview}
        onClose={() => {
          setPreviewData(null);
          setLoadingPreview(false);
        }}
      />
    </div>
  );
}
