# Plan: Optimize Bee System Calls and Direct Related Page Processing

## Objective

Reduce Bee_Agent runtime, token usage, and repeated system calls while preserving the rule that website knowledge pages are only considered complete after Bee has reviewed the relevant content.

The workflow should process the source page plus all pages directly related to that source. It should not traverse deeper into related-of-related pages. Already built related pages should be reused when possible, and missing backlinks should be handled by the build layer instead of forcing Bee to edit unrelated canonical markdown files.

## Current Problems

The current graph workflow is too expensive because it behaves like a bounded traversal:

- A hard graph cap such as `BEE_AGENT_MAX_GRAPH_NODES=8` can exclude directly related pages when the source has more than eight relevant neighbors.
- Breadth-first traversal can spend calls on second-level nodes that are not required for the current source publication.
- Bee repeatedly rebuilds or re-verifies pages that are already valid.
- Bee sometimes edits related pages only to add backlink semantics, which increases token use and creates unnecessary markdown churn.
- The same build command can run many times during one Bee session.
- Warnings such as "tool calls but produced no paths" and failed line edits waste turns without improving the published page set.

The observed result is that 20 agent calls may complete only a small number of nodes.

## Target Behavior

For each accepted source, Bee should work on a fixed shallow page set:

```text
source page
  -> all direct frontmatter related entries
  -> all direct body wikilinks
```

The graph must stop there. No related page should expand into its own related pages for the current source run.

If the source directly references 14 real pages, the run should include all 14 direct pages, not an arbitrary first 8. If a direct related page is already built and passes basic verification, the system should mark it as reusable instead of spending Bee turns on it.

## Direct Graph Model

Replace the current bounded traversal with a direct graph resolver:

1. Load the primary source page from `workspace/llm_wiki/projects/<project>/wiki/...`.
2. Parse direct references from:
   - frontmatter `related`
   - body `[[wikilinks]]`
3. Resolve references against the llm-wiki page index using slug, title, filename stem, and source path aliases.
4. Build the graph as:
   - node 1: primary source
   - node 2..N: direct resolved related pages
5. Do not enqueue references from nodes 2..N.
6. Do not apply a fixed node count cap to direct relations.

The graph output should label each edge source:

| Edge type | Meaning |
|---|---|
| `related` | Declared in frontmatter `related`. |
| `wikilink` | Declared by a markdown `[[wikilink]]`. |
| `both` | Present in both places. |

This gives Bee enough context without making the graph expand recursively.

## Reuse Policy for Built Related Pages

Direct related pages should be classified before Bee spends turns:

| State | Condition | Bee action |
|---|---|---|
| `primary_pending` | The source page for the current run. | Bee must read, edit if needed, build, and approve. |
| `related_reusable` | Direct related page already has a generated page and passes basic readability checks. | Mark as complete for this run; no Bee edit required. |
| `related_pending` | Direct related page is missing generated output or fails basic checks. | Bee should read and minimally repair it. |
| `related_blocked` | Direct related page has semantic validation errors, unresolved required links, or missing source file. | Bee reports the blocker and skips destructive changes. |

Basic reuse verification should be intentionally cheap:

- generated path exists under `apps/website/knowledge/<slug>/index.html`
- file is readable
- page title or slug signal is present
- no known semantic validation blocker is attached to the page

This is not a full editorial review. It is a run-level optimization that avoids reprocessing pages already published by previous Bee runs.

## Incoming Link Handling

If page A links to page B, page B does not need to edit its markdown to link back to page A.

Instead, the build layer should compute both outgoing and incoming relations:

```text
outgoing(A) = explicit related + wikilinks declared by A
incoming(B) = all pages whose outgoing set resolves to B
```

The website "related knowledge" area should use:

1. explicit outgoing relations
2. explicit incoming relations
3. existing fallback scoring by tags, project, chip, and content signals

This keeps canonical markdown focused on author intent. Backlinks become a rendering concern, not a source mutation requirement.

## Database Changes

Persist explicit relations in `knowledge_items` so `build-pages` can render incoming/outgoing links without asking Bee to rewrite markdown.

Add nullable JSON columns:

| Column | Source |
|---|---|
| `related_json` | frontmatter `related` array |
| `wikilinks_json` | extracted body `[[wikilinks]]` |
| `sources_json` | frontmatter `sources` array, if present |

Runtime sync should migrate missing columns automatically before upsert, because existing local databases may already exist.

The upsert path should write relation metadata for both source pages and concept pages. If a page has no relations, write an empty JSON array instead of leaving stale values from a previous version.

## Build Layer Changes

Update `apps/website/build-pages.mjs` so related pages are selected in this order:

1. Resolve `item.related_json` and `item.wikilinks_json` to outgoing slugs.
2. Find incoming slugs by scanning other items' relation JSON.
3. Add high-priority related cards for explicit outgoing and incoming pages.
4. Fill remaining slots with the current heuristic scoring.

The builder should not require markdown backlinks to display bidirectional context.

The generated layout should remain unchanged except for better related-card selection. Bee should not be asked to alter page layout; it only highlights, fixes unreasonable content, and adds missing tables when needed.

## Bee Tool and Turn Optimization

Bee should receive fewer tools and clearer completion rules:

- Keep read/search/edit/sync/verify tools.
- Keep llm-wiki API tools needed for file content, project files, search, and graph lookup.
- Avoid legacy generic publish/build tools unless explicitly requested.
- Prefer `sync_graph_node` for database sync plus `build-pages`.
- Avoid direct writes to generated website HTML.
- Read the compact built page observation after build instead of full HTML whenever possible.

Turn handling should be stricter:

- A turn with invalid tool JSON should not consume repeated retries for the same edit pattern.
- Failed line-range edits should be converted to one safe full-file rewrite only when necessary.
- If a related node is reusable, Bee should not be prompted to review it again.
- Stop after all required nodes are either `COMPLETE`, `REUSED`, or `BLOCKED_WITH_REASON`.

## Build Frequency Optimization

Avoid rebuilding all pages after every small edit.

Preferred sequence:

1. Bee reads and edits one markdown page.
2. Runtime syncs that graph node into `knowledge_items`.
3. Runtime records the node as dirty.
4. Build once after a batch, or after the primary source page reaches a verification checkpoint.

If the existing builder only supports full rebuilds, keep full rebuild as the implementation fallback but call it fewer times:

- after primary source edit
- after each non-reusable related page repair
- once at final verification

Long term, add a targeted build mode:

```text
node apps/website/build-pages.mjs --slug <slug>
```

The targeted mode should still refresh incoming relation cards for affected neighbor pages.

## API Call Optimization

When Bee needs llm-wiki context, prefer batched or indexed calls:

- Use project files once per run to build a local resolver.
- Use file content only for pages in the direct graph.
- Use search only when direct resolution fails.
- Do not call graph APIs recursively for related pages.

The rescan endpoint should remain:

```text
POST /api/v1/projects/{id}/sources/rescan
```

The invalid endpoints below should not be used:

```text
POST /api/v1/rescan
POST /api/v1/projects/{id}/rescan
```

## Implementation Phases

### Phase 1: Direct Graph

- Replace BFS graph expansion with source-only direct relation resolution.
- Remove the hard direct-node cap from normal graph construction.
- Keep a separate emergency safety limit only for malformed documents, if needed.
- Update Bee prompt text to say "process source plus direct related pages only."

### Phase 2: Reuse Built Related Pages

- Detect generated pages for direct related nodes before Bee starts.
- Mark reusable related nodes as complete for this source run.
- Include reused node paths in the final report.
- Keep the primary source page non-reusable for the current run; Bee must approve it.

### Phase 3: Relation Persistence

- Add `related_json`, `wikilinks_json`, and `sources_json` to `knowledge_items`.
- Add runtime migration for existing databases.
- Upsert relation metadata during `sync_graph_node`.

### Phase 4: Incoming Relations in Builder

- Update related-card selection to use explicit outgoing relations first.
- Add incoming relation support by scanning persisted relation JSON.
- Keep existing heuristic scoring as fallback.
- Do not require backlink edits in related markdown files.

### Phase 5: Fewer Builds and Cleaner Tool Failures

- Batch builds where possible.
- Treat invalid tool JSON as a recoverable parser failure with one concise retry instruction.
- Normalize edit tool aliases such as `start`/`end` to `start_line`/`end_line`.
- Escalate to full-file rewrite only when repeated line edits fail.

## Acceptance Criteria

The optimization is complete when:

- A source with more than eight direct related pages includes all direct related pages in the run graph.
- No related-of-related page is included unless the source itself links to it.
- Already built direct related pages are marked reusable and do not consume Bee review turns.
- A source page can appear as an incoming related card on another page without editing that other page's markdown.
- `knowledge_items` stores explicit relation metadata for synced pages.
- `build-pages` uses outgoing and incoming relations before fallback tag scoring.
- Bee no longer writes generated HTML directly.
- A typical source publication needs substantially fewer Bee turns than the previous BFS workflow.

## Risks and Mitigations

| Risk | Mitigation |
|---|---|
| A source contains too many direct links. | Process all direct links by default, but report an emergency safety warning if the count is abnormal. |
| Existing databases lack new JSON columns. | Add runtime migration before upsert. |
| Relation names are ambiguous. | Resolve by slug, title, display title, filename stem, and source path; report unresolved references. |
| Incoming relation cards surprise authors. | Label them as related knowledge in rendering, not as source-authored backlinks. |
| Full rebuild remains slow. | Reduce rebuild frequency first; add targeted build mode later. |

## Expected Result

Bee spends calls on meaningful page review instead of graph traversal and repeated rebuilds. The graph is complete for the current source because it includes every direct related page, but it remains shallow and predictable. Related pages no longer need markdown churn just to display backlinks, because the website builder derives incoming relations from persisted metadata.
