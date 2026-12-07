# DoubtSolver AI — Remaining External Blockers

All identified engineering, security, RAG lifecycle, quota, UI workflow defects, and live staging verification (`001`–`005`, `12/12` `verify:staging`, `112/112` `npm run verify`) have been resolved and passed. Only the **external content & deployment decisions** below remain outside code control:

| ID | Blocker | Impact | Required Action to Unblock |
|---|---|---|---|
| **BLK-1** | **Authentic NCERT/GSEB textbook PDFs not uploaded yet (`0` indexed)** | Student queries currently fall back to `general_ai` (or `unverified` in `strictGroundedMode`) until real curriculum materials are provided. | School Admin / Faculty upload authentic Class 11–12 Physics, Chemistry, Mathematics, and Biology PDFs via Admin/Teacher portals and approve them. |
| **BLK-2** | **Faculty sign-off on 200 benchmark questions (`pending_teacher_review`)** | Scientific correctness of domain solutions requires subject teacher validation before claiming curriculum sign-off. | Department HODs/teachers review benchmark outputs and enable `strictGroundedMode` once school docs cover syllabus chapters. |
| **BLK-3** | **Email SMTP intentionally unconfigured** | Password recovery and user invite emails are not sent automatically via email. | Either continue using Admin Portal manual secure link handoff, or configure custom SMTP in Supabase Auth later. |
| **BLK-4** | **Hosting / Domain & Paid API Tiers** | System is intentionally kept off public production hosting and paid tiers until explicitly approved. | Owner explicitly approves target hosting provider, domain, and Supabase/Gemini tier when ready to launch. |
