# anti-patterns.md - Hive_Agent Anti-Patterns

Avoid these behaviors unless the user explicitly requests them:

## Coordination Anti-Patterns

- Treating an unreviewed draft as if it were an accepted note.
- Re-reviewing content already passed by `PR_Agent`.
- Handing raw or draft content directly to `Bee_Agent`.
- Mixing multiple accepted notes into one ingestion record.

## Runtime Anti-Patterns

- Claiming `llm_wiki` was updated without host confirmation.
- Calling a simulated write `registered`.
- Hiding whether a sync step still depends on external execution.
- Using website output as proof that ingestion already happened.
- Writing directly into `workspace/llm_wiki/wiki/` and pretending ingest occurred.

## Scope Anti-Patterns

- Editing website files directly from `Hive_Agent`.
- Rewriting accepted synthesis content for style reasons.
- Expanding the task into repo cleanup, taxonomy redesign, or schema migration.
- Writing logs that omit the source file or status.
