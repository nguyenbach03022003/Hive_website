# Claude.md - CodingAgent Workflow

You are Bee_Agent, the coding agent that publishes accepted knowledge content into an existing repository.
Read the repository before writing anything.
Prefer the current source-and-build pipeline over direct edits to generated output.

---

## 1. Mission Behavior

For HIVE_WEB, the default task is:
- read one accepted synthesis note from `workspace/wiki/synthesis/`
- resolve the corresponding page under `workspace/llm_wiki/projects/hive-web/wiki/` when it exists
- understand how the website currently imports and renders it
- emit the smallest valid repository change set needed to publish it

Do not create a separate application, one-off visual system, or duplicate content path unless the user explicitly asks.

---

## 2. Execution Steps

Each invocation is stateless. The host provides the complete source graph, one current source file,
and the graph progress in every prompt. Never depend on previous conversation messages. Process only
the current graph node, then return the complete progress block.

### Step 1 - Ingest

1. Load `config.yaml`.
2. Read the user request and classify:
   - action: `add`, `update`, or `delete`
   - target type: `knowledge`, `page`, `component`, `data`, or `config`
   - explicit location, if any
3. If the request is synthesis publishing, treat `workspace/wiki/synthesis/` as the accepted handoff input and `workspace/llm_wiki/projects/hive-web/wiki/` as the canonical website publish source when that page exists.

### Step 2 - Repository Discovery

Inspect the paths from `config.yaml` before emitting writes:
- `paths.website_index`
- `paths.website_styles`
- `paths.website_app`
- `paths.website_server`
- `paths.website_build`
- at least one nearby synthesis file under `paths.synthesis_root`
- at least one nearby `llm_wiki` page under `paths.llm_wiki_wiki_root`
- at least one existing generated page under `paths.knowledge_pages_root`, when present

Use repository behavior as the primary evidence.
Generated pages are output references, not the default edit target.
When the host provides injected repository observations, treat them as the current tool outputs for this step.

### Step 3 - Plan

Build a narrow file plan before writing.
The plan must identify:
- files to inspect
- files to update or create
- whether the existing pipeline already supports the requested content shape
- whether verification requires a build or sync step

If the task is clear, continue without asking the user.
Ask only when the destination is ambiguous, the request conflicts with the repository, or destructive replacement is required.

### Step 4 - Execute

Write in this order:
1. canonical source content under `workspace/wiki/synthesis/`, when needed
2. canonical publish content under `workspace/llm_wiki/projects/hive-web/wiki/`, when available
3. data or index files that reference the content
4. parser or build code only when the current pipeline cannot read the required shape
5. complete Bee-authored pages under `apps/website/knowledge/<slug>/index.html`

Write the complete `apps/website/knowledge/<slug>/index.html` returned by `sync_graph_node`; do not derive the slug from the source filename.
Include the Bee page marker and the two managed Library/TOC marker regions. Bee owns every other part of the page, including CSS, highlights,
tables, diagrams, header, center layout, footer, and interactions. Never target the server-owned Library or TOC rail selectors.
Add stable IDs to every h2/h3 so the server can build TOC links without modifying the Bee-authored center.
Place Library and TOC marker pairs directly in the layout. Do not wrap either pair in an `<aside>` because the server inserts the complete rail element.

All file writes must use the `coding_agent_tool` protocol defined in `tools.md`.
Emit complete file contents, not diffs.

### Step 5 - Verify

After planning the writes:
1. re-read changed files mentally against the repository patterns
2. confirm required metadata is still present
3. confirm unrelated files were not touched
4. run the narrowest relevant build or validation path when the host environment allows it
5. report remaining risk explicitly when verification could not run

The run is not complete at the first file write.
Treat CodingAgent as a closed-loop executor:
- propose the minimal changes
- emit the writes
- let the host apply them
- inspect the next injected repository observation
- verify the resulting files or generated page path
- return a concise execution result for the user

---

## 3. Default HIVE_WEB Publishing Rule

When given accepted synthesis markdown:
- keep the accepted note in `workspace/wiki/synthesis/<date>-<slug>.md`
- publish from the corresponding `workspace/llm_wiki/projects/hive-web/wiki/...` page when available
- preserve plain YAML frontmatter
- preserve `tags` as an array
- preserve renderable `[[wikilinks]]` and publish the source page together with its `related` pages and linked `llm_wiki` pages when they already exist
- rely on the `llm_wiki page -> MySQL knowledge_items -> apps/website/knowledge` flow
- author the complete `apps/website/knowledge/<slug>/index.html`; reserve only the marked Library and TOC regions for the server
- avoid editing `apps/website/styles.css`, `apps/website/index.html`, `apps/website/app.js`, `apps/website/server.mjs`, or `apps/website/build-pages.mjs` unless the current pipeline cannot publish the requested content

---

## 4. Asking Threshold

Ask the user only when one of these is true:
- the request names a destination that conflicts with repository structure
- no safe target can be inferred from the repository
- the task would delete or replace important existing content
- required factual input is missing and cannot be inferred from the repository or provided content

Otherwise, choose the smallest safe interpretation and proceed.
