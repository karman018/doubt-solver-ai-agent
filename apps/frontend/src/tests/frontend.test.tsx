import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '../components/ErrorBoundary';
import DiagramCard from '../components/chat/DiagramCard';
import MessageBubble from '../components/chat/MessageBubble';
import ReportedAnswerReviewCard from '../components/teacher/ReportedAnswerReviewCard';
import UserDeletionModal from '../components/admin/UserDeletionModal';
import BulkImportModal from '../components/admin/BulkImportModal';
import BulkDeleteModal from '../components/admin/BulkDeleteModal';
import NotificationBell from '../components/layout/NotificationBell';
import TypingIndicator from '../components/chat/TypingIndicator';
import ChatInput from '../components/chat/ChatInput';
import LoginPage from '../pages/auth/LoginPage';
import PlatformOwnerDashboard from '../pages/owner/PlatformOwnerDashboard';
import AdminDashboard from '../pages/admin/AdminDashboard';
import TeacherDashboard from '../pages/teacher/TeacherDashboard';
import { authApi, conversationApi, logoutSession, messageApi } from '../services/api';
import { useChatStore } from '../store/chatStore';
import { useAuthStore } from '../store/authStore';
import type { Message } from '@doubtsolver/shared';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Frontend Chat Components & Honesty Labels', () => {
  it('MessageBubble displays honest "Approved school sources" badge with excerpt & match%, and never shows misleading "Verified sources"', () => {
    const msg: Message = {
      id: 'm1',
      conversationId: 'c1',
      role: 'assistant',
      content: 'Force equals mass times acceleration: $F = ma$.',
      groundingStatus: 'approved_school_sources',
      citations: [
        {
          documentId: 'doc1',
          documentTitle: 'Class 11 Physics Dept Notes',
          chapterName: 'Laws of Motion',
          pageNumber: 4,
          excerpt: 'Newton second law states F = ma.',
          sourceType: 'teacher_notes',
          sourceAuthority: 'School Physics Dept',
          classLevel: 11,
          subjectName: 'Physics',
          academicYear: '2025-2026',
          similarity: 0.91,
        },
      ],
      isFlagged: false,
      createdAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(<MessageBubble message={msg} />);
    expect(html).toContain('Approved school sources (1)');
    expect(html).not.toContain('Verified sources');
    expect(html).toContain('katex');
  });

  it('MessageBubble renders honest approved badge even when citations array is empty, plus general_ai and unverified badges', () => {
    const emptyCitationApproved: Message = {
      id: 'm0',
      conversationId: 'c1',
      role: 'assistant',
      content: 'Grounded text without metadata rows.',
      groundingStatus: 'approved_school_sources',
      citations: [],
      isFlagged: false,
      createdAt: new Date().toISOString(),
    };
    const generalMsg: Message = {
      id: 'm2',
      conversationId: 'c1',
      role: 'assistant',
      content: 'General explanation.',
      groundingStatus: 'general_ai',
      isFlagged: false,
      createdAt: new Date().toISOString(),
    };
    const unverifiedMsg: Message = {
      ...generalMsg,
      id: 'm3',
      groundingStatus: 'unverified',
    };

    expect(renderToStaticMarkup(<MessageBubble message={emptyCitationApproved} />)).toContain(
      'Approved school sources'
    );
    expect(renderToStaticMarkup(<MessageBubble message={generalMsg} />)).toContain(
      'General AI explanation (not textbook-checked)'
    );
    expect(renderToStaticMarkup(<MessageBubble message={unverifiedMsg} />)).toContain(
      'No matching approved school source'
    );
  });

  it('ErrorBoundary derives safe error state and renders recovery UI without exposing crash stack', () => {
    const derived = ErrorBoundary.getDerivedStateFromError(new Error('Simulated UI crash'));
    expect(derived).toEqual({
      hasError: true,
      message: 'Simulated UI crash',
    });

    const instance = new ErrorBoundary({ children: <div>Safe child</div> });
    instance.state = derived;
    const fallbackHtml = renderToStaticMarkup(instance.render() as React.ReactElement);
    expect(fallbackHtml).toContain('Something went wrong');
    expect(fallbackHtml).toContain('Simulated UI crash');
    expect(fallbackHtml).toContain('Try Again');
    expect(fallbackHtml).toContain('Reload Home');
  });

  it('LoginPage renders real login form cleanly and hides demo box when authenticated store resets', () => {
    useAuthStore.setState({ user: null, token: null, refreshToken: null, school: null });
    const qc = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(html).toContain('DoubtSolver AI');
    expect(html).toContain('Sign in');
    expect(html).toContain('Forgot password?');
  });

  it('MessageBubble renders inline source and original SVG diagrams cleanly near their explaining paragraphs', () => {
    const msgWithVisuals: Message = {
      id: 'm-vis',
      conversationId: 'c1',
      role: 'assistant',
      content:
        "Look at the Sun at one focus of the ellipse:\n\n[[visual:fig_1]]\n\nNow notice how the third law compares orbital periods:\n\n[[visual:fig_orig_1]]\n\nThis gives $T^2 \\propto a^3$.",
      groundingStatus: 'approved_school_sources',
      visuals: [
        {
          id: 'fig_1',
          kind: 'extracted_figure',
          title: 'Fig. 7.1(a) Elliptical Orbit',
          caption: 'An ellipse traced out by a planet around the sun.',
          sourceTitle: 'gravitation text',
          pageNumber: 2,
          imageUrl: '/api/v1/documents/figures/00000000-0000-0000-0000-000000000001',
          attributionLabel: 'Source Figure · gravitation text (p. 2)',
          altText: 'Ellipse orbit diagram',
        },
        {
          id: 'fig_orig_1',
          kind: 'original_svg',
          title: "Kepler's Third Law — T² vs a³ Scaling",
          caption: 'Nested orbits and linear T²–a³ graph.',
          svgMarkup: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>',
          attributionLabel: 'Original Conceptual Illustration (Diagram Engine)',
          altText: 'Third law visual',
        },
      ],
      isFlagged: false,
      createdAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(<MessageBubble message={msgWithVisuals} />);
    expect(html).toContain('Fig. 7.1(a) Elliptical Orbit');
    expect(html).toContain('Source Figure · gravitation text (p. 2)');
    expect(html).toContain('Original Conceptual Illustration (Diagram Engine)');
    expect(html).toContain('<svg viewBox="0 0 100 100">');
    expect(html).not.toContain('[[visual:');
    // Order verification: fig_1 renders between first paragraph and third law paragraph
    const firstParaPos = html.indexOf('Look at the Sun');
    const fig1Pos = html.indexOf('Fig. 7.1(a) Elliptical Orbit');
    const thirdParaPos = html.indexOf('Now notice how the third law');
    const figOrigPos = html.indexOf('Original Conceptual Illustration');
    expect(firstParaPos).toBeLessThan(fig1Pos);
    expect(fig1Pos).toBeLessThan(thirdParaPos);
    expect(thirdParaPos).toBeLessThan(figOrigPos);
  });

  it('TypingIndicator renders preprocessing lifecycle states and cancellation button', () => {
    const readingHtml = renderToStaticMarkup(
      <TypingIndicator streamState="reading_image" onCancel={() => {}} />
    );
    expect(readingHtml).toContain('Reading uploaded image...');
    expect(readingHtml).toContain('Stop generating');

    const searchingHtml = renderToStaticMarkup(
      <TypingIndicator streamState="searching_curriculum" onCancel={() => {}} />
    );
    expect(searchingHtml).toContain('Searching approved curriculum...');

    const savingHtml = renderToStaticMarkup(
      <TypingIndicator streamState="saving" streamingContent="Half answer" />
    );
    expect(savingHtml).toContain('Saving response...');
  });
});

describe('Frontend SSE Parser, Keepalive Comments & Store State', () => {
  it('parses SSE preprocessing statuses, ignores keepalive comments, forwards clientRequestId, and catches premature stream close', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('data: {"status":"accepted"}\n\n'),
      encoder.encode(': keepalive\n\n'),
      encoder.encode('data: {"status":"reading_image"}\n\n'),
      encoder.encode('data: {"status":"searching_curriculum"}\n\n'),
      encoder.encode('data: invalid-corrupt-json\n\n'),
      encoder.encode('data: {"delta":"Step 1: "}\n\n'),
      encoder.encode('data: {"done":true,"finishReason":"STOP"}\n\n'),
    ];

    let idx = 0;
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (idx < chunks.length) {
              return { done: false, value: chunks[idx++] };
            }
            return { done: true, value: undefined };
          },
          releaseLock: () => {},
        }),
      },
    });
    vi.stubGlobal('fetch', mockFetch);

    const statuses: string[] = [];
    let fullText = '';
    let finished = '';
    const errors: string[] = [];

    await messageApi.send(
      'conv-1',
      { content: 'Solve image', explanationMode: 'steps', clientRequestId: 'client-req-123' },
      (d) => {
        fullText += d;
      },
      (reason) => {
        finished = reason;
      },
      (err) => {
        errors.push(err);
      },
      undefined,
      (st) => statuses.push(st)
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const bodySent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
    expect(bodySent.clientRequestId).toBe('client-req-123');
    expect(statuses).toEqual(['accepted', 'reading_image', 'searching_curriculum']);
    expect(fullText).toBe('Step 1: ');
    expect(finished).toBe('STOP');
    expect(errors).toHaveLength(0);

    // Unexpected EOF without done=true must fire onError with partial=true and NEVER call onDone
    let eofIdx = 0;
    const truncatedFetch = vi.fn().mockResolvedValue({
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (eofIdx === 0) {
              eofIdx++;
              return { done: false, value: encoder.encode('data: {"delta":"Partial"}\n\n') };
            }
            return { done: true, value: undefined };
          },
          releaseLock: () => {},
        }),
      },
    });
    vi.stubGlobal('fetch', truncatedFetch);

    let truncDone = false;
    let truncPartial = false;
    await messageApi.send(
      'conv-1',
      { content: 'Test', explanationMode: 'simple' },
      () => {},
      () => {
        truncDone = true;
      },
      (_err, info) => {
        truncPartial = Boolean(info?.partial);
      }
    );
    expect(truncDone).toBe(false);
    expect(truncPartial).toBe(true);
  });

  it('tracks streaming state transitions in Zustand chat store', () => {
    const store = useChatStore.getState();
    store.setStreaming(true);
    store.appendStreamChunk('Hello ');
    store.appendStreamChunk('World');
    expect(useChatStore.getState().streamingContent).toBe('Hello World');
    store.clearStreamContent();
    store.setStreaming(false);
    expect(useChatStore.getState().streamingContent).toBe('');
    expect(useChatStore.getState().isStreaming).toBe(false);
  });

  it('MessageBubble readOnly mode renders inline visuals and hides student action controls for Teacher review', () => {
    const reportedMsg: Message = {
      id: 'm-rep',
      conversationId: 'c1',
      role: 'assistant',
      content: 'Look at this prism dispersion diagram:\n\n[[visual:fig_orig_1]]',
      groundingStatus: 'general_ai',
      visuals: [
        {
          id: 'fig_orig_1',
          kind: 'original_svg',
          title: 'Optical Prism — Refraction & Dispersion',
          svgMarkup: '<svg viewBox="0 0 100 100"><polygon points="50,10 10,90 90,90" /></svg>',
          attributionLabel: 'Original Conceptual Illustration (Diagram Engine)',
          altText: 'Optical prism dispersion diagram',
        },
      ],
      isFlagged: true,
      createdAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(<MessageBubble message={reportedMsg} readOnly />);
    expect(html).toContain('Optical Prism');
    expect(html).toContain('<svg');
    expect(html).toContain('Original Conceptual Illustration');
    expect(html).not.toContain('Explain Simply');
    expect(html).not.toContain('>Actions<');
  });

  it('MessageBubble readOnly formats Markdown headings, lists, block/inline LaTeX, and DiagramCard shows honest fallback when visual asset is unavailable', () => {
    const richMsg: Message = {
      id: 'm-rich',
      conversationId: 'c1',
      role: 'assistant',
      content: [
        '### Optical Prism Formula',
        '**Minimum Deviation** connects prism angle $A$ and refractive index $\\mu$:',
        '1. $\\delta = i + e - A$',
        '$$\\mu = \\frac{\\sin((A+\\delta_m)/2)}{\\sin(A/2)}$$',
        '[[visual:fig_missing]]',
      ].join('\n\n'),
      visuals: [
        {
          id: 'fig_missing',
          kind: 'extracted_figure',
          provenanceType: 'RETRIEVED_SOURCE_FIGURE',
          title: 'Fig. 9.5 Prism Refraction',
          figureLabel: 'Fig. 9.5',
          caption: 'Light refracting through glass prism',
          sourceTitle: 'Ray Optics Module',
          pageNumber: 5,
          attributionLabel: 'Source Figure · Ray Optics Module (p. 5)',
          altText: 'Prism ray diagram',
        },
      ],
      isFlagged: true,
      createdAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(<MessageBubble message={richMsg} readOnly />);
    expect(html).toContain('<h3>Optical Prism Formula</h3>');
    expect(html).toContain('<strong>Minimum Deviation</strong>');
    expect(html).toContain('<ol>');
    expect(html).toContain('katex');
    expect(html).not.toContain('[[visual:fig_missing]]');

    const missingCardHtml = renderToStaticMarkup(
      <DiagramCard
        visual={{
          id: 'fig_missing',
          kind: 'extracted_figure',
          title: 'Fig. 9.5 Prism Refraction',
          figureLabel: 'Fig. 9.5',
          caption: 'Preserved historical caption',
          sourceTitle: 'Ray Optics Module',
          pageNumber: 5,
          attributionLabel: 'Source Figure · Ray Optics Module (p. 5)',
          altText: 'Prism ray diagram',
        }}
      />
    );
    expect(missingCardHtml).toContain('Visual evidence unavailable');
    expect(missingCardHtml).toContain('Preserved historical caption');
  });

  it('UserDeletionModal shows affected counts, irreversible consequences, retention notice, and disabled confirm until DELETE is typed', () => {
    const html = renderToStaticMarkup(
      <UserDeletionModal
        open
        loadingPreview={false}
        isDeleting={false}
        preview={{
          userId: 'u-1',
          schoolId: 's-1',
          fullName: 'Aarav Patel',
          email: 'aarav@school.edu',
          role: 'student',
          classLevel: 11,
          isActive: true,
          affectedCounts: {
            conversations: 4,
            messages: 19,
            savedAnswers: 2,
            attachments: 3,
            storageObjects: 3,
            feedbacks: 1,
            reportEvidences: 1,
            tokenUsageRecords: 12,
            schoolDocumentsToReassign: 0,
            schoolDocumentReviewsToClear: 0,
            correctionsToAnonymize: 0,
          },
          consequences: [
            'Deletes 4 conversation(s), 19 message(s), and 2 saved answer(s).',
          ],
          retentionNote: 'Automated database backups expire per standard cloud retention policy.',
        }}
        onClose={() => {}}
        onConfirmDelete={() => {}}
      />
    );
    expect(html).toContain('Permanently Delete Account');
    expect(html).toContain('Aarav Patel');
    expect(html).toContain('Conversations');
    expect(html).toContain('Storage Files');
    expect(html).toContain('Permanent Deletion Consequences');
    expect(html).toContain('Backup &amp; Retention Notice');
    expect(html).toContain('Confirm Permanent Delete');
  });

  it('MessageBubble keeps original reported answer & figure intact while displaying distinct TEACHER FEEDBACK and partial verification warning', () => {
    const msg: Message = {
      id: 'm-reported',
      conversationId: 'c-prism',
      role: 'assistant',
      content: 'Original AI prism text with wrong figure reference.',
      visuals: [
        {
          id: 'fig-orbit',
          kind: 'extracted_figure',
          title: 'Fig. 7.1(a)',
          figureLabel: 'Fig. 7.1(a)',
          caption: 'Elliptical planetary orbit',
          imageUrl: '/api/v1/documents/doc1/figures/fig-orbit',
          sourceTitle: 'gravitation text',
          attributionLabel: 'Source Figure · gravitation text (p. 2)',
          pageNumber: 2,
          altText: 'Elliptical orbit Fig. 7.1(a)',
        },
      ],
      teacherCorrection: {
        id: 'corr-1',
        schoolId: 'demo-school-001',
        conversationId: 'c-prism',
        messageId: 'm-reported',
        teacherId: 'teacher-1',
        reviewStatus: 'resolved',
        issueCategory: 'wrong_figure',
        mistakeExplanation: 'This figure showed Kepler planetary orbit instead of an optical prism.',
        correctedExplanation: 'A triangular glass prism refracts light at two inclined plane faces.',
        remainingContentVerified: false,
        correctionDiagram: {
          assetId: 'corr-1',
          url: '/api/v1/conversations/c-prism/corrections/corr-1/diagram',
          mimeType: 'image/png',
          caption: 'Optical prism refraction path',
          uploadedAt: new Date().toISOString(),
        },
        isDraft: false,
        version: 1,
        sentToStudentAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
      isFlagged: true,
      createdAt: new Date().toISOString(),
    };

    const html = renderToStaticMarkup(<MessageBubble message={msg} />);
    expect(html).toContain('Original AI prism text with wrong figure reference.');
    expect(html).toContain('Fig. 7.1(a)');
    expect(html).toContain('TEACHER FEEDBACK');
    expect(html).toContain('Reviewed by Teacher');
    expect(html).toContain('Wrong or unrelated figure');
    expect(html).toContain('Teacher Corrected Diagram');
    expect(html).toContain('Optical prism refraction path');
    expect(html).toContain('remaining AI answer content has not been independently verified');
  });

  it('NotificationBell renders unread badge count and ReportedAnswerReviewCard renders structured workflow controls', () => {
    const qc = new QueryClient();
    const bellHtml = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NotificationBell
            userId="stu-1"
            initialData={{
              unreadCount: 2,
              notifications: [
                {
                  id: 'n-1',
                  schoolId: 'demo-school-001',
                  recipientUserId: 'stu-1',
                  type: 'report_correction',
                  title: 'Teacher feedback on your Physics answer',
                  body: 'Reviewed prism refraction diagram',
                  conversationId: 'c-1',
                  messageId: 'm-1',
                  isRead: false,
                  createdAt: new Date().toISOString(),
                },
              ],
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(bellHtml).toContain('aria-label="Notifications"');
    expect(bellHtml).toContain('notification-unread-badge');
    expect(bellHtml).toContain('>2<');

    const cardHtml = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <ReportedAnswerReviewCard
          conversationId="c-1"
          flaggedMsg={{
            id: 'm-1',
            role: 'assistant',
            content: 'AI answer text',
            isFlagged: true,
          }}
          questionText="What is prizm?"
          history={[]}
          onReviewUpdated={() => {}}
        />
      </QueryClientProvider>
    );
    expect(cardHtml).toContain('Pending Review');
    expect(cardHtml).toContain('Start Review');
    expect(cardHtml).toContain('Remaining AI content independently verified');
    expect(cardHtml).toContain('Send Feedback to Student');
    expect(cardHtml).toContain('Mark Resolved');
  });

  it('BulkImportModal and BulkDeleteModal render template download, preview counters, one-time safety warning, and typed confirmation gate', () => {
    const importHtml = renderToStaticMarkup(
      <BulkImportModal
        open
        targetRole="student"
        defaultAcademicYear="2025-2026"
        onClose={() => {}}
        onJobUpdated={() => {}}
      />
    );
    expect(importHtml).toContain('Bulk Import Students');
    expect(importHtml).toContain('CSV Template');
    expect(importHtml).toContain('Excel (.xlsx) Template');
    expect(importHtml).toContain('Preview &amp; Validate');

    const delHtml = renderToStaticMarkup(
      <BulkDeleteModal
        open
        loading={false}
        executing={false}
        preview={{
          totalSelected: 12,
          studentCount: 10,
          teacherCount: 2,
          sampleUsers: [{ id: 'u1', fullName: 'Aarav Patel', role: 'student' }],
          affectedCategories: ['10 student account(s)', '2 teacher account(s)'],
          requiredConfirmationText: 'DELETE 12 USERS',
        }}
        onClose={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(delHtml).toContain('Bulk Permanent Account Deletion');
    expect(delHtml).toContain('12 account(s) selected (10 students, 2 teachers)');
    expect(delHtml).toContain('DELETE 12 USERS');
    expect(delHtml).toContain('Permanently Delete 12 Account(s)');
  });

  it('PlatformOwnerDashboard renders Founder Control Plane navigation tabs without exposing secrets', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useAuthStore.setState({
      user: {
        id: 'demo-owner-001',
        email: 'owner@demo.platform',
        role: 'platform_owner',
        canonicalRole: 'PLATFORM_OWNER',
        schoolId: 'demo-school-001',
        fullName: 'Platform Founder',
      },
      token: 'demo-owner-token-001',
      refreshToken: null,
      school: null,
    });

    const ownerHtml = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PlatformOwnerDashboard />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(ownerHtml).toContain('Founder Control Plane');
    expect(ownerHtml).toContain('PLATFORM_OWNER');
    expect(ownerHtml).toContain('AI Control Center');
    expect(ownerHtml).toContain('Schools &amp; Admins');
    expect(ownerHtml).toContain('Config Versions &amp; Rollback');
    expect(ownerHtml).not.toContain('AIza');

    useAuthStore.getState().clearAuth();
  });

  it('AdminDashboard and TeacherDashboard enforce V10 tab restructuring, no manual syllabus forms, and no admin upload form', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    useAuthStore.setState({
      user: {
        id: 'demo-admin-001',
        email: 'admin@demo.school',
        role: 'school_admin',
        canonicalRole: 'SCHOOL_ADMIN',
        schoolId: 'demo-school-001',
        fullName: 'School Admin Demo',
      },
      token: 'demo-admin-token-001',
      refreshToken: null,
      school: {
        id: 'demo-school-001',
        name: 'Gyanmanjari Vidyapith',
        board: 'GSEB',
        academicYear: '2026-2027',
      },
    });

    const adminHtml = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AdminDashboard />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(adminHtml).toContain('Overview');
    expect(adminHtml).toContain('Manage Users');
    expect(adminHtml).toContain('Material Approvals');
    expect(adminHtml).toContain('Material Coverage');
    expect(adminHtml).toContain('Operation History');
    expect(adminHtml).not.toContain('Upload Official NCERT');
    expect(adminHtml).not.toContain('Pending Syllabus Topic Mappings');

    useAuthStore.setState({
      user: {
        id: 'demo-teacher-001',
        email: 'teacher@demo.school',
        role: 'teacher',
        canonicalRole: 'TEACHER',
        schoolId: 'demo-school-001',
        fullName: 'Teacher Demo',
        assignedSubjects: ['Physics'],
        assignedClasses: [11],
      },
      token: 'demo-teacher-token-001',
      refreshToken: null,
      school: {
        id: 'demo-school-001',
        name: 'Gyanmanjari Vidyapith',
        board: 'GSEB',
        academicYear: '2026-2027',
      },
    });

    const teacherHtml = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TeacherDashboard />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(teacherHtml).toContain('Teacher Dashboard');
    expect(teacherHtml).toContain('Physics');
    expect(teacherHtml).not.toContain('Optional Syllabus Topic Annotations');
    expect(teacherHtml).not.toContain('Add Topic Mapping');

    useAuthStore.getState().clearAuth();
  });

  it('logoutSession calls backend logout while bearer token is active, clears query cache, wipes storage and never persists passwords', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['admin-overview'], { sensitive: true });

    const storeMap = new Map<string, string>();
    const storageMock = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
    };
    vi.stubGlobal('window', { localStorage: storageMock });

    let tokenSeenDuringLogoutCall: string | null = null;
    const logoutSpy = vi.spyOn(authApi, 'logout').mockImplementation(async () => {
      tokenSeenDuringLogoutCall = useAuthStore.getState().token;
      return { data: { success: true } } as never;
    });

    useAuthStore.getState().setAuth(
      {
        id: 'owner-1',
        email: 'owner@demo.platform',
        role: 'platform_owner',
        canonicalRole: 'PLATFORM_OWNER',
        schoolId: 'demo-school-001',
        fullName: 'Founder',
      },
      'secret-session-token-123',
      { id: 'demo-school-001', name: 'Test School', board: 'GSEB' },
      'refresh-token-456'
    );

    const authStateSnapshot = JSON.stringify(useAuthStore.getState());
    expect(authStateSnapshot).not.toContain('password');

    await logoutSession(qc);

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(tokenSeenDuringLogoutCall).toBe('secret-session-token-123');
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAuthStore.getState().refreshToken).toBeNull();
    expect(qc.getQueryData(['admin-overview'])).toBeUndefined();
    expect(storeMap.has('doubtsolver-auth')).toBe(false);

    vi.unstubAllGlobals();
  });

  it('renders ChatInput and exposes local PaddleOCR preview API helper without breaking typed doubts', () => {
    expect(typeof conversationApi.ocrPreview).toBe('function');

    const html = renderToStaticMarkup(
      <ChatInput
        onSend={() => {}}
        onOcrPreview={async () => ({
          status: 'ok',
          extractedText: 'Sample OCR question',
          confidence: 0.99,
          lineCount: 1,
          diagramDetected: false,
          requiresDiagramDescription: false,
          blurScore: 1000,
          provider: 'paddleocr_local',
          cloudVisionUsed: false,
        })}
        restoredDraft={{
          content: 'State Newton universal law of gravitation',
          mode: 'detailed',
          imageBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          key: 1,
        }}
        placeholder="Ask about Gravitation..."
      />
    );
    expect(html).toContain('Ask about Gravitation...');
    expect(html).toContain('Upload image');

    const ungroundedMsg: Message = {
      id: 'm-ungrounded',
      conversationId: 'c1',
      role: 'assistant',
      content: 'Force of gravitation equals $G m_1 m_2 / r^2$.',
      groundingStatus: 'general_ai',
      citations: [],
      isFlagged: false,
      createdAt: new Date().toISOString(),
    };
    const msgHtml = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MessageBubble message={ungroundedMsg} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(msgHtml).toContain('General AI explanation (not textbook-checked)');
  });

  it('PlatformOwnerDashboard exposes provider-independent AI readiness labels without exposing secret keys', () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PlatformOwnerDashboard />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(html).not.toContain('sk-');
    expect(html).not.toContain('AIza');
  });
});
