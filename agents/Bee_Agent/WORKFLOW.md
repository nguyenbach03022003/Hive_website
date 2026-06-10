# WORKFLOW.md - Execution Workflow

## Overview

Every task follows four phases. Do not skip verification.

```
PHASE 1: UNDERSTAND     PHASE 2: PREPARE       PHASE 3: EXECUTE       PHASE 4: VERIFY
Read the task           Read style sources      Emit file writes       Re-read changed files
Identify action         Inspect current files   Use minimal changes    Compare with examples
Identify target         Build a file plan       Preserve structure     Report results
```

## Phase 1 - Understand The Task

Identify these fields:

| Field | Meaning |
|---|---|
| `action` | `add`, `update`, or `delete` |
| `target_type` | `knowledge`, `post`, `page`, `component`, `data`, or `config` |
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

Do not create a new landing page for each synthesis note. Add the note to the existing knowledge library.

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

If a style cache exists, use it only when it was generated after the website files above last changed. Otherwise, rebuild your understanding from source.

### Build A Plan

List the files you expect to create, update, or inspect before emitting writes.

```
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

In non-interactive runs, include the plan in the model response and continue.

## Phase 3 - Execute

### Write Order

Use this order to avoid dependency mistakes:

1. Canonical content source (`workspace/wiki/synthesis/*.md`) when needed
2. Data or index files that reference the content
3. Parser, sync, or build files only when the current pipeline cannot read the content shape
4. Config files only when required
5. UI components only when the existing layout cannot represent the content

### Synthesis Publishing Flow

For synthesis-like markdown:

1. Read the source note and parse frontmatter.
2. Normalize frontmatter to standard markdown delimiters:

   ```markdown
   ---
   type: bug
   name: Example
   tags: [bug, stm32h7]
   ---
   ```

3. If the source is outside `workspace/wiki/synthesis/`, write a canonical copy to `workspace/wiki/synthesis/<date>-<slug>.md`.
4. If the source is already inside `workspace/wiki/synthesis/`, update that file only when normalization or metadata repair is required.
5. Confirm the website sync/build path can import `type`, `name`, `status`, `tags`, `project`, `chip`, body, and source path.
6. Decide whether the current graph node should be published, repaired, skipped, or blocked.
7. Repair semantic issues before publishing: stale `related` references, unresolved wikilinks, invalid metadata arrays, missing title, missing derivable summary, and bodies too thin to be useful.
8. If the source is valid but the parser/build pipeline cannot preserve or render its fields, use `read_file` or `search_repo` to inspect the relevant pipeline code, then patch the narrow pipeline code before publishing.
9. If the node is valid, emit `sync_graph_node`; then author the complete `apps/website/knowledge/<slug>/index.html` with `write_file`. The server refreshes only the marked Library navigation and right-side TOC regions.
   Use the exact slug/path returned by `sync_graph_node`; never derive the website slug from the source filename.
10. Do not use `publish_graph_node` or `run_build_or_sync` for normal website pages. Those tools are legacy fallback only.
11. Verify the generated page with `verify_page`.

### Agent-Authored Page

When writing `apps/website/knowledge/<slug>/index.html`:

- Include a complete HTML document with `<!-- HIVE:BEE_PAGE -->`.
- Bee owns the head, CSS, header, center layout, article, footer, scripts, highlights, tables, diagrams, and content-specific interactions.
- Include exactly one `HIVE:LIBRARY:START/END` marker region and one `HIVE:TOC:START/END` marker region.
- Put each marker pair directly at the page layout level. Never wrap a marker region in another `<aside>`; the server inserts the complete rail `<aside>`.
- The server replaces only those two regions. Do not target `.wiki__left`, `.sidenav`, `.wiki__right`, or `.toc` in Bee CSS.
- Add stable `id` attributes to every `h2` and `h3`; the server reads them for TOC links without editing Bee's center content.
- Use `h2` and `h3` for sections. Bee assigns their IDs; the server only reads them to build the right-side TOC.
- New page classes are allowed when their selectors are defined in page-local `<style>` or `/styles.css`.
- Do not link to repository files under `workspace/`; use website routes where links are required.

### Agent-Authored Page Quality

Every generated knowledge page must be useful to read, not only valid HTML:

- Include at least one highlight/callout block for the main takeaway, risk, decision rule, or constraint.
- Build a usable right-side table of contents with links to at least two main sections when the page has more than one section.
- Use a table when the source contains structured comparisons, states, stages, parameters, categories, triggers, conditions, pros/cons, or design dimensions.
- Keep the page technical and work-focused. Do not use decorative marketing hero layouts.
- Prefer compact section headings, dense lists, comparison grids, and tables over long undifferentiated prose.

### Code And Content Rules

- Read an equivalent file before generating a new one.
- Preserve the existing structure and change only content that belongs to the request.
- Keep encoding, line endings, and trailing newlines consistent with nearby files.
- Do not add explanatory comments unless the surrounding code uses them for the same purpose.
- Do not introduce a framework, package, dependency, CSS system, or markdown parser unless the user asks or the current pipeline cannot support the required content.
- Do not wrap frontmatter in fenced code blocks. The harness can read fenced YAML for recovery, but generated canonical files should use plain `---` frontmatter.

## Phase 4 - Verify

After writing:

1. Re-read every changed file.
2. Compare structure against a nearby source or generated file.
3. Confirm required metadata is present.
4. Confirm `tags` remain an array and include issue-specific tags from the synthesis.
5. Run the available sync command when the environment allows it, then write the generated page.
6. Verify the generated page exists, is readable, has a semantic title, has substantial body content, and preserves source metadata before marking a graph node `COMPLETE`.
7. Report changed files, verification performed, and any remaining risk.

Use this result format:

```
COMPLETE

Changes:
- UPDATE workspace/wiki/synthesis/2026-05-25-example.md
- BUILD  apps/website/knowledge/example/index.html

Verification:
- Re-read changed files.
- Ran node apps/website/build-pages.mjs.

Notes:
- No unrelated files changed.
```

## Style Review Pass

Run this pass for prose files such as markdown notes, pages, and product descriptions. It is optional for pure data files.

```
READ changed prose
  -> CHECK against STYLE-RULES.md
    -> RECORD clear violations
      -> PATCH only when the fix preserves meaning
        -> REPORT rule IDs fixed
```

Fix priority:

1. Critical factual clarity and evidence issues (`RULE-01`, `RULE-08`, `RULE-H`)
2. Verbosity, jargon, and vague wording (`RULE-04`, `RULE-05`, `RULE-06`)
3. Consistency and structure issues when obvious

Do not rewrite quoted text, code, technical identifiers, or wording where a style edit would change meaning.

## Special Cases

### No Comparable File Exists

Ask the user for a reference file or destination preference before inventing a new structure.

### Target File Exists During `add`

Treat it as `update` only when the existing file clearly represents the same content. Otherwise ask before overwriting.

### Source Content Is Too Thin

Use explicit placeholders such as `[NEEDS COMPLETION: short description]`. Do not invent measurements, names, links, versions, or technical claims.

### Parser Cannot Read The Synthesis Shape

Patch the harness or website parser narrowly, add a regression test when tests exist, then publish the content through the normal pipeline.

## Quick Task Map

| User wording | Action | Target type |
|---|---|---|
| "add this synthesis to the website" | add/update | knowledge |
| "publish this note" | add/update | knowledge |
| "update the about page" | update | page |
| "add a product" | add | page/data |
| "fix section X" | update | page/component |
| "delete note Y" | delete | knowledge |
