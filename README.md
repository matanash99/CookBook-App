# 🍳 CookBook App (ספר המתכונים)

A full-stack Hebrew recipe keeper & family cookbook web app with AI photo-to-recipe OCR scanning (Google Gemini), a 3D personal bookcase binder view, private-by-default uploads with admin publication approval, WhatsApp family link sharing, and Israeli ת"י 5568 / WCAG 2.1 AA accessibility compliance.

## ✨ Core Architecture

- **Backend (`backend/`)**: FastAPI, SQLAlchemy + SQLite (`recipes.db`), JWT auth + Google Sign-In, per-IP/per-user rate limiting, Gemini OCR (`ocr_service.py`), automatic idempotent migrations (`database.py`).
- **Frontend (`frontend/`)**: Vanilla ES-module JavaScript (`frontend/js/`), HTML views (`frontend/views/`), editorial CSS (`style.css`, `binder.css`), PWA manifest + Service Worker (`sw.js`), built-in Accessibility Menu (`a11y.js`), and Legal/Compliance pages (`accessibility.html`, `privacy.html`, `terms.html`, `404.html`).

---

## ⚙️ Environment Variables (`backend/.env`)

Never commit `backend/.env` (ignored by `.gitignore`). Required/optional keys:

```env
GEMINI_API_KEY=...
JWT_SECRET_KEY=<long-random-secret>
GOOGLE_CLIENT_ID=<your-oauth-client-id>.apps.googleusercontent.com
ADMIN_EMAILS=you@example.com

# Optional tuning
ALLOWED_ORIGINS=*
AUTH_RATE_LIMIT_PER_MIN=20
SCAN_RATE_LIMIT_PER_MIN=10
SCAN_RATE_LIMIT_PER_DAY=50
```

---

## 🚀 Running Locally (Dev — Port `8001`)

From Git Bash / terminal:

```bash
cd backend
source venv/Scripts/activate
uvicorn main:app --reload --host 0.0.0.0 --port 8001
```

- Desktop: `http://localhost:8001`
- Mobile on same Wi-Fi: `http://<YOUR_PC_LAN_IP>:8001`
- Health check: `GET /api/health`

---

## 🌐 Publishing to Production (Prod — Port `8000` + Cloudflare Tunnel)

1. Push tested changes to `main`.
2. In the production folder (`C:\CookbookApp\CookBook-App`):
   ```bash
   git pull origin main
   ```
   *(If `backend/requirements.txt` changed, run `backend/venv/Scripts/pip install -r backend/requirements.txt`.)*
3. Restart the production server (PM2 / service / terminal) on port `8000`:
   ```bash
   pm2 restart cookbook-api
   ```
   Schema migrations run automatically on startup via `run_migrations(engine)`.
4. Verify `GET /api/health` returns `{"status": "ok", "database": "ok"}`.

---

## 💾 Database Backup, Restore Test & Rollback

### Online Backup (Safe While Running)
```bash
backend/venv/Scripts/python.exe backend/backup_db.py --keep 14
```
Snapshots are saved to `backend/backups/recipes_backup_YYYYMMDD_HHMMSS.db` and automatically verified via an isolated restore + `PRAGMA integrity_check`.

### Rollback Procedure
- **Code rollback:** `git log -n 5 --oneline` → `git checkout <good-commit>` (or `git revert <bad-commit>`) → restart prod server.
- **Database restore:** Stop prod server → verify snapshot with `python backend/backup_db.py --restore-test backend/backups/<file>.db` → copy snapshot over `backend/recipes.db` → restart prod server.

---

## 🧪 Tests & OCR Evals

```bash
# Auth, Google Sign-In, account deletion, scan rate limit & validation tests
backend/venv/Scripts/python.exe backend/test_auth_and_validation.py

# Hybrid cookbook, private-by-default, public request & admin review tests
backend/venv/Scripts/python.exe backend/test_hybrid_cookbook.py

# Offline OCR normalization & prompt-injection guardrails eval
backend/venv/Scripts/python.exe backend/eval_ocr.py

# Optional live Gemini OCR eval on sample recipe image
backend/venv/Scripts/python.exe backend/eval_ocr.py --live
```
