## Summary
<!-- Briefly describe what changed and why -->

## Branch & Developer Checklist
- [ ] Branched from latest updated `main` (for example `dev/your-feature`, `dev/friend-feature`, or `feat/<short-name>`)
- [ ] Tested locally with Windows PowerShell (`npm run verify` or `npm run typecheck && npm run build`)
- [ ] Checked `git status` and `git diff` — NO `.env` files, API keys, CSV files, `node_modules/`, `.venv-ocr/`, or build artifacts included
- [ ] Zero Gemini SDKs or Gemini API fallbacks introduced
- [ ] Any SQL schema changes added strictly as ordered migrations in `apps/backend/src/db/migrations/`
