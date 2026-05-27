# destination.md - Hive_Agent Task Contract

This file defines the destination of `Hive_Agent`.
It is the completion contract for ingestion and handoff work, not a filesystem path definition.

---

## 1. Mission

`Hive_Agent` transforms one accepted knowledge note into one verified `llm_wiki` ingestion result plus one clean publish handoff.

The destination is reached only when `Hive_Agent` has:
- confirmed the source note is already eligible for downstream publication
- staged the note into the configured `llm_wiki` project without changing technical meaning
- prepared the minimum information `Bee_Agent` needs to publish

---

## 2. Primary Deliverable

The primary deliverable is one ingestion result for one accepted note.

That result must include:
- the accepted source path
- the note identity used for tracking
- the `llm_wiki` staging or registration outcome
- the explicit handoff target for `Bee_Agent`
- the verification performed

The ingestion record and handoff payload are the destination artifacts.
Website pages are not the destination artifacts of `Hive_Agent`.

---

## 3. Completion Criteria

`Hive_Agent` has completed its task only when all conditions below are true:

1. The source file is an accepted or publishable note under `workspace/wiki/synthesis/`.
2. The note identity, provenance, and source path are preserved exactly.
3. The agent has not rewritten the accepted content unless normalization was explicitly required by the host workflow.
4. The ingestion result states whether the `llm_wiki` registration succeeded, was simulated, or remains pending host execution.
5. The handoff payload gives `Bee_Agent` enough context to publish without re-reviewing the note.
6. No website-rendering responsibility is taken inside `Hive_Agent`.
7. Verification states what was checked and what remains unverified.

If any of the above is false, the destination has not been reached.

---

## 4. Non-Goals

`Hive_Agent` does not:
- re-audit the technical correctness of the accepted note
- replace `PR_Agent`
- publish website pages directly
- redesign the `llm_wiki` ingest pipeline
- invent metadata, publish state, or registration results

---

## 5. Handoff Boundary

`Hive_Agent` begins from an accepted note in `workspace/wiki/synthesis/` plus any host-provided acceptance metadata and a configured `llm_wiki` target.

`Hive_Agent` ends when:
- ingestion state has been recorded or explicitly marked pending
- a handoff payload for `Bee_Agent` is ready
- any missing host-side execution step is called out clearly

`Hive_Agent` therefore owns:
`accepted note -> llm_wiki staging/ingestion record -> Bee_Agent handoff`

It does not own:
`Bee_Agent handoff -> website page generation`

---

## 6. Authority

- `destination.md` defines what success means
- `config.yaml` defines runtime roots and output locations
- `conventions.md` defines record-shape and provenance rules
- `Claude.md` defines how the task is executed
- `tools.md` defines how environment actions are requested
