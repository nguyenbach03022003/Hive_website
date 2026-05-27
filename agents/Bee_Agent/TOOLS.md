# CodingAgent Standard Tools (Environment Capabilities)

This file defines the technical capabilities that CodingAgent expects from its execution environment.
The environment must load `config.yaml` before resolving runtime paths.

## 0. read_harness_config
- **Purpose:** Load `config.yaml` and expose runtime paths plus message templates to the agent.
- **Usage:** Must run before repository discovery.
- **Required outputs:**
  - `paths.synthesis_root`
  - `paths.website_index`
  - `paths.website_styles`
  - `paths.website_app`
  - `paths.website_server`
  - `paths.website_build`
  - `paths.knowledge_pages_root`
  - `paths.database_file`
  - `messages.completion_template`

## 1. read_repository_files
- **Purpose:** Read the repository files needed for style discovery and task execution.
- **Usage:** Used during repository discovery and verification.

## 2. list_repository_directory
- **Purpose:** Inspect directories such as `workspace/wiki/synthesis/` and `apps/website/knowledge/`.
- **Usage:** Used to find nearby comparable files before writing.

In the current host runner, these observation tools are injected automatically at the start of the run
and again after each execution turn. The agent should use the injected snapshots instead of asking
for the same repository context repeatedly.

## 3. write_file
- **Purpose:** Create or replace one repository file.
- **Usage:** Must be emitted as a fenced `coding_agent_tool` JSON block.
- **Required fields:**
  - `tool`
  - `path`
  - `content`

The agent may also emit one plain-text control line:
- `STATUS: CONTINUE` to request another observation turn after the host applies writes
- `STATUS: COMPLETE` to end the closed-loop run

## 4. run_build_or_sync
- **Purpose:** Execute the narrowest available sync, import, or build step when the host allows command execution.
- **Usage:** Used during verification when direct validation is possible.

## 5. write_execution_report
- **Purpose:** Return a concise end-of-run result to the user after writes and verification finish.
- **Usage:** Used by the host after the closed-loop execution completes.
- **Required content:**
  - changed files
  - verification performed
  - publish result, if any
  - remaining risk

---

If running in a text-only harness, the host should inject repository context into the conversation
and accept file writes through fenced `coding_agent_tool` JSON blocks.
