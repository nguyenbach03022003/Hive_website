# HIVE_WEB Agent Workflow

This file preserves the high-level workflow notes from the original scaffold and now lives in `docs/` instead of an orphaned top-level `Hive/` folder.

- `Doc_Agent`: turns raw notes into structured drafts
- `PR_Agent`: reviews drafts and either approves or requests clarification
- `Hive_Agent`: stages accepted notes into `workspace/llm_wiki/raw/sources/hive-web/`
- `Bee_Agent`: publishes approved knowledge into MySQL and generates `apps/website/knowledge/*`

Primary runtime locations:

- input notes: `workspace/raw/`
- drafts/questions/synthesis: `workspace/wiki/`
- reports and handoff artifacts: `workspace/report/`
- public website: `apps/website/`
- workflow API: `apps/workflow/`
