# AutoPR

AutoPR turns GitHub issues and task prompts into tested, ready-to-review pull requests. It clones the target repository, selects relevant files, applies scoped edits with your configured LLM provider, runs the repository's setup and test suite inside an isolated Docker container, opens a pull request, and handles `@autopr` follow-up revision comments via GitHub webhooks.

## Features

- **Autonomous Issue-to-PR Pipeline (`apps/jobs/engine/`)**
  - Executes multi-stage jobs (`CLONING` -> `BASELINE_TESTS` -> `CONTEXT` -> `CODING` -> `TESTING` -> `COMMITTING` -> `PUBLISHING`).
  - Retries failed edit/test attempts up to the configured `max_attempts` within the job cost budget (`budget_usd`), enforcing file-edit safety checks (no symlink traversal, protected config/.env guards).
  - Caches repository Docker setup environments cleanly and prunes stale sandbox containers.
- **PR Comment Revisions (`apps/github_integration/`, `apps/jobs/`)**
  - Listens for GitHub `issue_comment`, `pull_request_review_comment`, and `pull_request` webhook events on `/api/webhooks/github/` with HMAC-SHA256 signature verification.
  - Triggers `REVISION` jobs when an authorized collaborator (`admin`/`write`) mentions `@autopr` on an open PR, pushing updated commits directly to the PR branch and replying on the thread.
- **Bring Your Own LLM (`apps/llm/`)**
  - Supports any OpenAI-compatible API endpoint with Fernet-encrypted API keys at rest, SSRF host/IP validation, token/cost tracking per call, and quick connectivity testing.
- **Account, Security & Usage Controls (`apps/accounts/`, `apps/jobs/`)**
  - Email-based authentication with SimpleJWT access/refresh tokens, refresh-token blacklisting on password change/reset, email verification tokens, and per-endpoint DRF throttling.
  - Per-plan monthly job quotas (`FREE`: 10/month, `PRO`: 100/month, `TEAM`: unlimited) alongside per-plan daily job limits (`MAX_JOBS_PER_DAY_FREE`/`_PRO`/`_TEAM`, default 5/20/100, with an optional staff override for all plans) and daily LLM spend caps (`DAILY_COST_LIMIT_USD`).
  - Optional shared test API (`PLATFORM_LLM_*`): every user gets `PLATFORM_LLM_MAX_JOBS_PER_USER` free trial jobs (default 5, all-time, any plan) on the platform key. `PLATFORM_LLM_MODELS` adds extra models users may choose, priced as `model=input/output` per 1M tokens.
- **Real-Time Dashboard (`frontend/`)**
  - React + TypeScript + Vite SPA streaming live job events over Django Channels WebSockets (`/ws/jobs/<job_id>/`), plus diff views, LLM call breakdowns, repository config detection, PR tracking, webhook deliveries, and system health diagnostics.

## Tech Stack

- **Backend:** Python 3.12, Django 5.2, Django REST Framework, SimpleJWT, Django Channels, Daphne, Celery
- **Infrastructure:** Redis (Celery broker/results, Channels layer, Django cache), PostgreSQL (or SQLite for local development), Docker
- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, React Router v7

## Repository Structure

```text
AutoPR/
├── apps/                     # Django apps (one package per domain)
│   ├── accounts/             # Custom email User model, JWT auth, password reset, email verification
│   ├── github_integration/   # GitHub OAuth flow, Fernet crypto helpers, GitHub API client & webhooks
│   ├── jobs/                 # Job, PullRequest, PRComment, LLMCall, WorkspaceSettings models & tasks
│   │   ├── views/            # API views split by area: jobs, prs, overview, usage, health, limits
│   │   ├── limits.py         # effective_limits(user): plan limits and safety overrides in one place
│   │   └── engine/           # Job runtime, not a Django app
│   │       ├── agent/        # Edit parsing, prompts, file selection, PR publishing pipeline
│   │       ├── git_ops/      # Temporary git workspace manager and authenticated push operations
│   │       └── sandbox/      # Isolated Docker execution runner and image/container pruning
│   ├── llm/                  # BYOK LLM provider registry, SSRF guards, OpenAI-compatible wrapper
│   └── repositories/         # Repository sync, config auto-detection, webhook lifecycle
├── config/                   # Django settings, ASGI/WSGI entrypoints, Celery config, URL routing
├── frontend/                 # React + TypeScript + Vite web application
├── Dockerfile                # Multi-stage production image running Daphne (ASGI)
├── docker-compose.yml        # PostgreSQL, Redis, and optional web/worker/beat app profile
├── .env.example              # Environment variable template
└── requirements.txt          # Python dependencies
```

Each Django app follows the same layout: `models.py`, `serializers.py`, `views.py`,
`urls.py` (mounted under `/api/` by `config/urls.py`), `services.py` for business
logic, `admin.py`, `migrations/` and a `tests/` package. `jobs` is larger, so its
views are a `views/` package instead of one file.

Plan limits live in `PLANS` in `config/settings.py`. The frontend shows the same
numbers and the plan prices from `frontend/src/utils/plans.ts`; change both together.

## Quick Start (Local Development)

### Prerequisites

- Python 3.12+
- Node.js 20+ (22 LTS recommended)
- Docker Desktop (for Redis and isolated sandbox test execution)

### 1. Backend Setup

```powershell
# Clone and enter the repository
git clone https://github.com/mohammadtalhadev/AutoPR.git
cd AutoPR

# Create virtual environment and install dependencies
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# Configure environment
Copy-Item .env.example .env
```

Generate keys for `.env` (at minimum `DJANGO_SECRET_KEY` and `TOKEN_ENCRYPTION_KEY`):

```powershell
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Start Redis and run database migrations:

```powershell
docker compose up -d redis
python manage.py migrate
```

Run the backend processes in separate terminals (the Django server automatically builds and serves the frontend at `http://127.0.0.1:8000/`):

```powershell
# Terminal 1: ASGI HTTP + WebSocket server + Frontend SPA
python manage.py runserver

# Terminal 2: Celery worker
celery -A config worker -l info

# Terminal 3 (optional): Celery beat scheduler (stuck-job reaper & PR sync)
celery -A config beat -l info
```

### 2. Frontend HMR Development (Optional)

`python manage.py runserver` serves the built frontend automatically on `http://127.0.0.1:8000/`. If you want Vite hot-module reloading while actively editing `frontend/src/`:

```powershell
cd frontend
npm ci
npm run dev
```

When using the standalone Vite dev server on `http://localhost:5173`, set `FRONTEND_URL=http://localhost:5173` in `.env` and optionally set `VITE_API_URL` in `frontend/.env` if your backend is hosted elsewhere.

## Docker Compose (Full Stack)

To run PostgreSQL, Redis, Daphne (`web`), Celery (`worker`), and Celery Beat (`beat`) together using the built-in `app` profile:

```powershell
Copy-Item .env.example .env
# Fill in DJANGO_SECRET_KEY, TOKEN_ENCRYPTION_KEY, GitHub OAuth/webhook secrets, etc.
docker compose --profile app up --build -d
docker compose --profile app exec web python manage.py migrate
```

The `worker` service mounts `/var/run/docker.sock` and the host's `/tmp` so it can start sandbox containers on the host's Docker daemon (job workspaces are bind-mounted by path, so `/tmp` must be the same inside and outside the container). Docker socket access is root-level access to the host, so run this stack on a dedicated machine. On Linux, set `DOCKER_GID` in `.env` to the group that owns the socket (`getent group docker | cut -d: -f3`); Docker Desktop needs no setting.

All ports are bound to `127.0.0.1`, and every service restarts with the Docker daemon (`restart: unless-stopped`). On a server, set `POSTGRES_PASSWORD` before the first start and put a reverse proxy (for example Caddy) or a tunnel in front of `127.0.0.1:8000`.

## Key API Endpoints

| Prefix / Route | Purpose |
| :--- | :--- |
| `/api/auth/` | Registration, JWT login/refresh, profile, password change/reset, email verification |
| `/api/github/` | GitHub OAuth connect/callback and connection teardown |
| `/api/webhooks/github/` | Signed GitHub webhook receiver (`pull_request`, `issue_comment`, `pull_request_review_comment`) |
| `/api/webhooks/deliveries/` | Webhook delivery history scoped to the caller's repositories |
| `/api/repos/` | Repo sync, enable/disable, `detect-config`, webhook reinstall, setup cache clearing |
| `/api/llm-providers/` | CRUD and connectivity test for BYOK LLM providers |
| `/api/jobs/` | Create, list, inspect diffs/attempts/events/LLM calls, cancel, and retry jobs |
| `/api/pull-requests/` | Tracked PRs, tracked `@autopr` comments, and manual PR state refresh |
| `/api/usage/` | Token, cost, and model usage summaries |
| `/api/limits/` | Active plan quotas, monthly usage, and workspace caps (`staff` editable) |
| `/api/health/` | Database, Redis cache, Celery worker, and Docker daemon health check |
| `/ws/jobs/<job_id>/` | Authenticated WebSocket stream for live job events |

## Running Tests & Checks

Backend:

```powershell
python manage.py check
python manage.py makemigrations --check --dry-run
python manage.py test
```

Frontend:

```powershell
cd frontend
npm run lint
npm run build
```

## License

This project is licensed under the [MIT License](LICENSE).
