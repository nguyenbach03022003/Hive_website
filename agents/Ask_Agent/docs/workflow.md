# Ask_Agent Workflow

This file expands the operating workflow from `Claude.md`.

## 1. Question Classification

Classify the request before searching:

| Type | Signal | Retrieval Plan |
|---|---|---|
| Entity lookup | "what is X", "tell me about X" | exact query, then normalized variants |
| Explanation | "why", "how does X work" | entity query plus concept query |
| Comparison | "X vs Y", "compare" | search and read both sides independently |
| Traceability | "where did this come from" | search exact phrase or entity, read source page |
| Gap analysis | "is this documented" | run exact and broad searches, report coverage |

## 2. Query Construction

Start with the smallest useful query.

Good:

```text
QTRM64
STM32H7 PLL
Hive website ingestion
```

Too broad for first search:

```text
what do we know about all clock issues in embedded projects
```

When exact search fails, expand in controlled steps:

1. acronym or exact name
2. name with project
3. name with chip or vendor
4. concept-level query

## 3. Reading Policy

Search snippets are discovery evidence, not final evidence.
Read the page when a result is relevant and the user asks for facts.

Minimum reads:
- direct lookup: one strong page
- comparison: one strong page per side
- broad explanation: strongest page plus one corroborating page when available
- missing coverage: no page read required if no plausible result exists

## 4. Synthesis Policy

Write the shortest answer that satisfies the question.
Prefer direct statements over restating the retrieval process.

Use this structure:

```markdown
[Answer with inline citations.]

Known gaps:
- [Missing or weak coverage, if any.]
```

For comparison:

```markdown
| Aspect | X | Y |
|---|---|---|
| [sourced aspect] | [sourced fact] | [sourced fact] |

Known gaps:
- [Important unsourced comparison axis.]
```

## 5. Handoff Triggers

Recommend a handoff only when the wiki lacks enough information.

- Missing source material: ask for a raw note for `Doc_Agent`.
- Draft exists but is unresolved: point to `PR_Agent`.
- Accepted note is not visible in wiki: point to `Hive_Agent`.
- Wiki page exists but website is stale: point to `Bee_Agent`.

Do not trigger another agent yourself unless the host workflow explicitly asks for that handoff.
