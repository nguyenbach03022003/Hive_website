# PR Agent Changelog

All notable changes to the PR Agent's rules, prompts, and workflows will be documented in this file.

## [3.1.0] - 2026-05-27
### Added
- Added `patch_current_draft`, a line-based PR Agent tool for localized draft edits without resending the full file.

### Changed
- Runner now validates and applies `replace_lines`, `delete_lines`, `insert_before_line`, and `insert_after_line` edits against the current draft.
- PR Agent instructions now prefer patch-based draft edits for small targeted changes to reduce token usage.

## [3.0.0] - 2026-05-25
### Added
- Added `config.yaml` as the single source of truth for PR Agent runtime paths.
- Added `destination.md` as the single source of truth for review completion criteria and handoff boundaries.
- Added `Claude.md` as the main Claude-compatible PR Agent operating instructions.

### Changed
- Reorganized the harness around explicit authority layers: config, destination, rules, workflow, output template.
- Standardized the canonical output destination to `workspace/wiki/synthesis/`.
- Updated operator documentation to treat `README.md` as non-prompt, human-facing documentation.

### Removed
- Removed `Gemini.md` as the primary operating-instructions file in favor of `Claude.md`.

## [2.1.0] - 2026-05-22
### Added
- Added `tools.md` with direct file tools for PR Agent: `write_current_draft`, `write_question_file`, and `write_finalized_note`.
- Runner now parses fenced `pr_agent_tool` JSON blocks and executes them against safe derived paths.

### Changed
- PR Agent now owns file-write intent through explicit tool calls; runner acts as executor/support with guardrails.
- PR Agent must not emit `CLARIFY` with "No new questions needed"; if integration resolves all blockers, it must move to `PASS`.
- Legacy runner fallback now skips question-file writes when `CLARIFY` contains no real question blocks.
- Legacy runner fallback strips wrapping markdown fences from `## Revised Draft` and `## Finalized Draft` before writing files.

## [2.0.5] - 2026-05-22
### Changed
- Re-scoped runner responsibilities: PR Agent owns draft revision and question generation; runner no longer generates placeholder-specific question blocks.
- Runner still refuses to publish PASS output with unresolved `[Needs completion]` placeholders, but it does not render replacement questions for the agent.

## [2.0.4] - 2026-05-22
### Fixed
- PR Agent must not PASS any draft or finalized draft that still contains `[Needs completion]`.
- Runner refuses to write PASS output to `workspace/wiki/synthesis/` when unresolved placeholders remain and creates targeted clarification questions instead.
- Runner syncs answered placeholder questions back into the exact draft source lines before the next audit.
- Runner deduplicates model-generated placeholder questions such as `(Open question)` against its own placeholder questions.
- Runner can sync placeholder answers even when older question blocks do not include a `Source line` comment.
- Question extraction now stops before action items/finalized draft sections so generated `question_draft` files do not accidentally include full draft content.

## [2.0.3] - 2026-05-22
### Fixed
- Runner now syncs answered interview Q/A blocks into the draft under `## PR Agent Interview Evidence` before the next PR audit.
- Runner now filters newly generated question blocks that duplicate questions already answered in the linked `question_draft`.
- PR Agent rules now treat `## PR Agent Interview Evidence` as synced linked-answer evidence and forbid asking the same answered question again.

## [2.0.2] - 2026-05-22
### Changed
- Removed `README.md` from the PR Agent system prompt context; it is now documented as human/operator-only.
- Updated `README.md` to list only prompt-relevant files in the PR Agent context order.

## [2.0.1] - 2026-05-22
### Changed
- `runner.py` now loads `README.md` before the PR Agent operating instructions and includes `CHANGELOG.md` as reference-only context.
- Standardized the draft directory reference to `workspace/wiki/private/_draft/`.
- Standardized interview file wording to `workspace/wiki/private/question_draft/[draft-filename]-questions.md`.
- Clarified that PR Agent performs an evidence-bound internal audit, not external technical verification.

## [2.0.0] - 2026-05-22
### Added
- Complete PR Agent harness with `README.md`.
- `templates/questions-template.md` for standardizing the technical interview format.

### Changed
- Removed emojis from system prompts (`Gemini.md`) and checklists (`checklist.md`) for better agent text-parsing compatibility.
- Removed `design-note` from valid types in `rules.md` (migrated to `adr` per Hive conventions).
