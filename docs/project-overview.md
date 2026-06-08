# Project Overview

HIVE_WEB is a local knowledge website and workflow workspace. It converts raw notes and uploaded documents into reviewed, structured knowledge pages through a staged agent pipeline.

The project is designed for an operator-driven local environment:

- A user imports or writes raw source material.
- A workflow server records the case and calls local agent runtime commands.
- Agents transform, review, stage, and publish the content.
- MySQL stores durable application state.
- The website serves static pages, workspace screens, Ask Agent chat, and generated knowledge pages.
- Optional `llm_wiki` integration provides a local wiki retrieval layer for accepted content.

## Goals

The system has four primary goals:

1. Preserve provenance from raw input to published page.
2. Separate drafting, review, ingestion, publishing, and question answering into explicit ownership boundaries.
3. Keep operator actions visible through workflow events, reports, and trace files.
4. Provide a local knowledge website that can be regenerated from stored knowledge items.

## Non-goals

HIVE_WEB is not currently a distributed SaaS application. The default stack binds to `127.0.0.1`, uses seeded local accounts, and assumes direct filesystem access to the repository workspace.

HIVE_WEB is also not a general CMS. Published pages are generated from reviewed knowledge items and wiki material. Raw uploaded files and intermediate drafts are not treated as public knowledge until they pass the review and publish flow.

## User Roles

The workflow server seeds three local roles:

| Role | Default account | Permission level |
|---|---|---|
| `operator` | `operator@hiveweb.local` | Create cases, upload/extract sources, run Doc_Agent and PR_Agent, save draft/question content, use Ask Agent. |
| `senior` | `senior@hiveweb.local` | Operator permissions plus approval, Hive_Agent, and Bee_Agent publish actions. |
| `admin` | `admin@hiveweb.local` | Highest seeded role. It currently has the same role-rank behavior as senior plus administrative identity. |

Role checks are rank-based in `apps/workflow/server.mjs`. Actions requiring `senior` can also be performed by `admin`.

## Major Capabilities

### Public Knowledge Site

The public website is served from `apps/website`. It includes:

- `index.html` for the main knowledge browsing surface.
- Generated pages under `apps/website/knowledge/<slug>/index.html`.
- Shared styling in `styles.css`.
- Client behavior in `app.js` and `theme.js`.

The static website server serves files directly and proxies `/api/*` requests to the workflow server.

### Authenticated Workspace

The workspace UI is `apps/website/workspace.html` with behavior in `workflow.js`. It lets authenticated users:

- View workflow cases.
- Upload or paste raw material.
- Run Doc_Agent.
- Edit/save drafts.
- Run PR_Agent.
- Save clarification questions.
- Approve reviewed synthesis notes when authorized.
- Trigger or observe Hive_Agent and Bee_Agent publishing.
- Inspect generated files, reports, and trace runs.

### Ask Agent

The Ask Agent UI is `apps/website/ask-agent.html` with behavior in `ask-agent.js`. It supports authenticated chat sessions backed by MySQL. It can also answer one-off knowledge questions through `/api/knowledge/ask`.

Ask Agent retrieves from the local `llm_wiki` project when available. Depending on configuration, its model layer can use DeepSeek directly or a CLI provider such as Codex CLI or Claude CLI.

### Agent Runtime

The runtime in `agents/runtime` executes the project-local agent harnesses:

- `Doc_Agent`
- `PR_Agent`
- `Hive_Agent`
- `Bee_Agent`

The workflow server calls `trace_agent.py` so each live run writes request, response, and manifest artifacts under `workspace/report/agent_traces/`.

### Local Wiki Integration

The optional `llm_wiki` integration uses:

- API base: `LLM_WIKI_API_BASE`, default `http://127.0.0.1:19828/api/v1`
- Token: `LLM_WIKI_API_TOKEN`
- Project mirror: `workspace/llm_wiki/projects/hive-web/`

Hive_Agent stages accepted notes into the local wiki project and prepares a Bee_Agent handoff. Bee_Agent publishes from the best available canonical source, preferring the ingested wiki page when it exists.

## Repository Map

| Path | Purpose |
|---|---|
| `apps/website/` | Static website, workspace UI, Ask Agent UI, static server, page generator. |
| `apps/workflow/` | Workflow API, authentication, upload extraction, case orchestration, chat, agent calls. |
| `agents/` | Agent harnesses, prompt contracts, templates, and runtime implementation. |
| `shared/` | Shared Node helpers, currently MySQL connection utilities. |
| `ops/` | Database schema and setup scripts. |
| `docs/` | Human-maintained project documentation. |
| `workspace/raw/` | Raw markdown notes submitted into workflow cases. |
| `workspace/uploads/` | Original uploaded source files. |
| `workspace/wiki/private/_draft/` | Doc_Agent drafts. |
| `workspace/wiki/private/question_draft/` | PR_Agent clarification questions. |
| `workspace/wiki/synthesis/` | Accepted synthesis notes ready for ingestion and publish handoff. |
| `workspace/report/` | Review reports, ingestion records, handoff JSON, coding reports, daemon logs, traces. |
| `workspace/llm_wiki/projects/hive-web/` | Local mirror/staging target for the `llm_wiki` project. |

