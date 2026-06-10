# Data and Storage

HIVE_WEB uses both MySQL and the repository filesystem. MySQL stores state and queryable records. The filesystem stores source material, intermediate artifacts, generated reports, traces, and static website output.

## MySQL Configuration

MySQL configuration is read from environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `DB_HOST` | `127.0.0.1` | MySQL host. |
| `DB_PORT` | `3306` | MySQL port. |
| `DB_USER` | `root` | MySQL user. |
| `DB_PASSWORD` | empty | MySQL password. |
| `DB_NAME` | `hive_web` | Database name. Must contain only letters, numbers, and underscores. |
| `DB_POOL_SIZE` | `10` | MySQL connection pool size. |

`shared/mysql.mjs` creates the database if needed and runs `ops/schema.sql`.

## Tables

### `users`

Stores local user accounts.

Columns:

| Column | Purpose |
|---|---|
| `id` | Primary key. |
| `email` | Unique login identifier. |
| `display_name` | UI display name. |
| `role` | Role string: `operator`, `senior`, or `admin`. |
| `password_hash` | Salted scrypt hash stored as `salt:hash`. |
| `created_at` | Creation timestamp. |

Seeded users are upserted at server startup. Updating the default seed list changes local demo credentials on next startup.

### `sessions`

Stores server-side login sessions.

Columns:

| Column | Purpose |
|---|---|
| `token` | Primary key and cookie value. |
| `user_id` | Foreign key to `users.id`. |
| `expires_at` | Expiration timestamp. |
| `created_at` | Creation timestamp. |

Sessions are deleted when the user logs out, when the user is deleted, or when cleanup removes expired sessions.

### `workflow_cases`

Stores the current state of each document workflow.

Important columns:

| Column | Purpose |
|---|---|
| `title` | Display title derived from raw content or filename. |
| `owner_email` | User that created the case. |
| `raw_filename` | Sanitized raw filename. |
| `raw_path` | Repo-relative raw markdown path. Unique. |
| `draft_path` | Repo-relative Doc_Agent draft path. |
| `question_path` | Repo-relative PR_Agent clarification path. |
| `synthesis_path` | Repo-relative accepted synthesis path. |
| `llm_wiki_path` | Target path used by Hive_Agent or local wiki. |
| `hive_report_path` | Hive ingestion report path. |
| `handoff_path` | Hive-to-Bee handoff payload path. |
| `bee_page_path` | Published page path reported by Bee_Agent. |
| `bee_report_path` | Bee publish report path. |
| `current_stage` | Current state-machine stage. |
| `pr_verdict` | `PASS`, `CLARIFY`, `FAIL`, or empty. |
| `approval_status` | `pending`, `ready`, `approved`, or related workflow value. |
| `llm_wiki_mode` | Hive ingestion mode such as `file-only` or `API-assisted`. |
| `last_error` | Last workflow error if a stage failed. |
| `created_at` | Creation timestamp. |
| `updated_at` | Last update timestamp. |

### `workflow_events`

Append-only event log for each workflow case.

Columns:

| Column | Purpose |
|---|---|
| `case_id` | Foreign key to workflow case. |
| `actor_email` | User or actor responsible for the event. |
| `event_type` | Short event code. |
| `details` | Human-readable details or captured agent output. |
| `created_at` | Event timestamp. |

Common event types:

- `raw_submitted`
- `doc_agent`
- `draft_saved`
- `pr_agent`
- `question_saved`
- `approval`
- `auto_publish`
- `hive_agent`
- `bee_agent`
- `auto_publish_error`

### `knowledge_items`

Stores published knowledge content used by the website page builder.

Columns:

| Column | Purpose |
|---|---|
| `slug` | Unique website slug. |
| `title` | Display title. |
| `type` | Knowledge item type, default `note`. |
| `project` | Optional project metadata. |
| `chip` | Optional chip/platform metadata. |
| `status` | Content status, default `draft`. |
| `tags_json` | JSON array of tags. |
| `summary` | Short summary. |
| `body` | Markdown body. |
| `source_path` | Unique source path. |
| `updated_at` | Last publish/update timestamp. |

Bee_Agent and related publish helpers insert or update this table. `apps/website/build-pages.mjs` reads it to regenerate static pages.

### `sources`

Stores each generated `llm_wiki/wiki/sources` document as a queryable database record. It includes the workflow case reference, source and raw paths, parsed frontmatter metadata, full Markdown content, SHA-256 hash, file size, modification timestamps, and Bee processing state.

Every 60 seconds, the Bee worker compares source file paths and SHA-256 hashes against this table. Missing, changed, or `pending` rows are processed sequentially. Successful rows become `published`; failed rows wait for a content change before retrying.

### `knowledge_item_sources`

Many-to-many reference table connecting published `knowledge_items` rows to their canonical `sources` rows.

### `chat_sessions`

Stores Ask Agent chat sessions per user.

Columns:

| Column | Purpose |
|---|---|
| `user_id` | Owner. |
| `title` | Session title. Initially optional, later auto-filled from first question. |
| `created_at` | Creation timestamp. |
| `updated_at` | Last message timestamp. |

### `chat_messages`

Stores user and assistant messages for Ask Agent chat.

Columns:

| Column | Purpose |
|---|---|
| `session_id` | Parent chat session. |
| `role` | `user` or `assistant`. |
| `content` | Message body. |
| `sources_json` | Sources attached to assistant response. |
| `model` | Model/provider label. |
| `retrieval_mode` | Retrieval mode, normally `llm_wiki`. |
| `created_at` | Message timestamp. |

## Filesystem Layout

### Raw Sources

Path:

```text
workspace/raw/
```

Created by:

- `POST /api/workflow/cases`

Purpose:

- Canonical raw markdown input for a workflow case.
- Input to Doc_Agent.

### Uploaded Files

Path:

```text
workspace/uploads/
```

Created by:

- `POST /api/workflow/extract-source`

Purpose:

- Preserve original uploaded binary/text source.
- Support provenance from extracted markdown back to original file.

### Draft Notes

Path:

```text
workspace/wiki/private/_draft/
```

Created by:

- Doc_Agent

Purpose:

- Private structured draft notes.
- Input to PR_Agent.
- Editable by operators before PR review.

### Question Drafts

Path:

```text
workspace/wiki/private/question_draft/
```

Created by:

- PR_Agent
- `save-question` endpoint

Purpose:

- Store clarification questions or unresolved review notes.

### Synthesis Notes

Path:

```text
workspace/wiki/synthesis/
```

Created by:

- PR_Agent after PASS.

Purpose:

- Accepted notes that can be approved for Hive_Agent staging.
- Input to Hive_Agent and Bee_Agent.

### Reports and Handoffs

Path:

```text
workspace/report/
```

Common artifacts:

| Artifact | Purpose |
|---|---|
| `review_report_*.md` | PR_Agent review report. |
| `hive_ingestion_*.md` | Hive_Agent ingestion record. |
| `hive_handoff_*.json` | Structured Hive-to-Bee handoff payload. |
| `coding_report_*.md` | Bee_Agent publish report. |
| `agent_traces/` | Request/response trace files. |
| `*.daemon.out.log` | Daemon stdout logs. |
| `*.daemon.err.log` | Daemon stderr logs. |
| `*.daemon.pid` | Daemon PID files. |
| `stack.daemon.json` | Daemon stack metadata. |

### Trace Files

Path:

```text
workspace/report/agent_traces/
```

Trace naming convention:

```text
<run_id>_manifest.json
<run_id>_<call_index>_request.json
<run_id>_<call_index>_response.json
```

Trace files preserve prompts, model requests, model responses, tool calls, timing metadata, sources, and errors where available.

### llm_wiki Project Mirror

Path:

```text
workspace/llm_wiki/projects/hive-web/
```

Important subpaths:

| Path | Purpose |
|---|---|
| `raw/sources/hive-web/` | Staging target for accepted source notes. |
| `wiki/` | Published or ingested wiki pages used by Ask Agent and Bee_Agent when available. |

### Generated Website Pages

Path:

```text
apps/website/knowledge/
```

Created by:

- `npm run build:pages`
- Bee_Agent publish flow when it calls or causes page rebuild.

Generated pages are derived output. Canonical knowledge content should be traced back to `knowledge_items` and source paths.

## Path Safety

The workflow server writes tracked files through helper functions that resolve paths under the repository root or expected workspace subdirectories.

Important safety rules:

- Raw case filenames are sanitized.
- Upload filenames are sanitized and timestamp-prefixed.
- Tracked write paths are resolved under the repository root.
- Static website requests are resolved under `apps/website`.
- Upload paths are checked under `workspace/uploads`.

## Markdown and Frontmatter

Several parts of the system parse lightweight markdown frontmatter:

- Fenced YAML starting with ```` ```yaml ````.
- YAML-like block starting with `---`.

The parser supports:

- Scalars.
- Quoted scalar values.
- Inline arrays such as `[a, b]`.
- Simple list entries with `  - value`.

This is intentionally lightweight and not a full YAML parser.

## Regeneration

To regenerate website knowledge pages:

```powershell
npm run build:pages
```

This reads `knowledge_items` and writes static HTML into `apps/website/knowledge/`.

Regeneration does not recreate raw notes, draft notes, reports, handoffs, traces, or chat history.
