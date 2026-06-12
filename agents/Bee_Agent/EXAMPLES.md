# EXAMPLES.md - Bee Agent Examples

## Source Repair Then Build

When a source needs presentation improvement, repair the markdown source and let the host build the page.

```coding_agent_tool
{
  "tool": "edit_file",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md",
  "edits": [
    {
      "action": "insert_after_line",
      "line": 18,
      "content": "> [!IMPORTANT]\n> Main takeaway: keep the validated constraint visible before enabling the workflow."
    }
  ]
}
```

```coding_agent_tool
{
  "tool": "sync_graph_node",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md"
}
```

```coding_agent_tool
{
  "tool": "verify_page",
  "slug": "example"
}
```

## Notes

- Use llm-wiki API tools for evidence, search, graph, and file lookup.
- Do not write generated HTML under `apps/website/knowledge/`.
- Do not edit layout, CSS, JavaScript, or `build-pages.mjs` for routine publishing.
- Add markdown tables only when the source has comparable states, stages, parameters, categories, or tradeoffs.
