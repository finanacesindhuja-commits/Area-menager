# Area Manager Portal

Standalone Area Manager application separated from Manager Control for independent deployment.

## Features
- **Strict Area Manager Login** (`role === 'Area Manager'` in Supabase `staff` table, e.g. `STF005`) with signed Bearer token sessions and per-IP login rate limiting
- **Overview & Sanction Tracker** (`/dashboard`): track centers from PD verification through Sanction, Disbursement Credit, and Schedule Date
- **Amount Approval** (`/amount-approval`): approve loan amounts & Saving/STP schemes for PD-verified centers
- **Schedule Date** (`/schedule-date`): set collection start date and generate multi-week holiday-adjusted schedules (batch-inserted, timezone-safe)

## Local Development
1. **Backend**
   ```bash
   cd backend
   cp .env.example .env   # fill in SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, AUTH_SECRET
   npm install
   npm start              # defaults to http://localhost:5002
   ```
2. **Frontend**
   ```bash
   cd frontend
   cp .env.example .env   # set VITE_API_URL=http://localhost:5002
   npm install
   npm run dev            # http://localhost:5177
   ```

## Deployment

### 1. Backend (Render)
Use the root `render.yaml` Blueprint (or create a Web Service with `Root Directory: backend`):
- **Build Command:** `npm ci`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/health`
- **Environment Variables:**
  - `NODE_ENV=production`
  - `SUPABASE_URL` — your Supabase project URL
  - `SUPABASE_SERVICE_ROLE_KEY` — your Supabase service role key (keep secret, never put in frontend)
  - `ALLOWED_ORIGIN` — your deployed Vercel URL (comma-separated for multiple domains, e.g. `https://area-manager.vercel.app`)
  - `ALLOW_VERCEL_PREVIEWS` — `false` (set `true` only if you want Vercel preview URLs allowed)
  - `AUTH_SECRET` — long random string (generated automatically by Render Blueprint)
  - `PORT` — injected automatically by Render (no need to set manually; defaults to `5002` locally)

### 2. Frontend (Vercel)
Import the repo with **Root Directory** set to `frontend` (`vercel.json` handles SPA rewrites and security headers):
- **Framework Preset:** Vite
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Environment Variables:**
  - `VITE_API_URL` — your deployed Render backend URL (e.g. `https://area-manager-backend.onrender.com`, no trailing slash)

### 3. Post-Deploy Steps
1. After Vercel gives you the production URL, set it as `ALLOWED_ORIGIN` on Render and redeploy/restart the backend.
2. Verify `https://<your-render-url>/api/health` returns `{ "status": "OK", ... }`.
3. For holiday-adjusted schedules in 2027 and beyond, keep the Supabase `holidays` table (`holiday_date` in `YYYY-MM-DD`) populated with upcoming holidays.
