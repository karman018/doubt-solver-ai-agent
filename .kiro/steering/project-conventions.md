---
inclusion: always
---

# DoubtSolver AI — Project Conventions

## Project Identity
- Product: DoubtSolver AI — AI-powered science tutor for GSEB Class 11 & 12
- Monorepo: `apps/frontend` (React/Vite), `apps/backend` (Express), `packages/shared` (types)
- Target: Gujarat, India school students. Primary subjects: Physics, Chemistry, Mathematics, Biology.

## Architecture Rules
- AI API calls ONLY on the backend. Never call OpenAI from the frontend.
- All API routes under `/api/v1/`
- Every response shape: `{ success: boolean, data?: T, error?: string }`
- Validate all API inputs with Zod schemas
- Backend runs demo mode when SUPABASE_URL or OPENAI_API_KEY are unset
- Demo mode must clearly label responses as simulated

## Code Style
- TypeScript strict mode in all packages
- No `any` types in critical paths
- Shared types live in `packages/shared/src/types/`
- Use `cn()` from `lib/utils.ts` for conditional className
- React components: functional only, no class components
- File names: PascalCase for components, camelCase for services/utils

## Security Rules (NEVER VIOLATE)
- Never put API keys in frontend code
- Always verify JWT on the backend before responding
- Always check `school_id` ownership before returning data
- Sanitize all user inputs
- Rate limit AI endpoints

## Demo Mode Behavior
- Demo credentials: student@demo.school / teacher@demo.school / admin@demo.school (password: demo1234)
- Demo tokens: `demo-student-token-001`, `demo-teacher-token-001`, `demo-admin-token-001`
- In-memory demo store resets on server restart
- Always label demo responses with `[DEMO MODE]` prefix

## Current Phase
Phase 1 MVP — core auth, chat, subject/chapter selection, AI responses, conversation history.
Phase 2 = RAG + PDF upload + image analysis
Phase 3 = Teacher/Admin dashboards + multi-school
