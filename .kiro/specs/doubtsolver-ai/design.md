# DoubtSolver AI — Technical Design

## 1. System Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        Browser                              │
│   React + TypeScript + Vite + Tailwind + shadcn/ui         │
│   TanStack Query  │  React Router  │  KaTeX                │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS REST / SSE
┌──────────────────────────▼──────────────────────────────────┐
│                    Express API Server                       │
│   Node.js + TypeScript                                      │
│   Routes → Controllers → Services → Data Access Layer      │
│   Zod validation  │  JWT middleware  │  Rate limiter        │
└──┬───────────────────────┬──────────────────────────────────┘
   │                       │
   │                ┌──────▼──────────┐
   │                │   AI Service    │
   │                │  OpenAI API     │
   │                │  (server-side)  │
   │                └─────────────────┘
   │
┌──▼──────────────────────────────────────────────────────────┐
│                     Supabase                                │
│   PostgreSQL + pgvector  │  Auth  │  Storage (files)       │
│   Row-Level Security enforced at DB layer                   │
└─────────────────────────────────────────────────────────────┘
```

**Key principles:**
- AI API calls happen exclusively on the server.
- Supabase handles auth, file storage, and the database.
- The Express server is a thin orchestration layer between client and AI/DB.
- pgvector powers embedding-based retrieval (Phase 2).

---

## 2. Monorepo Structure

```
doubt-solver-ai/
├── apps/
│   ├── frontend/          # React + Vite app
│   └── backend/           # Express API server
├── packages/
│   └── shared/            # Shared TypeScript types and constants
├── .kiro/
│   ├── specs/
│   └── steering/
├── .env.example
├── package.json           # Root workspace (pnpm workspaces)
└── README.md
```

---

## 3. Frontend Architecture

### Directory Layout

```
apps/frontend/src/
├── components/
│   ├── ui/                # shadcn/ui primitives
│   ├── chat/              # ChatWindow, MessageBubble, InputBar
│   ├── layout/            # Sidebar, Header, PageShell
│   └── shared/            # Loading, ErrorState, EmptyState
├── pages/
│   ├── auth/              # LoginPage, ResetPasswordPage
│   ├── student/           # DashboardPage, ChatPage, HistoryPage, SavedPage
│   ├── teacher/           # TeacherDashboard, UploadPage, FlaggedPage
│   └── admin/             # AdminDashboard, UsersPage
├── hooks/                 # useAuth, useChat, useConversation
├── services/              # api.ts (axios client), auth.service.ts
├── store/                 # Zustand: authStore, chatStore
├── types/                 # Re-exports from @doubtsolver/shared
├── lib/                   # katex config, markdown config, utils
└── router/                # React Router v6 route definitions
```

### Routing

```
/login                    → LoginPage (public)
/reset-password           → ResetPasswordPage (public)
/dashboard                → StudentDashboard (student)
/chat/:conversationId     → ChatPage (student)
/history                  → HistoryPage (student)
/saved                    → SavedPage (student)
/practice                 → PracticePage (student)
/teacher                  → TeacherDashboard (teacher)
/teacher/upload           → UploadPage (teacher)
/teacher/flagged          → FlaggedPage (teacher)
/admin                    → AdminDashboard (admin)
/admin/users              → UsersPage (admin)
```

Protected routes check the JWT and role before rendering.

### State Management

- **TanStack Query** for all server state (conversations, messages, subjects).
- **Zustand** for client-only state (current subject selection, UI mode).
- No Redux; keep it simple.

---

## 4. Backend Architecture

### Directory Layout

```
apps/backend/src/
├── routes/
│   ├── auth.routes.ts
│   ├── conversation.routes.ts
│   ├── message.routes.ts
│   ├── document.routes.ts
│   ├── practice.routes.ts
│   └── admin.routes.ts
├── controllers/
│   ├── auth.controller.ts
│   ├── conversation.controller.ts
│   ├── message.controller.ts
│   └── ...
├── services/
│   ├── ai/
│   │   ├── ai.service.ts        # Main orchestrator
│   │   ├── prompt.builder.ts    # System + user prompt construction
│   │   ├── context.manager.ts   # Token-aware conversation windowing
│   │   └── tools/               # Computation tools (Phase 2)
│   ├── rag/
│   │   ├── rag.service.ts       # Retrieval orchestration (Phase 2)
│   │   ├── embedder.ts          # Embedding generation
│   │   └── chunker.ts           # PDF chunking
│   ├── document.service.ts
│   ├── conversation.service.ts
│   └── user.service.ts
├── middleware/
│   ├── auth.middleware.ts       # JWT verification
│   ├── role.middleware.ts       # Role-based guards
│   ├── validate.middleware.ts   # Zod schema validation
│   └── ratelimit.middleware.ts
├── db/
│   ├── client.ts                # Supabase client init
│   └── queries/                 # Typed query functions
├── types/
│   └── express.d.ts             # Augment Request with user
└── index.ts
```

### API Conventions

- Base path: `/api/v1/`
- All responses: `{ success: boolean, data?: T, error?: string }`
- Timestamps: ISO 8601 UTC
- IDs: UUID v4
- Pagination: `?page=1&limit=20`

---

## 5. AI Orchestration Flow

```
Student sends message
        │
        ▼
  message.controller
        │
        ▼
  ai.service.orchestrate()
     │
     ├─ 1. Load conversation history (context.manager)
     ├─ 2. Identify doubt type, subject, class (from message metadata)
     ├─ 3. [Phase 2] RAG retrieval (rag.service)
     ├─ 4. Build system prompt (prompt.builder)
     │      - Role: experienced GSEB science teacher
     │      - Language preference
     │      - Explanation mode (simple/detailed/steps/exam/practice)
     │      - RAG context if available
     │      - Safety instructions
     ├─ 5. Call OpenAI Chat Completions (streaming)
     ├─ 6. Stream tokens back to client via SSE
     ├─ 7. On completion: persist full message to DB
     └─ 8. Track token usage
```

### Prompt Strategy

**System prompt template (key sections):**
1. Role definition: "You are an expert GSEB science teacher..."
2. Curriculum context: class, subject, chapter
3. Explanation mode instructions
4. Language instruction
5. RAG context block (Phase 2)
6. Safety rules: never invent facts, label uncertainty
7. Format instructions: use markdown, LaTeX for math

**Context windowing:**
- Keep last N messages fitting within `MAX_CONTEXT_TOKENS` (configurable, default 6000).
- Always include the first system message.
- Trim from the oldest end.

---

## 6. Database Schema

### Core Tables

```sql
-- Schools
schools (
  id uuid PK,
  name text NOT NULL,
  board text DEFAULT 'GSEB',
  medium text DEFAULT 'English',
  created_at timestamptz
)

-- Users (extends Supabase auth.users)
profiles (
  id uuid PK REFERENCES auth.users,
  school_id uuid REFERENCES schools,
  role text CHECK (role IN ('student','teacher','admin')),
  full_name text,
  language_preference text DEFAULT 'english',
  is_active boolean DEFAULT true,
  created_at timestamptz
)

-- Student details
student_profiles (
  id uuid PK REFERENCES profiles,
  class_level int CHECK (class_level IN (11, 12)),
  preferred_subjects text[]
)

-- Subjects
subjects (
  id uuid PK,
  school_id uuid REFERENCES schools,
  name text NOT NULL,  -- Physics, Chemistry, Math, Biology
  class_level int,
  is_active boolean DEFAULT true
)

-- Chapters
chapters (
  id uuid PK,
  subject_id uuid REFERENCES subjects,
  name text NOT NULL,
  chapter_number int,
  syllabus_year int
)

-- Conversations
conversations (
  id uuid PK,
  student_id uuid REFERENCES profiles,
  school_id uuid REFERENCES schools,
  subject_id uuid REFERENCES subjects,
  chapter_id uuid REFERENCES chapters,
  title text,
  language text DEFAULT 'english',
  created_at timestamptz,
  updated_at timestamptz
)

-- Messages
messages (
  id uuid PK,
  conversation_id uuid REFERENCES conversations,
  role text CHECK (role IN ('user','assistant','system')),
  content text NOT NULL,
  explanation_mode text,
  image_url text,
  token_count int,
  is_flagged boolean DEFAULT false,
  created_at timestamptz
)

-- Saved answers
saved_answers (
  id uuid PK,
  student_id uuid REFERENCES profiles,
  message_id uuid REFERENCES messages,
  note text,
  created_at timestamptz
)

-- Answer feedback
answer_feedback (
  id uuid PK,
  message_id uuid REFERENCES messages,
  student_id uuid REFERENCES profiles,
  feedback_type text CHECK (feedback_type IN ('incorrect','unclear','helpful')),
  comment text,
  created_at timestamptz
)

-- Learning documents (Phase 2)
learning_documents (
  id uuid PK,
  school_id uuid REFERENCES schools,
  uploaded_by uuid REFERENCES profiles,
  subject_id uuid REFERENCES subjects,
  chapter_id uuid REFERENCES chapters,
  title text,
  file_path text,
  processing_status text DEFAULT 'pending',
  created_at timestamptz
)

-- Document chunks (Phase 2)
document_chunks (
  id uuid PK,
  document_id uuid REFERENCES learning_documents,
  school_id uuid REFERENCES schools,
  chunk_text text,
  metadata jsonb,
  embedding vector(1536),
  page_number int,
  created_at timestamptz
)

-- Practice questions
practice_questions (
  id uuid PK,
  conversation_id uuid REFERENCES conversations,
  question_text text,
  answer_text text,
  difficulty text,
  created_at timestamptz
)

-- Token usage
token_usage (
  id uuid PK,
  school_id uuid REFERENCES schools,
  student_id uuid REFERENCES profiles,
  conversation_id uuid REFERENCES conversations,
  prompt_tokens int,
  completion_tokens int,
  model text,
  created_at timestamptz
)
```

---

## 7. Authentication Strategy

- **Provider:** Supabase Auth (email/password).
- **Frontend:** Supabase JS client manages session; access token sent as `Authorization: Bearer <token>` header.
- **Backend:** Express middleware verifies the JWT using Supabase's public key.
- **Role:** Stored in `profiles.role`; checked server-side on every protected route.
- **School isolation:** Every query filters by `school_id` from the authenticated user's profile.
- **RLS:** Supabase Row-Level Security policies enforce school isolation at the DB layer as a second defense.

---

## 8. API Contracts (Phase 1)

### Auth
```
POST /api/v1/auth/login
  Body: { email, password }
  Response: { user, session }

POST /api/v1/auth/logout
  Auth: Bearer token

GET  /api/v1/auth/me
  Auth: Bearer token
  Response: { profile }
```

### Conversations
```
GET  /api/v1/conversations
  Auth: Bearer (student)
  Response: { conversations[] }

POST /api/v1/conversations
  Auth: Bearer (student)
  Body: { subjectId, chapterId?, language?, title? }
  Response: { conversation }

GET  /api/v1/conversations/:id
  Auth: Bearer (student, owns conversation)
  Response: { conversation, messages[] }

DELETE /api/v1/conversations/:id
  Auth: Bearer (student, owns conversation)
```

### Messages
```
POST /api/v1/conversations/:id/messages
  Auth: Bearer (student)
  Body: { content, explanationMode?, imageBase64? }
  Response: SSE stream of tokens, final JSON on [DONE]

GET  /api/v1/conversations/:id/messages
  Auth: Bearer
  Response: { messages[] }
```

### Subjects & Chapters
```
GET  /api/v1/subjects?classLevel=11
  Auth: Bearer
  Response: { subjects[] }

GET  /api/v1/subjects/:id/chapters
  Auth: Bearer
  Response: { chapters[] }
```

### Saved & Feedback
```
POST /api/v1/saved
  Auth: Bearer (student)
  Body: { messageId, note? }

GET  /api/v1/saved
  Auth: Bearer (student)
  Response: { savedAnswers[] }

POST /api/v1/feedback
  Auth: Bearer (student)
  Body: { messageId, feedbackType, comment? }
```

---

## 9. Security Decisions

| Decision | Choice | Reason |
|---|---|---|
| AI API key location | Server env only | Never expose to browser |
| Token verification | Supabase JWT, server-side | Tamper-proof |
| School isolation | Profiles.school_id + RLS | Defense in depth |
| File uploads | Supabase Storage + type/size check | Avoids direct disk writes |
| Input validation | Zod on all API bodies | Block malformed inputs |
| Rate limiting | express-rate-limit per user | Prevent AI cost abuse |
| CORS | Whitelist known frontend origin | Block cross-origin abuse |
| Secrets | .env, never committed | Standard secure practice |

---

## 10. Major Trade-offs

| Decision | Chosen | Alternative | Reason |
|---|---|---|---|
| Monorepo tool | pnpm workspaces | Turborepo | Simpler, sufficient for pilot |
| ORM | Supabase JS client + raw SQL | Prisma | Supabase client is well-integrated; Prisma can be added in Phase 2 |
| State management | TanStack Query + Zustand | Redux Toolkit | Less boilerplate, faster development |
| Streaming | SSE | WebSocket | Simpler for one-directional AI stream |
| Auth | Supabase Auth | Custom JWT | Battle-tested, free tier covers pilot |
| Vector DB | pgvector in Supabase | Pinecone | Same DB, no extra service cost |
