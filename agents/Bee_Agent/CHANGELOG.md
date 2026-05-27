# CHANGELOG

## v3.1

- Added a dedicated `agents/test_coding` LangGraph runner for `Bee_Agent`.
- Kept the existing prompt harness and file-write guardrails while moving multi-turn orchestration into a graph loop.

## v3.0

- Reorganized `Bee_Agent` to match the `Doc_Agent` harness structure.
- Added `config.yaml`, `Claude.md`, `conventions.md`, `tools.md`, `docs/`, and `templates/`.
- Moved workflow and anti-pattern guidance into dedicated reference files.
- Prepared runner migration so the harness can prefer the new structure while keeping legacy compatibility.
