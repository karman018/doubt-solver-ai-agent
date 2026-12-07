# DoubtSolver AI — Security Audit Report (Version 8)

## 1. Threat Model & Multi-Tenant Isolation

DoubtSolver AI separates tenants (`schools`) and user roles (`student`, `teacher`, `admin`) across **two independent enforcement layers**:
1. **Express API & Middleware Layer** (`requireAuth`, `requireRole`, school ownership filters, UUID format guards, CORS origin allowlist, `authLimiter` + `aiRateLimit`).
2. **Supabase PostgreSQL RLS, Grants & Triggers Layer** (Migrations `001`–`005`, ensuring direct Data API calls using student or teacher JWTs cannot bypass API rules).

---

## 2. Security Controls Fixed & Verified in Version 8

### A. Official Curriculum Governance & Direct Data API Protection (`005_stabilization_rag_quotas.sql`)
- **Defect Addressed:** Teachers could not approve official NCERT/GSEB docs in Express, yet SQL RLS needed strict matching rules so direct Supabase REST/Data API JWT calls cannot bypass Express controls.
- **Controls Added:**
  - `learning_docs_review_non_self` policy requires `admin` role whenever `source_type IN ('ncert_textbook', 'gseb_syllabus')`, and enforces `uploaded_by <> auth.uid()` and `processing_status = 'indexed'` for peer teacher reviews.
  - `guard_learning_documents_integrity()` trigger enforces:
    - Non-admins cannot change `source_type` (`NCERT`/`GSEB` reclassification prevention).
    - Non-admins cannot approve, reject, or change `archived_at` on `ncert_textbook` / `gseb_syllabus`.
    - `approval_status = 'approved'` is rejected unless `processing_status = 'indexed'` and `chunk_count > 0`.
    - `uploaded_by` and `school_id` are immutable across updates.
  - `document_chunks_select_approved_school` policy & `match_document_chunks(...)` RPC require `ld.approval_status = 'approved'`, `ld.processing_status = 'indexed'`, and `ld.archived_at IS NULL`.
- **Execution Note:** Defined in `apps/backend/src/db/migrations/005_stabilization_rag_quotas.sql`; awaiting explicit owner approval before applying to live Supabase.

### B. Authentication, Password Recovery & Account Deactivation
- **Recovery Token Escalation Prevention (`confirmRecoveryPassword`):** Rejects regular session JWTs (`403`) unless Supabase `amr` claims contain `'recovery'`, `'otp'`, or `'invite'`, or PKCE verification succeeds via `code` / `tokenHash`. Always re-checks `profiles.is_active` and records `audit_logs`.
- **Dedicated Auth Rate Limiter (`authLimiter`):** Applied on `/api/v1/auth/login`, `/api/v1/auth/refresh`, and `/api/v1/auth/reset-password-confirm` (`15` min window, `max: 30` in production/runtime).
- **Immediate Deactivation Enforcement:**
  - Live Supabase mode applies `ban_duration` when deactivating a user in `updateSchoolUserStatus` and re-checks `profiles.is_active` during `login` AND `refreshSession`.
  - Demo mode normalizes emails cleanly and verifies `isActive` inside both `login` and `requireAuth`.

### C. Private Storage & Attachment Integrity
- Storage buckets `doubt-attachments` (student photos) and `learning-materials` (raw uploaded curriculum files) are forced `public = false` in migrations and only accessed server-side.
- `GET /api/v1/attachments/:id` enforces authentication, school isolation, conversation ownership (students see only their own attachments), `isUuid` validation, and `Content-Disposition: inline`.
- `DELETE /api/v1/conversations/:id` deletes associated attachment storage objects and `saved_answers` records cleanly.

### D. Privacy, Secret Hygiene & Transport Security
- `.env` files are never bundled or tracked; frontend code accesses `/api/v1/*` only using public session JWTs and `VITE_API_URL`.
- KaTeX styling is bundled locally (`katex/dist/katex.min.css`) with zero external `cdn.jsdelivr.net` dependency.
- Unauthorized CORS origins receive HTTP `403` (never unhandled `500`), `/ready` omits environment internals, and CI scans compiled bundles for accidental API/service-role key strings.
