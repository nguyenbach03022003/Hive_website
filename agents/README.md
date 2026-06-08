# HIVE_WEB Agent Harness

This directory contains the local HIVE_WEB agent harness.
Each agent owns one narrow stage of the knowledge workflow and keeps its runtime rules in its own directory.

This is not the Claude Code `.claude/agents/` format.
It is the project-local agent contract used by the HIVE_WEB runtime.

## Team Map

| Agent | Role | Primary Output |
|---|---|---|
| `Doc_Agent` | Convert raw notes into dense draft knowledge assets | draft notes under the configured draft path |
| `PR_Agent` | Review drafts for evidence, structure, and unresolved placeholders | PASS, CLARIFY, or FAIL review output |
| `Hive_Agent` | Stage accepted notes into the `llm_wiki` ingestion path | ingestion record and Bee_Agent handoff |
| `Bee_Agent` | Publish accepted knowledge into the website pipeline | smallest valid website repository change |
| `Ask_Agent` | Answer questions from local `llm_wiki` sources | cited answer or explicit source-gap report |

## Default Flow

```text
raw note
  -> Doc_Agent
  -> PR_Agent
  -> Hive_Agent
  -> Bee_Agent
  -> Ask_Agent
```

`Ask_Agent` is usually the final retrieval surface.
It should not repair missing knowledge by itself; it should identify the gap and point to the responsible upstream agent.

## Directory Contract

Each mature agent should provide:

- `Claude.md` for operating instructions
- `config.yaml` for runtime paths and limits
- `tools.md` when host tools are available
- `README.md` for role and boundaries
- `docs/workflow.md` for extended workflow detail
- `docs/anti-patterns.md` for common failure modes
- `templates/` for repeatable output shapes, when useful

Small agents may omit optional docs only when the operating contract remains obvious.

## Ownership Boundaries

- Do not make one agent silently perform another agent's stage.
- Do not treat generated website output as canonical source unless the agent contract says so.
- Do not claim runtime success unless the owning agent or host verified it.
- Do not use Ask_Agent answers as canonical knowledge; they are sourced retrieval responses.
