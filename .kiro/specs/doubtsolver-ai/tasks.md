# DoubtSolver AI — Implementation Tasks

## Phase 1: Functional MVP

### TASK-001: Monorepo & Tooling Setup ✅
- npm workspaces: apps/frontend, apps/backend, packages/shared
- TypeScript configured for all packages
- .env.example created
- Status: [x]

### TASK-002: Shared Types Package ✅
- User, Profile, AuthUser, Subject, Chapter, Conversation, Message, SavedAnswer
- ExplanationMode, MessageRole, Language types
- GSEB_CHAPTERS constant with full Class 11 & 12 syllabus
- Status: [x]

### TASK-003: Supabase Project Configuration ✅ (migration SQL created, pending live Supabase project)
- Full SQL schema + RLS policies created in `apps/backend/src/db/migrations/001_initial.sql`
- Demo mode covers all functionality without DB
- Status: [x — migration ready, plug in Supabase URL + run migration to activate]

### TASK-004: Backend Express Setup ✅
- Express + TypeScript, helmet, CORS, rate-limit
- Supabase client with demo mode fallback
- Health check: GET /health
- Status: [x]

### TASK-005: Auth Middleware & Routes ✅
- JWT verification (real Supabase + demo tokens)
- Role guard middleware (student/teacher/admin)
- POST /auth/login, POST /auth/logout, GET /auth/me
- Status: [x]

### TASK-006: Conversation & Message Routes ✅
- Full CRUD conversations
- SSE streaming message endpoint
- AI service integration with demo fallback
- Status: [x]

### TASK-007: AI Service (Core) ✅
- Google Gemini (`@google/genai`) streaming client (server-side only, `config.systemInstruction` fixed) with optional OpenAI fallback
- Prompt builder: subject/class/mode/language/image aware
- Language resolver: `auto` (script + Roman Gujarati/Hindi detection + explicit request priority), `english`, `gujarati`, `hindi`
- Context window manager (token-aware trimming via `MAX_CONTEXT_TOKENS`)
- Demo mode fallback when no API key is configured
- Status: [x]

### TASK-008: Subjects & Chapters API ✅
- GET /subjects?classLevel=11|12
- GET /subjects/:id/chapters
- Full GSEB Class 11 & 12 syllabus seeded in constants
- Status: [x]

### TASK-009: React Frontend Setup ✅
- Vite + React 18 + TypeScript
- Tailwind CSS with custom design tokens
- React Router v6, TanStack Query, Zustand
- Axios client with auth interceptor + 401 auto-redirect
- Status: [x]

### TASK-010: Auth UI ✅
- Login page (split layout, email/password)
- Zustand authStore with persistence
- ProtectedRoute with role-based redirect
- Demo credential quick-fill buttons
- Status: [x]

### TASK-011: Student Dashboard & Chat UI ✅
- AppShell + collapsible Sidebar
- Class/Subject selector on Dashboard
- ChatPage: message bubbles, markdown, KaTeX, SSE streaming
- MessageBubble with explanation mode action buttons
- ChatInput: mode selector, image upload, auto-resize textarea
- TypingIndicator with streaming content preview
- Status: [x]

### TASK-012: Conversation History & Saved Answers ✅
- HistoryPage with delete
- SavedPage with markdown rendering
- Status: [x]

### TASK-013: Saved & Feedback API ✅
- POST /saved, GET /saved, DELETE /saved/:id
- Status: [x]

### TASK-014: Steering Documents ✅
- .kiro/steering/project-conventions.md
- Status: [x]

### TASK-015: Tests ✅ — 87/87 Vitest tests across 7 suites + live Gemini multimodal, Gujarati & RAG verification
- `auth.test.ts` (29), `class-and-image.test.ts` (18), `language.test.ts` (9), `security.test.ts` (7), `ai-and-student-features.test.ts` (7), `rag-and-pilot.test.ts` (15), `benchmark.test.ts` (2)
- Live Gemini tests verified: Gujarati script, Roman Gujarati, English Auto-Detect, explicit Gujarati switch, Class 11 context, multimodal Physics PNG image, Gujarati image follow-up, strict grounded image blocking, and `gemini-embedding-001` RAG retrieval (`approved_school_sources`)
- Status: [x]

---

## Phase 1 Tasks — Final Status

### TASK-001: Monorepo & Tooling Setup ✅
### TASK-002: Shared Types Package ✅ — builds to dist/ with declarations
### TASK-003: Supabase Schema (defined, pending live project) ✅
### TASK-004: Backend Express Setup ✅
### TASK-005: Auth Middleware & Routes ✅ — demo tokens blocked in NODE_ENV=production
### TASK-006: Conversation & Message Routes ✅ — chapter update PATCH added
### TASK-007: AI Service ✅ — SSE buffering, error events, stream_options usage
### TASK-008: Subjects & Chapters API ✅
### TASK-009: React Frontend Setup ✅
### TASK-010: Auth UI ✅
### TASK-011: Student Dashboard & Chat UI ✅ — chapter selection functional, mode change fixed
### TASK-012: Conversation History & Saved Answers ✅ — message content joined in response
### TASK-013: Saved & Feedback API ✅ — ownership check, duplicate prevention
### TASK-014: Steering Documents ✅
### TASK-015: Tests ✅ — 29/29 pass (expanded security + authorization suite)

## Security Fixes Applied (post-review)
- ✅ getMessages: ownership check added before query
- ✅ flagMessage: conversation membership verified before update
- ✅ getConversation: school_id filter enforced for teachers/admins
- ✅ getConversations: school_id added as second filter (defense in depth)
- ✅ createConversation: chapter ownership validated when chapterId provided
- ✅ deleteConversation: school_id added to delete filter
- ✅ Demo tokens blocked when NODE_ENV=production
- ✅ saveAnswer: ownership verification + duplicate prevention
- ✅ Token usage insert: fire-and-forget with void (non-fatal)

## Functionality Fixes Applied (post-review)
- ✅ Chapter selection: now stores selected chapter and calls PATCH /conversations/:id/chapter
- ✅ handleModeChange: finds the user message immediately before the clicked AI response
- ✅ Conversation data normalisation: handles both camelCase (demo) and snake_case (Supabase)
- ✅ Saved answers: demo mode now joins message content
- ✅ Error state in ChatPage: proper 404/error page shown

## SSE Fixes Applied (post-review)
- ✅ Line buffering: accumulates incomplete lines across network chunks
- ✅ First-chunk timeout (15s)
- ✅ AbortSignal support
- ✅ Backend sends data: {"error":"..."} events when headers already sent
- ✅ Stream ends correctly when server closes connection without done event
- ✅ Demo mode: user message saved before AI call (not duplicated in history)
- ✅ History uses most recent 20 messages (descending then reversed)

## Build Fixes Applied (post-review)
- ✅ packages/shared/tsconfig.json created
- ✅ packages/shared/package.json: main/types point to dist/
- ✅ npm run build on shared package produces dist/ with .js + .d.ts
- ✅ Frontend vite build succeeds
- ✅ .gitignore created
- ✅ .env.example contains placeholders only

---

## Audit & Optimization Fixes Applied (Antigravity Migration)
- ✅ Phase 1 (Class & Subject): Unified `DEMO_SUBJECTS` (`demo-mathematics-11`/`12` mismatch fixed), invalid subject/chapter IDs rejected with 404, `ChatPage` resets state on conversation switch, `HistoryPage` normalizes demo & Supabase shapes
- ✅ Phase 2 (Gujarati & Multilingual): Fixed `@google/genai` `config.systemInstruction` placement, added `language.util.ts` (Auto Detect + Gujarati script + Roman Gujarati + explicit switch priority), added `PATCH /conversations/:id/language`, Dashboard & Chat language selectors with persistence
- ✅ Phase 3 (Multimodal Image Solving): Added MIME + magic-byte + 5MB validation, separate attachment storage (`GET /api/v1/attachments/:id` + `AuthenticatedImage`), preserved image context (`inlineData`) across follow-ups without storing raw base64 in message text
- ✅ Phase 4 (Security & Privacy): Enforced `saved_answers` student+school ownership in Supabase & demo, scoped teacher conversation/attachment access strictly to flagged responses in same school + `GET /conversations/flagged`, added Zod schemas on `POST /messages` and `POST /feedback`
- ✅ Phase 5 & 6 (Reliability & Education Quality): Persisted AI responses via `onBeforeEnd` before emitting `done: true`, fixed SSE `errorSignalled` & unexpected-close handling, fixed hardcoded Class 12 in `detailed` mode, improved Practice Mode tutor flow
- ✅ Phase 7 (Student UI): Wired Report (`flag`), Helpful (`feedback`), Saved "Open chat" navigation, mobile-friendly History actions, interactive `PracticePage`, static Tailwind classes in Teacher/Admin dashboards
- ✅ Phase 8 (Build & DB): Fixed root `npm run build` order (`packages/shared` first), added `apps/backend/src/db/migrations/001_initial.sql`, added graceful server shutdown
- ✅ Final Stabilization Audit: Separated Gemini timeouts (`connect 25s`, `first-token 35s`, `stream-idle 25s`, `http 90s` + frontend `15s/40s/30s`), added `ThinkingLevel.LOW` for Gemini 2.5/3.x (cutting TTFT ~5x), added sanitized `[AI Diagnostics]`, implemented 9-state streaming UI (`idle`..`cancelled`), Cancel + Retry + Edit-in-box draft preservation, and scoped teacher flagged review strictly to the reported AI answer + its immediately preceding student question (hiding unrelated private messages & attachments)

---

## Phase 2 & Pilot Tasks
- [x] TASK-016: Supabase SQL migration files (`001_initial.sql`, `002_curriculum_rag.sql` with RLS & private `doubt-attachments` bucket)
- [x] TASK-017: Multipart binary + JSON document upload (`/api/v1/documents`, 10MB raw limit / HTTP 413 guard, SHA-256 deduplication, versioning, provenance metadata, mandatory `pending` default & non-self-approval)
- [x] TASK-018: Maintained `pdfjs-dist` PDF extraction (real page numbers, CMap Gujarati/Unicode, table layout, corruption rejection, explicit `needs_ocr`) & formula-aware chunking
- [x] TASK-019: Configurable embeddings (`gemini-embedding-001` 768-dim + deterministic offline/test fallback)
- [x] TASK-020: pgvector storage + `match_document_chunks` RPC + scoped demo retrieval + prompt-injection defense (`<retrieved_source>`)
- [x] TASK-021: Honest school-source citations (`approved_school_sources`), strict grounded mode enforced for BOTH text AND interpreted image questions
- [x] TASK-022: Image upload + exact Q/A attachment linking (`replyToMessageId`, `referenceAttachmentId`, ownership-verified multi-image Explain Simply)
- [x] TASK-023: Gujarati/Hindi language improvements (complete & verified)
- [ ] TASK-024: Dedicated practice question persistence endpoint (interactive tutoring works in Practice mode; standalone spaced-repetition DB tracking deferred)
- [x] TASK-025: Single-school Pilot Teacher & Admin Portals (`/api/v1/teacher/*`, `/api/v1/admin/*`, atomic user provisioning rollback, invite/reset-password workflow)
- [x] TASK-026: Supabase snake_case -> camelCase mappers (`apps/backend/src/db/mappers.ts`) — unit tested (live Supabase DB verification blocked until Supabase credentials are configured)
- [x] TASK-027: Phase 14 Reusable 200-question Educational Quality Benchmark (`src/benchmarks/questions.ts`, `fixtures.ts` PNG diagrams, `runner.ts` numerical/formula/Gujarati/citation evaluators separated from offline routing checks; all 200 tagged `pending_teacher_review`)
- [x] TASK-028: Final Release Hardening — Node `>=22.13.0 || >=24` engines, `apps/backend/src/config/env.ts` production guardrails + `/ready`, SSE preprocessing lifecycle + 5s `: keepalive` heartbeat + `clientRequestId` idempotency (`003_reliability_audit.sql`), chunker duplicate-collapse/oversized-paragraph fix & batched Supabase chunk inserts, daily school AI token quota enforcement, governance `audit_logs` + `GET /api/v1/admin/audit-logs`, `POST /api/v1/auth/refresh`, deactivated demo user blocking, frontend `frontend.test.tsx` (5/5 passing), GitHub Actions `.github/workflows/ci.yml`, and full workspace `npm run verify` (94/94 backend tests + 5/5 frontend tests). Note: live Supabase DB verification remains `BLOCKED` until Supabase credentials are configured.
