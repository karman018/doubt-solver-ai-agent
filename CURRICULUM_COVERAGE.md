# DoubtSolver AI — Curriculum Coverage & Benchmark Audit

## 1. Syllabus Taxonomy Coverage

The `@doubtsolver/shared` `GSEB_CHAPTERS` catalog covers GSEB Class 11 and Class 12 Science across 4 core subjects:
- **Physics** (Class 11 & 12)
- **Chemistry** (Class 11 & 12)
- **Mathematics** (Class 11 & 12)
- **Biology** (Class 11 & 12)

Supported tutoring languages: **English**, **Gujarati** (`ગુજરાતી` Unicode script + Romanized Gujarati input detection via `language.util.ts`), and **Hindi**.

---

## 2. Persistent Approved Textbook & School Material Coverage

| Resource Type | Persistent Indexed Count | Verification Status |
|---|---:|---|
| Official NCERT Class 11/12 Textbooks (persistent DB) | **0** | **Not yet ingested** (authentic textbooks intentionally pending school upload) |
| School-Approved Teacher Notes (persistent DB) | **0** | **Not yet ingested** (pipeline verified with synthetic PDFs in automated tests) |

> **Trust Notice:** DoubtSolver AI does **not** claim "NCERT verified" correctness unless school-uploaded NCERT/GSEB materials have been explicitly uploaded, reviewed by a non-uploader reviewer (`403` self-approval block enforced), retrieved (`groundingStatus: "approved_school_sources"`), and scientifically checked by faculty. Otherwise responses are labeled `general_ai` (or blocked in `strictGroundedMode` with `unverified`).

---

## 3. 200-Question Benchmark Bank Breakdown (`offline_pipeline` Run)

Executed on full `BENCHMARK_QUESTIONS` (`src/benchmarks/runner.ts`):
- **Total Questions:** `200`
- **Pipeline Routing / Chapter / Language / Prompt-Safety Pass:** `200 / 200` (`100%`)
- **Automated Scientific Answer Accuracy Status:** **NOT FULLY VERIFIED** (offline pipeline mode evaluates pipeline safety only, not answer correctness; small live `--limit=4` smoke run hit upstream `503 UNAVAILABLE` capacity spikes on 3/4 calls and passed `1/4`).
- **Teacher Scientific Sign-Off:** `200 pending_teacher_review`, `0 teacher_approved`.

### Breakdown by Subject & Class
| Subject | Class 11 | Class 12 | Total | Pipeline Pass |
|---|---:|---:|---:|---:|
| Physics | 25 | 25 | 50 | 50 / 50 |
| Chemistry | 25 | 25 | 50 | 50 / 50 |
| Mathematics | 25 | 25 | 50 | 50 / 50 |
| Biology | 25 | 25 | 50 | 50 / 50 |

### Breakdown by Question Category
| Category | Total | Pipeline Pass | Notes |
|---|---:|---:|---|
| `conceptual` | 61 | 61 | Core NCERT definitions & laws |
| `numerical` | 45 | 45 | Formula & numeric checks when evaluated live |
| `chapter_specific` | 24 | 24 | Chapter alignment validation |
| `image_diagram` | 20 | 20 | Backed by `fixtures.ts` generated PNG fixtures (`20` fixtures) |
| `derivation` | 20 | 20 | Step-by-step derivation prompts |
| `gujarati_unicode` | 16 | 16 | Native `ગુજરાતી` Unicode checks |
| `roman_gujarati` | 14 | 14 | Romanized Gujarati -> Gujarati reply resolution |
