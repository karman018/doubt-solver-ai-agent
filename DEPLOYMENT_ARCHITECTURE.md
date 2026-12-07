# DoubtSolver AI — Continuous Deployment (CD) Architecture

This document defines the controlled deployment architecture for **DoubtSolver AI** once both developers collaborate via Pull Requests into `main`.  
Production deployment is **NOT active** and requires explicit owner approval plus hosting secrets.

---

## 1. Architecture & Hosting Fit (Based on Actual Codebase)

| Component | Runtime Characteristics | Recommended Hosting Model | Build Command |
| :--- | :--- | :--- | :--- |
| **Frontend** (`apps/frontend`) | Static React 18 + Vite + KaTeX SPA (`dist/`) | Static host / CDN (e.g., Vercel, Netlify, Cloudflare Pages, Render Static) | `npm run build --workspace=packages/shared && npm run build --workspace=apps/frontend` |
| **Backend** (`apps/backend`) | Long-lived Express API + Server-Sent Events (SSE) + persistent Python child process (`paddle_ocr_worker.py --serve`) | **Container / Persistent VM** (`apps/backend/Dockerfile` on Render Web Service, Railway, Fly.io, or VPS) | `npm run build --workspace=packages/shared && npm run build --workspace=apps/backend` |
| **Database & Storage** | Managed Supabase PostgreSQL + `pgvector` (`vector(768)`) + Auth + Private Buckets | Supabase Project (Staging separate from Production) | Ordered SQL migrations `001` through `014` |

> [!IMPORTANT]
> **Why Backend Cannot Use Pure Serverless Functions:**  
> `apps/backend` keeps a warm persistent Python worker (`.venv-ocr` / `paddle_ocr_worker.py`) in memory via stdin/stdout and streams SSE replies. Use a persistent container host via [`apps/backend/Dockerfile`](apps/backend/Dockerfile) rather than ephemeral serverless functions.

---

## 2. Environment Separation & Variable Map

Never share database projects, Supabase secret keys, or API keys between **Staging** and **Production**.

### Frontend Public Build Variables (`apps/frontend`)
- `VITE_API_URL` — Exact HTTPS URL of the matching backend environment (never put secret keys in frontend variables).

### Backend Server-Only Runtime Variables (`apps/backend`)
- Core Server: `PORT`, `NODE_ENV=production`, `REQUIRE_LIVE_SUPABASE=true`, `FRONTEND_URL` (strict CORS origin).
- Supabase: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`.
- Non-Gemini AI & Embeddings: `OPENAI_API_KEY`, `PILOT_GEMINI_DISABLED=true`, `PILOT_LOCAL_OCR_ONLY=true`, `EMBEDDING_PROVIDER=openai`, `OPENAI_EMBEDDING_MODEL=text-embedding-3-small`, optional `CUSTOM_LLM_API_KEY` + `CUSTOM_LLM_BASE_URL`.
- OCR Worker: `PADDLEOCR_PYTHON` (automatically `/app/.venv-ocr/bin/python` inside Docker), `OCR_TIMEOUT_MS=35000`, `MAX_OCR_QUEUE_DEPTH=8`.
- Budget & Abuse Caps: `DAILY_SCHOOL_TOKEN_QUOTA`, `DAILY_STUDENT_TOKEN_QUOTA`, `MONTHLY_STUDENT_TOKEN_QUOTA`, `DAILY_STUDENT_USD_BUDGET`, `MONTHLY_STUDENT_USD_BUDGET`, `MAX_STUDENT_DAILY_QUESTIONS`, `MAX_STUDENT_DAILY_IMAGES`, `MAX_STUDENT_CONCURRENT_AI`, `AI_TURN_RESERVE_USD`.

---

## 3. Database Migration Strategy (`001`–`014`)

1. All schema updates live in [`apps/backend/src/db/migrations/`](apps/backend/src/db/migrations/) as **additive, ordered SQL files**.
2. Apply migrations in exact numerical sequence (`001` -> `014`) on **Staging Supabase first**, verify with `npm run check:supabase --workspace=apps/backend`, and run `npm run reindex:embeddings --workspace=apps/backend -- --dry-run`.
3. Never delete historical migrations or drop `pgvector` tables automatically from CI/CD.
4. Apply migrations to **Production Supabase** only after Staging validation succeeds and a database backup/snapshot is confirmed.

---

## 4. Safe Deployment Gates & Staging Auto-Deploy Flow

1. **Pull Request Gate (`.github/workflows/ci.yml`):** Typecheck, shared/backend/frontend build, Vitest unit/integration suite, Python worker AST check, zero-Gemini check, and secret-hygiene check must pass before merging to `main`.
2. **Staging CD Template (`.github/workflows/cd-staging.yml`):**
   - Currently restricted to manual `workflow_dispatch` so nothing deploys unexpectedly.
   - Once you provision a Staging container host + Static host and save `STAGING_BACKEND_DEPLOY_HOOK` and `STAGING_FRONTEND_DEPLOY_HOOK` under GitHub **Settings -> Environments -> `staging`**, uncomment the `workflow_run` trigger in `.github/workflows/cd-staging.yml` so every green `main` CI run deploys automatically to Staging.
3. **Production Gate (Manual Approval Required):**
   - Create a separate GitHub Environment **`production`** with **Required reviewers** (both developers / owner) enabled.
   - Only promote tested `main` commits/tags to Production after verifying Staging `/health`, `/ready`, live doubt streaming, and local PaddleOCR preview.

---

## 5. Rollback Guidance

1. **Application Code Rollback:**
   - On your container/static host, re-deploy the previous known-good Git commit SHA / container image tag, OR revert the bad merge commit on GitHub via a **Revert PR** (`git revert -m 1 <merge-sha>` -> PR -> `main`). Never force-push `main`.
2. **Emergency AI Spend / Incident Halt (No Redeploy Needed):**
   - Log in as Platform Owner -> **Platform Owner Dashboard -> AI Controls** -> enable the **AI Kill Switch** or disable **Hard Tier Escalation** immediately.
3. **Database Rollback Safety:**
   - Avoid destructive down-migrations in production. Write additive hotfix migrations (`015_...`) or restore from Supabase Point-in-Time Recovery (PITR) / pre-deploy snapshot if an unrecoverable data mutation occurred.
