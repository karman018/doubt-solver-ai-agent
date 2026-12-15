# DoubtSolver AI 🧪⚛️📐🧬

**DoubtSolver AI** is an AI-powered Class 11 & 12 Science tutor (Physics, Chemistry, Mathematics, and Biology) built as an **academic and portfolio full-stack project** using **React, TypeScript, Express, Supabase, and Google Gemini (`@google/genai`)**.

> [!NOTE]
> This repository is configured for **academic and portfolio demonstration** powered directly by **Google Gemini** (`GEMINI_API_KEY` on the backend), supporting both **text doubts** and **photo/image doubts** in **English, Gujarati, Hindi, and Roman Gujarati**. It can run either with live **Supabase Auth + PostgreSQL (`pgvector`)** or zero-setup **In-Memory Demo Mode** locally.

---

## Key Features

- **Text & Photo Doubt Solving:** Students ask Science doubts by typing or uploading question photos (`JPEG`, `PNG`, `WebP`, up to 5 MB) processed via **Google Gemini Multimodal Vision** on the backend.
- **Step-by-Step Pedagogical Explanations:** Five modes (`Detailed`, `Simple`, `Step-by-Step`, `Exam Format`, `Practice Q`) with **KaTeX** LaTeX math equation rendering.
- **Multilingual Support:** Seamless question answering in **English**, **Gujarati (ગુજરાતી)**, **Hindi (हिंदी)**, and **Roman Gujarati**.
- **Real-Time Streaming (SSE):** Server-Sent Events stream Gemini responses chunk-by-chunk with phase timeouts, client abort support, retry/edit drafts, and truncated answer continuation.
- **Authentication & History:** Student **Sign In / Sign Up**, persistent conversation history, saved answers, and role dashboards.
- **Optional NCERT Curriculum Retrieval (RAG):** Supports textbook PDF extraction, chunking, and 768-dim `gemini-embedding-001` similarity search when PostgreSQL `pgvector` is connected; automatically falls back to honest general-AI mode without blocking chat if no RAG database is attached.
- **Running-Cost Safeguards:** Per-user hourly rate limiting (`30/hr`), daily question/token limits, conservative output token limits (`<= 2048`), bounded single retry on transient errors, and optional short-TTL response caching.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite 6, Tailwind CSS, Zustand, TanStack Query, KaTeX |
| **Backend** | Node.js (>= 22.13), Express, TypeScript, Zod, `express-rate-limit` |
| **AI Provider** | Google Gemini API via official `@google/genai` SDK (`gemini-3.5-flash-lite`, `gemini-2.5-flash-lite`, `gemini-embedding-001`) |
| **Database & Auth** | Supabase (PostgreSQL + `pgvector` + Auth + Storage) with built-in local Demo Mode fallback |
| **Testing & CI** | Vitest, Supertest, TypeScript compiler, GitHub Actions |

---

## Google Gemini Integration Architecture

```text
Student (React UI)
   │  Text / Image (JPEG, PNG, WebP) + Subject + Mode + Language
   ▼
Express Backend (/api/v1/conversations/:id/messages)
   ├─ 1. Auth + Zod Validation + Image Magic-Byte Check + Rate Limits
   ├─ 2. Optional NCERT RAG Lookup (gemini-embedding-001 @ 768 dims -> pgvector)
   │     └─ Gracefully falls back to general AI if RAG is unavailable
   ├─ 3. Response Cache Check (short TTL for stateless definition queries)
   └─ 4. @google/genai (GEMINI_API_KEY server-side only)
         ├─ Multimodal Vision parts (inlineData) for uploaded photos
         ├─ System prompt (curriculum + language + LaTeX formatting rules)
         └─ SSE Stream -> Persists Chat History -> Frontend KaTeX Render
```

### How Text & Image Workflows Work
- **Text Questions:** Validated, enriched with Class 11/12 subject context and optional textbook snippets, streamed from Gemini (`gemini-3.5-flash-lite` default), and saved to conversation history.
- **Image Questions:** Uploaded files undergo MIME + magic-byte + 5 MB validation, attach securely as base64 `inlineData` parts to `@google/genai`, and extract/solve visible equations without guessing blurry/unreadable photos (`reply UNREADABLE` guard for RAG extraction).

---

## Local Setup Instructions (Windows PowerShell)

### 1. Prerequisites
- **Node.js `>= 22.13`** (Node 24 LTS recommended)
- **npm**
- *(Optional)* A **Supabase** project for persistent Auth/DB/RAG (skip to use built-in In-Memory Demo Auth & DB)

### 2. Clone & Install Dependencies
```powershell
git clone https://github.com/karman018/doubt-solver-ai-agent.git
cd doubt-solver-ai-agent
npm install
```

### 3. Obtain a Google Gemini API Key
1. Sign in to **Google AI Studio**: `https://aistudio.google.com/apikey`
2. Click **Create API Key** and copy your key (`AIza...`).
3. Keep the key **strictly backend-only** (`apps/backend/.env`) — never put it in `apps/frontend/` or commit `.env` to Git.

### 4. Configure Backend Environment
```powershell
Copy-Item .env.example apps\backend\.env
```
Open `apps\backend\.env` and configure:
```env
PORT=4000
NODE_ENV=development
FRONTEND_URL=http://localhost:5173

# Required for live Gemini AI (leave blank for Demo AI responses)
GEMINI_API_KEY=your-gemini-api-key-here
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODEL=gemini-2.5-flash-lite
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_THINKING_LEVEL=LOW

# Optional Supabase (leave blank for local Demo DB/Auth)
SUPABASE_URL=
SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
```

### 5. Run Backend and Frontend
Start backend (`http://localhost:4000`) and frontend (`http://localhost:5173`) together:
```powershell
npm run dev
```
Or run separately in two terminals:
```powershell
npm run dev:backend
npm run dev:frontend
```

Open **`http://localhost:5173`** in your browser.
- You can create a student account via **Student Sign Up**, or in Demo Mode sign in with `student@demo.school` / `demo1234`.

---

## Verification & Tests

Run full TypeScript checks, production builds, and automated Vitest suites (uses mocked/demo AI when `GEMINI_API_KEY` is unset):
```powershell
npm run verify
```

---

## Known Limitations
- **Academic / Portfolio Scope:** Configured for single-project / demonstration usage rather than paid multi-school SaaS deployment.
- **Gemini Free Tier Limits:** Google AI Studio free tier imposes per-minute / per-day request limits (`429 RESOURCE_EXHAUSTED`); the app surfaces clear retry messages rather than billing automatically.
- **Optional NCERT RAG:** Textbook citations require Supabase `pgvector` migrations (`001`–`013`) and indexed school documents; without Supabase/documents, answers cleanly display a `"General AI explanation (not textbook-checked)"` notice.
- **Optional Local OCR:** `apps/backend/scripts/paddle_ocr_worker.py` remains an optional fallback disabled by default (`PILOT_LOCAL_OCR_ONLY=false`) because Gemini handles uploaded question images natively via multimodal vision.
