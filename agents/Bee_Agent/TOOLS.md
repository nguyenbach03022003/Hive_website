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

## 7. edit_file
- **Purpose:** Apply bounded line edits to source markdown.
- **Usage:** Prefer this for semantic repairs, highlights/callouts, wording fixes, metadata/link repair, and missing markdown tables.
- **Restriction:** Do not edit generated HTML, website layout, CSS, app code, or build pipeline files.
- **Edit actions:** `replace_lines`, `delete_lines`, `insert_before_line`, `insert_after_line`.

```coding_agent_tool
{
  "tool": "edit_file",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md",
  "edits": [
    {
      "action": "insert_after_line",
      "line": 12,
      "content": "> [!NOTE]\n> Main takeaway: keep the DMA cache boundary explicit before enabling transfer."
    }
  ]
}
```

## 8. write_file
- **Purpose:** Create or replace one complete repository source file when line edits are not enough.
- **Usage:** Must be emitted as a fenced `coding_agent_tool` JSON block.
- **Restriction:** The host refuses writes under `apps/website/`; Bee must let `build-pages.mjs` own generated layout.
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

## 9. sync_graph_node
- **Purpose:** Sync the current graph node into `knowledge_items` and run `apps/website/build-pages.mjs`.
- **Usage:** Use this after the source markdown is acceptable.
- **Behavior:** The host runs semantic validation, inserts or updates the knowledge item, builds generated HTML in the existing website format, returns the generated page path, and injects a `read_built_page` excerpt for Bee to inspect.
- **Completion rule:** Bee must read the generated page excerpt from the next observation before `verify_page` and before marking the graph node `COMPLETE`.
- **Slug rule:** Verify the exact generated slug/path returned by the host. Do not derive a slug from a numbered source filename.

```coding_agent_tool
{
  "tool": "sync_graph_node",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md"
}
```

## 10. verify_page
- **Purpose:** Verify that a generated knowledge page exists and is readable.
- **Usage:** Emit after `sync_graph_node`, using either `path` or `slug`.
- **Behavior:** Verification checks file existence, readability, existing website shell parts, absolute local assets, no external visual dependencies, no workspace filesystem links, semantic title, substantial body content, source metadata markers, highlight/callout presence, usable table of contents, table use for structured content, and absence of marketing hero layouts.

```coding_agent_tool
{
  "tool": "verify_page",
  "slug": "example"
}
```

## 11. llm_wiki API tools
- **Purpose:** Query the local llm-wiki runtime for evidence, files, search results, graph edges, and rescan state before repairing source markdown.
- **Tools:**
  - `llm_wiki_health`: `GET /api/v1/health`
  - `llm_wiki_projects`: `GET /api/v1/projects`
  - `llm_wiki_list_files`: `GET /api/v1/projects/{id}/files`
  - `llm_wiki_read_file`: `GET /api/v1/projects/{id}/files/content`
  - `llm_wiki_search`: `POST /api/v1/projects/{id}/search`
  - `llm_wiki_graph`: `GET /api/v1/projects/{id}/graph`
  - `llm_wiki_rescan`: `POST /api/v1/projects/{id}/sources/rescan`

```coding_agent_tool
{
  "tool": "llm_wiki_search",
  "query": "DMA cache boundary",
  "topK": 5,
  "includeContent": true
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
and accept source edits plus sync/build/verify actions through fenced `coding_agent_tool` JSON blocks.
