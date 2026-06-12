# workflow.md - Execution Workflow

## Overview

Every task follows four phases. Do not skip verification.

```text
PHASE 1: UNDERSTAND     PHASE 2: PREPARE       PHASE 3: EXECUTE       PHASE 4: VERIFY
Read the task           Read repository files  Emit file writes       Re-read changed files
Identify action         Inspect current files  Use minimal changes    Compare with examples
Identify target         Build a file plan      Preserve structure     Report results
```

## Phase 1 - Understand The Task

Identify these fields:

| Field | Meaning |
|---|---|
| `action` | `add`, `update`, or `delete` |
| `target_type` | `knowledge`, `page`, `component`, `data`, or `config` |
| `content` | The source material to publish or update |
| `location` | The explicit file or directory target, if provided |

If `location` is missing, infer it from `target_type` and repository structure.

### Mind Hive Default Case

When the input is a synthesis-like markdown note and the user asks to publish it:

| Field | Value |
|---|---|
| `action` | `add` or `update` |
| `target_type` | `knowledge` |
| `content` | Accepted synthesis markdown |
| `location` | `workspace/wiki/synthesis/` plus the existing website knowledge pipeline |

Do not create a new landing page for each synthesis note.
Add the note to the existing knowledge library.

## Phase 2 - Prepare

### Read Style Sources

Inspect the current website before writing:

1. `apps/website/index.html`
2. `apps/website/styles.css`
3. `apps/website/app.js`
4. `apps/website/server.mjs`
5. `apps/website/build-pages.mjs`
6. At least one existing file in `workspace/wiki/synthesis/`
7. At least one existing generated page in `apps/website/knowledge/`, if present

### Build A Plan

List the files you expect to create, update, or inspect before emitting writes.

```text
PLAN:
[1] CHECK   workspace/wiki/synthesis/<source>.md
    Confirm frontmatter, title, tags, project, chip, and body.
[2] CHECK   apps/website/server.mjs
    Confirm syncSynthesis can import the markdown shape.
[3] CHECK   apps/website/build-pages.mjs
    Confirm generated pages use the existing knowledge layout.
[4] WRITE   workspace/wiki/synthesis/<date>-<slug>.md
    Create or normalize the canonical synthesis source if needed.
```

## Phase 3 - Execute

### Write Order

Use this order to avoid dependency mistakes:

1. Canonical content source under `workspace/wiki/synthesis/*.md`, when needed
2. Canonical publish content under `workspace/llm_wiki/projects/hive-web/wiki/`, when available
3. Data/index sync through host tools
4. Parser, sync, build, config, UI, or generated HTML files only when the user explicitly requests a pipeline change

### Synthesis Publishing Flow

For synthesis-like markdown:

1. Read the source note and parse frontmatter.
2. Normalize frontmatter to standard markdown delimiters.
3. If the source is outside `workspace/wiki/synthesis/`, write a canonical copy to `workspace/wiki/synthesis/<date>-<slug>.md`.
4. If the source is already inside `workspace/wiki/synthesis/`, update that file only when normalization or metadata repair is required.
5. Repair source markdown only when needed: stale links, metadata, missing summary, thin body, missing highlight, or missing markdown table.
6. Emit `sync_graph_node`; the host syncs `knowledge_items` and runs `apps/website/build-pages.mjs`.
7. Emit `verify_page` for the generated page. The node is complete only after Bee verifies it.

### Code And Content Rules

- Read an equivalent file before generating a new one.
- Preserve the existing structure and change only content that belongs to the request.
- Keep encoding, line endings, and trailing newlines consistent with nearby files.
- Do not add explanatory comments unless the surrounding code uses them for the same purpose.
- Do not edit website layout, generated HTML, CSS, JavaScript, or build pipeline files unless the user explicitly asks for a pipeline change.

## Phase 4 - Verify

After writing:

1. Re-read every changed file.
2. Compare structure against a nearby source or generated file.
3. Confirm required metadata is present.
4. Confirm `tags` remain an array and include issue-specific tags from the synthesis.
5. Run the available test, sync, or build command when the environment allows it.
6. Report changed files, verification performed, and any remaining risk.
