# workflow.md - Hive_Agent Execution Workflow

## Overview

Every `Hive_Agent` task follows four phases:

```text
PHASE 1: VALIDATE       PHASE 2: PREPARE         PHASE 3: STAGE          PHASE 4: VERIFY
Confirm accepted note   Read llm_wiki targets    Copy into workspace/raw/sources   Re-read changed files
Check eligibility       Build handoff plan       Write ingestion state   Confirm handoff integrity
Confirm boundaries      Keep scope narrow        Preserve provenance     Report remaining risk
```

## Phase 1 - Validate

Identify:

| Field | Meaning |
|---|---|
| `source_file` | Accepted note under `workspace/wiki/synthesis/` |
| `tracking_id` | Stable identity for the ingestion run |
| `status_target` | `registered`, `pending-host-sync`, `simulated`, or `blocked` |
| `llm_wiki_target` | Target project plus `workspace/raw/sources` ingest path |
| `handoff_target` | Expected downstream `Bee_Agent` publish target |

Stop and mark `blocked` if:
- the source is not under `workspace/wiki/synthesis/`
- the source is still a draft or unresolved review artifact
- required provenance is missing and cannot be inferred safely from the accepted filename and note

## Phase 2 - Prepare

Read in this order:

1. the accepted note in `workspace/wiki/synthesis/`
2. the `llm_wiki` project root and configured ingest subdirectory
3. the `llm_wiki` API target, if available
4. `agents/Bee_Agent` harness context
5. one nearby report or state artifact, if present

Build a plan like:

```text
PLAN:
[1] CHECK   workspace/wiki/synthesis/<accepted-note>.md
    Confirm accepted source path and metadata.
[2] CHECK   workspace/llm_wiki/<project>/raw/sources/hive-web/
    Confirm the staging target exists or can be created safely.
[3] CHECK   http://127.0.0.1:19828/api/v1
    Confirm whether API-assisted rescan is available.
[4] CHECK   agents/Bee_Agent/README.md
    Confirm downstream publish contract.
[5] WRITE   workspace/llm_wiki/<project>/raw/sources/hive-web/<accepted-note>.md
    Stage the accepted note as a raw source for llm_wiki.
[6] WRITE   workspace/report/hive_ingestion_<accepted-note>.md
    Record ingestion state and verification.
[7] WRITE   workspace/report/hive_handoff_<accepted-note>.md
    Prepare a minimal publish handoff for Bee_Agent.
```

## Phase 3 - Stage

Write in this order:

1. accepted-note copy into `workspace/llm_wiki/raw/sources/...`
2. optional `sources/rescan` API call
3. ingestion record
4. Bee_Agent handoff manifest
5. optional state snapshot only when the host needs it

Rules:
- preserve source path and metadata
- state actual versus simulated runtime outcomes clearly
- keep one run tied to one accepted note
- prefer `workspace/raw/sources` staging over direct edits to generated `workspace/llm_wiki/wiki/`
- do not publish website output

## Phase 4 - Verify

After writing:

1. Re-read every changed artifact.
2. Confirm source path, tracking id, and status match across artifacts.
3. Confirm the staged note landed under the configured `llm_wiki` ingest subdirectory.
4. Confirm the handoff points to `Bee_Agent`, not directly to the website.
5. Confirm the report distinguishes `file-only` staging from `API-assisted` rescan verification.
6. Report changed files, verification performed, and any remaining risk.
