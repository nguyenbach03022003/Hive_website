# Hive_Agent Roadmap

## Current Role

`Hive_Agent` is the coordination layer between:
- accepted knowledge in `workspace/wiki/synthesis/`
- `llm_wiki` ingestion through `workspace/raw/sources` plus optional local API rescan
- downstream website publication through `Bee_Agent`

## Required Responsibilities

1. Accept one reviewed and approved note from `workspace/wiki/synthesis/`.
2. Preserve source provenance and stable tracking identity.
3. Stage the accepted note into `workspace/llm_wiki/raw/sources/hive-web/`.
4. Record ingestion state for the `llm_wiki` runtime.
5. Trigger local rescan when available.
6. Prepare a minimal handoff artifact for `Bee_Agent`.
7. Distinguish verified runtime actions from simulated or pending actions.

## Implementation Backlog

1. Add a real `Hive_Agent` runner or extend `agents/test_agent/runner.py` with a `hive` mode.
2. Define the exact `llm_wiki` project selection rule for HIVE_WEB.
3. Add a real local API client for `GET /projects` and `POST /projects/{id}/sources/rescan`.
4. Add state file naming rules and retention policy.
5. Add tests for accepted-note validation, status transitions, and Bee_Agent handoff generation.
6. Add an end-to-end flow: `PR_Agent PASS -> Hive_Agent -> Bee_Agent`.
7. Add an end-to-end flow: `PR_Agent PASS -> Hive_Agent -> llm_wiki -> Bee_Agent`.

## Open Questions

1. Which concrete `llm_wiki` project should HIVE_WEB target by default?
2. What exact verification signal from `llm_wiki` is strong enough to mark `registered`?
3. What immutable id should be used if filename changes after acceptance?
