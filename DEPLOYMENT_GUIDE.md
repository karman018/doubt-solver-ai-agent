# DoubtSolver AI — Pilot Deployment & Operations Guide

## 1. Prerequisites

- **Node.js:** `>=22.13.0` or `>=24.x` (required by `pdfjs-dist@6.5.438`).
- **Supabase Project:** PostgreSQL with `pgvector` extension enabled, Supabase Auth, and private Storage buckets (`doubt-attachments` and `learning-materials`).
- **Google Gemini API Key:** `GEMINI_API_KEY` (server-side only). Optionally configure `OPENAI_API_KEY` or custom provider fallback.

---

## 2. Environment Configuration

Copy `.env.example` to `apps/backend/.env` and configure:

- **Production Guardrail:** When `NODE_ENV=production`, `apps/backend/src/config/env.ts` **blocks startup** unless live Supabase credentials and an AI provider key are configured, rejects swapped keys (`sb_secret_` vs `sb_publishable_`), and disables demo auth/store fallback. Set `REQUIRE_LIVE_SUPABASE=true` to enforce live database checks in non-production staging too.
- **Read-Only Connection Check:** Run `npm run check:supabase --workspace=apps/backend`.
- **CORS:** Set `FRONTEND_URL` to your deployed frontend origin (HTTPS). Unauthorized origins receive HTTP `403`.
- **Quotas & Fair-Use:**
  - `DAILY_SCHOOL_TOKEN_QUOTA` (`500000` default; persisted per-school in `schools.daily_quota_tokens`)
  - `DAILY_STUDENT_TOKEN_QUOTA` (`50000` tokens/student/day)
  - `MAX_STUDENT_DAILY_QUESTIONS` (`60` questions/student/day)
  - `MAX_STUDENT_DAILY_IMAGES` (`25` image doubts/student/day)
- **Frontend:** `apps/frontend` only uses `VITE_API_URL` — never place Gemini or Supabase secret keys in frontend environment variables. KaTeX styles and fonts bundle locally without external CDN fetches.

---

## 3. Database Migration Sequence (`001`–`010`, Supabase SQL Editor)

Apply migrations strictly in order (`001` through `010`):
1. `apps/backend/src/db/migrations/001_initial.sql` — Core tables & initial RLS.
2. `apps/backend/src/db/migrations/002_curriculum_rag.sql` — `learning_documents`, `document_chunks` (`vector(768)`), `curriculum_topics`, `teacher_corrections`, `match_document_chunks`, private `doubt-attachments` bucket.
3. `apps/backend/src/db/migrations/003_reliability_audit.sql` — `client_request_id` idempotency index & append-only `audit_logs`.
4. `apps/backend/src/db/migrations/004_security_hardening_rls.sql` — Least-privilege SQL grants, operation-specific RLS policies, immutable owner/integrity triggers.
5. `apps/backend/src/db/migrations/005_stabilization_rag_quotas.sql` — `schools.daily_quota_tokens` & `active_subjects`, private `learning-materials` bucket, daily aggregation RPCs, document lifecycle constraints, non-admin governance blocks.
6. `apps/backend/src/db/migrations/006_multimodal_figures_rag.sql` — `document_figures` multimodal figure extraction & `match_document_figures` RPC.
7. `apps/backend/src/db/migrations/007_report_evidence_immutable.sql` — Immutable `report_evidences` evidence snapshots.
8. `apps/backend/src/db/migrations/008_user_deletion_governance.sql` — `user_deletion_jobs` & verified Auth/DB/Storage deletion workflow.
9. `apps/backend/src/db/migrations/009_report_review_notifications.sql` — `report_review_history`, `user_notifications`, extended `teacher_corrections`, correction diagrams.
10. `apps/backend/src/db/migrations/010_bulk_user_management.sql` — `schools.school_code`, `profiles` bulk/login/synthetic columns, `user_import_jobs`, `user_import_rows`, `bulk_selection_snapshots`, `bulk_operation_jobs`, `bulk_operation_items`.

---

## 4. Build, Verification & Startup Commands

```bash
npm ci
npm run verify
npm run build --workspace=packages/shared && npm run build --workspace=apps/backend
node apps/backend/dist/index.js
```

Health & readiness endpoints:
- `GET /health` — Process health & demo/live status
- `GET /ready` — Validates live environment & DB connectivity (`503` if unready; never exposes secrets)

Startup recovery jobs (executed automatically on backend boot):
- `ragService.recoverInterruptedJobs()`
- `recoverInterruptedImportJobs()`
- `recoverInterruptedBulkOperationJobs()`

See [`OPERATOR_SETUP.md`](OPERATOR_SETUP.md) for no-SMTP bulk onboarding, forced first-login password change, fair-use quotas, and the pilot incident/rollback runbook.
