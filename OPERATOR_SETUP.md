# DoubtSolver AI — Operator & Founder SaaS Setup Guide (Version 10)

This guide explains how the **Platform Owner (Founder)** and **School Administrators** configure Supabase, execute database migrations `001`–`012`, manage school administrators cleanly, enforce role separation (`Teacher` uploads vs `School Admin` / `HOD` governance), and run pilot operations safely.

---

## 1. Prerequisites

- **Node.js:** `>=22.13.0 || >=24`
- **Backend Environment (`apps/backend/.env`):** Set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`), `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`), and `GEMINI_API_KEY`. Optional SaaS owner security hardening: `PLATFORM_OWNER_MFA_REQUIRED=true` (enforces Supabase AAL2 MFA on `/api/v1/owner/*`). Copy `.env.example`; **never** commit `.env` or expose secrets in `apps/frontend/`.
- **Production Mode (`NODE_ENV=production`):** Blocks startup when keys are missing/placeholder/swapped and disables demo authentication.

---

## 2. Database Migration Sequence (`001`–`012`, Supabase SQL Editor)

Execute migrations **in exact numerical order** (`001` through `012`):
1. `001_initial.sql` — Core multi-school tables & initial RLS
2. `002_curriculum_rag.sql` — Vector store (`vector(768)`), RAG governance, `doubt-attachments` private bucket
3. `003_reliability_audit.sql` — Message `client_request_id` idempotency index & `audit_logs`
4. `004_security_hardening_rls.sql` — Least-privilege grants & operation-specific RLS policies
5. `005_stabilization_rag_quotas.sql` — `schools.daily_quota_tokens` & `active_subjects`, `learning-materials` private bucket, daily token aggregation RPCs, document `archived`/`queued` guards
6. `006_multimodal_figures_rag.sql` — `document_figures` multimodal figure index & `match_document_figures` RPC
7. `007_report_evidence_immutable.sql` — Immutable `report_evidences` evidence snapshots
8. `008_user_deletion_governance.sql` — `user_deletion_jobs` & safe permanent deletion cascade/reassignment controls
9. `009_report_review_notifications.sql` — `report_review_history`, `user_notifications`, extended `teacher_corrections`
10. `010_bulk_user_management.sql` — `schools.school_code`, `profiles` identity/login/synthetic flags, import & bulk operation tables
11. `011_saas_platform_owner_governance.sql` *(Applied on Live Staging)* — `platform_owners` allowlist, `school_memberships`, `platform_ai_settings`, `platform_ai_config_versions`, `provider_error_events`, `schools` SaaS governance/ceiling columns, `profiles.is_academic_reviewer` & `permissions`, and integrity triggers
12. `012_pilot_v10_hardening.sql` *(Applied on Live Staging)* — Idempotent legacy teacher backfill (`'all_subjects'` permission where pre-012 `assigned_subjects` & `assigned_classes` are empty), `get_platform_school_usage_summary` `service_role`-only aggregation RPC, and `trg_guard_learning_documents_delete` trigger protecting approved/archived/official/peer materials

---

## 3. Bootstrapping the Sole Platform Owner Account

Existing `'admin'` school accounts are automatically treated as `school_admin` and are **never** promoted to `platform_owner`. Provision your single Founder account via environment variables (never hardcoded):

```bash
OWNER_BOOTSTRAP_EMAIL="founder@yourdomain.com" \
OWNER_BOOTSTRAP_PASSWORD="<strong-unique-password>" \
OWNER_BOOTSTRAP_NAME="Platform Founder" \
npm run bootstrap:owner --workspace=apps/backend
```

For production, enroll TOTP/WebAuthn MFA on this account in Supabase Auth and set `PLATFORM_OWNER_MFA_REQUIRED=true` in backend env.

---

## 4. Founder Control Plane (`/owner`) Operations

- **Schools & Admins (`Manage Admins`):** Every registered school card displays exact assigned school administrators (`admins`), active/disabled state, setup readiness, and total admin count. Open **Manage Admins** to assign a new admin (`'school_admin'` one-time slip metadata), replace an admin, or revoke an admin with confirmation while automatically protecting the last active school admin. Cross-school student reassignment is rejected (`409`).
- **AI Control Center & Usage Analytics:** Switch Gemini model within approved allowlist (`gemini-3.5-flash-lite` default, `gemini-2.5-pro` with `409` cost-warning confirmation), configure fallback/timeouts/global system instructions, grounding lock, Emergency AI Kill Switch (`503 AI_PAUSED_BY_PLATFORM`), 1-click config rollback, and accurate DB-aggregated per-school metrics.

---

## 5. School Admin (`/admin`) & Teacher (`/teacher`) Operations

- **Role Separation (Mandatory V10 Policy):**
  - **Teachers** upload authorized PDF/TXT/MD study materials (`POST /api/v1/documents`), preview extracted text/diagrams, edit/reprocess/delete only their own pending drafts, and review student-reported answers within assigned scope.
  - **Academic Reviewers / HODs** approve/reject eligible peer materials in their assigned scope (never self-uploads).
  - **School Admins** manage users, approve/reject official NCERT/GSEB materials and school-wide pending submissions, archive materials, assign reviewer/subject scopes, inspect **Material Coverage**, configure **School Settings** (including **Active Academic Year**, e.g. `2026-2027`), and review paginated **Operation History** (`GET /api/v1/admin/operation-history`). School Admins cannot upload routine teaching drafts (`403`).
- **Default-Deny Teacher Scope & Legacy Accounts:** New/unassigned teachers are denied subject/class document actions by default until a School Admin assigns specific subjects/classes or enables **`Authorize All Science Subjects`** (`allSubjectsAuthorized`) in **Manage Users -> Assign Scope / Reviewer**. (Existing pre-012 teachers received explicit `'all_subjects'` permission via Migration `012`.)
- **Material Coverage & Clean Onboarding (No Manual Syllabus Forms / No SMTP):** Manual syllabus topic annotation forms are disabled for Pilot V1, and RAG retrieves purely from uploaded/approved curriculum materials without fabricating `"Out of Syllabus"` notes. Bulk CSV/XLSX import issues one-time printable credential slips (`Print / Download`) with forced password change on first login (`403 PASSWORD_CHANGE_REQUIRED`).
