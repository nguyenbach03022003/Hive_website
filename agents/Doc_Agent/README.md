# DocAgent Harness - v3.0

This directory contains the full harness for DocAgent.
Load the harness into the agent context in the read order below.

---

## Structure and Read Order

```text
harness/
|-- README.md
|-- config.yaml
|-- destination.md
|-- Claude.md
|-- conventions.md
|-- tools.md
|-- CHANGELOG.md
|
|-- docs/
|   |-- stack.md
|   |-- anti-patterns.md
|   `-- gotchas/
|       `-- gotcha-note.md
|
`-- templates/
    |-- bug-note.md
    |-- concept-note.md
    `-- adr-note.md
```

Required read order for DocAgent:
1. `README.md`
2. `config.yaml`
3. `destination.md`
4. `conventions.md`
5. `Claude.md`
6. `docs/anti-patterns.md`
7. The matching note template from `templates/`

`docs/stack.md` and `docs/gotchas/gotcha-note.md` are reference templates for Hive content.
They are not the final runtime instances used during project processing.

---

## Authority Model

```text
config.yaml      -> runtime roots, search paths, output destination, completion message
destination.md   -> task destination, completion contract, handoff boundary
conventions.md   -> structure, frontmatter, callouts, confidence rubric
Claude.md        -> workflow and extraction behavior
templates/       -> note body skeletons
```

If runtime path information appears in multiple places, `config.yaml` wins.
If task-success definitions appear in multiple places, `destination.md` wins.
If structural or formatting rules conflict, `conventions.md` wins.

---

## Runtime Layout Outside the Harness

DocAgent expects the repo to expose these runtime paths through `config.yaml`:

```text
workspace/raw/
`-- YYYY-MM-DD-<slug>.md

agents/
|-- docs/
|   |-- stack.md
|   `-- gotchas/
`-- projects/
    `-- [project-name]/
        `-- stack.md

workspace/wiki/
|-- private/
|   |-- _draft/
|   `-- question_draft/
`-- synthesis/
```

The shared Hive knowledge base lives under root `workspace/wiki/`.
`Mind/workspace/wiki/` remains personal or template-owned and is not the Hive runtime knowledge base.

The output directory is defined only in `config.yaml`.
The agent destination is defined only in `destination.md`.

---

## Maintenance Rules

- Update `config.yaml` when repo roots, search roots, or output paths change.
- Update `destination.md` when DocAgent's deliverable contract or handoff boundary changes.
- Update `Claude.md` when workflow changes.
- Update `conventions.md` when note structure or formatting rules change.
- Update `CHANGELOG.md` for harness-level changes that affect behavior or migration.

---

Harness v3.0 - config-driven runtime layout
