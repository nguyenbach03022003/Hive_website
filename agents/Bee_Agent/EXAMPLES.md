# EXAMPLES.md - Coding Agent Examples

## Accepted Synthesis To Mind Hive Website

Input:

~~~markdown
---
type: bug
name: SPI DMA cache-line misalignment on STM32H753
status: review
tags: [bug, stm32h7, dma, cache]
project: Firmware_V2
chip: STM32H753
---

# Bug: SPI DMA cache-line misalignment on STM32H753

## Critical Insights

> [!IMPORTANT]
> DMA reads stale data when D-Cache clean does not cover the full cache-line range.
~~~

Output:

```coding_agent_tool
{
  "tool": "write_file",
  "path": "workspace/wiki/synthesis/2026-05-25-spi-dma-cache-line-misalignment-on-stm32h753.md",
  "content": "---\ntype: bug\nname: SPI DMA cache-line misalignment on STM32H753\nstatus: review\ntags: [bug, stm32h7, dma, cache]\nproject: Firmware_V2\nchip: STM32H753\n---\n\n# Bug: SPI DMA cache-line misalignment on STM32H753\n\n## Critical Insights\n\n> [!IMPORTANT]\n> DMA reads stale data when D-Cache clean does not cover the full cache-line range.\n"
}
```

The agent should not emit a new `apps/website/styles.css` for this case. The existing website style is already defined in `apps/website/styles.css`.

When a source needs content-specific presentation, first sync it into `knowledge_items`, then author the complete page:

```coding_agent_tool
{
  "tool": "sync_graph_node",
  "path": "workspace/llm_wiki/projects/hive-web/wiki/sources/example.md"
}
```

Then write `apps/website/knowledge/<slug>/index.html`. Bee owns the full page except the two marked rail regions:

```coding_agent_tool
{
  "tool": "write_file",
  "path": "apps/website/knowledge/spi-dma-cache-line-misalignment-on-stm32h753/index.html",
  "content": "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>SPI DMA cache-line misalignment</title>\n<link rel=\"stylesheet\" href=\"/styles.css\">\n<style>.prose .knowledge-highlight{border-left:3px solid var(--accent);padding:14px 16px;background:var(--bg-soft)}</style>\n<script src=\"/theme.js\" defer></script>\n</head>\n<body data-knowledge=\"spi-dma-cache-line-misalignment-on-stm32h753\">\n<!-- HIVE:BEE_PAGE -->\n<header class=\"topbar\">...</header>\n<div class=\"wiki\">\n<!-- HIVE:LIBRARY:START --><aside class=\"wiki__left\"></aside><!-- HIVE:LIBRARY:END -->\n<main class=\"wiki__main\"><h1>SPI DMA cache-line misalignment</h1><article class=\"prose\"><aside class=\"knowledge-highlight\"><strong>Critical insight</strong></aside><h2>Failure mode</h2><p>Reviewed content.</p><h2>Mitigation</h2><table><tr><th>Condition</th><th>Action</th></tr></table></article></main>\n<!-- HIVE:TOC:START --><aside class=\"wiki__right\"></aside><!-- HIVE:TOC:END -->\n</div>\n</body>\n</html>\n"
}
```

## Notes

- Use the synthesis as the product requirements.
- Use `apps/website/` as the style source.
- Prefer `sync_graph_node` plus a complete Bee-authored page for normal website publishing.
- Use `publish_graph_node` or `run_build_or_sync` only as legacy fallback when explicitly requested.
- Preserve frontmatter tags as an array.
- Do not invent business or technical data that is not present in the synthesis.
