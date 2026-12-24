# SPSS DataScout AI

Describe the data you need; an AI model searches the web for it and returns a dataset ready for SPSS
(Variable View and Data View), with export to an SPSS data file (`.sav`), CSV and SPSS syntax (`.sps`).

- **Frontend:** React + Vite + Tailwind CSS
- **Backend:** Node.js + Express (serves the API and the built frontend)
- **Database:** PostgreSQL (accounts, sessions, saved datasets, search log)
- **AI providers:** Google Gemini and Anthropic Claude, chosen per search. Only providers whose API key is
  set on the server appear in the app.
- **BPS source (optional):** with a BPS WebAPI key, users can fetch official Statistics Indonesia figures
  directly (region → subject → variable → years), with no AI involved. An AI model can suggest which
  variables fit a plain-language request; it only chooses from the BPS catalogue.
- **SPSS data file:** *Data SPSS (.sav)* writes a file that SPSS, PSPP, R (haven) and Python (pyreadstat) open
  directly, with variable labels, value labels, measurement levels and the data sources in the file's notes.
  It is built in the browser by [services/sav.ts](services/sav.ts), with no extra dependency. Text values are cut
  at 255 bytes, and value labels are kept for numeric variables and short (8-byte) text codes; the app lists
  anything it could not keep after the download.
- **Also:** editable Variable View with value labels, a chart picker, descriptive statistics with skewness,
  and a research assistant that answers questions about the open dataset. The interface is in Indonesian.

> The data is collected by an AI model and can contain mistakes. The app shows the sources and a warning
> with every dataset; users should check numbers against the sources before using them.

## Run locally

Requires Node.js 22+ and a PostgreSQL database.

```bash
npm install
cp .env.example .env    # set DATABASE_URL and at least one of GEMINI_API_KEY / ANTHROPIC_API_KEY
npm run dev             # http://localhost:3000
```

A throwaway local database:

```bash
docker run -d --name datascout-db -p 5432:5432 \
  -e POSTGRES_USER=datascout -e POSTGRES_PASSWORD=datascout -e POSTGRES_DB=datascout postgres:16-alpine
```

Tables are created automatically on start. The **first account that registers becomes the administrator**
and has no daily search limit.

After that, new accounts need an **invite code**. The administrator makes codes from **Undangan** in the
top bar: choose how many times a code may be used (default 1) and for how many days (default 30, 0 = no
limit), then share the code or its link (`https://<APP_DOMAIN>/?invite=CODE`, which opens sign-up with the
code filled in). A code can be revoked at any time; accounts already made with it keep working.

The administrator can also **create accounts directly** from **Pengguna** in the top bar: enter a name and
email, and the app shows a temporary password once (with a button to copy a ready-to-send message). The
person must replace it with their own password at first sign-in. From the same screen the administrator
can reset a password, deactivate or reactivate an account (signing it out at once), promote or demote
administrators, delete an account with its data, and see each person's usage. The app never lets the last
active administrator be removed or lock themselves out. Everyone can change their own password from their
name in the top bar.

| Command | What it does |
|---|---|
| `npm run dev` | Development server with hot reload |
| `npm run lint` | Type check |
| `npm test` | Unit tests (number parsing, dataset validation, BPS response parsing, invite codes, account rules, `.sav` files). If Python with `pyreadstat` is installed, the `.sav` test also opens the file with it (CI always does). With `TEST_DATABASE_URL` set to an empty, disposable PostgreSQL database it also tests sign-up with invite codes and account management end to end. |
| `npm run build` | Build the frontend (`dist/`) and server (`dist-server/`) |
| `npm start` | Run the production build |

## Settings

All settings are environment variables; see [.env.example](.env.example).

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` | API keys. Set one or both. |
| `BPS_API_KEY` | Optional. Turns on the direct BPS source. |
| `GEMINI_MODEL_FAST`, `GEMINI_MODEL_DEEP`, `CLAUDE_MODEL` | Model overrides. |
| `ALLOW_REGISTRATION` | `false` closes sign-up (the first account can always be created). |
| `INVITE_REQUIRED` | Default `true`: new accounts need an invite code from the administrator. `false` lets anyone sign up. |
| `DAILY_SEARCH_LIMIT`, `DAILY_DEEP_LIMIT`, `DAILY_CHAT_LIMIT` | Per-user limits per 24 hours (searches, deep searches, assistant questions). |
| `DATABASE_URL` | PostgreSQL connection string (set automatically in Docker). |

## Deploy to a VPS with Docker and Traefik

These steps fit the Hostinger "Ubuntu 24.04 with Docker and Traefik" template. That Traefik runs in host
network mode, so the app needs no shared Docker network. Traefik finds it through its labels, routes the
domain to it and issues the HTTPS certificate (resolver `letsencrypt`, entrypoint `websecure`).

1. **Domain:** every Hostinger VPS answers on `*.srvNNNNNNN.hstgr.cloud`, so something like
   `datascout.srv2174202.hstgr.cloud` works at once with no DNS change. For your own domain, add an `A`
   record for the subdomain pointing to the VPS IP address and use it as `APP_DOMAIN`.

2. **Create the project.** In hPanel open *VPS > Docker Manager > Compose* and create a project from
   `docker-compose.yml`, or on the server:

   ```bash
   mkdir -p /opt/datascout && cd /opt/datascout
   cp .env.example .env && chmod 600 .env && nano .env
   ```

   Fill in `POSTGRES_PASSWORD`, `APP_DOMAIN` and your API keys. To build straight from GitHub without
   cloning, set `APP_BUILD_CONTEXT=https://github.com/OWNER/REPO.git#main`.

3. **Start it.** Either let GitHub Actions deploy (below), or build on the server:

   ```bash
   docker compose up -d --build
   ```

4. Open `https://<APP_DOMAIN>` and register. That first account is the administrator. Invite everyone else
   with codes from **Undangan**, or set `ALLOW_REGISTRATION=false` in `.env` and run `docker compose up -d`
   to close sign-up completely.

### Hostinger Docker Manager without a build step

hPanel's Docker Manager runs `docker compose up` without building, so
[deploy/docker-compose.hostinger.yml](deploy/docker-compose.hostinger.yml) uses the plain `node:22-alpine`
image and the app container builds the app itself from `REPO_URL` and `REPO_REF` (default `main`).
Restarting the project is enough to deploy the newest commit:

- The current version keeps serving while the new commit is built, then the switch takes a few seconds.
- `npm run build` type-checks and runs the tests first. If they fail, the current version stays and that
  commit is not built again on the next restart (set `REBUILD=1` to try it anyway).
- If the new build does not answer `/api/health` within two minutes, the previous build comes back.
- Only installing `git` runs as root; the build and the app run as the `node` user.

The start script is [deploy/hostinger-start.sh](deploy/hostinger-start.sh). The compose file carries a
copy of it without comments, and `npm run test:deploy` checks that the two match and tests the script.

### Automatic deploys

[.github/workflows/ci.yml](.github/workflows/ci.yml) type-checks, tests and builds `main` and every pull
request. For a server set up in `/opt/datascout`, [.github/workflows/deploy.yml](.github/workflows/deploy.yml)
builds the image, pushes it to GitHub Container Registry and updates the server over SSH. Start it by hand
from the Actions tab (*Deploy > Run workflow*) after adding these repository secrets
(Settings → Secrets and variables → Actions):

| Secret | Value |
|---|---|
| `VPS_HOST` | Server address, e.g. `srv123456.hstgr.cloud` |
| `VPS_USER` | SSH user that can run Docker (e.g. `root`) |
| `VPS_SSH_KEY` | Private key whose public half is in that user's `~/.ssh/authorized_keys` |

### Backups

`deploy/backup.sh` dumps the database to `backups/` and keeps 7 days. Schedule it with `crontab -e`:

```
15 2 * * * /opt/datascout/deploy/backup.sh >> /var/log/datascout-backup.log 2>&1
```

Restore with:

```bash
gunzip -c backups/<file>.sql.gz | docker compose exec -T db psql -U datascout datascout
```

## Adding another AI provider

Implement the `Provider` interface from [server/providers/types.ts](server/providers/types.ts) in a new
file, add it to the list in [server/providers/index.ts](server/providers/index.ts), and read its key in
[server/config.ts](server/config.ts). The provider must be able to search the web and return the JSON
described in [server/providers/prompt.ts](server/providers/prompt.ts).
