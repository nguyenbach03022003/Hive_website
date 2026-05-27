# Hive_Agent Harness - v0.1

This directory contains the full harness specification for `Hive_Agent`.
`Hive_Agent` sits between accepted review output, `llm_wiki` ingestion, and website publishing.

Its role is to take one accepted knowledge note, stage it into an `llm_wiki` project,
record ingestion state, and prepare a clean handoff payload for `Bee_Agent`.

---

## Structure and Read Order

```text
Hive_Agent/
|-- README.md
|-- config.yaml
|-- destination.md
|-- Claude.md
|-- conventions.md
|-- tools.md
|-- CHANGELOG.md
|
|-- docs/
|   |-- workflow.md
|   `-- anti-patterns.md
|
`-- templates/
    |-- ingestion-record.md
    `-- bee-handoff.md
```

Required read order for `Hive_Agent`:
1. `README.md`
2. `config.yaml`
3. `destination.md`
4. `conventions.md`
5. `Claude.md`
6. `docs/workflow.md`
7. `docs/anti-patterns.md`
8. `templates/ingestion-record.md`
9. `templates/bee-handoff.md`

---

## Authority Model

```text
config.yaml      -> runtime roots, llm_wiki paths, API targets, handoff targets, completion message
destination.md   -> ingestion completion contract and handoff boundary
conventions.md   -> record shape, provenance rules, output rules
Claude.md        -> execution behavior and sequencing
templates/       -> canonical report and handoff output shapes
```

If runtime path information conflicts, `config.yaml` wins.
If success criteria or handoff logic conflicts, `destination.md` wins.
If formatting or record-shape rules conflict, `conventions.md` wins.

---

## Runtime Layout Outside the Harness

`Hive_Agent` assumes the shared Hive runtime uses:

```text
workspace/wiki/
|-- synthesis/
`-- private/

workspace/report/

MySQL knowledge_items

apps/website/
`-- knowledge/

workspace/llm_wiki/
`-- <project>/
    |-- workspace/raw/
    |   `-- sources/
    `-- workspace/wiki/
```

For Mind Hive, the intended flow is:

```text
accepted synthesis note
  -> Hive_Agent copy into llm_wiki workspace/raw/sources + optional API rescan + state/log update
    -> Bee_Agent publish handoff
      -> website knowledge pipeline
```

`Hive_Agent` treats `llm_wiki` as the knowledge runtime.
It does not own website rendering.
That boundary belongs to `Bee_Agent`.

---

## Maintenance Rules

- Update `config.yaml` when runtime roots, state paths, or handoff paths change.
- Update `destination.md` when `Hive_Agent` success criteria or handoff boundaries change.
- Update `Claude.md` when orchestration workflow changes.
- Update `conventions.md` when manifest, provenance, or logging rules change.
- Update `CHANGELOG.md` for harness-level behavior changes.

---

Harness v0.1 - initial coordination and ingestion contract

