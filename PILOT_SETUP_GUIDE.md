# DoubtSolver AI — Supervised School Pilot Setup Guide (20–25 Students)

This guide covers everything needed to move **DoubtSolver AI** from verified Gemini-free code into a supervised **20–25 student live pilot**.  
All Gemini SDKs (`@google/genai`, `@google/generative-ai`), Gemini routing paths, Gemini OCR/vision fallbacks, and Gemini embeddings have been removed from active runtime code.

---

## 1. AI Provider Accounts & API Keys

### Primary Provider (Required): OpenAI API Platform
A **single `OPENAI_API_KEY`** can power **all three difficulty tiers AND NCERT embeddings**:
- **Easy tier** (`gpt-6-luna`, fallback `gpt-5.4-nano`)
- **Medium tier** (`gpt-4o-mini`, fallback `gpt-6.1-terra`)
- **Hard tier** (`gpt-4o`, or routed via custom OpenAI-compatible gateway if enabled)
- **Embeddings** (`text-embedding-3-small` configured at `768` dimensions)

> [!IMPORTANT]
> **Can Easy, Medium, and Hard share one API key?**  
> **Yes.** Put a single prepaid `OPENAI_API_KEY` in the backend environment. Only add `CUSTOM_LLM_API_KEY` + `CUSTOM_LLM_BASE_URL` if you intentionally want Hard/Medium models such as `claude-sonnet-5.5` or `claude-haiku-5.5` served through an OpenAI-compatible gateway (for example OpenRouter or an enterprise proxy).

### Optional Secondary Gateway (`CUSTOM_LLM_*`)
- Used only if configured (`CUSTOM_LLM_API_KEY` + `CUSTOM_LLM_BASE_URL`).
- Registry supports OpenAI-compatible models such as `claude-haiku-5.5`, `claude-sonnet-5.5`, and `claude-sonnet-4`.

---

## 2. Billing, Prepaid Credits & Cost Safeguards (Before Enabling Keys)

1. **Prepaid Billing Only:** Fund your OpenAI API account with a small initial prepaid balance (for example **$10–$20 USD** for a 20–25 student pilot).
2. **Disable Auto-Recharge:** Keep automatic card top-up **OFF** so a loop or unexpected surge can never charge beyond your prepaid wallet.
3. **Provider-Side Monthly Hard Cap:** Set a low monthly spend limit (e.g. **$15–$25 USD**) in the OpenAI Organization Billing settings + email alerts at 50% and 80%.
4. **Data Privacy & Student Safety:** Ensure API training opt-out / Zero Data Retention (ZDR) settings are enabled in your provider org, and avoid uploading personally identifiable student metadata inside prompts (prompts send only academic question text, class level, subject, and retrieved textbook excerpts).

---

## 3. Backend Environment Variables (Do NOT commit secrets)

Configure these variables in your backend `.env` / hosting environment before live launch (never commit `.env` files to Git):

| Variable | Recommended Pilot Value | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` (live) or `development` (local) | Controls strict production checks in `apps/backend/src/config/env.ts` |
| `REQUIRE_LIVE_SUPABASE` | `true` (for live staging/pilot) | Prevents silent Demo DB/Auth fallback |
| `FRONTEND_URL` | Your exact frontend origin (`https://...`) | Strict CORS allowlist |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` | Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` (or legacy `anon` JWT) | Supabase public auth client key |
| `SUPABASE_SECRET_KEY` | `sb_secret_...` (or legacy `service_role` JWT) | Backend-only privileged Supabase key (never expose to frontend) |
| `OPENAI_API_KEY` | `sk-...` | Primary non-Gemini LLM & `text-embedding-3-small` key |
| `CUSTOM_LLM_API_KEY` | *(optional)* | Gateway key for `custom_openai` models |
| `CUSTOM_LLM_BASE_URL` | *(optional)* | Gateway base URL (e.g. `https://openrouter.ai/api/v1`) |
| `EMBEDDING_PROVIDER` | `openai` | Active RAG embedding provider (`openai` or `local_hash` in offline dev) |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | Active RAG embedding model |
| `EMBEDDING_DIMENSIONS` | `768` | Matches pgvector `vector(768)` column |
| `PADDLEOCR_PYTHON` | *(optional override)* | Path to `.venv-ocr` Python binary (auto-detected if `.venv-ocr` exists in repo root) |
| `MAX_OCR_QUEUE_DEPTH` | `8` | Bounds concurrent/queued local PaddleOCR jobs |

### Budget & Rate-Limit Environment Variables
| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `DAILY_SCHOOL_TOKEN_QUOTA` | `500000` | Daily school token ceiling |
| `DAILY_STUDENT_TOKEN_QUOTA` | `50000` | Daily per-student token cap |
| `MONTHLY_STUDENT_TOKEN_QUOTA` | `1000000` | Monthly per-student token cap (`20 × daily` if unset) |
| `DAILY_STUDENT_USD_BUDGET` | `0.50` | Daily per-student estimated USD cap |
| `MONTHLY_STUDENT_USD_BUDGET` | `5.00` | Monthly per-student estimated USD cap |
| `MAX_STUDENT_DAILY_QUESTIONS` | `60` | Daily per-student question count limit |
| `MAX_STUDENT_DAILY_IMAGES` | `25` | Daily per-student photo/image attachment limit |
| `MAX_STUDENT_CONCURRENT_AI` | `2` | Active in-flight AI reservation slots per student |
| `AI_TURN_RESERVE_USD` | `0.01` (`0.004` if Hard disabled) | Worst-case pre-flight USD reservation per request |

> Note: `GEMINI_API_KEY` is ignored at runtime and does **not** satisfy `aiConfigured`. Leave it unset or removed.

---

## 4. Supabase Setup & SQL Migration Order

Apply migrations from `apps/backend/src/db/migrations/` in exact numerical order (`001` through `014`) in Supabase SQL Editor or your migration pipeline:

1. `001_initial.sql` through `012_pilot_v10_hardening.sql` (base schema, RAG pgvector tables, RLS hardening, audit/review workflows, platform owner governance).
2. `013_model_routing_v11.sql` — unlocks non-Gemini active providers (`openai`, `custom_openai`), Easy/Medium/Hard model routing configuration, and **embedding vector space isolation** (`embedding_space`, `embedding_model`).
3. `014_pilot_budget_and_telemetry.sql` — adds Phase 9 telemetry columns on `token_usage`, creates `ai_budget_reservations` with RLS, and installs atomic `reserve_ai_budget` & `reconcile_ai_budget` PostgreSQL RPCs.

---

## 5. Local PaddleOCR Worker Setup (`.venv-ocr`)

Student question photos are processed **locally** by `apps/backend/scripts/paddle_ocr_worker.py` — images are **never** forwarded to external OCR or Gemini/GPT vision fallback.

1. Create and populate the Python environment at the repository root:
   ```bash
   python -m venv .venv-ocr
   ```
2. Activate it and install PaddlePaddle + PaddleOCR (`paddlepaddle`, `paddleocr`):
   - Windows PowerShell: `.venv-ocr\Scripts\Activate.ps1`
   - Linux/macOS: `source .venv-ocr/bin/activate`
3. Verify the worker resolves cleanly (`resolvePaddleOcrPythonPath()` automatically detects `.venv-ocr/Scripts/python.exe` or `.venv-ocr/bin/python`).
4. **OCR Scope Note for Teachers/Students:** Local PaddleOCR uses English/math recognition (`PP-OCR`) and excels on printed physics/chemistry/maths text, signs (`+3 µC`, `−3 µC`), numbers, and equations. Blurry images or diagram-only photos intentionally pause for clearer upload or student diagram description (`needs_diagram_description`), and non-Latin handwritten scripts should prompt students to type or confirm in the editable OCR preview box.

---

## 6. NCERT Embeddings Safe Re-Indexing (`text-embedding-3-small`)

Because historical NCERT/school chunks were indexed under `gemini:gemini-embedding-001:768`, active RAG blocks mixing incompatible embedding spaces even though both use 768 dimensions.

1. First run a **read-only dry run** to inspect current chunks:
   ```bash
   npm run reindex:embeddings --workspace=apps/backend -- --dry-run
   ```
2. Once `OPENAI_API_KEY`, Migration `013`, and Migration `014` are active on staging/pilot, run the full re-index:
   ```bash
   npm run reindex:embeddings --workspace=apps/backend -- --apply
   ```
3. Verify in the Platform Owner Dashboard that active embedding space matches `openai:text-embedding-3-small:768`.

---

## 7. Build, Verify & Start Services

```bash
npm install
npm run verify
npm run build
```

- Start Backend & Frontend via your process manager (or local staging via workspace scripts in `package.json`).
- Inspect `GET /api/v1/health` (or `/health`) after boot to confirm `supabaseConfigured: true`, `aiConfigured: true`, and zero Gemini provider references.

---

## 8. Post-Deploy Smoke Checks (Mandatory Before Opening to 20–25 Students)

Execute these live checks on staging before student onboarding:
1. **Easy Text Doubt** (English): Confirm SSE stream completes, Easy tier model runs, `token_usage` logs `provider='openai'`, `difficulty='easy'`, non-zero `estimated_cost_usd`.
2. **Medium Numerical** (English / Gujarati / Roman Gujarati): Confirm Medium model + KaTeX math steps + NCERT citations appear cleanly.
3. **Hard Reasoning Doubt**: Confirm Hard tier (or escalation) answers accurately and respects `disableHardEscalation` toggle in Platform Owner settings.
4. **Hindi & Gujarati Language Switch**: Confirm student doubts answered cleanly in English, Hindi, Gujarati script, and Roman Gujarati.
5. **Photo Doubt -> PaddleOCR Preview -> Submit**:
   - Clear printed numerical (e.g., `+3 µC`, `−3 µC`, `20 cm`) -> editable OCR preview preserves values -> student edits/confirms -> submitted as text -> answered via RAG + LLM.
   - Blurry image -> clear recovery prompt (`unreadable`) without cloud fallback.
   - Diagram-dependent image -> `needs_diagram_description` prompt without guessing.
6. **Budget Guardrail Check**: Temporarily confirm concurrency (`MAX_STUDENT_CONCURRENT_AI=2`) and daily token/USD caps block excess calls cleanly with HTTP `429`, and confirm `reserve_ai_budget` failure fails closed with `503`.
7. **Admin & Owner Dashboards**: Log in as `school_admin` -> inspect Pilot Guardrails & Daily AI Call Telemetry (difficulty breakdown, active students today, OCR failure %, latency, per-student usage). Confirm zero API keys are exposed in responses or UI.

---

## 9. Onboarding 20–25 Pilot Students Safely

1. Obtain required school authorization / parental consent notice for participating Class 11–12 students.
2. Create or bulk-import only the **20–25 pilot students** via School Admin bulk import (`POST /api/v1/admin/users/import`) — never import unrelated school-wide CSVs prematurely.
3. Issue one-time credential slips (`POST /api/v1/admin/users/import/:jobId/credentials`) with temporary passwords forced to change or pilot-scoped.
4. Configure Platform Owner pilot safeguards (`PlatformOwnerDashboard`):
   - Set **Global Daily USD Budget** (e.g. `$2.00–$5.00/day` for 25 students)
   - Keep **Kill Switch** ready in Platform Owner AI Controls
   - Review Admin Telemetry & Flagged Doubts daily during Week 1.
