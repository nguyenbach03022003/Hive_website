# conventions.md - Hive_Agent Conventions

This file defines how `Hive_Agent` stages accepted notes into `llm_wiki`, records ingestion state, preserves provenance, and prepares handoff data.

---

## 1. Core Principles

- Preserve the accepted note as the source of truth.
- Treat ingestion as `llm_wiki` staging and coordination, not authorship.
- Keep one accepted note mapped to one ingestion result.
- Make handoff to `Bee_Agent` explicit and reproducible.
- State simulation versus verified execution clearly.

---

## 2. Source And Identity Rules

The canonical source for `Hive_Agent` is one file under `workspace/wiki/synthesis/*.md`.

Rules:
- Preserve the repository-relative source path exactly.
- Preserve the accepted frontmatter fields already present in the note.
- Use the note filename stem as the default tracking identity unless the host supplies a stronger immutable id.
- Do not generate a new slug when the accepted filename already exists.
- Stage the note into `workspace/llm_wiki/raw/sources/hive-web/` unless `config.yaml` overrides the subdirectory.

---

## 3. Ingestion Record Rules

Every ingestion record must account for:
- `source_file`
- `tracking_id`
- `status`
- `accepted_note_name`
- `tags`
- `project`
- `chip`
- `database_target`
- `llm_wiki_target`
- `bee_agent_handoff`
- `verification`
- `remaining_risk`

Allowed `status` values:
- `registered`
- `pending-host-sync`
- `simulated`
- `blocked`

Use `registered` only when the host or runtime has actually confirmed registration.
Use `simulated` when the agent can describe the intended result but cannot prove the runtime action happened.
Use `pending-host-sync` when the file has been staged into `llm_wiki` but the rescan or ingest step has not been confirmed.

---

## 4. Handoff Rules

The `Bee_Agent` handoff must be minimal and sufficient.

It must include:
- the accepted source path
- the publishing intent
- any ingestion state relevant to downstream publishing
- the `llm_wiki` project or ingest target used
- any host-side command or sync step still required

It must not include:
- a second technical review
- unrelated repository suggestions
- direct website edits authored by `Hive_Agent`

---

## 5. Output Rules

When `Hive_Agent` writes artifacts, prefer:
1. ingestion record
2. handoff manifest
3. state/log snapshot
4. accepted-note copy into `workspace/llm_wiki/raw/sources/...` when the host permits repository writes there

Do not:
- rewrite the accepted note unless the workflow explicitly calls for normalization
- write directly into the generated `workspace/llm_wiki/wiki/` layer
- emit website HTML or CSS
- mutate unrelated wiki or report files

---

## 6. Verification Rules

`Hive_Agent` is complete only when it can account for:
- which accepted note it processed
- whether ingestion was confirmed, simulated, pending, or blocked
- what handoff was prepared for `Bee_Agent`
- what verification was performed
- what remaining risk exists
