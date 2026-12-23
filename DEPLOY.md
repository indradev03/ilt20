# Deploying: MongoDB Atlas + Render (API) + Vercel (dashboard), all free

```
browser ──> inningscast.cv / www.inningscast.cv     Vercel   (frontend/, Next.js)
        ──> api.inningscast.cv                       Render   (FastAPI, read-only)
                       └──> MongoDB Atlas (M0 free)  <── your PC (scheduler: sync, predict, retrain)
```

Render's free plan has no disk and sleeps after 15 minutes idle, so it only
serves the API. Data jobs and retraining run on your PC against the same
Atlas database. Do the steps in order.

## 1. MongoDB Atlas

1. Create an **M0 (free)** cluster.
2. **Database Access**: add a user with *Read and write to any database*
   (URL-encode `@ : / ? #` in the password).
3. **Network Access**: allow `0.0.0.0/0` (Render has no fixed IP).
4. **Connect -> Drivers**: copy the `mongodb+srv://...` string into `.env` as
   `MONGO_URI`, then check it: `python scripts/database/test_db_connection.py`
5. Copy the local data up (local Mongo must be running):

   ```bash
   python scripts/database/copy_to_atlas.py "mongodb+srv://USER:PASS@cluster0.xxxx.mongodb.net/"
   ```

   Every collection should print `ok` (`--replace` redoes the copy).

## 2. Render (API)

1. Push to GitHub with `artifacts/models` and `data/raw` committed.
2. **New -> Blueprint** (reads `render.yaml`), or a Web Service on the Free
   plan with:
   - Build: `pip install -r requirements.txt`
   - Start: `python -u scripts/run_service.py`
   - Health check: `/health`
   - Env: `PYTHON_VERSION=3.10.13`, `HOST=0.0.0.0`, `MONGO_URI` (Atlas),
     `MONGO_DB=ilt20`,
     `ILT20_CORS_ORIGINS=https://inningscast.cv,https://www.inningscast.cv`,
     `ILT20_API_KEY` (long random string), `SCHEDULER_ENABLED=0`
3. Check `https://<service>.onrender.com/home` returns data counts. If not,
   see Render **Logs**; a Mongo error means Atlas access, user or password.
4. **Custom domain**: add only `api.inningscast.cv`.

## 3. Vercel (dashboard)

1. Import the repository; **Root Directory** `frontend`, preset Next.js.
2. Env: `NEXT_PUBLIC_API_URL=https://api.inningscast.cv` (no trailing slash;
   baked in at build time, so redeploy after changing it).
3. **Domains**: add `inningscast.cv` and `www.inningscast.cv`.

## 4. DNS (Ola.cv)

| Type  | Name  | Value                                          |
|-------|-------|------------------------------------------------|
| A     | `@`   | `76.76.21.21` (use what Vercel shows)          |
| CNAME | `www` | `cname.vercel-dns.com`                         |
| CNAME | `api` | `<service>.onrender.com`                       |

Remove other records for these names (parking pages, AAAA). HTTPS is
automatic once DNS resolves.

## 5. Running the jobs (your PC)

With the Atlas `MONGO_URI` in `.env`, `npm run dev` runs the scheduler
against Atlas; the hosted dashboard shows results straight away.
Retrained models are saved locally: commit and push `artifacts/models` when
the hosted API should use them (predictions themselves need no push).
To work against local MongoDB again, comment out `MONGO_URI` in `.env`.

## Troubleshooting

- Empty dashboard with a CORS error: add the site's exact address to
  `ILT20_CORS_ORIGINS` on Render.
- Requests going to `127.0.0.1:8000`: `NEXT_PUBLIC_API_URL` wasn't set when
  Vercel built; set it and redeploy.
