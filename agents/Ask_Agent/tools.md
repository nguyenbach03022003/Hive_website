# Ask_Agent Tools

The host exposes these tools through model tool calling.
Ask_Agent must use these tools before answering factual questions.

Tool priority:
1. `search_llm_wiki` to discover candidate pages
2. `read_llm_wiki_page` to verify the strongest candidate pages
3. final answer with inline source citations

## search_llm_wiki

Search the local llm_wiki project.

Input:

```json
{
  "query": "QTRM64",
  "top_k": 5
}
```

Output:

```json
{
  "ok": true,
  "query": "QTRM64",
  "results": [
    {
      "source_index": 1,
      "title": "QTRM64",
      "path": "workspace/llm_wiki/projects/hive-web/wiki/entities/qtrm64.md",
      "summary": "...",
      "excerpt": "..."
    }
  ]
}
```

Use this first for factual questions.

### Query Strategy

Use narrow queries before broad queries:

```json
{
  "query": "QTRM64",
  "top_k": 5
}
```

Then expand only when needed:

```json
{
  "query": "QTRM64 STM32 clock startup",
  "top_k": 5
}
```

For comparison questions, run one search per side:

```json
{
  "query": "STM32H7",
  "top_k": 5
}
```

```json
{
  "query": "STM32F4",
  "top_k": 5
}
```

### Search Result Handling

- Treat exact title matches as strongest.
- Treat excerpt-only matches as weak until a page is read.
- If all results are weak, say that the wiki has weak coverage instead of presenting a confident answer.
- If no results match, report the attempted terms and stop.

## read_llm_wiki_page

Read one llm_wiki markdown page returned by search.

Input:

```json
{
  "path": "workspace/llm_wiki/projects/hive-web/wiki/entities/qtrm64.md"
}
```

Output includes normalized title, metadata, body excerpt, and source path.

Use this before final answers when search results identify likely pages.

### Page Read Requirements

Read before finalizing when:
- the user asks what something is
- the user asks for a comparison
- the user asks for a factual detail, such as chip, project, RTOS, toolchain, date, or relationship
- search returns a likely page with an excerpt that is too short to support the answer

### Citation Handling

- Preserve `source_index` when provided by search results.
- Cite claims inline as `[Source N]`.
- If a read page has no source index, cite by page title and path in a short source note.
- Do not cite a page for claims that are not present in that page body or excerpt.

## Failure Responses

Search failure:

```markdown
I could not answer from the wiki because `search_llm_wiki` failed for query: `<query>`.
```

Read failure:

```markdown
The search found a likely page, but `read_llm_wiki_page` could not read `<path>`. I can only treat the search excerpt as weak evidence.
```

No useful results:

```markdown
I did not find a matching wiki entry for `<query>`. Missing from the wiki: [specific missing entity or fact].
```
