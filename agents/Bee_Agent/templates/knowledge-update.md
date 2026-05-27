# knowledge-update.md - Reference Output Shape

Use this template when the task is to publish or update accepted knowledge content.

## Expected Reasoning Shape

1. Identify the canonical source note.
2. Confirm whether the current pipeline can already import it.
3. Emit only the files required to publish or normalize the content.
4. Prefer source updates over generated output.
5. State verification and remaining risk.

## Expected Write Pattern

```coding_agent_tool
{
  "tool": "write_file",
  "path": "workspace/wiki/synthesis/2026-05-25-example-topic.md",
  "content": "---\ntype: concept\nname: Example topic\nstatus: review\ntags: [concept]\n---\n\n# Concept: Example topic\n..."
}
```

If direct generated output is required because the host cannot run the normal build path, use:

```coding_agent_tool
{
  "tool": "write_file",
  "path": "apps/website/knowledge/example-topic/index.html",
  "content": "<!doctype html>\n<html lang=\"en\">\n..."
}
```

Do not emit unrelated CSS, JavaScript, or layout rewrites for a routine synthesis publish.
