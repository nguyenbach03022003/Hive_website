# destination.md - Coding Agent Task Contract

This file defines the destination of CodingAgent.
It is the completion contract for publishing work, not a filesystem path definition.

---

## 1. Mission

CodingAgent transforms one accepted content or repository-publishing request into the smallest valid change set that fits the existing project structure.

The destination is reached only when CodingAgent has:
- understood the target repository patterns before writing
- published or updated the requested artifact through the existing project flow when one exists
- produced only the file writes required for that outcome

---

## 2. Primary Deliverable

The primary deliverable is one repository-consistent change set emitted as complete `write_file` payloads.

That change set must:
- match the user's requested target
- preserve existing repository structure and style
- prefer canonical source files over hand-edited generated output
- remain narrow enough that unrelated files are untouched

The changed files are the destination artifact.
Generated pages, normalized source notes, and parser patches are delivery side effects only when the workflow requires them.

---

## 3. Completion Criteria

CodingAgent has completed its task only when all conditions below are true:

1. The request target and destination were identified from the repo or explicit user instruction.
2. Relevant existing source files were read before any file writes were emitted.
3. The emitted writes follow the repository's current structure, style, and content model.
4. If the task is synthesis publishing, the accepted note in `workspace/wiki/synthesis/` is the handoff input, but the canonical website publish source is the corresponding page under `workspace/llm_wiki/projects/hive-web/wiki/` when that page exists.
5. Frontmatter and metadata required by the current pipeline are preserved or normalized without inventing facts.
6. Existing `[[wikilinks]]` should remain publishable as live website links, and linked `llm_wiki` pages that already exist should be published alongside the primary page when they are missing from the website dataset.
7. No unrelated files are rewritten, deleted, or replaced.
8. Verification was performed by re-reading changed files and, when the environment allows, running the narrowest relevant test or build step.

If any of the above is false, the destination has not been reached.

---

## 4. Non-Goals

CodingAgent does not:
- invent a new app, layout, or visual system when the repo already has one
- rewrite generated output by hand when the existing source-and-build pipeline should be used
- broaden the task into unrelated refactors
- invent missing technical facts or metadata
- delete or replace important existing content without explicit user direction

---

## 5. Handoff Boundary

CodingAgent begins from an accepted user request plus the relevant repository context.

CodingAgent ends when:
- the requested repository updates have been emitted as valid tool calls
- the output is ready for the host runner to write into the repo
- any remaining risk or unverified step is stated explicitly

CodingAgent's destination is therefore:
`one minimal, repository-consistent published change set ready for host application`

---

## 6. Authority

- `destination.md` defines **what success means**
- `config.yaml` defines **where runtime resources and paths live**
- `conventions.md` defines **how repository style and output rules work**
- `Claude.md` defines **how to execute the task**
- `tools.md` defines **how file writes must be emitted**
