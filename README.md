# HIVE_WEB

HIVE_WEB is a local knowledge website and workflow workspace for turning raw notes or uploaded documents into reviewed knowledge pages. It combines a static-facing website, a workflow API, MySQL state, and local agent harnesses for Doc_Agent, PR_Agent, Hive_Agent, and Bee_Agent.

## What It Runs

- Public knowledge site at `apps/website`
- Authenticated workflow workspace at `/workspace.html`
- Login UI at `/login.html`
- Ask Agent UI at `/ask-agent.html`
- Workflow API and website API proxy
- MySQL-backed users, sessions, workflow cases, events, chat history, and knowledge items
- Agent runtime in `agents/runtime`
- Generated artifacts under `workspace/`

## Requirements

- Node.js 22+
- MySQL 8+
- Python 3.11+ for live agent execution
- Optional: DeepSeek API key for live model calls
- Optional: local `llm_wiki` runtime for automatic wiki ingestion

## Setup

Copy the example environment file and edit the values for your machine:

```powershell
Copy-Item .env.example .env
```

Install Node dependencies:

```powershell
npm install
```

Create or update the MySQL schema:

```powershell
npm run setup:mysql
```

Install Python dependencies for the agent runtime:

```powershell
py -m pip install -r agents\runtime\requirements.txt
```

If you use a virtual environment, activate it first, then run the same install command with `python -m pip`.

## Environment

The main configuration lives in `.env`.

```env
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=hive_web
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

LLM_WIKI_API_BASE=http://127.0.0.1:19828/api/v1
LLM_WIKI_API_TOKEN=mindhive-local-token
```

`DEEPSEEK_API_KEY` is required for live agent/model features. The app can still start without it, but live question answering and live agent runs will fail until the key is configured.

Set `AI_PROVIDER` to `deepseek`, `codex_cli`, or `claude_cli` to choose the default model backend for the server. Use `ASK_AGENT_PROVIDER` or `RUNTIME_AGENT_PROVIDER` only when you want the Ask Agent and the Python workflow agents to use different backends.

`SEARCH_AGENT_MODEL` controls the DeepSeek model used by Ask Agent search/chat calls. `WEB_PORT`, `WORKFLOW_PORT`, `WORKFLOW_SERVER_BASE`, and `CORS_ORIGIN` should stay aligned when changing local ports.

When using `codex_cli` or `claude_cli`, install and authenticate that CLI on the server machine first. `CODEX_CLI_MODEL` and `CLAUDE_CLI_MODEL` are optional overrides; if left blank the CLI default model is used. `CODEX_CLI_REASONING_EFFORT` is passed explicitly to `codex exec` as `reasoning.effort`.

`LLM_WIKI_API_BASE` and `LLM_WIKI_API_TOKEN` are only needed when using the local `llm_wiki` integration. File-only staging still writes artifacts to the repo.

## Run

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
- `shared/`: shared Node helpers, including MySQL access
- `ops/`: database schema and setup scripts
- `workspace/raw/`: raw imported notes
- `workspace/uploads/`: uploaded source files
- `workspace/wiki/`: private drafts, questions, and synthesis notes
- `workspace/report/`: reviews, handoffs, traces, daemon logs, and run reports
- `workspace/llm_wiki/projects/hive-web/`: local `llm_wiki` project mirror and staging target

## Troubleshooting

If MySQL connection fails, check `.env`, confirm MySQL is running, and rerun:

```powershell
npm run setup:mysql
```

If live agents fail with missing Python packages, install runtime dependencies for the Python executable used by the workflow server:

```powershell
py -m pip install -r agents\runtime\requirements.txt
```

If live model calls fail, confirm `DEEPSEEK_API_KEY` is present in `.env`.

If `llm_wiki` readiness checks fail, confirm the local runtime is running, the `hive-web` project is registered, and `LLM_WIKI_API_BASE` points to the correct local API.

### `llm_wiki` on terminal-only machines

`llm_wiki` is a Tauri desktop app, so a normal source checkout expects a GUI session. On a server that only has terminal access, run the AppImage inside Docker with a virtual display (`xvfb`) and expose only its local API. This repository has used a container named `llm-wiki-api` for that purpose.

Check whether the runtime is already running:

```powershell
docker ps --filter name=llm-wiki-api
docker logs llm-wiki-api
```

The expected log line is:

```text
[API Server] Listening on http://127.0.0.1:19828/api/v1
```

Verify the API from the terminal:

```powershell
curl http://127.0.0.1:19828/api/v1/health
```

If the container is not running, start the Docker image that wraps the `llm_wiki` AppImage under `xvfb`, with host networking and persistent app data mounted. Keep `LLM_WIKI_API_BASE=http://127.0.0.1:19828/api/v1` in `.env`.
