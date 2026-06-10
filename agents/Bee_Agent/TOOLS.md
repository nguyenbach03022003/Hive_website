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
  - `paths.knowledge_page_pattern`
  - `paths.database_file`
  - `messages.completion_template`

## 1. read_repository_files
- **Purpose:** Read the repository files needed for style discovery and task execution.
- **Usage:** Used during repository discovery and verification.

## 2. list_repository_directory
- **Purpose:** Inspect directories such as `workspace/wiki/synthesis/` and `apps/website/knowledge/`.
- **Usage:** Used to find nearby comparable files before writing.

The host injects a fresh source graph at the start of every prompt. Prompts are stateless: use the
current graph and progress block instead of relying on earlier messages.

## 3. get_source_graph
- **Purpose:** Refresh the ordered graph of the current source and all existing `related` and `[[wikilink]]` pages.
- **Usage:** Emit this tool when repository writes may have changed graph membership or links.
- **Output:** Ordered node IDs, repository-relative filenames, related edges, linked edges, and per-node progress.

```coding_agent_tool
{
  "tool": "get_source_graph",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/example.md"
}
```

The host also calls this tool automatically before every model call.

## 4. read_file
- **Purpose:** Read one repository file before semantic repair, pipeline patching, or verification.
- **Usage:** Use this before replacing a file with `write_file` unless the full current content is already present in the prompt.
- **Output:** The host injects a bounded file excerpt into the next turn's tool observations.

```coding_agent_tool
{
  "tool": "read_file",
  "path": "apps/website/build-pages.mjs"
}
```

## 5. list_files
- **Purpose:** List repository files under a directory.
- **Usage:** Use this to find nearby pages, generated output, or candidate link targets.

```coding_agent_tool
{
  "tool": "list_files",
  "path": "workspace/llm_wiki/projects/hive-web/wiki"
}
```

## 6. search_repo
- **Purpose:** Search repository filenames and text for a query.
- **Usage:** Use this to find equivalent pages for stale `related` references or to locate pipeline code before patching.

```coding_agent_tool
{
  "tool": "search_repo",
  "query": "driver-design-principles",
  "path": "workspace/llm_wiki/projects/hive-web/wiki"
}
```

## 7. write_file
- **Purpose:** Create or replace one repository file.
- **Usage:** Must be emitted as a fenced `coding_agent_tool` JSON block.
- **Required fields:**
  - `tool`
  - `path`
  - `content`

The response must end with the complete graph progress followed by one control line:

```text
DECISION: [PUBLISH | REPAIR | SKIP | BLOCK]
REASON: [one concise paragraph]

[zero or more coding_agent_tool blocks]

PROGRESS STATUS
1: COMPLETE
2:
STATUS: CONTINUE
```

- A blank node status means the node is not complete.
- Process exactly one source node per prompt.
- Use `STATUS: COMPLETE` only when every graph node is `COMPLETE`.
- The final status line must be plain text. Do not bold it, quote it, or place it inside a list.

The supported control lines are:
- `STATUS: CONTINUE` to request another observation turn after the host applies writes
- `STATUS: COMPLETE` to end the closed-loop run

Any valid `coding_agent_tool` call causes the host to schedule the next turn with tool output injected unless the response explicitly ends with `STATUS: COMPLETE`. Still include the status line when possible.

## 8. sync_graph_node
- **Purpose:** Sync the current graph node into `knowledge_items` without generating HTML.
- **Usage:** Use this before writing the complete page under `apps/website/knowledge/<slug>/index.html`.
- **Behavior:** The host runs semantic validation, inserts or updates the knowledge item, and returns the exact page path. After Bee writes it, the server refreshes only the marked Library and TOC regions.
- **Slug rule:** Use the exact fragment path returned by the host. Do not derive a slug from a numbered source filename.

```coding_agent_tool
{
  "tool": "sync_graph_node",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md"
}
```

## 9. run_build_or_sync
- **Purpose:** Execute the narrowest available sync, import, or build step when the host allows command execution.
- **Usage:** Legacy fallback only. Do not use for normal website page publishing because Bee authors the complete page.
- **Behavior:** The host syncs the current source into `knowledge_items` when applicable, runs the website build, and returns the generated page path when one exists.

```coding_agent_tool
{
  "tool": "run_build_or_sync",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md"
}
```

## 10. publish_graph_node
- **Purpose:** Publish the current graph node into the website knowledge library.
- **Usage:** Legacy fallback only. Do not use for normal website page publishing because Bee authors the complete page. Use `sync_graph_node` plus `write_file`.
- **Behavior:** The host runs semantic validation first. It blocks publish when the source still has stale `related` references, unresolved wikilinks, invalid metadata arrays, missing title, missing derivable summary, or too little body content. If validation passes, the host publishes the node's page set through the `llm_wiki page -> knowledge_items -> build-pages.mjs` pipeline.

```coding_agent_tool
{
  "tool": "publish_graph_node",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md"
}
```

## 11. verify_page
- **Purpose:** Verify that a generated knowledge page exists and is readable.
- **Usage:** Emit after `publish_graph_node` or `run_build_or_sync`, using either `path` or `slug`.
- **Behavior:** Verification checks file existence, readability, CSS coverage, required website shell parts, absolute local assets, no external visual dependencies, no workspace filesystem links, semantic title, substantial body content, source metadata markers, highlight/callout presence, usable table of contents, table use for structured content, and absence of marketing hero layouts.

```coding_agent_tool
{
  "tool": "verify_page",
  "slug": "example"
}
```

## 12. write_execution_report
- **Purpose:** Return a concise end-of-run result to the user after writes and verification finish.
- **Usage:** Used by the host after the closed-loop execution completes.
- **Required content:**
  - changed files
  - verification performed
  - publish result, if any
  - remaining risk

---

If running in a text-only harness, the host should inject repository context into the conversation
and accept file writes plus publish/build/verify actions through fenced `coding_agent_tool` JSON blocks.
