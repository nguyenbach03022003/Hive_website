# System Architecture

HIVE_WEB runs as two Node.js HTTP services plus a Python agent runtime and a MySQL database.

```text
Browser
  |
  | HTTP on 127.0.0.1:8000
  v
Website server
  |-- serves apps/website static files
  |-- serves generated knowledge pages
  `-- proxies /api/* to workflow server
        |
        | HTTP on 127.0.0.1:8014
        v
Workflow server
  |-- MySQL state
  |-- workspace filesystem artifacts
  |-- Python agent runtime
  |-- optional llm_wiki API
  |-- optional DeepSeek API
  `-- optional Codex/Claude CLI model providers
```

## Service Boundaries

### Website Server

Implementation: `apps/website/server.mjs`

Responsibilities:

- Serve static files from `apps/website`.
- Resolve `/` to `/index.html`.
- Resolve directory paths ending in `/` to `index.html`.
- Prevent path traversal by resolving requested files under `WEB_ROOT`.
- Proxy every `/api/*` request to `WORKFLOW_SERVER_BASE`.
- Forward `Content-Type` and `Cookie` headers to the workflow server.
- Copy the upstream `Set-Cookie` header back to the browser.

The website server does not directly read or write MySQL. It also does not run agents. It is the public and authenticated UI entry point.

### Workflow Server

Implementation: `apps/workflow/server.mjs`

Responsibilities:

- Initialize MySQL database and schema.
- Seed local users.
- Validate sessions and role permissions.
- Store workflow cases, events, chat sessions, chat messages, and knowledge items.
- Extract uploaded `.pdf`, `.docx`, `.md`, and `.txt` files into markdown.
- Create raw workflow cases.
- Run Doc_Agent, PR_Agent, Hive_Agent, and Bee_Agent through the Python tracing wrapper.
- Manage stage transitions and event logs.
- Serve trace metadata through `/api/traces`.
- Provide Ask Agent and chat APIs.
- Coordinate optional `llm_wiki` lookup and ingestion checks.
- Probe startup dependencies and print results.

The workflow server owns application state. The website is only a client and static file server.

### Agent Runtime

Implementation:

- `agents/runtime/runner.py`
- `agents/runtime/trace_agent.py`
- `agents/runtime/langgraph_engine.py`

Responsibilities:

- Load the correct agent harness.
- Build model prompts from agent instructions and target content.
- Execute live or fixture agent runs.
- Write output artifacts to workflow paths.
- Write trace manifests, requests, and responses.
- Support classic and LangGraph-style execution for Bee/Coding flows.

The workflow server calls the runtime with:

```text
trace_agent.py <agent> <target-path> --mode live --trace-dir workspace/report/agent_traces
```

### MySQL

Implementation:

- `shared/mysql.mjs`
- `ops/schema.sql`

Responsibilities:

- Users and session tokens.
- Workflow case metadata and event history.
- Published knowledge item metadata and markdown body.
- Ask Agent chat sessions and messages.

The filesystem remains the source for large artifacts and generated files. MySQL stores state, metadata, and published knowledge bodies.

### Managed llm_wiki Runtime

`run-stack.mjs` manages the lifecycle of the local `llm_wiki` Tauri runtime as a stack service. It reuses a healthy instance or starts the executable, waits for `/health`, verifies the `hive-web` project registration, and stops only the process it owns.

The upstream application remains a separately versioned GPLv3 dependency because its HTTP API is embedded in the Tauri desktop process; upstream does not currently provide a standalone headless server. Integration is configured through:

- `LLM_WIKI_API_BASE`
- `LLM_WIKI_API_TOKEN`
- `workspace/llm_wiki/projects/hive-web/`
- `LLM_WIKI_EXECUTABLE` when the executable is not in a standard install location

The workflow server can call health, project, and search endpoints. It also supports disk fallback checks when the local wiki page exists on disk.

## Runtime Topology

`run-stack.mjs` starts the managed LLM Wiki runtime and the Node services:

- LLM Wiki Tauri runtime: local API on `127.0.0.1:19828`
- Workflow server: `apps/workflow/server.mjs`
- Website server: `apps/website/server.mjs`

In Docker these processes share one application container because upstream LLM Wiki binds its API exclusively to loopback. MySQL remains a separate container on an internal Compose network. Xvfb supplies the display required by the Tauri/WebKit runtime without exposing a desktop or the LLM Wiki API to the host.

It maps:

- `WORKFLOW_PORT` to the workflow server `PORT`.
- `WEB_PORT` to the website server `PORT`.
- `WORKFLOW_SERVER_BASE` for the website proxy.

Default ports:

| Service | Default |
|---|---|
| Website | `127.0.0.1:8000` |
| Workflow API | `127.0.0.1:8014` |

Foreground mode inherits stdio. Daemon mode writes logs, PID files, wrapper scripts, and `stack.daemon.json` under `workspace/report/`.

## Module Responsibilities

### `apps/website/build-pages.mjs`

The page builder converts rows from `knowledge_items` into static HTML pages under `apps/website/knowledge/`.

Key responsibilities:

- Convert markdown to article HTML.
- Resolve wiki links.
- Build heading anchors and table of contents.
- Render tags, metadata, related links, and navigation.
- Preserve a consistent website shell.

### `apps/website/workflow.js`

The workspace client is responsible for browser-side workflow interaction. It calls the workflow API through the website proxy and renders case state, file content, reports, traces, and actions.

The workflow client does not own state transitions. It requests actions from the server.

### `apps/website/ask-agent.js`

The Ask Agent client manages chat sessions, message display, and calls to chat/knowledge endpoints. Persistent chat is server-owned.

### `shared/mysql.mjs`

The MySQL helper centralizes:

- Environment-driven connection configuration.
- Database name validation.
- Connection pool creation.
- Query, execute, and single-row helpers.
- Transaction helper.
- Database creation.
- SQL file execution.

## State Machine Overview

Workflow cases use `current_stage`, `pr_verdict`, and `approval_status`.

Typical case progression:

```text
raw_submitted
  -> awaiting_author
  -> pr_clarify
  -> awaiting_author
  -> awaiting_approval
  -> auto_publish_queued
  -> hive_running
  -> hive_staged
  -> bee_running
  -> published
```

Not every case visits every state. For example, a PR PASS with a synthesis output can go directly to `awaiting_approval`; a failed background publish can leave the case at `approved` or `hive_staged` with `last_error` populated.

## Error Model

The workflow server returns JSON errors:

```json
{ "error": "message" }
```

Status codes are set from the thrown error's `status` property when present. Otherwise the server returns HTTP 500.

Common status codes:

| Code | Meaning |
|---|---|
| `400` | Invalid request payload, missing content, unsupported upload type. |
| `401` | Authentication required or invalid session. |
| `403` | Authenticated user lacks the required role. |
| `404` | Case, chat session, or route not found. |
| `409` | Workflow precondition failed. |
| `422` | Uploaded file extracted to no usable text. |
| `500` | Unexpected server error. |
| `502` | Model provider returned an invalid or failed response. |
| `503` | Required model configuration is missing. |
