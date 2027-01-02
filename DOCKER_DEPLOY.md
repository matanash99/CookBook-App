# Docker & Cloud Deployment Guide — CookBook App

This guide covers:
1. Testing Docker locally in **Dev** (port `8001`, zero impact on prod)
2. Safely migrating **Prod** to Docker (zero data loss, works with your existing Windows Cloudflare Tunnel, 5-second rollback)
3. Deploying the exact same image to **Azure**, **AWS**, or **Google Cloud** in the future

---

## 1. Local Dev Test (Port `8001`)

From your dev folder (`C:\CookbookApp\CookBook-App-Dev`):

```powershell
# Optional: seed dev Docker data with a copy of your local dev DB
New-Item -ItemType Directory -Force data-dev\uploads\dishes | Out-Null
Copy-Item backend\recipes.db data-dev\recipes.db
if (Test-Path backend\uploads\dishes) { Copy-Item backend\uploads\dishes\* data-dev\uploads\dishes\ -ErrorAction SilentlyContinue }

# Build and start the dev container on port 8001
docker compose -f docker-compose.dev.yml up --build -d

# Verify health
curl http://localhost:8001/api/health
```

Open `http://localhost:8001` in your browser. Data is persisted in `./data-dev/`, so restarting the container keeps all recipes and photos.

To stop Dev Docker:
```powershell
docker compose -f docker-compose.dev.yml down
```

---

## 2. Safe Prod Cutover (Zero Data Loss, Existing Cloudflare Tunnel)

Your existing Windows `cloudflared` tunnel forwards traffic to `localhost:8000`. Because `docker-compose.yml` publishes port `8000:8000`, **you do not need to touch your Cloudflare Tunnel config at all**.

Run these steps in `C:\CookbookApp\CookBook-App`:

### Step A — Back up prod first
```powershell
backend\venv\Scripts\python.exe backend\backup_db.py
```

### Step B — Pull the latest code
```powershell
git pull
```

### Step C — Copy existing prod data into `./data/`
This leaves `backend\recipes.db` and `backend\uploads\` untouched as an instant rollback copy:
```powershell
New-Item -ItemType Directory -Force data\uploads\dishes, data\logs, data\backups | Out-Null
Copy-Item backend\recipes.db data\recipes.db
if (Test-Path backend\uploads\dishes) { Copy-Item backend\uploads\dishes\* data\uploads\dishes\ -ErrorAction SilentlyContinue }
```

### Step D — Switch traffic from bare-metal Uvicorn to Docker
1. Stop your bare-metal `uvicorn` terminal on port `8000` (`Ctrl+C`).
2. Start the Docker container:
   ```powershell
   docker compose up --build -d
   ```
3. Verify locally and via your public Cloudflare domain:
   ```powershell
   curl http://localhost:8000/api/health
   docker compose logs -f --tail=50 cookbook
   ```

### 5-Second Rollback (if anything ever goes wrong)
```powershell
docker compose down
# Then restart bare-metal uvicorn as before — backend/recipes.db was never modified!
```

### Routine Prod Updates & Backups (Once on Docker)
```powershell
# Update prod after git pull:
git pull
docker compose up --build -d

# Run an online SQLite backup + restore verification inside the container:
docker compose exec cookbook python backend/backup_db.py
# Snapshots are saved on your host in .\data\backups\
```

---

## 3. Optional: Containerized Cloudflare Tunnel

If you later want `cloudflared` itself managed by Docker Compose (for example, on a Linux server):
1. Add `CLOUDFLARE_TUNNEL_TOKEN=<your-token>` to your environment or a root `.env` file.
2. Point your Cloudflare Tunnel public hostname to `http://cookbook:8000`.
3. Start both services together:
   ```powershell
   docker compose --profile tunnel up -d
   ```

---

## 4. Moving to the Cloud Later (Azure / AWS / Google Cloud)

The `Dockerfile` is already cloud-ready:
- Runs as a non-root user (`appuser`)
- Reads the standard `PORT` environment variable
- Enables `--proxy-headers --forwarded-allow-ips='*'` so `https://` links (`sitemap.xml`, OG tags, password reset links) and real client IPs work behind cloud load balancers
- Exposes `/api/health` for cloud readiness/liveness probes

### Deploying the image
Build and push to your cloud registry (Azure Container Registry, AWS ECR, or Google Artifact Registry):
```powershell
docker build -t <registry>/cookbook-app:latest .
docker push <registry>/cookbook-app:latest
```
Then deploy to **Azure Container Apps**, **AWS App Runner / ECS**, or **Google Cloud Run** with the env vars from `.env.example`.

### Scaling beyond single-node SQLite
- **Single-instance cloud VM / persistent disk** (e.g., Azure Container Apps with Azure Files mount, AWS ECS with EFS, Fly.io volume): mount `/data` and SQLite works out-of-the-box.
- **Multi-replica / serverless cloud** (e.g., Cloud Run / App Runner scaling to multiple instances):
  1. Provision a managed PostgreSQL database (Azure Database for PostgreSQL, AWS RDS, or Supabase) and set `COOKBOOK_DB_URL=postgresql://...` (add `psycopg2-binary` to `backend/requirements.txt` — `database.py` already handles non-SQLite URLs).
  2. Move dish photos (`/uploads/dishes/`) to object storage (Azure Blob Storage / AWS S3 / Cloudflare R2).

---

## 5. Stage 1 Operations Checklist (0 → ~500 Daily Users · \$0/mo)

1. **Automated Nightly Backups (Windows Task Scheduler):**
   - Create a Basic Task running daily at `03:00 AM`:
     - **Program:** `powershell.exe`
     - **Arguments:** `-ExecutionPolicy Bypass -File "C:\CookbookApp\CookBook-App\scripts\backup_prod.ps1"`
   - Verified SQLite snapshots are stored in `C:\CookbookApp\CookBook-App\data\backups\` (keeps the last 30 days automatically).
2. **Free Uptime Monitoring:**
   - Sign up for **UptimeRobot** or **BetterStack** (free tier) and add an HTTP monitor for `https://matkonim.xyz/api/health` every 5 minutes so you get alerted immediately if your PC or tunnel goes offline.
3. **Cloudflare Edge Caching:**
   - In Cloudflare Dashboard → **Caching → Cache Rules**, add a rule matching URI Path starts with `/assets/` OR `/uploads/` → **Eligible for cache** (Respect Origin `Cache-Control`, which sends `max-age=2592000, immutable`).
4. **Transactional Email & Error Alerts:**
   - Set `RESEND_API_KEY` (free tier: 3,000 emails/month) in `backend/.env` so Password Reset emails deliver automatically.
   - Set `SENTRY_DSN` (free tier) in `backend/.env` and add `sentry-sdk` when you want real-time crash notifications.

