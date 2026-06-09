# Operations Guide

This guide covers setup, startup, runtime checks, tracing, and recovery tasks for a local HIVE_WEB environment.

## Requirements

- Node.js 22 or newer.
- MySQL 8 or newer.
- Python 3.11 or newer for live agent execution.
- Optional DeepSeek API key for DeepSeek-backed model calls.
- Optional authenticated Codex CLI or Claude CLI for CLI-backed model calls.
- Optional local `llm_wiki` runtime for wiki ingestion and retrieval.

## Initial Setup

Copy environment template:

```powershell
Copy-Item .env.example .env
```

Install Node dependencies:

```powershell
npm install
```

Create or update MySQL schema:

```powershell
npm run setup:mysql
```

Install Python runtime dependencies:

```powershell
py -m pip install -r agents\runtime\requirements.txt
```

If using a virtual environment, activate it before installing the Python requirements.

## Environment Checklist

Minimum local environment:

```env
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=hive_web
WEB_PORT=8000
WORKFLOW_PORT=8014
PORT=8000
WORKFLOW_SERVER_BASE=http://127.0.0.1:8014
CORS_ORIGIN=http://127.0.0.1:8000
```

DeepSeek model environment:

```env
AI_PROVIDER=deepseek
ASK_AGENT_PROVIDER=deepseek
RUNTIME_AGENT_PROVIDER=deepseek
DEEPSEEK_API_BASE=https://api.deepseek.com
DEEPSEEK_API_KEY=your_deepseek_api_key
SEARCH_AGENT_MODEL=deepseek-v4-flash
```

CLI provider environment:

```env
AI_PROVIDER=codex_cli
ASK_AGENT_PROVIDER=codex_cli
RUNTIME_AGENT_PROVIDER=codex_cli
CODEX_CLI_COMMAND=codex
CODEX_CLI_MODEL=
CODEX_CLI_REASONING_EFFORT=medium
CLI_TIMEOUT_MS=300000
BEE_AGENT_CODEX_CLI_REASONING_EFFORT=low
BEE_AGENT_CLI_TIMEOUT_MS=420000
```

Optional `llm_wiki` environment:

```env
LLM_WIKI_API_BASE=http://127.0.0.1:19828/api/v1
LLM_WIKI_API_TOKEN=mindhive-local-token
```

## Starting the Stack

Foreground:

```powershell
npm start
```

Equivalent:

```powershell
node run-stack.mjs
```

The foreground process starts both servers and inherits their output. Keep the terminal open.

Daemon mode:

```powershell
node run-stack.mjs --daemon
```

Daemon files are written under `workspace/report/`:

- `workflow.daemon.out.log`
- `workflow.daemon.err.log`
- `workflow.daemon.pid`
- `website.daemon.out.log`
- `website.daemon.err.log`
- `website.daemon.pid`
- `stack.daemon.json`

## Running Individual Services

Workflow server only:

```powershell
npm run start:workflow
```

Website server only:

```powershell
npm run start:website
```

When running individually, ensure:

```env
WORKFLOW_SERVER_BASE=http://127.0.0.1:<workflow-port>
```

matches the workflow server port.

## URLs

| Surface | URL |
|---|---|
| Website | `http://127.0.0.1:8000` |
| Login | `http://127.0.0.1:8000/login.html` |
| Workspace | `http://127.0.0.1:8000/workspace.html` |
| Ask Agent | `http://127.0.0.1:8000/ask-agent.html` |
| Workflow health | `http://127.0.0.1:8014/api/health` |

## Startup Checks

The workflow server initializes in this order:

1. Load environment variables.
2. Ensure MySQL database exists.
3. Run `ops/schema.sql`.
4. Seed local users.
5. Cleanup expired sessions.
6. Probe MySQL.
7. Probe model providers used by Ask Agent and runtime agents.
8. Start HTTP listener.

Startup probe results are printed to the workflow server logs. A failed provider probe does not necessarily prevent the HTTP server from starting, but live model-dependent operations can fail later.

## Health Check

Use:

```powershell
Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8014/api/health
```

Expected JSON:

```json
{
  "ok": true,
  "service": "workflow_server",
  "time": "..."
}
```

This checks that the workflow server is listening. It does not prove that MySQL, model providers, or `llm_wiki` are fully usable.

## Rebuilding Knowledge Pages

Run:

```powershell
npm run build:pages
```

This reads `knowledge_items` from MySQL and writes generated pages into:

```text
apps/website/knowledge/
```

Use this after manually editing knowledge item rows or when generated pages are missing/stale.

## Agent Runtime Commands

Interactive runtime:

```powershell
cd agents\runtime
py runner.py
```

Doc_Agent:

```powershell
py runner.py doc workspace/raw/example.md
```

PR_Agent:

```powershell
py runner.py pr workspace/wiki/private/_draft/example.md
```

Bee_Agent classic:

```powershell
py runner.py code workspace/wiki/synthesis/example.md --engine classic
```

Bee_Agent LangGraph:

```powershell
py runner.py code workspace/wiki/synthesis/example.md --engine langgraph --max-turns 3
```

## Tracing

Trace one run:

```powershell
cd agents\runtime
py trace_agent.py doc workspace/raw/example.md
py trace_agent.py pr workspace/wiki/private/_draft/example.md
py trace_agent.py code workspace/wiki/synthesis/example.md --engine langgraph --max-turns 3
```

Watch website-triggered runs:

```powershell
py trace_agent.py --watch
```

Start trace GUI:

```powershell
py trace_agent.py --watch --gui
```

Trace output path:

```text
workspace/report/agent_traces/
```

Use `/api/traces` or the workspace UI to inspect recent trace runs.

## Common Recovery Tasks

### MySQL connection fails

Check:

- MySQL service is running.
- `.env` has correct `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`.
- The configured user can create/use the database.

Then run:

```powershell
npm run setup:mysql
```

### Login fails

Check:

- Workflow server started without database errors.
- `users` table has seeded accounts.
- Browser can reach `/api/auth/login` through the website proxy.
- Cookie is not blocked by cross-origin settings.

Default credentials:

- `operator@hiveweb.local` / `operator123`
- `senior@hiveweb.local` / `senior123`
- `admin@hiveweb.local` / `admin123`

### Upload extraction fails

Check:

- File extension is `.pdf`, `.docx`, `.md`, or `.txt`.
- Node dependencies are installed.
- PDF or DOCX actually contains extractable text.
- The server can write to `workspace/uploads/`.

An upload that produces no usable text returns `422`.

### Doc_Agent or PR_Agent fails

Check:

- Python dependencies are installed for the Python executable used by the server.
- `DEEPSEEK_API_KEY` or selected CLI provider is configured.
- Runtime can be executed manually from `agents/runtime`.
- Trace files exist under `workspace/report/agent_traces/`.
- Daemon stderr logs if running in background.

### PR returns PASS but case does not reach approval

Check:

- PR_Agent wrote a synthesis note under `workspace/wiki/synthesis/`.
- Server detected a `PASS` verdict.
- `last_error` on the case.
- Review report under `workspace/report/`.

The server intentionally does not move to approval if PASS exists without a synthesis artifact.

### Approval succeeds but publish does not finish

Check:

- Case `last_error`.
- Latest `auto_publish_error` event.
- `hive_report_path` and `handoff_path`.
- `bee_report_path` and `bee_page_path`.
- Whether background publish is still running.
- `workspace/report/workflow.daemon.err.log` if daemonized.

Manual recovery can use:

```text
POST /api/workflow/cases/:id/run-hive
POST /api/workflow/cases/:id/run-bee
```

with a senior/admin account, as long as no background publish is currently running.

### Ask Agent fails

Check:

- `ASK_AGENT_PROVIDER`.
- `DEEPSEEK_API_KEY` when using DeepSeek.
- CLI authentication when using Codex or Claude.
- `LLM_WIKI_API_BASE`.
- `workspace/llm_wiki/projects/hive-web/wiki/` has indexed or available pages.
- Ask Agent traces under `workspace/report/agent_traces/`.

### llm_wiki readiness fails

Check:

- Local `llm_wiki` runtime is running.
- API base points to the correct port.
- Token matches runtime configuration if auth is enabled.
- The `hive-web` project is registered.
- Expected wiki files exist under `workspace/llm_wiki/projects/hive-web/`.

## Maintenance Notes

- Treat `apps/website/knowledge/` as generated output.
- Treat `workspace/report/agent_traces/` as debugging output that can grow over time.
- Keep `.env.example` and README environment examples aligned.
- When adding a new workflow stage, update:
  - `apps/workflow/server.mjs`
  - `ops/schema.sql` if state changes
  - workspace UI
  - these docs
  - agent harness docs if ownership changes
