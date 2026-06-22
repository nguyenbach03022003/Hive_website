# HIVE_WEB

HIVE_WEB is a local knowledge website and workflow workspace for turning raw notes or uploaded documents into reviewed knowledge pages. It combines a static-facing website, a workflow API, Supabase state, and local agent harnesses for Doc_Agent, PR_Agent, Hive_Agent, and Bee_Agent.

## What It Runs

- Public knowledge site at `apps/website`
- Authenticated workflow workspace at `/workspace.html`
- Login UI at `/login.html`
- Ask Agent UI at `/ask-agent.html`
- Workflow API and website API proxy
- Supabase-backed auth, workflow cases, events, chat history, storage, and knowledge items
- Agent runtime in `agents/runtime`
- Generated artifacts under `workspace/`

## Requirements

- Node.js 22+
- Docker Desktop or Docker Engine with Compose (recommended)
- Node.js 22+ for native execution
- Postgres 17+ for native execution
- Python 3.11+ for live agent execution
- Optional: DeepSeek API key for live model calls
- A local `llm_wiki` install is only required for non-Docker execution

## Setup

Copy the example environment file and edit the values for your machine:

```powershell
Copy-Item .env.example .env
```

Install Node dependencies:

```powershell
npm install
```

Create or update the Supabase/Postgres schema and seed local auth users:

```powershell
npm run setup:supabase
```

Install Python dependencies for the agent runtime:

```powershell
py -m pip install -r agents\runtime\requirements.txt
```

If you use a virtual environment, activate it first, then run the same install command with `python -m pip`.

## Environment

The main configuration lives in `.env`.

```env
SUPABASE_MODE=standalone
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres
SUPABASE_STORAGE_BUCKET=hive-web

DB_HOST=127.0.0.1
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=postgres
DB_NAME=postgres
DB_POOL_SIZE=10

WEB_PORT=8000
PORT=8000
WORKFLOW_PORT=8014
WORKFLOW_SERVER_BASE=http://127.0.0.1:8014
CORS_ORIGIN=http://127.0.0.1:8000

AI_PROVIDER=deepseek
ASK_AGENT_PROVIDER=deepseek
RUNTIME_AGENT_PROVIDER=deepseek
DEEPSEEK_API_BASE=https://api.deepseek.com
DEEPSEEK_API_KEY=your_deepseek_api_key
SEARCH_AGENT_MODEL=deepseek-v4-flash

CODEX_CLI_COMMAND=codex
CODEX_CLI_MODEL=
CODEX_CLI_REASONING_EFFORT=medium
CLAUDE_CLI_COMMAND=claude
CLAUDE_CLI_MODEL=
CLI_TIMEOUT_MS=300000
STARTUP_PROBE_TIMEOUT_MS=15000
BEE_WORKER_ENABLED=false
BACKUP_INTERVAL_SECONDS=86400
BACKUP_RETENTION_DAYS=14

LLM_WIKI_API_BASE=http://127.0.0.1:19828/api/v1
LLM_WIKI_API_TOKEN=mindhive-local-token
```

`DEEPSEEK_API_KEY` is required for live agent/model features. The app can still start without it, but live question answering and live agent runs will fail until the key is configured.

Set `AI_PROVIDER` to `deepseek`, `codex_cli`, or `claude_cli` to choose the default model backend for the server. Use `ASK_AGENT_PROVIDER` or `RUNTIME_AGENT_PROVIDER` only when you want the Ask Agent and the Python workflow agents to use different backends.

`SEARCH_AGENT_MODEL` controls the DeepSeek model used by Ask Agent search/chat calls. `WEB_PORT`, `WORKFLOW_PORT`, `WORKFLOW_SERVER_BASE`, and `CORS_ORIGIN` should stay aligned when changing local ports.

When using `codex_cli` or `claude_cli`, install and authenticate that CLI on the server machine first. `CODEX_CLI_MODEL` and `CLAUDE_CLI_MODEL` are optional overrides; if left blank the CLI default model is used. `CODEX_CLI_REASONING_EFFORT` is passed explicitly to `codex exec` as `reasoning.effort`.

`SUPABASE_MODE=standalone` is the default Docker mode. It uses the internal Postgres service, local session auth, and local upload storage. `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are only needed when switching back to a real Supabase API stack.

`BEE_WORKER_ENABLED=false` keeps Docker startup quiet and prevents automatic Bee_Agent runs from processing existing staged sources. Set it to `true` only after `DEEPSEEK_API_KEY` is valid and you want background publishing enabled.

`LLM_WIKI_API_BASE` and `LLM_WIKI_API_TOKEN` are only needed when using the local `llm_wiki` integration. File-only staging still writes artifacts to the repo.

## Run

### Docker (recommended)

The optimized setup runs HIVE_WEB, Bee worker, and an internal Postgres database. In Docker, `SUPABASE_MODE=standalone` uses local session auth and local upload storage so the stack does not require a separate Supabase CLI project.

Start the full Docker stack:

```powershell
docker compose up --build -d
```

This starts:

- `hive-web`: website, workflow API, and optional Bee worker
- `postgres`: internal Postgres database
- `postgres-backup`: scheduled database backups

Open `http://127.0.0.1:8000`.

Common commands:

```powershell
docker compose ps
docker compose logs -f hive-web
docker compose logs -f postgres-backup
docker compose down
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` for package scripts:

```powershell
npm.cmd run docker:setup
```

### Docker Data and Backups

Postgres data is stored directly in the project folder:

```text
workspace/postgres-data/
```

Database backups are written by the `postgres-backup` container:

```text
workspace/backups/postgres/postgres-YYYYMMDD-HHMMSS.sql
```

By default, backup runs once when `postgres-backup` starts and then every 24 hours:

```env
BACKUP_INTERVAL_SECONDS=86400
BACKUP_RETENTION_DAYS=14
```

Deleting Docker containers does not delete the database as long as `workspace/postgres-data/` remains. Do not delete that folder unless you intentionally want to reset the database.

### Updating Docker

After code or config changes:

```powershell
docker compose up --build -d
```

For a simple restart without rebuild:

```powershell
docker compose restart hive-web
```

### Native

Start the full stack:

```powershell
node run-stack.mjs
```

Or use the npm script:

```powershell
npm start
```

URLs:

- Website: `http://127.0.0.1:8000`
- Workflow API: `http://127.0.0.1:8014`
- Login UI: `http://127.0.0.1:8000/login.html`
- Workflow UI: `http://127.0.0.1:8000/workspace.html`
- Ask Agent UI: `http://127.0.0.1:8000/ask-agent.html`

In foreground mode, keep the terminal open. Pressing `Ctrl+C` stops both servers. On Windows this can show exit code `3221225786`, which is the normal Control-C termination code.

To run the stack in the background:

```powershell
node run-stack.mjs --daemon
```

Daemon logs and PID files are written under `workspace/report/`.
On Windows, Bee Agent output is streamed in a separate terminal titled `HIVE Bee Agent Logs`.

## Individual Servers

Run only the workflow server:

```powershell
npm run start:workflow
```

Run only the website server:

```powershell
npm run start:website
```

When running servers separately, keep `WORKFLOW_SERVER_BASE` aligned with the workflow port.

## Default Accounts

The workflow server seeds these local accounts on startup:

- `operator@hiveweb.local` / `operator123`
- `senior@hiveweb.local` / `senior123`
- `admin@hiveweb.local` / `admin123`

## Workflow

Typical document flow:

1. Upload or create a raw note in the workspace.
2. Doc_Agent produces a private draft in `workspace/wiki/private/_draft/`.
3. PR_Agent reviews the draft and writes review reports to `workspace/report/`.
4. Approved synthesis is written to `workspace/wiki/synthesis/`.
5. Hive_Agent stages content for `llm_wiki`.
6. A separate Bee worker watches `workspace/llm_wiki/projects/hive-web/wiki/sources` for the newly generated source.
7. Bee_Agent receives that source as its prompt context and publishes a knowledge item and generated website page.

Generated website pages live under `apps/website/knowledge/`.

See `docs/agent-workflow.md` for the compact workflow reference.

Detailed project documentation is available in `docs/index.md`, including architecture, protocols/APIs, data storage, agent workflow details, and operations guidance.

Rebuild pages manually when needed:

```powershell
npm run build:pages
```

## Agent Runtime

The workflow server calls the Python runtime in `agents/runtime`. You can also run agents manually:

```powershell
cd agents\runtime
py runner.py
```

Examples:

```powershell
py runner.py doc workspace/raw/example.md
py runner.py pr workspace/wiki/private/_draft/example.md
py runner.py code workspace/wiki/synthesis/example.md --engine langgraph --max-turns 3
```

Trace files are written to `workspace/report/agent_traces/`. See `agents/runtime/README.md` for detailed runtime commands and trace inspection.

Trace a single run without going through the website:

```powershell
py trace_agent.py doc workspace/raw/example.md
py trace_agent.py pr workspace/wiki/private/_draft/example.md
py trace_agent.py code workspace/wiki/synthesis/example.md --engine langgraph --max-turns 3
```

Watch website-triggered runs:

```powershell
py trace_agent.py --watch
```

## Project Layout

- `apps/website/`: website pages, client JavaScript, static server, generated knowledge pages
- `apps/workflow/`: workflow API, auth, uploads, case orchestration, agent calls, Bee publish flow
- `agents/`: agent specs, prompts, templates, and runtime
- `shared/`: shared Node helpers, including Supabase/Postgres access
- `ops/`: database schema and setup scripts
- `workspace/raw/`: raw imported notes
- `workspace/uploads/`: uploaded source files
- `workspace/wiki/`: private drafts, questions, and synthesis notes
- `workspace/report/`: reviews, handoffs, traces, daemon logs, and run reports
- `workspace/llm_wiki/projects/hive-web/`: local `llm_wiki` project mirror and staging target

## Troubleshooting

If Postgres setup fails in Docker, inspect:

```powershell
docker compose logs -f postgres
docker compose logs -f hive-web
```

For native mode, confirm Postgres is running and rerun:

```powershell
npm run setup:supabase
```

If live agents fail with missing Python packages, install runtime dependencies for the Python executable used by the workflow server:

```powershell
py -m pip install -r agents\runtime\requirements.txt
```

If live model calls fail, confirm `DEEPSEEK_API_KEY` is present in `.env`.

If `llm_wiki` readiness checks fail, confirm the local runtime is running, the `hive-web` project is registered, and `LLM_WIKI_API_BASE` points to the correct local API.

### Docker startup

If Docker startup fails, inspect:

```powershell
docker compose ps
docker compose logs -f hive-web
docker compose logs -f postgres
```

The Docker profile runs with `LLM_WIKI_MANAGED=false` by default so the web app can start without a separate LLM Wiki runtime.
