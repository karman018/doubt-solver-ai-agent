# DoubtSolver AI — Requirements

## 1. Product Overview

DoubtSolver AI is a school-ready, AI-powered science tutoring platform for Class 11 and 12 students following the GSEB/NCERT curriculum. It operates as a full-stack SaaS web application affordable for a single-school pilot.

---

## 2. Functional Requirements

### 2.1 Authentication & User Management

- FR-AUTH-01: Users authenticate via email and password using Supabase Auth.
- FR-AUTH-02: System enforces three roles: `student`, `teacher`, `admin`.
- FR-AUTH-03: School administrators create and manage student/teacher accounts.
- FR-AUTH-04: Each account is scoped to exactly one school (`school_id`).
- FR-AUTH-05: Sessions are managed via JWT tokens; refresh tokens must be rotated.
- FR-AUTH-06: Unauthorized access to protected routes returns HTTP 401/403.
- FR-AUTH-07: Password reset flow must be implemented.

### 2.2 Student Features

- FR-STU-01: Student selects Class 11 or 12 after login.
- FR-STU-02: Student selects a subject: Physics, Chemistry, Mathematics, Biology.
- FR-STU-03: Student optionally selects a chapter before asking a question.
- FR-STU-04: Student sends a text-based doubt question.
- FR-STU-05: Student uploads an image (JPG/PNG/WEBP, max 5MB) of a question.
- FR-STU-06: Student receives an AI-generated explanation with markdown and LaTeX.
- FR-STU-07: Student requests explanation modes: Simple, Detailed, Step-by-Step, Exam, Practice.
- FR-STU-08: Follow-up messages retain full conversation context.
- FR-STU-09: Student views past conversations from history sidebar.
- FR-STU-10: Student saves an AI answer to their saved explanations.
- FR-STU-11: Student reports an AI answer as incorrect.
- FR-STU-12: Student generates practice questions from selected topic.
- FR-STU-13: Student selects preferred language: English, Gujarati, Hindi.

### 2.3 Teacher Features

- FR-TCH-01: Teacher accesses a secure dashboard for their assigned subjects.
- FR-TCH-02: Teacher uploads educational PDF documents for specific class/subject/chapter.
- FR-TCH-03: Uploaded PDFs are processed: text extracted, chunked, embedded, stored.
- FR-TCH-04: Teacher views processing status of uploaded documents.
- FR-TCH-05: Teacher reviews AI answers flagged by students.
- FR-TCH-06: Teacher views aggregated doubt topics (privacy-preserving, no individual PII).
- FR-TCH-07: Teacher approves or provides corrected explanations.

### 2.4 Admin Features

- FR-ADM-01: Admin creates student and teacher accounts within their school.
- FR-ADM-02: Admin disables or revokes user accounts.
- FR-ADM-03: Admin configures supported classes and subjects per school.
- FR-ADM-04: Admin views aggregated usage metrics for their school.
- FR-ADM-05: Admin manages school settings (name, branding color, medium).

### 2.5 AI Tutoring Engine

- FR-AI-01: AI identifies subject, class, chapter, and doubt type from every question.
- FR-AI-02: AI produces explanations in Simple, Detailed, Step-by-Step, Exam, and Practice modes.
- FR-AI-03: AI maintains conversation context across follow-up messages.
- FR-AI-04: AI supports English, Gujarati, and Hindi responses.
- FR-AI-05: Numerical problems display clearly labeled steps: given, find, formula, substitution, calculation, answer.
- FR-AI-06: AI uses RAG retrieval when school-uploaded documents are available.
- FR-AI-07: AI clearly labels whether a response is grounded in uploaded school material or general knowledge.
- FR-AI-08: AI analyzes uploaded images to understand printed or handwritten questions.
- FR-AI-09: AI generates practice questions for a given topic.
- FR-AI-10: AI never fabricates chapter names, page numbers, or textbook quotations.

### 2.6 RAG & Knowledge System

- FR-RAG-01: Uploaded PDFs are split into chunks with metadata (school, class, subject, chapter, page).
- FR-RAG-02: Chunks are embedded and stored in pgvector.
- FR-RAG-03: At query time, top-k relevant chunks are retrieved using similarity search.
- FR-RAG-04: Retrieved chunks are filtered by school_id, class, subject.
- FR-RAG-05: Retrieved sources are shown to students as references.
- FR-RAG-06: If no relevant chunks exist, AI answers from general knowledge and states so.

---

## 3. Non-Functional Requirements

- NFR-PERF-01: AI response begins streaming within 3 seconds under normal load.
- NFR-PERF-02: API endpoints respond within 500ms (excluding AI calls).
- NFR-PERF-03: Document embedding runs asynchronously; does not block upload response.
- NFR-SEC-01: All API keys are stored server-side; never exposed to browser.
- NFR-SEC-02: Row-level security enforced: students access only their school's data.
- NFR-SEC-03: File uploads validated for type, size, and malware signature (basic).
- NFR-SEC-04: Rate limiting: 30 AI requests/student/hour.
- NFR-SEC-05: Input sanitized at all API boundaries; Zod schemas enforce shape.
- NFR-COST-01: Token usage tracked per conversation and per school.
- NFR-COST-02: Conversation context window capped at a configurable token limit.
- NFR-AVAIL-01: Application deployable on a single low-cost server (e.g., Railway, Render, VPS).
- NFR-MAINT-01: TypeScript used throughout; no `any` types in critical paths.
- NFR-ACCESS-01: WCAG 2.1 AA color contrast minimums met.
- NFR-RESP-01: All screens work on 320px–1920px viewport widths.

---

## 4. User Stories

### Student Stories

- As a student, I want to log in with my school credentials so I can access my personalized tutor.
- As a student, I want to select my class and subject so the AI understands my curriculum.
- As a student, I want to ask a question in English or Gujarati and receive a clear explanation.
- As a student, I want to upload a photo of my textbook question so I don't have to retype it.
- As a student, I want to ask follow-up questions and have the AI remember what we discussed.
- As a student, I want to request a simpler explanation when I don't understand the first one.
- As a student, I want to practice with questions on a topic to prepare for my exam.
- As a student, I want to save helpful answers so I can review them later.

### Teacher Stories

- As a teacher, I want to upload my class notes as a PDF so the AI uses verified content.
- As a teacher, I want to see which topics students find most difficult so I can adjust my lessons.
- As a teacher, I want to review AI answers that students marked as wrong.

### Admin Stories

- As an admin, I want to create student accounts in bulk so my school can onboard quickly.
- As an admin, I want to disable an account immediately if a student leaves the school.

---

## 5. Constraints

- Must operate within GSEB/NCERT curriculum scope; must not teach out-of-syllabus content as standard.
- Student data governed by Indian IT Act and applicable school data-privacy policies.
- No data may be shared across schools.
- No OpenAI or other AI API key may appear in client-side code or browser network requests.
- Must run on Windows development environment (PowerShell).
- Initial pilot: single school, affordable hosting.

---

## 6. MVP Acceptance Criteria

The Phase 1 MVP is complete when ALL of the following pass:

1. [ ] Student authenticates via email/password and receives a session token.
2. [ ] Protected routes return 401 without a valid token.
3. [ ] Student selects Class 11/12 and a Science subject.
4. [ ] Student sends a text question and receives an AI response.
5. [ ] AI response renders markdown and LaTeX correctly in the browser.
6. [ ] Follow-up messages retain conversation context.
7. [ ] Student can request Simple or Detailed mode and receive distinct responses.
8. [ ] Conversation is persisted in the database and visible in history sidebar.
9. [ ] Application is startable with `npm run dev` from documented commands.
10. [ ] API returns proper error responses for invalid inputs.
11. [ ] No secrets appear in frontend build artifacts.
