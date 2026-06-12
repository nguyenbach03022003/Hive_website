# knowledge-update.md - Reference Output Shape

Use this template when the task is to publish or update accepted knowledge content.

## Expected Reasoning Shape

1. Identify the canonical source note.
2. Use llm-wiki API tools when evidence, file lookup, search, or graph context is needed.
3. Repair source markdown only when needed.
4. Emit `sync_graph_node` so the host updates `knowledge_items` and runs `build-pages.mjs`.
5. Emit `verify_page`; mark the node complete only after verification.

## Expected Write Pattern

```coding_agent_tool
{
  "tool": "edit_file",
  "path": "workspace/wiki/synthesis/2026-05-25-example-topic.md",
  "edits": [
    {
      "action": "insert_after_line",
      "line": 10,
      "content": "> [!NOTE]\n> Main takeaway: keep the validated constraint visible before publishing."
    }
  ]
}
```

```coding_agent_tool
{
  "tool": "sync_graph_node",
  "path": "workspace/wiki/synthesis/2026-05-25-example-topic.md"
}
```

Do not emit generated HTML, CSS, JavaScript, or layout rewrites for a routine synthesis publish.
