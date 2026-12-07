# DoubtSolver AI — Project Status (Version 10: Pilot Governance & Hardening Release)

**Scope:** GSEB Class 11 & 12 Science (Physics, Chemistry, Mathematics, Biology; English, Gujarati & Roman Gujarati)  
**Target Controlled Pilot:** Gyanmanjari Vidyapith, Bhavnagar, Gujarat (20–25 selected students, authorized teachers, school administrator, 1 founder `PLATFORM_OWNER`)  
**Runtime Requirement:** Node.js `>=22.13.0 || >=24`

---

## 1. Release Readiness Verdict

- **Automated Verification (`npm run verify`):** **PASS** — Exit code `0` across `@doubtsolver/shared`, `@doubtsolver/backend` (`15` test files, `138` tests), and `@doubtsolver/frontend` (`1` test file, `16` tests; **`154/154` total passing**, `0` failed, `0` skipped), with `0` leaked secret values across `32` scanned files in `apps/frontend/src` and `apps/frontend/dist`.
- **Live Browser E2E Verification (`http://localhost:5180`, Desktop `1280x800` & Mobile `390x844`):** **PASS** — Verified Platform Owner, School Admin, Teacher, and Student journeys, role separation (`POST /api/v1/documents` teacher-only, no Admin upload form, no manual syllabus mapping forms), mobile overlay sidebar drawer, `0` console/page errors, and `0` HTTP `>= 500` responses.
- **Live Supabase Staging & Gemini Verification (`mcgvgmghxlsuuznyqchd.supabase.co`):** **PASS (`12/12`)** — Migrations `001`–`012` and Founder bootstrap (`PLATFORM_OWNER`) are active on live Supabase (`get_platform_school_usage_summary` RPC returning live DB rows; pre-012 teachers `manan sir` & `hiten` backfilled cleanly with `'all_subjects'`); `check:supabase` confirmed both private buckets (`doubt-attachments`, `learning-materials`) and `RLS 004 (42501)`; `verify:staging` passed `12/12` (`AdminUploadDenied=403`, `TeacherDeleteApprovedDenied=403`, Reviewer peer approvals, pgvector `match_document_chunks`, and real Gemini `gemini-3.5-flash-lite` SSE streaming).
- **Controlled Pilot Operational Blockers:** Email SMTP remains intentionally unconfigured; School Admin (`nakaranisir`) should confirm the school's Active Academic Year (`2026-2027`) in **School Settings**; and authentic Class 11–12 school textbook PDFs still need to be uploaded by teachers and approved before enabling `strictGroundedMode` (`RELEASE_CHECKLIST.md` Gate 10).

---

## 2. Version 10 Hardening & Governance Changes

1. **Platform Owner School Admin Governance (`/owner` -> Schools & Admins):**
   - `GET /api/v1/owner/schools/:schoolId/admins` and `POST /api/v1/owner/schools/:schoolId/admins/replace` power the **Manage Admins** workflow: inspect every school's exact assigned admins (name, login identifier, active/disabled status, role, setup readiness), assign additional admins, replace an admin, or revoke with confirmation while protecting the last active school admin without deleting accounts.
   - Multi-school membership safety: `assignOrCreateSchoolAdmin()` rejects unsafe cross-school reassignment of existing student accounts (`409`), records explicit `school_memberships` entries without silently corrupting existing primary school contexts, and fixes credential slip role metadata (`'school_admin'` instead of `'teacher'`).
2. **Strict Role Separation & Document Security (`/admin`, `/teacher`, `document.routes.ts`):**
   - Removed the routine upload form from `AdminDashboard.tsx` and restricted `POST /api/v1/documents` strictly to `requireRole('teacher')` (`403` for School Admin). School Admins manage school-wide approvals, provenance checks, archiving, reviewer delegation, and Material Coverage.
   - Hardened `DELETE /api/v1/documents/:id`, `reprocess`, `preview`, and `archive`: non-reviewer teachers may only reprocess/delete their own unapproved, non-official drafts; approved/active or peer materials cannot be hard-deleted by normal teachers; and documents referenced in `reported_answer_evidence` return `409` instead of silent deletion.
   - Changed `isWithinTeacherScope()` to secure default-deny for unassigned teachers unless explicitly granted `'all_subjects'` permission or explicit non-empty `assignedSubjects` and `assignedClasses`.
3. **Clean 7-Tab School Admin UI, Academic Year Controls & Manual Syllabus Removal:**
   - Restructured `AdminDashboard.tsx` into 7 tabs: **Overview**, **Manage Users** (compact active-batch status banner only), **Material Approvals**, **Material Coverage**, **Usage & Quotas**, **School Settings** (Active Academic Year presets `2026-2027` / `2025-2026` / `2027-2028`), and **Operation History** (`GET /api/v1/admin/operation-history` with search, category/status filters, pagination, scrubbed metadata, and retry support).
   - Removed `"Optional Syllabus Topic Annotations"` from `TeacherDashboard.tsx` and pending topic approvals from `AdminDashboard.tsx`, decoupled `curriculum_topics` from `ragService.retrieveRelevantContext()`, added year-filtered `Material Coverage` + `CHAPTER_CATALOG_METADATA_NOTE`, and replaced hardcoded `syllabusYear: 2024` with `extractAcademicStartYear()`.
4. **DB-Side Owner Analytics & Responsive UX Polish:**
   - Replaced truncated `.limit(50000)` / `.limit(20000)` aggregations in `platform-owner.service.ts` with exact per-school counts, `get_platform_school_usage_summary` RPC + paginated fallback, and explicit `503` error reporting on DB failures.
   - Fixed mobile sidebar drawer overlay + auto-collapse (`<768px`) in `AppShell.tsx` and Owner header tab wrapping (`flex-wrap`) in `PlatformOwnerDashboard.tsx`.
