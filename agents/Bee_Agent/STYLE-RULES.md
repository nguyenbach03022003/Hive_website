# STYLE-RULES.md - Prose Quality Rules

These rules guide generated markdown, page copy, summaries, reports, and implementation notes. They are guardrails, not a reason to damage technical meaning. If a style rule conflicts with correctness, preserve correctness.

## Canonical Rules

### RULE-01 - Explain Required Context

Do not assume the reader knows hidden project context. Define technical terms, constraints, and consequences when they matter.

Bad:

> Use RSC to avoid waterfalls.

Better:

> Use React Server Components to avoid client-side waterfall requests, where each child component waits for its parent to finish fetching data.

### RULE-02 - Prefer Active Voice When The Actor Matters

Use active voice when the actor affects understanding, ownership, or risk.

Bad:

> The file is written after the plan is accepted.

Better:

> The agent writes the file after accepting the plan.

### RULE-03 - Use Concrete Words

Prefer specific operations, files, fields, and outcomes over vague process language.

Bad:

> Make the required system changes.

Better:

> Add `tags_json` parsing, update `syncSynthesis()`, and rebuild `apps/website/knowledge`.

### RULE-04 - Cut Empty Words

Remove words that do not change meaning.

Replace:

- `due to the fact that` -> `because`
- `in order to` -> `to`
- `at this point in time` -> `now`
- `it is important to note that` -> remove it

### RULE-05 - Avoid Cliches And Empty Marketing Terms

Do not use terms such as `best-in-class`, `cutting-edge`, `leverage synergies`, `move the needle`, or `seamlessly` unless they are quoted source text.

### RULE-06 - Prefer Plain Words Over Jargon

Use common words when they are precise enough.

- `use`, not `utilize`
- `help`, not `facilitate`
- `do`, not `implement` when no code is involved

### RULE-07 - State Positive Requirements Directly

Prefer direct requirements over negative phrasing.

Bad:

> The agent should not skip verification.

Better:

> The agent must verify the changed files.

### RULE-08 - Match Claims To Evidence

Do not overstate certainty. If the source provides reproduction and verification, say that. If it lacks stack validation, say that too.

Bad:

> This completely fixes all DMA cache issues.

Better:

> This fixes the observed UART DMA RX stale-buffer failure and follows the Cortex-M7 cache maintenance pattern.

### RULE-09 - Use Parallel Structure

Keep list items and joined clauses in the same grammatical form.

Bad:

> The agent can read files, writing files, and file deletion.

Better:

> The agent can read files, write files, and delete files when allowed.

### RULE-10 - Keep Related Words Together

Put modifiers next to the words they modify.

Bad:

> The agent writes the file, after reading the plan, into the target directory.

Better:

> After reading the plan, the agent writes the file into the target directory.

### RULE-11 - Put The Main Point In The Stress Position

End the sentence with the information the reader should remember.

Weak:

> The parser failed because the YAML frontmatter was wrapped in a fenced code block.

Stronger:

> The parser failed because the synthesis wrapped YAML frontmatter in a fenced code block.

### RULE-12 - Preserve Technical Terms

Do not simplify identifiers, APIs, register names, paths, tags, or code symbols.

Examples to preserve:

- `SCB_InvalidateDCache_by_Addr()`
- `workspace/wiki/synthesis/*.md`
- `AP-004`
- `STM32H743ZI`

## Field Rules For Agent Output

### RULE-A - Avoid Grandiose Framing

Do not call routine edits `robust`, `comprehensive`, `world-class`, or `production-grade` unless the evidence justifies it.

### RULE-B - Avoid Decorative Dashes

Use commas, periods, parentheses, or lists instead of em dashes for ordinary punctuation. Keep dashes only when they are part of a technical name or quoted text.

### RULE-C - Vary Sentence Openings

Avoid several consecutive sentences that start with the same word or phrase.

### RULE-D - Do Not Chain Filler Transitions

Avoid `Additionally`, `Furthermore`, `Moreover`, and similar fillers when a list or direct sentence works better.

### RULE-E - Skip Obvious Summary Sentences

Do not end every paragraph with a restatement of what it already said.

### RULE-F - Keep Terminology Consistent

Use one term for one concept. Do not switch between `synthesis note`, `knowledge note`, and `article` unless the distinction matters.

### RULE-G - Use Consistent Heading Case

Use Title Case for harness headings. Preserve existing heading style in source synthesis content unless changing it is required.

### RULE-H - Source Factual Claims

Every factual claim about behavior, versions, tests, or project state must come from the input, repository files, or tool output. If the evidence is missing, mark it as unknown.

### RULE-I - Avoid Casual Abbreviations

Use full forms in formal notes and documentation:

- `configuration`, not `config`, unless referring to a file or field named `config`
- `repository`, not `repo`, unless matching local convention
- `documentation`, not `docs`, unless referring to a path

## Review Checklist

Use this checklist during the style review pass:

```
[ ] RULE-01  Required context is explicit.
[ ] RULE-02  Actor is clear where ownership matters.
[ ] RULE-03  Words are concrete.
[ ] RULE-04  Empty words are removed.
[ ] RULE-05  No cliches or empty marketing terms.
[ ] RULE-06  Plain words replace unnecessary jargon.
[ ] RULE-07  Requirements are direct.
[ ] RULE-08  Claims match evidence.
[ ] RULE-09  Lists use parallel structure.
[ ] RULE-10  Related words stay together.
[ ] RULE-11  Main point lands at the end of key sentences.
[ ] RULE-12  Technical terms are preserved.
[ ] RULE-A   No grandiose framing.
[ ] RULE-B   Dashes are not used as decoration.
[ ] RULE-C   Sentence openings vary.
[ ] RULE-D   Filler transitions are avoided.
[ ] RULE-E   Paragraphs do not end with obvious summaries.
[ ] RULE-F   Terms are consistent.
[ ] RULE-G   Heading case is consistent.
[ ] RULE-H   Factual claims have evidence.
[ ] RULE-I   Casual abbreviations are avoided.
```

## Reporting Format

When reporting style fixes, keep it short:

```
STYLE REVIEW - workspace/wiki/synthesis/2026-05-25-example.md
[RULE-04] Removed filler phrase from the summary.
[RULE-H] Marked HAL version as unknown because the source did not specify it.

Result: 2 issues fixed.
```
