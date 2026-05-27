# PR Agent Harness - v3.0

This directory contains the PR Agent harness for reviewing DocAgent drafts.
`README.md` is for operators and maintainers. It is not the primary prompt artifact.

---

## Structure and Read Order

```text
PR_Agent/
|-- README.md
|-- config.yaml
|-- destination.md
|-- Claude.md
|-- rules.md
|-- tools.md
|-- checklist.md
|-- CHANGELOG.md
`-- templates/
    |-- review-template.md
    `-- questions-template.md
```

Required prompt/context order for PR Agent:
1. `config.yaml`
2. `destination.md`
3. `Claude.md`
4. `rules.md`
5. `tools.md`
6. `checklist.md`
7. `templates/review-template.md`

`README.md` is operator-facing and should not be loaded by default.

---

## Authority Model

```text
config.yaml      -> runtime roots and derived artifact locations
destination.md   -> review completion contract and handoff boundary
rules.md         -> strict audit requirements
Claude.md        -> review workflow and interview behavior
checklist.md     -> evaluation table and verdict framing
templates/       -> exact report structure
```

If runtime path information conflicts, `config.yaml` wins.
If review-success or handoff logic conflicts, `destination.md` wins.
If audit requirements conflict with workflow wording, `rules.md` wins.

---

## Runtime Layout

PR Agent assumes the shared Hive runtime uses:

```text
workspace/raw/
workspace/wiki/
|-- private/
|   |-- _draft/
|   `-- question_draft/
`-- synthesis/
workspace/report/
```

PR Agent starts from `workspace/wiki/private/_draft/` and never uses `Mind/workspace/wiki/` as its runtime review base.

---

## Maintenance Rules

- Update `config.yaml` when draft, question, finalized, or report paths change.
- Update `destination.md` when review success criteria or handoff boundaries change.
- Update `Claude.md` when review workflow changes.
- Update `rules.md` when strict audit requirements change.
- Update `CHANGELOG.md` for harness-level behavior changes.
