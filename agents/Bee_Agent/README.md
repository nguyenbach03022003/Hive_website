# CodingAgent Harness - v3.0

This directory contains the full harness for CodingAgent.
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
|   |-- workflow.md
|   `-- anti-patterns.md
|
`-- templates/
    `-- knowledge-update.md
```

Required read order for CodingAgent:
1. `README.md`
2. `config.yaml`
3. `destination.md`
4. `conventions.md`
5. `Claude.md`
6. `docs/workflow.md`
7. `docs/anti-patterns.md`
8. `templates/knowledge-update.md`

Legacy files such as `AGENT.md`, `STYLE.md`, `STYLE-RULES.md`, `WORKFLOW.md`, `TOOLS.md`, and `EXAMPLES.md`
remain in the directory for compatibility during migration, but the harness should prefer the files above.

---

## Authority Model

```text
config.yaml      -> runtime roots, publishing paths, tool protocol, completion message
destination.md   -> task destination, completion contract, handoff boundary
conventions.md   -> repository discovery rules, output rules, prose rules
Claude.md        -> workflow and execution behavior
templates/       -> task skeletons and expected output shape
```

If runtime path information appears in multiple places, `config.yaml` wins.
If task-success definitions appear in multiple places, `destination.md` wins.
If structural or formatting rules conflict, `conventions.md` wins.

---

## Runtime Layout Outside the Harness

CodingAgent expects the repository to expose these runtime paths through `config.yaml`:

```text
workspace/wiki/
`-- synthesis/
    `-- YYYY-MM-DD-<slug>.md

workspace/llm_wiki/projects/hive-web/
`-- wiki/
    |-- sources/
    |-- concepts/
    `-- entities/

apps/website/
|-- index.html
|-- styles.css
|-- app.js
|-- server.mjs
|-- build-pages.mjs
`-- knowledge/
    `-- <slug>/
        `-- index.html

MySQL knowledge_items
```

For HIVE_WEB, the default publishing flow is:

```text
Hive_Agent accepted synthesis note
    -> llm_wiki published page
    -> MySQL knowledge_items
      -> apps/website/knowledge/<slug>/index.html
```

The source of truth for website publishing is the page already ingested under `workspace/llm_wiki/projects/hive-web/wiki/` when one exists.
Bee_Agent should prefer that `llm_wiki` page over the raw handoff body, preserve its live `[[wikilinks]]`, publish the source page together with its `related` pages and linked pages that already exist in `llm_wiki`, then build generated pages from the database.

CodingAgent is expected to run as a closed-loop publishing worker.
The host should not stop after the first emitted file write.
It should apply safe writes, attempt the existing publish path when relevant, verify the resulting files, and return an execution report to the user.

---

## Maintenance Rules

- Update `config.yaml` when repository roots, search roots, or output paths change.
- Update `destination.md` when CodingAgent's deliverable contract or handoff boundary changes.
- Update `Claude.md` when execution workflow changes.
- Update `conventions.md` when repository-reading or formatting rules change.
- Update `CHANGELOG.md` for harness-level changes that affect behavior or migration.

---

Harness v3.0 - config-driven runtime layout aligned with DocAgent
