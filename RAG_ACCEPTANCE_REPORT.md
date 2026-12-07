# DoubtSolver AI — Automatic RAG Pipeline Acceptance Report (Version 8)

## 1. End-to-End Zero-Restart Curriculum Pipeline

The platform is engineered so school administrators and subject teachers can upload real GSEB/NCERT textbooks and school study modules **after deployment**, without editing code, running SQL, restarting servers, or redeploying:

```
Upload (PDF/TXT/MD <= 10 MB) -> SHA-256 Dedupe / Versioning -> Private Storage ('learning-materials')
   -> Extraction (pdfjs-dist + Needs-OCR Detection) -> Chapter/Formula-Aware Chunking (<= 850 chars)
   -> Embedding Generation -> Vector Indexing ('indexed') -> Pending Review Queue
   -> Peer / Admin Approval (403 Self-Approval & Non-Admin NCERT Block) -> Prior Version Auto-Archived
   -> Live Student Retrieval (English / Gujarati Unicode / Roman Gujarati) -> Grounded Citation (Document, Chapter, Page, Excerpt)
```

---

## 2. Implemented Version 8 Capabilities & Fixes

1. **Private Document Retention & Recovery (`learning-materials` & `demoStore.documentFiles`):** Raw uploaded binaries are saved privately so operators can re-run indexing (`POST /api/v1/documents/:id/reprocess`) without re-uploading files.
2. **Lifecycle States & Crash Recovery:** `DocumentProcessingStatus` supports `'pending' | 'queued' | 'processing' | 'indexed' | 'needs_ocr' | 'failed'`. On backend startup (`index.ts`), `ragService.recoverInterruptedJobs()` scans interrupted jobs, reprocesses recoverable files, or transitions orphaned unrecoverable jobs cleanly to `'failed'` instead of leaving documents stuck forever.
3. **Inspection Before Approval (`GET /api/v1/documents/:id/preview`):** Returns extracted chunks, page numbers, chunk counts, and errors in `DocumentPreviewModal.tsx` so reviewers inspect extraction quality before approving.
4. **Version Replacement & Safe Archiving:**
   - Re-uploading identical content without `allowNewVersion=true` returns `HTTP 409`.
   - Uploading a new version (`allowNewVersion=true` or updated file) increments `version` and, upon approval, **automatically archives** older active versions of the same `(school, academicYear, classLevel, subject, title)` and links `replaced_by_document_id`.
   - `POST /api/v1/documents/:id/archive` (admin-only for `ncert_textbook`/`gseb_syllabus`) marks `approval_status = 'archived'` and `archived_at`, excluding stale chunks from `match_document_chunks` and `document_chunks_select_approved_school`.
5. **Multilingual Cross-Lingual Retrieval (`expandMultilingualScienceQuery`):** Expands Gujarati script (`વેગમાન`, `બળ`, `ગતિ`, `દ્રવ્યમાન`, etc.) and Roman Gujarati (`vegman`, `bal`, `gati`, etc.) queries with aligned Physics/Chemistry/Mathematics/Biology English retrieval terms so vernacular queries match English NCERT/GSEB modules.
6. **Honest Grounding & Citations:** Citations carry `documentTitle`, `chapterName`, `pageNumber`, `similarity`, and snippet `excerpt`. UI displays `'Approved school sources'` (when retrieved), `'General AI explanation (not textbook-checked)'` (non-strict fallback), or `'No matching approved school source'` (blocked under `strictGroundedMode`).

---

## 3. Acceptance Test Results vs. Missing Content Boundary

- **Automated Verification (`stabilization-v8.test.ts` + `rag-and-pilot.test.ts`):** **PASS** — Verified synthetic PDF upload -> extraction -> preview -> admin approval -> immediate English/Gujarati/Roman Gujarati citation retrieval, `409` duplicate guard, version auto-archiving, `reprocess`, `archive` retrieval exclusion, and crash recovery.
- **Authentic Curriculum Asset Status:** **0** authentic GSEB/NCERT textbooks are currently uploaded in production/staging by design. No automated claim of full NCERT answer accuracy is made until school faculty upload real books and sign off on responses.
