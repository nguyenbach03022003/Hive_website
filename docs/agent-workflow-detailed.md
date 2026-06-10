# Detailed Agent Workflow

HIVE_WEB uses agents as staged workers with strict ownership boundaries. Each agent owns one part of the knowledge lifecycle and hands off explicit artifacts to the next stage.

```text
Raw source
  -> Doc_Agent
  -> Draft
  -> PR_Agent
  -> Synthesis
  -> Human approval
  -> Hive_Agent
  -> llm_wiki staging and Bee handoff
  -> Bee_Agent
  -> knowledge_items and generated website pages
  -> Ask_Agent retrieval
```

## Agent Ownership

| Agent | Owns | Does not own |
|---|---|---|
| `Doc_Agent` | Converting raw notes into structured private drafts. | Approval, final publication, website rendering. |
| `PR_Agent` | Reviewing drafts and producing PASS, CLARIFY, or FAIL outcomes. | Raw ingestion, website rendering, user-facing Q&A. |
| `Hive_Agent` | Staging accepted notes into `llm_wiki` and preparing Bee handoff. | Re-reviewing content, website generation. |
| `Bee_Agent` | Publishing accepted knowledge into the website pipeline. | Rewriting source truth, approving drafts. |
| `Ask_Agent` | Answering from local wiki sources with citations. | Creating canonical knowledge, ingestion, publishing. |

## Case Creation

Cases start from either pasted markdown or an uploaded source.

Upload flow:

1. Browser sends `multipart/form-data` to `/api/workflow/extract-source`.
2. Workflow server stores the original file under `workspace/uploads/`.
3. Server extracts markdown:
   - PDF through `pdf-parse`.
   - DOCX through `mammoth`.
   - MD/TXT through UTF-8 decoding.
4. Browser receives extracted markdown and can submit it as a case.

Case flow:

1. Browser sends `POST /api/workflow/cases`.
2. Workflow server sanitizes filename and writes `workspace/raw/<filename>.md`.
3. Workflow server inserts a `workflow_cases` row.
4. Workflow server adds `raw_submitted` event.
5. Case stage becomes `raw_submitted`.

## Doc_Agent Stage

API action:

```text
POST /api/workflow/cases/:id/run-doc
```

Runtime call:

```text
trace_agent.py doc <raw-absolute-path> --mode live --trace-dir workspace/report/agent_traces --date <today>
```

Inputs:

- Raw markdown at `workspace/raw/*.md`.
- Doc_Agent harness under `agents/Doc_Agent/`.
- Runtime configuration under `agents/runtime/`.

Expected outputs:

- Draft markdown under `workspace/wiki/private/_draft/`.
- Optional question or supporting artifact depending on the agent response.
- Trace manifest/request/response files.
- Captured stdout/stderr event details.

Server post-processing:

- Refreshes artifact paths.
- Sets `draft_path` when a generated draft exists.
- Sets `current_stage=awaiting_author` when draft exists.
- Writes `doc_agent` workflow event.

Operator role:

- Review the generated draft.
- Edit it in the workspace if needed.
- Save edits through `save-draft`.

## Draft Save Stage

API action:

```text
POST /api/workflow/cases/:id/save-draft
```

Precondition:

- The case already has `draft_path`.

Effect:

- Writes submitted markdown directly to `draft_path`.
- Adds `draft_saved` event.
- Keeps or returns the case to `awaiting_author`.
- Clears `last_error`.

This stage lets humans correct structure or content before PR review.

## PR_Agent Stage

API action:

```text
POST /api/workflow/cases/:id/run-pr
```

Runtime call:

```text
trace_agent.py pr <draft-absolute-path> --mode live --trace-dir workspace/report/agent_traces
```

Inputs:

- Draft markdown under `workspace/wiki/private/_draft/`.
- PR_Agent harness under `agents/PR_Agent/`.

Expected outputs:

- Review report under `workspace/report/`.
- Optional clarification question under `workspace/wiki/private/question_draft/`.
- Accepted synthesis note under `workspace/wiki/synthesis/` when verdict is PASS.
- Trace files.

Verdict detection:

- Server first parses the runtime output for `**Verdict:** PASS`, `CLARIFY`, or `FAIL`.
- Server can also infer PASS from a known success phrase.
- Server can read review report content when direct output lacks a verdict.

Stage outcomes:

| Verdict | Required artifact | Stage | Approval status |
|---|---|---|---|
| `PASS` | `synthesis_path` exists | `awaiting_approval` | `ready` |
| `PASS` | `synthesis_path` missing | `pr_clarify` | `pending` |
| `CLARIFY` | question/report | `pr_clarify` | `pending` |
| `FAIL` | report | `pr_clarify` | `pending` |
| unknown | none | `awaiting_author` or `pr_clarify` depending on artifacts | `pending` |

Failure behavior:

- If PR returns PASS but no synthesis note is written, `last_error` records that mismatch.
- If no verdict is found, `last_error` records that the PR verdict was not found.

## Clarification Stage

API action:

```text
POST /api/workflow/cases/:id/save-question
```

Effect:

- Writes the question markdown to `question_path`, or to a guessed path derived from the draft.
- Adds `question_saved` event.
- Sets `current_stage=pr_clarify`.

This stage keeps unresolved review questions explicit rather than silently publishing incomplete knowledge.

## Approval Stage

API action:

```text
POST /api/workflow/cases/:id/approve
```

Required role:

```text
senior or admin
```

Preconditions:

- `pr_verdict=PASS`.
- `synthesis_path` is present.

Effect:

- Sets `current_stage=auto_publish_queued`.
- Sets `approval_status=approved`.
- Adds `approval` event.
- Queues a background publish run.

Background publish sequence:

1. Add `auto_publish` queued event.
2. Set `hive_running`.
3. Run Hive_Agent.
4. Set `bee_running`.
5. Run Bee_Agent.
6. Add completion event.

If a background run fails:

- `last_error` is set.
- Stage falls back to `hive_staged` if a handoff exists, otherwise `approved`.
- `auto_publish_error` event records the stack/message.

## Hive_Agent Stage

API actions:

```text
POST /api/workflow/cases/:id/run-hive
```

or automatic after approval.

Required role for manual run:

```text
senior or admin
```

Runtime call:

```text
trace_agent.py hive <synthesis-absolute-path> --mode live --trace-dir workspace/report/agent_traces
```

Inputs:

- Accepted synthesis note under `workspace/wiki/synthesis/`.
- Hive_Agent harness under `agents/Hive_Agent/`.
- Optional `llm_wiki` API.
- Local `workspace/llm_wiki/projects/hive-web/`.

Expected outputs:

- Ingestion record under `workspace/report/`.
- Handoff JSON under `workspace/report/hive_handoff_*.json`.
- Staged source file under `workspace/llm_wiki/projects/hive-web/raw/sources/hive-web/` or equivalent configured target.

Server parses these markers:

```text
HIVE_REPORT: <repo-relative-path>
HIVE_HANDOFF: <repo-relative-path>
LLM_WIKI_TARGET: <path>
LLM_WIKI_MODE: <mode>
LLM_WIKI_GENERATED: yes | no
```

Fallbacks:

- `hive_report_path`: `workspace/report/hive_ingestion_<synthesis-filename>`
- `handoff_path`: `workspace/report/hive_handoff_<synthesis-stem>.json`

`LLM_WIKI_GENERATED: yes` requires more than staging or search registration. The generated page must be readable, newer than the staged source, contain a valid title, non-trivial body and summary, preserve source provenance, and remain stable through the configured settle window. Bee_Agent does not start when this validation fails.
- `llm_wiki_path`: `workspace/llm_wiki/projects/hive-web/raw/sources/<synthesis-filename>`
- `llm_wiki_mode`: `file-only`

Stage outcome:

- `current_stage=hive_staged`
- `last_error` cleared
- `hive_agent` event written

## Bee_Agent Stage

API actions:

```text
POST /api/workflow/cases/:id/run-bee
```

or automatic after Hive_Agent in the background publish sequence.

Required role for manual run:

```text
senior or admin
```

Runtime call:

```text
trace_agent.py bee_agent <synthesis-absolute-path> --mode live --trace-dir workspace/report/agent_traces
```

Preconditions:

- `synthesis_path` exists.
- `handoff_path` exists.

Expected outputs:

- Knowledge item inserted/updated in MySQL.
- Generated website page under `apps/website/knowledge/<slug>/index.html`.
- Publish report under `workspace/report/`.

Server parses:

```text
BEE_REPORT: <repo-relative-path>
BEE_PAGE: <repo-relative-path>
```

If `BEE_PAGE` is absent, the server attempts to read `Auto-published page:` from the Bee report.

Stage outcome:

- `current_stage=published`
- `bee_page_path` set
- `bee_report_path` set
- `last_error` cleared
- `bee_agent` event written

## Ask_Agent Stage

Ask Agent is not part of case publishing. It is the retrieval and answer layer after knowledge is available in the local wiki or knowledge store.

Entry points:

- `POST /api/knowledge/ask`
- `POST /api/chat/sessions/:id/messages`

Inputs:

- User question.
- Recent chat history, limited to the last eight messages.
- Local `llm_wiki` search results.
- Model provider configured through `ASK_AGENT_PROVIDER`.

Provider behavior:

- With `deepseek`, the server can use tool-call style search loops.
- With CLI providers, the server performs host-side search first and passes selected sources into the CLI prompt.

Outputs:

- Answer text.
- Source list.
- Model label.
- Retrieval mode, normally `llm_wiki`.
- Chat messages when using persistent sessions.
- Ask Agent trace files.

Ask Agent must report source gaps. It should not create or rewrite canonical notes.

## Workflow State Reference

| Stage | Meaning |
|---|---|
| `raw_submitted` | Raw note exists; Doc_Agent has not produced a draft yet. |
| `awaiting_author` | Draft exists and can be edited or sent to PR_Agent. |
| `pr_clarify` | PR_Agent requested clarification, failed review, or output was incomplete. |
| `awaiting_approval` | PR_Agent passed and synthesis exists; waiting for senior/admin approval. |
| `auto_publish_queued` | Approval accepted and background publish queued. |
| `hive_running` | Background Hive_Agent run in progress. |
| `hive_staged` | Hive_Agent staged content and created handoff. |
| `bee_running` | Background Bee_Agent run in progress. |
| `published` | Bee_Agent reported a published page. |
| `approved` | Approval was granted, but automatic publish may have failed before a handoff. |

## Manual vs Automatic Publish

After approval, the server queues Hive_Agent and Bee_Agent automatically.

Manual `run-hive` and `run-bee` endpoints still exist for recovery and explicit operator control. They reject execution when a background publish is already running for the same case.

## Traceability

Every agent run should be traceable through:

- Case row paths.
- Workflow events.
- Report files.
- Handoff JSON.
- Trace manifest/request/response files.
- Generated website page path.

When debugging, inspect in this order:

1. `workflow_cases.last_error`
2. Latest `workflow_events` for the case.
3. Case file payload from `GET /api/workflow/cases/:id`.
4. `workspace/report/agent_traces/`.
5. Runtime stdout/stderr logs if running daemon mode.
