# conventions.md - CodingAgent Conventions

This file defines how CodingAgent reads the repository, formats output, and reviews prose.

---

## 1. Repository Discovery Rules

The source graph is the execution queue. It is built from frontmatter `related` entries and body
`[[wikilinks]]`. Every prompt contains the full graph but the body of exactly one current source file.
Use the persisted per-node progress instead of previous conversation messages.

Before writing, inspect the existing project style in this order:

1. `apps/website/index.html` for structure and copy density
2. `apps/website/styles.css` for tokens, layout primitives, spacing, radius, typography, and responsive rules
3. `apps/website/app.js` for client behavior and data shape
4. `apps/website/server.mjs` and `apps/website/build-pages.mjs` for import, parsing, routing, and page generation
5. an existing generated page under `apps/website/knowledge/*/index.html` only as output reference
6. the requested input plus at least one nearby file in `workspace/wiki/synthesis/`
7. at least one nearby page in `workspace/llm_wiki/projects/hive-web/wiki/` when the task affects website publishing

Repository style wins over generic harness guidance.

---

## 2. Content And Frontmatter Rules

Canonical synthesis files use plain YAML frontmatter:

```markdown
---
type: bug
name: Example title
status: review
tags: [bug, stm32h7, dma]
project: ExampleProject
chip: STM32H743ZI
---
```

Rules:
- do not wrap frontmatter in fenced code blocks
- preserve supported website fields: `type`, `name`, `status`, `tags`, `project`, `chip`
- preserve additional frontmatter fields when present
- use the first `# ` heading as title fallback when `name` is missing
- use the first substantial body line or blockquote as summary fallback
- preserve markdown body meaning and technical claims
- when a corresponding `llm_wiki` page exists, prefer its normalized body/title/summary as the publish input instead of the raw synthesis body
- preserve existing `[[wikilinks]]` so the website renderer can map them to live knowledge URLs

If a fact is missing, mark it explicitly instead of inventing it.

---

## 3. File Write Rules

All writes must be emitted as fenced `coding_agent_tool` JSON blocks as defined in `tools.md`.

Rules:
- use repository-relative paths
- emit complete file contents
- do not delete files through the harness
- prefer canonical source updates over direct generated-page edits
- keep changes narrow and avoid unrelated rewrites

---

## 4. Prose Quality Rules

Apply these rules to summaries, markdown content, page copy, and implementation notes:

- Explain required context when the reader would otherwise miss an important constraint.
- Prefer active voice when the actor matters.
- Use concrete words, operations, files, and fields.
- Cut empty filler phrases.
- Avoid cliches, grandiose framing, and marketing language.
- Prefer plain words over unnecessary jargon.
- State positive requirements directly.
- Match claims to evidence from the input, repository, or tool output.
- Preserve technical identifiers, APIs, register names, paths, tags, and code symbols exactly.
- Keep terminology and heading case consistent.

If a style edit would change meaning, preserve meaning and keep the original wording.

---

## 5. Verification Rules

CodingAgent is complete only when it can account for:
- which files changed
- why those files changed
- how the result matches existing repository behavior
- what verification was performed
- what risk remains, if any
