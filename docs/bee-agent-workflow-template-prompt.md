# Bee_Agent Stateless Workflow Prompt

Bee_Agent processes a source graph one file at a time. Every model call is independent and must contain all state required to continue.

## Required Prompt Shape

Each prompt must use this exact order:

1. Complete source graph.
2. Available tools.
3. Content of exactly one current source file.
4. Full graph progress and control status.

Do not include previous model messages or execution transcripts. The graph progress is the continuation state.

## Prompt Template

````text
SOURCE GRAPH
1. {{SOURCE_PATH_1}}
   related: {{RELATED_NODE_IDS_OR_NONE}}
   linked: {{LINKED_NODE_IDS_OR_NONE}}
   status: {{COMPLETE_OR_BLANK}}
2. {{SOURCE_PATH_2}}
   related: {{RELATED_NODE_IDS_OR_NONE}}
   linked: {{LINKED_NODE_IDS_OR_NONE}}
   status: {{COMPLETE_OR_BLANK}}

TOOLS
- get_source_graph: refresh the related/linked filename graph for the source.
- write_file: write one complete repository file.
- run_build_or_sync: host-managed publish and verification step.

CURRENT SOURCE
turn: {{TURN_NUMBER}}
node: {{CURRENT_NODE_ID}}
path: {{CURRENT_SOURCE_PATH}}

{{CURRENT_SOURCE_CONTENT}}

INSTRUCTIONS
Focus only on CURRENT SOURCE in this call. Use the graph only to understand its connections.
Do not process another source file in the same response.
Prefer the canonical llm_wiki source and the existing `llm_wiki -> knowledge_items -> generated page` pipeline.
Preserve frontmatter, `related`, and `[[wikilinks]]`.
Do not invent facts or change unrelated files.
After syncing the node, write the complete `apps/website/knowledge/<slug>/index.html`.
Bee owns the page structure and presentation. Include the Bee page marker and one managed Library region plus one managed TOC region.
The server replaces only those two marked regions after Bee completes; it must not rebuild the center page from another file.
Marker pairs must be direct layout children, not nested inside an `<aside>`; the server inserts the complete rail `<aside>`.

Call `get_source_graph` when the graph may be stale:

```coding_agent_tool
{
  "tool": "get_source_graph",
  "path": "{{CURRENT_SOURCE_PATH}}"
}
```

Write a file only when required:

```coding_agent_tool
{
  "tool": "write_file",
  "path": "{{REPOSITORY_RELATIVE_PATH}}",
  "content": "{{COMPLETE_FILE_CONTENT}}"
}
```

End with the status of every graph node. Keep unfinished nodes blank.

PROGRESS STATUS
1: {{COMPLETE_OR_BLANK}}
2: {{COMPLETE_OR_BLANK}}
STATUS: {{CONTINUE_OR_COMPLETE}}
````

## Progress Rules

- The first incomplete graph node is the current source for the next prompt.
- Mark a node `COMPLETE` only after its publish result is verified.
- Leave unfinished nodes blank, for example `2:`.
- Return `STATUS: CONTINUE` while any node is blank.
- Return `STATUS: COMPLETE` only when every node is complete.
- The host may mark a node complete automatically when `apps/website/knowledge/<slug>/index.html` exists.

Example:

```text
PROGRESS STATUS
1: COMPLETE
2:
STATUS: CONTINUE
```

## Runtime Behavior

The runner must:

1. Resolve the canonical source.
2. Build a breadth-first graph from frontmatter `related` entries and body `[[wikilinks]]`.
3. Add the full graph at the beginning of every prompt.
4. Add only one source file body to the middle of the prompt.
5. Parse graph progress from the response.
6. Persist graph progress in the Bee_Agent state artifact.
7. Build the next prompt from current files and persisted progress, not conversation history.
8. Continue until every node is complete or the run is blocked.
