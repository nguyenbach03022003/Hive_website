# DocAgent Standard Tools (Environment Capabilities)

This file defines the technical capabilities that DocAgent expects from its execution environment.
The environment must load `config.yaml` before any runtime path is resolved.

## 0. read_harness_config
- **Purpose:** Load `config.yaml` and expose runtime paths plus message templates to the agent.
- **Usage:** Must run before any file-system lookup in **Step 1 - Ingest**.
- **Required outputs:**
  - `paths.output_drafts`
  - `paths.global_stack`
  - `paths.project_stack_pattern`
  - `paths.gotcha_root`
  - `paths.wiki_search_roots`
  - `messages.completion_template`

## 1. get_current_datetime
- **Purpose:** Return the current system time snapshot.
- **Usage:** Call at the start of **Step 1 - Ingest** if the raw source does not contain a creation date.
- **Output format:**
  - `current_date`: `YYYY-MM-DD`
  - `current_time_local`: ISO-8601 local timestamp
  - `current_time_utc`: ISO-8601 UTC timestamp
  - `current_timezone`: local timezone label

## 2. search_wiki
- **Purpose:** Search across the directories listed in `paths.wiki_search_roots`.
- **Usage:** Used in **Step 2 - Research**.

## 3. read_stack_config
- **Purpose:** Retrieve the technical baseline from `paths.global_stack` or the resolved `paths.project_stack_pattern`.
- **Usage:** Used in **Step 4 - Extract and Validate**.

## 4. search_gotchas
- **Purpose:** Search under `paths.gotcha_root` for vendor- and family-specific gotcha notes.
- **Usage:** Used in **Step 2 - Research**.

---

If running in a headless API mode, inject config values and tool outputs into the conversation
context before the agent generates its response.
