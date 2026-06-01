# Hive_Agent Tools

These tools define the environment capabilities `Hive_Agent` expects from its host runner.

## 0. read_harness_config

- Purpose: Load `config.yaml` before any path resolution.
- Required outputs:
  - `paths.accepted_root`
  - `paths.ingestion_report_root`
  - `paths.state_root`
  - `paths.llm_wiki_project_root`
  - `paths.llm_wiki_ingest_subdir`
  - `paths.llm_wiki_api_base`
  - `paths.bee_agent_harness`
  - `messages.completion_template`

## 1. read_repository_files

- Purpose: Read the accepted note, `llm_wiki` target layout, nearby ingestion artifacts, and the downstream `Bee_Agent` harness.
- Usage: Used during eligibility checks, planning, and verification.

## 2. list_repository_directory

- Purpose: Inspect `workspace/wiki/synthesis/`, `workspace/llm_wiki/raw/sources/`, `workspace/report/`, and any safe state directory used by the host.
- Usage: Used to find comparable records and existing state files.

## 3. write_file

- Purpose: Create or replace one ingestion artifact or one staged source copy for `llm_wiki`.
- Usage: Must be emitted as a fenced `hive_agent_tool` JSON block.
- Required fields:
  - `tool`
  - `path`
  - `content`

Example:

```hive_agent_tool
{
  "tool": "write_file",
  "path": "workspace/report/hive_ingestion_2026-05-22-stm32f4-feature-rollout.md",
  "content": "..."
}
```

## 4. copy_source_to_llm_wiki

- Purpose: Ask the host to copy the accepted source note into the configured `llm_wiki` raw source directory without re-emitting or rewriting the note content.
- Usage: Prefer this tool for source staging so accepted content is preserved byte-for-byte.
- Required fields:
  - `tool`
  - `source_path`
  - `target_path`

Example:

```hive_agent_tool
{
  "tool": "copy_source_to_llm_wiki",
  "source_path": "workspace/wiki/synthesis/2026-05-22-stm32f4-feature-rollout.md",
  "target_path": "workspace/llm_wiki/projects/hive-web/raw/sources/hive-web/2026-05-22-stm32f4-feature-rollout.md"
}
```

## 5. call_local_api

- Purpose: Call the local `llm_wiki` API, especially `GET /projects` and `POST /projects/{id}/sources/rescan`.
- Usage: Used in `API-assisted` mode when `llm_wiki` is running locally.

## 6. request_runtime_sync

- Purpose: Ask the host to run the narrowest available `llm_wiki` rescan or registration step when API access is unavailable.
- Usage: Used in `file-only` mode or when local API calls are not directly exposed.

## 7. write_execution_report

- Purpose: Return a concise end-of-run summary after verification.
- Required content:
- source note
- ingestion state
- `llm_wiki` target and mode used
- handoff artifact
- verification performed
- remaining risk
