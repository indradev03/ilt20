# Deploying: MongoDB Atlas + Render (API) + Vercel (dashboard), all free

```
browser ──> inningscast.cv / www.inningscast.cv     Vercel   (frontend/, Next.js)
        ──> api.inningscast.cv                       Render   (FastAPI, free plan, read-only)
                       └──> MongoDB Atlas (M0 free)  <── your PC (scheduler: sync, predict, retrain)
```

The free Render plan has no disk and sleeps after 15 minutes without
requests (the first request after that takes ~1 minute). So Render only
serves the API; the jobs that write data and train models run on your PC,
writing to the same Atlas database.

Do the steps in order: each one needs a value from the step before it.

## 1. MongoDB Atlas

1. Create a **M0 (free)** cluster. The database is ~32 MB, well under
   M0's 512 MB.
2. **Database Access** -> add a database user (password authentication,
   role *Read and write to any database*). URL-encode `@ : / ? #` in the
   password.
3. **Network Access** -> *Add IP Address* -> `0.0.0.0/0`. Render has no
   fixed outbound IP, so without this the API cannot connect.
4. **Connect -> Drivers** -> copy the `mongodb+srv://...` string, put the
   password in it and save it in `.env` as `MONGO_URI` (see `.env.example`).
   Check it: `python scripts/test_db_connection.py`
5. Copy the local data up (local Mongo must be running; it is only read):

   ```bash
   python scripts/copy_to_atlas.py "mongodb+srv://USER:PASS@cluster0.xxxx.mongodb.net/"
   ```

   Every collection should print `ok`. Add `--replace` to redo the copy.

## 2. Render (API)

1. Push the repository to GitHub (models in `artifacts/models` and the
   Kaggle CSVs in `data/raw` must be committed: Render builds from git).
2. **New -> Web Service** -> the repository, plan **Free**:
   - Build command: `pip install -r requirements.txt`
   - Start command: `python -u scripts/run_service.py`
   - Advanced -> Health Check Path: `/health`
   - Environment variables:

     | Key | Value |
     |---|---|
     | `PYTHON_VERSION` | `3.10.13` |
     | `HOST` | `0.0.0.0` |
     | `MONGO_URI` | the Atlas string from step 1.4 |
     | `MONGO_DB` | `ilt20` |
     | `ILT20_CORS_ORIGINS` | `https://inningscast.cv,https://www.inningscast.cv` |
     | `ILT20_API_KEY` | a long random string (protects `/admin/*`, `POST /predict/*`) |
     | `SCHEDULER_ENABLED` | `0` |

   (Or **New -> Blueprint**, which reads the same settings from `render.yaml`.)
3. Wait for `Your service is live`, then open
   `https://<service>.onrender.com/home`: it must return data counts. If it
   errors, the Render **Logs** show why; a Mongo error means Atlas (network
   access, user, or password in the URI).
4. **Custom domain**: Settings -> Custom Domains -> add only
   `api.inningscast.cv` (the root and `www` belong to Vercel) -> Verify.

## 3. Vercel (dashboard)

1. **Add New -> Project** -> import the repository.
2. **Root Directory**: `frontend` (the repo root is not the Next.js app).
   Framework preset: Next.js; leave the build commands at their defaults.
3. **Environment Variables**: `NEXT_PUBLIC_API_URL` =
   `https://api.inningscast.cv` (no trailing slash). It is baked in at
   build time, so after changing it, **redeploy**.
4. Settings -> **Domains** -> add `inningscast.cv` and `www.inningscast.cv`.

## 4. DNS (at the domain's DNS provider: Ola.cv for inningscast.cv)

| Type  | Name  | Value                                          |
|-------|-------|------------------------------------------------|
| A     | `@`   | `76.76.21.21` (Vercel; use what Vercel shows)  |
| CNAME | `www` | `cname.vercel-dns.com`                         |
| CNAME | `api` | `<service>.onrender.com`                       |

Remove any other records for the same names (parking pages, AAAA).
HTTPS certificates are issued automatically once DNS resolves.

## 5. Running the jobs (your PC)

With `MONGO_URI` for Atlas in `.env`, `npm run dev` (or
`python scripts/run_service.py`) on your PC runs the scheduler against
Atlas: fixtures, match data, evaluations, retraining and predictions. The
hosted dashboard shows the results straight away (it reads Atlas).

Retrained models are saved in `artifacts/models` on your PC. Commit and
push them when you want the hosted API to use them (model explanations,
score bands, model details); predictions themselves are stored in Atlas
and need no push.

## Checks

- `https://api.inningscast.cv/home` -> data counts
- `https://inningscast.cv` loads data: if the page is empty, open the
  browser console. A CORS error means the site's address is not in
  `ILT20_CORS_ORIGINS` on Render (comma-separated, exact scheme + host,
  e.g. add `https://<project>.vercel.app` to use the Vercel URL too). A
  request to `127.0.0.1:8000` means `NEXT_PUBLIC_API_URL` was not set when
  Vercel built: set it and redeploy.

## Local-only development

Comment out `MONGO_URI` in `.env` to work against local MongoDB again.
