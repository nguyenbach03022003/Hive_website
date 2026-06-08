# Protocols and APIs

This document describes the protocols used between browser, website server, workflow server, agent runtime, MySQL, model providers, and optional `llm_wiki`.

## HTTP Topology

The browser normally talks to the website server:

```text
Browser -> http://127.0.0.1:8000
```

The website server proxies API calls:

```text
Browser -> Website /api/* -> Workflow server /api/*
```

The workflow server can also be called directly during debugging:

```text
http://127.0.0.1:8014/api/health
```

## Static File Protocol

Static file serving is implemented in `apps/website/server.mjs`.

Rules:

- `GET /` serves `apps/website/index.html`.
- `GET /path/` serves `apps/website/path/index.html`.
- Other paths are resolved relative to `apps/website`.
- Requested paths are decoded and resolved to an absolute path.
- If the resolved path is outside `apps/website`, the server returns `403`.
- Missing files return `404`.

Supported content-type mappings:

| Extension | Content-Type |
|---|---|
| `.html` | `text/html; charset=utf-8` |
| `.css` | `text/css; charset=utf-8` |
| `.js` | `text/javascript; charset=utf-8` |
| `.json` | `application/json; charset=utf-8` |
| Other | `application/octet-stream` |

## API Proxy Protocol

For `/api/*`, the website server:

- Rebuilds the upstream URL with `WORKFLOW_SERVER_BASE`.
- Preserves the request method.
- Preserves query parameters.
- Reads and forwards the request body.
- Forwards `Content-Type`.
- Forwards browser cookies.
- Copies upstream `Set-Cookie` back to the browser.
- Uses the upstream `Content-Type` for the response.

The proxy is intentionally thin. API semantics belong to the workflow server.

## CORS Protocol

The workflow server writes CORS headers on JSON responses:

- `Access-Control-Allow-Origin`: `CORS_ORIGIN` or `*`
- `Access-Control-Allow-Credentials`: `true`
- `Access-Control-Allow-Headers`: `Content-Type`
- `Access-Control-Allow-Methods`: `GET,POST,DELETE,OPTIONS`

`OPTIONS` requests return `204`.

When using browser cookies across origins, keep `CORS_ORIGIN` aligned with the website origin rather than using `*`.

## Authentication Protocol

Authentication uses a server-side session cookie.

Cookie name:

```text
hive_web_session
```

Cookie attributes:

```text
Path=/; HttpOnly; SameSite=Lax; Expires=<7 days from login>
```

Session records are stored in MySQL table `sessions`. Expired sessions are removed during session checks and startup initialization.

### `POST /api/auth/login`

Authenticates a user and sets the session cookie.

Request:

```json
{
  "email": "operator@hiveweb.local",
  "password": "operator123"
}
```

Response:

```json
{
  "user": {
    "email": "operator@hiveweb.local",
    "display_name": "Workflow Operator",
    "role": "operator"
  }
}
```

Invalid credentials return `401`.

### `GET /api/auth/session`

Returns the current user or `null`.

Response:

```json
{
  "user": {
    "id": 1,
    "email": "operator@hiveweb.local",
    "display_name": "Workflow Operator",
    "role": "operator"
  }
}
```

### `POST /api/auth/logout`

Deletes the current session token and clears the cookie.

Response:

```json
{ "ok": true }
```

## Health Protocol

### `GET /api/health`

Returns a lightweight workflow server health response.

Response:

```json
{
  "ok": true,
  "service": "workflow_server",
  "time": "2026-06-08T09:00:00.000Z"
}
```

Startup probes are printed to server logs, not exposed through this endpoint.

## Knowledge Protocol

### `GET /api/knowledge`

Returns published knowledge items ordered by most recently updated.

Response shape:

```json
[
  {
    "id": 1,
    "slug": "embedded-firmware-fundamentals",
    "title": "Embedded Firmware Fundamentals",
    "type": "note",
    "project": "",
    "chip": "",
    "status": "draft",
    "tags_json": ["firmware"],
    "tags": ["firmware"],
    "summary": "Short summary",
    "body": "Markdown body",
    "source_path": "workspace/wiki/synthesis/example.md",
    "updated_at": "2026-06-08T09:00:00.000Z"
  }
]
```

### `POST /api/knowledge/ask`

Runs Ask Agent outside a persistent chat session.

Request:

```json
{
  "question": "What is the interrupt-driven design guidance?"
}
```

Response:

```json
{
  "answer": "Answer text with source references.",
  "sources": [
    {
      "source_index": 1,
      "title": "Interrupt Driven Design",
      "source_path": "wiki/interrupt-driven-design.md",
      "summary": "Summary text",
      "excerpt": "Evidence excerpt"
    }
  ],
  "model": "deepseek-v4-flash",
  "retrieval_mode": "llm_wiki"
}
```

If `ASK_AGENT_PROVIDER=deepseek` and `DEEPSEEK_API_KEY` is missing, the server returns `503`.

## Chat Protocol

Chat endpoints require authentication.

### `GET /api/chat/sessions`

Returns chat sessions owned by the signed-in user.

Response:

```json
{
  "sessions": [
    {
      "id": 1,
      "user_id": 1,
      "title": "How do DMA buffers work?",
      "created_at": "2026-06-08 09:00:00.000",
      "updated_at": "2026-06-08 09:05:00.000",
      "message_count": 4,
      "last_message_at": "2026-06-08 09:05:00.000"
    }
  ]
}
```

### `POST /api/chat/sessions`

Creates a chat session.

Request:

```json
{ "title": "Firmware notes" }
```

Response status: `201`

```json
{
  "session": {
    "id": 1,
    "user_id": 1,
    "title": "Firmware notes",
    "created_at": "2026-06-08 09:00:00.000",
    "updated_at": "2026-06-08 09:00:00.000",
    "message_count": 0,
    "last_message_at": null
  }
}
```

### `GET /api/chat/sessions/:id`

Returns one owned chat session with message count.

### `DELETE /api/chat/sessions/:id`

Deletes one owned chat session and cascades messages through MySQL foreign keys.

Response:

```json
{ "ok": true }
```

### `GET /api/chat/sessions/:id/messages`

Returns messages for an owned session.

Response:

```json
{
  "messages": [
    {
      "id": 1,
      "session_id": 1,
      "role": "user",
      "content": "Question text",
      "sources": [],
      "model": "",
      "retrieval_mode": "",
      "created_at": "2026-06-08 09:00:00.000"
    }
  ]
}
```

### `POST /api/chat/sessions/:id/messages`

Asks a question inside a chat session. The server appends the user message and assistant message, updates session timestamps, and auto-renames an untitled session from the first question.

Request:

```json
{ "question": "How should startup code initialize firmware?" }
```

Response:

```json
{
  "session": {},
  "answer": "Answer text",
  "sources": [],
  "model": "deepseek-v4-flash",
  "retrieval_mode": "llm_wiki",
  "messages": []
}
```

## Workflow Case Protocol

All workflow endpoints require authentication unless noted.

### `GET /api/workflow/cases`

Returns case summaries.

Response:

```json
{
  "cases": [
    {
      "id": 1,
      "title": "Example Note",
      "owner_email": "operator@hiveweb.local",
      "raw_filename": "example.md",
      "raw_path": "workspace/raw/example.md",
      "draft_path": "",
      "question_path": "",
      "synthesis_path": "",
      "llm_wiki_path": "",
      "hive_report_path": "",
      "handoff_path": "",
      "bee_page_path": "",
      "bee_report_path": "",
      "current_stage": "raw_submitted",
      "pr_verdict": "",
      "approval_status": "pending",
      "llm_wiki_mode": "",
      "last_error": "",
      "created_at": "2026-06-08 09:00:00.000",
      "updated_at": "2026-06-08 09:00:00.000"
    }
  ]
}
```

### `POST /api/workflow/extract-source`

Accepts `multipart/form-data` and extracts a source document to markdown.

Supported extensions:

- `.pdf`
- `.docx`
- `.md`
- `.txt`

Form fields:

- file field: any file field name accepted by Busboy.
- optional text field `filename`.

Response:

```json
{
  "filename": "2026-06-08-example.md",
  "content": "# Source: example.pdf\n\n...",
  "upload_path": "workspace/uploads/20260608090000-example.pdf",
  "original_name": "example.pdf",
  "warnings": []
}
```

Extraction implementations:

- PDF: `pdf-parse`
- DOCX: `mammoth`
- TXT/MD: UTF-8 text with BOM removal

The endpoint stores the original upload under `workspace/uploads/` before returning extracted markdown.

### `POST /api/workflow/cases`

Creates a workflow case from markdown content.

Request:

```json
{
  "filename": "example.md",
  "content": "# Example\n\nRaw note content."
}
```

Response status: `201`

```json
{
  "case": {
    "id": 1,
    "current_stage": "raw_submitted"
  }
}
```

The server writes the raw markdown to `workspace/raw/<safe-name>.md`.

### `GET /api/workflow/cases/:id`

Returns a case, its associated file contents, recent trace runs, and event log.

Response:

```json
{
  "case": {
    "id": 1,
    "files": {
      "raw": "Raw markdown",
      "draft": "Draft markdown",
      "question": "Question markdown",
      "synthesis": "Accepted synthesis markdown",
      "hive_report": "Hive report",
      "handoff": "{...}",
      "bee_report": "Bee report"
    },
    "trace_runs": []
  },
  "events": []
}
```

### `POST /api/workflow/cases/:id/run-doc`

Runs Doc_Agent against the case raw file.

Effect:

- Calls Python runtime with agent `doc`.
- Refreshes draft/question/synthesis artifact paths.
- Sets stage to `awaiting_author` when a draft exists.
- Writes a `doc_agent` event.

### `POST /api/workflow/cases/:id/save-draft`

Saves draft markdown to the existing `draft_path`.

Request:

```json
{ "content": "Updated draft markdown" }
```

Effect:

- Writes the file.
- Adds `draft_saved` event.
- Sets stage to `awaiting_author`.

### `POST /api/workflow/cases/:id/run-pr`

Runs PR_Agent against the current draft.

Effect:

- Calls Python runtime with agent `pr`.
- Reads verdict from agent output or review report.
- Refreshes artifact paths.
- Sets:
  - `awaiting_approval` and `approval_status=ready` when verdict is `PASS` and synthesis exists.
  - `pr_clarify` when verdict is `CLARIFY`, `FAIL`, or PASS without synthesis output.
- Writes a `pr_agent` event.

### `POST /api/workflow/cases/:id/save-question`

Saves or creates a clarification question file.

Request:

```json
{ "content": "Clarification question markdown" }
```

Effect:

- Writes to existing `question_path` or a guessed question path.
- Adds `question_saved` event.
- Sets stage to `pr_clarify`.

### `POST /api/workflow/cases/:id/approve`

Requires role `senior` or higher.

Preconditions:

- `pr_verdict` is `PASS`.
- `synthesis_path` exists on the case.

Effect:

- Sets `current_stage=auto_publish_queued`.
- Sets `approval_status=approved`.
- Adds approval event.
- Queues background Hive_Agent and Bee_Agent run.

### `POST /api/workflow/cases/:id/run-hive`

Requires role `senior` or higher.

Preconditions:

- Background publish is not already running for the case.
- Case has passed PR.
- Case has a synthesis note.

Effect:

- Calls Python runtime with agent `hive`.
- Captures `HIVE_REPORT`, `HIVE_HANDOFF`, `LLM_WIKI_TARGET`, and `LLM_WIKI_MODE` markers from output when present.
- Sets stage to `hive_staged`.

### `POST /api/workflow/cases/:id/run-bee`

Requires role `senior` or higher.

Preconditions:

- Background publish is not already running for the case.
- Case has a synthesis note.
- Case has a Hive handoff payload.

Effect:

- Calls Python runtime with agent `bee_agent`.
- Captures `BEE_REPORT` and `BEE_PAGE` markers from output or report content.
- Sets stage to `published`.

## Trace Protocol

### `GET /api/traces`

Requires authentication.

Response:

```json
{
  "generated_at_utc": "2026-06-08T09:00:00.000Z",
  "trace_dir": "workspace/report/agent_traces",
  "runs": [
    {
      "run_id": "20260608T090000_doc_abcd1234",
      "manifest": {},
      "calls": [
        {
          "call_index": 1,
          "request": {},
          "response": {}
        }
      ],
      "started_at_utc": "2026-06-08T09:00:00.000Z"
    }
  ]
}
```

Trace files are stored as:

- `<run_id>_manifest.json`
- `<run_id>_<call_index>_request.json`
- `<run_id>_<call_index>_response.json`

Ask Agent traces and workflow agent traces use the same directory, but their manifests differ by agent and engine metadata.

## Agent Runtime Protocol

The workflow server calls Python using this pattern:

```text
py trace_agent.py <agent> <target-path> --mode live --trace-dir <trace-dir> [extra args]
```

On non-Windows systems the server tries `python3` and `python`. On Windows it tries `py` and `python`.

The runtime writes artifacts to the expected workspace directories. The Node server then refreshes case paths and parses selected markers from stdout/stderr.

Important stdout markers:

| Marker | Used by |
|---|---|
| `HIVE_REPORT:` | `runHive` |
| `HIVE_HANDOFF:` | `runHive` |
| `LLM_WIKI_TARGET:` | `runHive` |
| `LLM_WIKI_MODE:` | `runHive` |
| `BEE_REPORT:` | `runBee` |
| `BEE_PAGE:` | `runBee` |

## Model Provider Protocols

### DeepSeek Chat Completions

DeepSeek calls use:

```text
POST <DEEPSEEK_API_BASE>/chat/completions
Authorization: Bearer <DEEPSEEK_API_KEY>
Content-Type: application/json
```

Ask Agent uses `SEARCH_AGENT_MODEL`. Startup probes use a one-token test request.

### CLI Text Model Providers

Supported provider values:

- `codex_cli`
- `claude_cli`

Codex CLI command shape:

```text
codex exec --skip-git-repo-check --sandbox workspace-write --cd <repo-root> [--model <model>] [--config reasoning.effort="<effort>"] -
```

Claude CLI command shape:

```text
claude -p --output-format text --permission-mode bypassPermissions [--model <model>] --system-prompt <system-prompt>
```

CLI calls have a timeout controlled by `CLI_TIMEOUT_MS`.

## llm_wiki Protocol

The workflow server uses `LLM_WIKI_API_BASE`, default:

```text
http://127.0.0.1:19828/api/v1
```

Known API interactions:

- `GET /health`
- `GET /projects`
- `POST /projects/:id/search`

Authorization behavior is adaptive:

- If health indicates authentication is required and `LLM_WIKI_API_TOKEN` is set, the server sends `Authorization: Bearer <token>`.
- The server can retry without auth or with auth depending on health settings.
- If API checks fail but the expected wiki page exists on disk, selected readiness checks can use disk fallback.

