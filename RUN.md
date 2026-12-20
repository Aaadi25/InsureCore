# RUN.md: InsureCore from zip to live (Windows PowerShell)

Each step says **where** to run it, **what** to type, and **what success looks like**. Never paste passwords or database URLs into chats or issues. Only put them into the places named here.

## 0. One-time installs
Install these, then reopen PowerShell:
- Node.js 22 LTS: https://nodejs.org
- Python 3.11 or 3.12: https://www.python.org/downloads/ (tick "Add python.exe to PATH")
- Git: https://git-scm.com/download/win
- Docker Desktop (only for running locally): https://www.docker.com/products/docker-desktop/

Check in **PowerShell**:
```powershell
node -v; npm -v; python --version; git --version
```
Success: four version numbers (Node `v22.x`).

## 1. Unzip
Right-click `insurecore-final.zip` → *Extract All…* → type `C:\dev\insurecore` → *Extract*. Then in **PowerShell**:
```powershell
cd C:\dev\insurecore
dir
```
Success: you see `api`, `web`, `analytics-py`, `docs`, `README.md`, `RUN.md`.

## 2. Push to GitHub
1. In the **browser**, open https://github.com/new. Name it `insurecore`, choose Private or Public, and do **not** add a README. Click *Create repository*.
2. In **PowerShell** (in `C:\dev\insurecore`):
```powershell
git init
git add .
git commit -m "feat: InsureCore insurance platform (15 assessments + capstone)"
git branch -M main
git remote add origin https://github.com/<your-username>/insurecore.git
git push -u origin main
```
Success: the repo page shows the files. Open the **Actions** tab: the *CI* workflow runs and turns green (about 5–8 minutes). Take the `ci.png` screenshot there.

## 3. Neon database
1. **Browser**: https://console.neon.tech → *New project* → name `insurecore`, Postgres 16, a region near Singapore/Frankfurt.
2. Click **Connect**. Copy the URL **with "Connection pooling" OFF** (the *direct* URL) and keep it in Notepad. Then turn pooling **ON** and copy that URL too (the *pooled* URL, host contains `-pooler`).
3. Both URLs must end with `?sslmode=require`. If you see `&channel_binding=require`, delete that part.

## 4. Create tables and demo data (from your PC)
**PowerShell**:
```powershell
cd C:\dev\insurecore\api
npm ci
$env:DATABASE_URL="<paste the DIRECT Neon url>"
npm run migrate
npm run seed
```
Success: `applied 001_init.sql` … `applied 004_insurance.sql`, then a list of demo logins. Running it again changes nothing and prints the same list.

## 5. Render (three services)
Create secrets first. In **PowerShell**, run this twice and keep both values in Notepad (one for JWT, one for the service token), plus a third for the webhook secret:
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
In the **browser**, open https://dashboard.render.com → *New* → *Web Service* → connect GitHub → pick `insurecore`. For each service, choose **Language: Docker**, **Instance type: Free**, and set the **Root Directory**:

**5a. Analytics:** name `insurecore-analytics`, Root Directory `analytics-py`
- Env: `ANALYTICS_SERVICE_TOKEN` = secret #2
- Success: open `https://insurecore-analytics-xxxx.onrender.com/health` → `{"status":"ok"}`

**5b. API:** name `insurecore-api`, Root Directory `api`
- Env:
  - `DATABASE_URL` = the **pooled** Neon URL
  - `JWT_ACCESS_SECRET` = secret #1
  - `ANALYTICS_SERVICE_URL` = the analytics URL from 5a (no trailing slash)
  - `ANALYTICS_SERVICE_TOKEN` = secret #2
  - `WEBHOOK_SIGNING_SECRET` = secret #3
  - `NODE_ENV` = `production`
  - `CORS_ORIGIN` and `APP_URL` = `https://insurecore-web.onrender.com` (put your real web URL here after 5c, then *Save*)
- Success: `https://insurecore-api-xxxx.onrender.com/health` → `{"status":"ok"}`, and `/api/docs` shows Swagger.

**5c. Web:** name `insurecore-web`, Root Directory `web`
- Env: `API_URL` = the API URL from 5b (no trailing slash)
- Success: the web URL shows the InsureCore login page.

Then go back to the API service and set `CORS_ORIGIN` and `APP_URL` to the exact web URL. Render redeploys it.

## 6. Try it
1. Open the analytics `/health` and the API `/health` first (free services sleep).
2. Open the web URL and log in as `admin@insurecore.test` with password `Demo-Passw0rd-2026!`. Take the `login.png` and `dashboard.png` screenshots.
3. Capstone demo: log in as `finance@insurecore.test` → *Claims* → filter **approved** → open the claim → **Pay settlement**. The claim becomes *settled*, and clicking again is refused (*already paid*). Take the `capstone.png` screenshot.

## 7. Screenshots into the repo
Save the four PNGs as `docs\screenshots\login.png`, `dashboard.png`, `capstone.png`, `ci.png`, then in **PowerShell**:
```powershell
cd C:\dev\insurecore
git add docs/screenshots
git commit -m "docs: add screenshots"
git push
```
Also replace the two `https://<your-...>.onrender.com` placeholders at the top of `README.md` with your real URLs and push again.

## 8. GitHub protection (Assessment 10, about 2 minutes)
Follow "One-time GitHub settings" in `docs/GOVERNANCE.md`: a branch ruleset on `main`, a `production` environment with you as required reviewer, and your handle in `.github/CODEOWNERS`.

## Run everything locally instead (optional)
```powershell
cd C:\dev\insurecore
copy .env.example .env        # open .env in Notepad and replace every CHANGE_ME
docker compose up -d postgres redis
cd api; npm ci; npm run migrate; npm run seed; npm run dev
```
Open two more PowerShell windows:
```powershell
cd C:\dev\insurecore\analytics-py; python -m venv .venv; .\.venv\Scripts\Activate.ps1; pip install -r requirements.txt
$env:ANALYTICS_SERVICE_TOKEN="<same value as in .env>"; uvicorn service.main:app --port 8000
```
```powershell
cd C:\dev\insurecore\web; npm ci; npm run dev
```
Success: http://localhost:3000 shows the login page.

## Troubleshooting
| Problem | Fix |
|---|---|
| `npm run migrate` says `password authentication failed` | You copied the wrong URL or an old password. Copy the direct URL again from Neon *Connect*. |
| `self-signed certificate` / SSL errors | Make sure the URL ends with `?sslmode=require` and has no `channel_binding`. |
| Web login says "Cannot reach the server" | `API_URL` on the web service is wrong, or the API is still asleep. Open the API `/health`, wait, and try again. |
| A quote shows "engine unavailable" | The analytics service was asleep. Open its `/health`, wait 30 s, and try again. |
| Render build fails | Check that the Root Directory is exactly `api`, `web` or `analytics-py` and that the language is Docker. |
| `.\.venv\Scripts\Activate.ps1` is blocked | Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, then try again. |
