# DoubtSolver AI 🧪⚛️📐🧬

**Your Personal AI Science Tutor** — An intelligent tutoring platform for GSEB Class 11 & 12 students.

> AI-powered explanations for Physics, Chemistry, Mathematics, and Biology aligned to the GSEB/NCERT curriculum.

---

## Quick Start (Windows)

### Prerequisites
- Node.js v18+ (you have v24 ✓)
- npm v8+

### 1. Clone / Open in VS Code
The project is already open in your workspace.

### 2. Install all dependencies
```powershell
cd "c:\Users\karma\OneDrive\Desktop\doubt solver ai"
npm install
```

### 3. Configure environment
Backend reads `.env.example` keys into `apps/backend/.env`:
- `SUPABASE_URL` + `SUPABASE_PUBLISHABLE_KEY` (or legacy `SUPABASE_ANON_KEY`) + `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`; leave blank only in local non-production demo mode)
- `GEMINI_API_KEY` + `GEMINI_MODEL` (default: `gemini-3.5-flash-lite`; leave blank for `[DEMO MODE]` AI responses)

### 4. Start the backend
```powershell
npm run dev:backend
# Runs on http://localhost:4000
```

### 5. Start the frontend (new terminal)
```powershell
npm run dev:frontend
# Opens on http://localhost:5173
```

### 6. Open browser
Go to **http://localhost:5173**

### Demo Login Credentials
| Role | Email | Password |
|------|-------|----------|
| Student | student@demo.school | demo1234 |
| Teacher | teacher@demo.school | demo1234 |
| Admin | admin@demo.school | demo1234 |

---

## Demo Mode

When `GEMINI_API_KEY` (and `OPENAI_API_KEY`) is not set, AI responses run in **Demo Mode** (`[DEMO MODE]`). When `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are not set, auth and storage run in **In-Memory Demo Mode**:
- Authentication works with the demo accounts above (disabled when `NODE_ENV=production`)
- Conversations are stored in memory (reset on server restart)
- The UI is fully functional to demonstrate the experience

---

## Project Structure

```
doubt-solver-ai/
├── apps/
│   ├── frontend/          # React + Vite + Tailwind + shadcn/ui
│   │   └── src/
│   │       ├── pages/     # LoginPage, DashboardPage, ChatPage, etc.
│   │       ├── components/# MessageBubble, ChatInput, Sidebar, etc.
│   │       ├── store/     # Zustand: authStore, chatStore
│   │       └── services/  # api.ts (axios client + SSE streaming)
│   └── backend/           # Express + TypeScript
│       └── src/
│           ├── routes/    # auth, conversations, messages, subjects, saved
│           ├── controllers/
│           ├── services/ai/ # AI orchestration, prompt builder
│           ├── middleware/ # auth, role, validate, ratelimit
│           ├── demo/      # In-memory demo data
│           └── tests/     # Vitest + Supertest
└── packages/
    └── shared/            # TypeScript types shared between frontend/backend
```

---

## Running Tests

```powershell
# Full workspace verification (shared build + backend/frontend typecheck & build + all Vitest suites)
npm run verify

# Or run individual workspace test suites:
npm run test --workspace=apps/backend
npm run test --workspace=apps/frontend
```

**Latest verified test run: `112/112` passed** (`105` backend tests across `9` suites + `7` frontend tests in offline/demo test mode). See [`TEST_REPORT.md`](TEST_REPORT.md) and [`REMAINING_BLOCKERS.md`](REMAINING_BLOCKERS.md) for staging & content status.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS |
| UI Components | shadcn/ui (Radix primitives) |
| Math Rendering | KaTeX via rehype-katex |
| Markdown | react-markdown + remark-math |
| State | TanStack Query + Zustand |
| Backend | Node.js, Express, TypeScript |
| Validation | Zod |
| Auth | Supabase Auth (JWT) |
| Database | Supabase PostgreSQL + pgvector (Phase 2) |
| AI | Google Gemini API (`@google/genai`, server-side only) + optional OpenAI fallback |
| Streaming | Server-Sent Events (SSE) |

---

## Development Phases

| Phase | Status | Description |
|-------|--------|-------------|
| **Phase 1** | ✅ **Complete** | Auth, Chat, Subject/Chapter, AI, History, Saved |
| **Phase 2** | ✅ **Complete** | NCERT/GSEB RAG + PDF/TXT/MD upload + Image analysis + Multilingual (Gujarati Unicode & Roman Gujarati) |
| **Phase 3** | ✅ **Complete (Single-School Pilot)** | Teacher portal (RAG docs, flagged Q&A review, anonymized insights) + School Admin control plane + 200-question Benchmark |
| Phase 4 | 🔄 **Stabilized (Staging Migration 005 Pending Approval)** | RLS hardening (`004`–`005`), automatic zero-restart RAG lifecycle, school/student quotas, and Gyanmanjari Vidyapith pilot readiness |

---

## Supabase Database Migrations

Apply `001_initial.sql` through `005_stabilization_rag_quotas.sql` in `apps/backend/src/db/migrations/` in exact order in the Supabase SQL Editor. See [`OPERATOR_SETUP.md`](OPERATOR_SETUP.md) for the complete runbook.

---

## Security Notes

- `GEMINI_API_KEY` (and optional `OPENAI_API_KEY`) are **server-side only** — never sent to the browser
- JWT verified on every protected request
- School ID enforced on all data queries, attachments, and RAG document/chunk retrieval
- Rate limiting: 30 AI requests/student/hour
- Input validation via Zod on all endpoints

---

## License

Proprietary — DoubtSolver AI. Built for GSEB schools, Gujarat, India.
