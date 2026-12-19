# Deploying: MongoDB Atlas + Render (API) + Vercel (dashboard)

```
browser ──> inningscast.cv / www.inningscast.cv     Vercel   (frontend/, Next.js)
        ──> api.inningscast.cv                       Render   (FastAPI + scheduler, Starter + 1 GB disk)
                       └──> MongoDB Atlas (M0 free, AWS eu-central-1 / Frankfurt)
```

Do the steps in order: each one needs a value from the step before it.

## 1. MongoDB Atlas

1. Create a project and a **M0 (free)** cluster on **AWS, Frankfurt
   (eu-central-1)**, the same region as Render's `frankfurt`. The database
   is ~32 MB, well under M0's 512 MB.
2. **Database Access** -> add a database user (password authentication,
   role *Read and write to any database*). Use a password without `@ : / ?
   #` or URL-encode it.
3. **Network Access** -> *Add IP Address* -> `0.0.0.0/0`. Render has no
   fixed outbound IP on Starter, so without this the API cannot connect
   (the most common reason a first deploy "doesn't work").
4. **Connect -> Drivers** -> copy the `mongodb+srv://...` string and put
   your password in it.
5. Copy the local data up (local Mongo must be running; it is only read):

   ```bash
   python scripts/copy_to_atlas.py "mongodb+srv://USER:PASS@cluster0.xxxx.mongodb.net/"
   ```

   Every collection should print `ok`. Add `--replace` to redo the copy.

## 2. Render (API)

1. Push the repository to GitHub (models in `artifacts/models` and the
   Kaggle CSVs in `data/raw` must be committed: Render builds from git).
2. Render dashboard -> **New -> Blueprint** -> pick the repository. It
   reads `render.yaml` and asks for:
   - `MONGO_URI`: the Atlas string from step 1.4
   - `SCHEDULER_ENABLED`: `0` for now (read-only API)
3. Wait for the deploy, then open `https://ilt20-api.onrender.com/home`:
   it must return data counts. If it errors, the Render **Logs** show why;
   a Mongo error there means Atlas (network access, user, or password in
   the URI). `python scripts/test_db_connection.py` with the same
   `MONGO_URI` in your `.env` checks the Atlas side from your PC.
4. **Switch the scheduler over** (only one machine may run the jobs):
   stop `run_service.py` / `npm run dev` on your PC, run
   `python scripts/copy_to_atlas.py "<uri>" --replace` once more so Atlas
   has the latest data, then on Render set `SCHEDULER_ENABLED=1`
   (Environment tab -> Save, which redeploys). From then on, sync,
   predictions and retraining run on Render; new models go to the
   persistent disk (`/var/data/models`).
5. **Custom domain**: Settings -> Custom Domains -> add
   `api.inningscast.cv`. Render shows a CNAME target
   (`ilt20-api.onrender.com`).
6. Note the `ILT20_API_KEY` value (Environment tab): send it as the
   `x-api-key` header to call `/admin/*` or `POST /predict/*`.

## 3. Vercel (dashboard)

1. **Add New -> Project** -> import the repository.
2. **Root Directory**: `frontend` (important: the repo root is not the
   Next.js app). Framework preset: Next.js; leave the build commands at
   their defaults.
3. **Environment Variables**: `NEXT_PUBLIC_API_URL` =
   `https://api.inningscast.cv` (no trailing slash). It is baked in at
   build time, so after changing it, **redeploy**.
4. Deploy, then Settings -> **Domains** -> add `inningscast.cv` and
   `www.inningscast.cv` (Vercel offers to redirect one to the other).

## 4. DNS (at your domain registrar)

| Type  | Name  | Value                                   |
|-------|-------|-----------------------------------------|
| A     | `@`   | `76.76.21.21` (Vercel; use what Vercel shows) |
| CNAME | `www` | `cname.vercel-dns.com`                  |
| CNAME | `api` | `ilt20-api.onrender.com`                |

Remove any old A/AAAA/CNAME records for the same names (parking pages).
HTTPS certificates are issued automatically once DNS resolves (minutes to
a few hours).

## Checks

- `https://api.inningscast.cv/home` -> data counts
- `https://inningscast.cv` loads data: if the page is empty, open the
  browser console. A CORS error means the site's address is not in
  `ILT20_CORS_ORIGINS` on Render (comma-separated, exact scheme + host,
  e.g. add `https://<project>.vercel.app` to use the Vercel URL too). A
  request to `127.0.0.1:8000` means `NEXT_PUBLIC_API_URL` was not set when
  Vercel built: set it and redeploy.

## Local development afterwards

Nothing changes: without the env vars the code uses local Mongo,
`artifacts/models`, `127.0.0.1:8000` and allows any origin. Keep the
scheduler off locally while Render runs it, or point local runs at the
local database only (the default), never at Atlas.
