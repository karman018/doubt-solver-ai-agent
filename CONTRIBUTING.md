# Contributing to DoubtSolver AI (Two-Developer Windows Workflow)

This guide gives **Developer 1** and **Developer 2** a safe, beginner-friendly workflow for working on **DoubtSolver AI** from two separate Windows laptops using **VS Code / Antigravity** and **GitHub Pull Requests** (`https://github.com/karman018/doubt-solver-ai-agent`).

---

## 1. Branch Strategy (Safe Two-Developer Model)

| Branch | Owner | Purpose |
| :--- | :--- | :--- |
| `main` | Shared | Stable, CI-verified code only. **Never push directly to `main` or force-push.** |
| `dev/your-feature` | Developer 1 | Initial personal workspace branch (or start short-lived `feat/<topic>` branches off `main`) |
| `dev/friend-feature` | Developer 2 | Partner's initial workspace branch (or start short-lived `feat/<topic>` branches off `main`) |

> [!TIP]
> **Why per-feature branches are recommended after your first PR:**  
> `dev/your-feature` and `dev/friend-feature` are great starting lanes, **but don't treat them as permanent forever branches.** Once a Pull Request merges into `main`, switch back to `main`, run `git pull`, and create a fresh short-lived branch like `feat/ocr-ui-fix` or `feat/teacher-filter`. Short-lived branches prevent stale code and drastically reduce merge conflicts.

---

## 2. First-Time Setup on Each Laptop (Windows PowerShell)

### Step A: Clone the Private Repository
*(Developer 1 already has the original folder connected to `origin`; Developer 2 — or Developer 1 on a fresh laptop — clones it once:)*

```powershell
git clone https://github.com/karman018/doubt-solver-ai-agent.git
cd doubt-solver-ai-agent
```

If GitHub asks you to sign in, complete the browser sign-in prompt via Git Credential Manager using your authorized GitHub account (`karman018` or collaborator account).

Set your Git name and email (one-time per laptop):

```powershell
git config user.name "Your Name"
git config user.email "your-github-email@example.com"
```

### Step B: Install Node.js & Local Python PaddleOCR Dependencies

1. Install **Node.js >= 22.13** (Node 24 LTS recommended).
2. Install workspace packages:
   ```powershell
   npm install
   ```
3. *(Optional / needed for local photo OCR tests)* Create the local Python OCR environment (ignored by Git):
   ```powershell
   python -m venv .venv-ocr
   .\.venv-ocr\Scripts\Activate.ps1
   pip install paddlepaddle paddleocr opencv-python-headless pillow
   ```

### Step C: Create Your Local `.env` Files Safely (NEVER Commit Secrets)

Copy the template cleanly and add **local/personal** keys on your own laptop only:

```powershell
Copy-Item .env.example apps\backend\.env
```

> [!CAUTION]
> **NEVER commit `.env`, API keys (`sk-...`, `sb_secret_...`), or student `.csv` files.**  
> `.gitignore` blocks `.env`, `.env.*`, `*.csv`, `node_modules/`, `.venv-ocr/`, and `dist/`. Always verify `git status` before running `git add`.

### Step D: Run the App Locally

```powershell
# Run both backend (port 4000) and frontend (port 5173)
npm run dev

# Or run full verification (typecheck + build + tests) before opening a PR
npm run verify
```

---

## 3. Daily Workflow for Developer 1 & Developer 2

### Developer 1 (`dev/your-feature` or `feat/<your-task>`)

```powershell
# 1. Always start from latest main
git fetch origin
git switch main
git pull origin main

# 2. Switch to your branch (or create a fresh one)
git switch -c dev/your-feature
# (Next task after merge: git switch -c feat/my-next-task)

# 3. Edit files in VS Code / Antigravity, then check changed files
git status

# 4. Run checks locally before pushing
npm run typecheck
npm run build

# 5. Stage, commit, and push your branch
git add -A
git status   # Double-check NO .env or .csv files appear!
git commit -m "Describe what you changed"
git push -u origin HEAD
```

### Developer 2 (`dev/friend-feature` or `feat/<friend-task>`)

```powershell
# 1. Always start from latest main
git fetch origin
git switch main
git pull origin main

# 2. Switch to your branch (or create a fresh one)
git switch -c dev/friend-feature
# (Next task after merge: git switch -c feat/friend-next-task)

# 3. Edit files, test locally, and verify no secrets in git status
git status
npm run typecheck
npm run build

# 4. Stage, commit, and push your branch
git add -A
git status
git commit -m "Describe friend's feature cleanly"
git push -u origin HEAD
```

---

## 4. Opening & Merging a Pull Request (Safe Collaboration)

1. Go to `https://github.com/karman018/doubt-solver-ai-agent` in your browser.
2. Click **Compare & pull request** for your pushed branch -> target **`main`**.
3. Wait for the **DoubtSolver AI CI** workflow (`.github/workflows/ci.yml`) to show **green checks**.
4. Ask the other developer to **Review** the Pull Request (check diff, verify no secrets/broken builds), then click **Merge pull request** -> **Confirm merge** -> **Delete branch**.
5. **BOTH developers** immediately update their local `main`:
   ```powershell
   git fetch origin
   git switch main
   git pull origin main
   ```

### Recommended GitHub Repository Rules (`Settings -> Branches -> Add branch protection rule`)
Enable these rules on **`main`** on GitHub:
- **Require a pull request before merging** -> Require **1 approval** (review from the other developer).
- **Require status checks to pass before merging** -> Select **`DoubtSolver AI CI / verify`**.
- **Do not allow bypassing** / **Block force pushes** (`Allow force pushes`: **OFF**).
- **Allow deletions**: **OFF**.

---

## 5. Handling Merge Conflicts Safely (Never Overwrite Work!)

If GitHub says your branch has conflicts with `main`, **NEVER force-push** and **NEVER run blind `git checkout --ours` / `--theirs`**. Resolve them safely in PowerShell + VS Code:

```powershell
# 1. Fetch latest main and merge it into YOUR feature branch
git fetch origin
git merge origin/main
```

2. Open every conflicted file listed by `git status` in VS Code / Antigravity. Look for conflict blocks:
   ```text
   <<<<<<< HEAD
   (Your local branch code)
   =======
   (Code merged into main from the other developer)
   >>>>>>> origin/main
   ```
3. Carefully keep **both developers' intended behavior** (use VS Code's **"Accept Both Changes"** or manually combine edits cleanly), remove all `<<<<<<<`, `=======`, `>>>>>>>` markers, and run:
   ```powershell
   npm run typecheck
   npm run build
   git add <resolved-file>
   git commit -m "Resolve merge conflict with main"
   git push
   ```
4. If you get stuck mid-merge and want to cancel cleanly without losing committed work:
   ```powershell
   git merge --abort
   ```
