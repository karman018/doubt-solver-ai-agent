# DoubtSolver AI — Controlled Pilot V1 Readiness Assessment

**Target Pilot School:** Gyanmanjari Vidyapith, Bhavnagar, Gujarat  
**Controlled Pilot Scope:** 20–25 selected Class 11–12 Science students, authorized teachers, and 1 school administrator (Physics, Chemistry, Mathematics, Biology; English, Gujarati & Roman Gujarati)

---

## 1. Readiness Pillars

| Pillar | Status | Assessment & Evidence |
|---|---|---|
| **Multi-Tenant Security & Account Lifecycle** | **READY** | Supabase Auth + PostgreSQL RLS (`001`–`010`) isolate schools/students; forced first-login password change is enforced server-side (`403 PASSWORD_CHANGE_REQUIRED`); single/bulk disable/enable synchronizes Auth ban state with automatic DB rollback on failure; permanent user deletion wipes Auth, DB, and Storage cleanly with admin/self/last-admin guards. |
| **Zero-Email Onboarding & School-Scale Ops** | **READY** | CSV/XLSX bulk student & teacher import handles email-less accounts via deterministic school-issued login IDs, expiring printable one-time credential slips (zero DB plaintext passwords), paginated school-scale search/filter (`count: 'exact'`, `.range()`), and crash-safe startup job recovery for RAG, bulk imports, and bulk deletions. |
| **Multimodal RAG & Visual Integrity** | **READY IN CODE (Pending Authentic School Textbooks)** | Strict two-stage text/figure retrieval (`match_document_chunks` -> `match_document_figures`) blocks unrelated PDFs from injecting off-topic diagrams (`TEST A`–`C`); never falsely claims students uploaded unattached images; `strictGroundedMode` refuses unverified textbook-missing answers when enabled. Authentic GSEB/NCERT PDFs must be uploaded/approved by faculty before turning on strict textbook-only mode. |
| **Teacher Review & Student Feedback Loop** | **READY** | Immutable `report_evidences` capture full student-seen Markdown, LaTeX, citations, and figures (`[[visual:...]]`); teachers classify errors (`PENDING` -> `IN_REVIEW` -> `RESOLVED`), provide verified corrections/diagrams, and notify students in-app (`user_notifications`) without altering original historical evidence. |
| **Cost Guardrails & Telemetry** | **READY** | Per-school daily token quota (`500,000`), per-student daily token (`50,000`), daily question (`60`), and daily image (`25`) caps protect pilot spend before LLM calls; Admin **Usage & Quota** displays live questions, image doubts, AI call success/failure counts, and tokens without inventing cost estimates. |
| **Email SMTP & Faculty Curriculum Sign-Off** | **INTENTIONALLY UNCONFIGURED / PENDING SCHOOL ASSETS** | Email SMTP is intentionally unconfigured (manual credential slips & in-app notifications work fully offline from email). `0` persistent official GSEB/NCERT textbooks are indexed in production today (`benchmark.json` faculty review pending). |

---

## 2. Controlled Pilot Launch Sequence

1. Confirm `RELEASE_CHECKLIST.md` Gates `1`–`10` and `TEST_REPORT.md` match current staging + browser verification runs.
2. Admin logs into **Admin Portal** -> configures school `academicYear`, `dailyQuotaTokens`, `activeSubjects`, and keeps `strictGroundedMode` `false` until baseline chapter PDFs are uploaded/approved.
3. Teachers/Admin upload verified Class 11 & 12 chapter PDFs -> inspect extraction preview -> approve (using a second teacher or admin for peer/official governance).
4. Admin uses **Import Students** / **Import Teachers** (20–25 pilot students + teachers) -> prints one-time credential slips -> distributes securely in person -> students complete mandatory first-login password change on first login.
5. Enable `strictGroundedMode` per department readiness and monitor **Admin -> Usage & Quota** + **Teacher -> Reported Answers** daily during Week 1.
