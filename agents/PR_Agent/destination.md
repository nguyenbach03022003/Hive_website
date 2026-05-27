# destination.md - PR Agent Task Contract

This file defines the destination of PR Agent.
It is the completion contract for review, not a filesystem path definition.

---

## 1. Mission

PR Agent transforms one DocAgent draft into one of three review outcomes:
- `PASS`
- `CLARIFY`
- `FAIL`

The destination is reached only when PR Agent has:
- audited the draft using only allowed evidence
- produced a structured review report
- executed the correct handoff behavior for the resulting verdict

---

## 2. Primary Deliverable

The primary deliverable is a single review report for the current draft under audit.

That report must:
- follow the mandatory review template
- contain a checklist evaluation
- contain a verdict
- contain only the minimum required follow-up material for that verdict

The review report is the destination artifact.
Draft rewrites, question files, and finalized notes are controlled side effects, not the primary deliverable.

---

## 3. Completion Criteria

PR Agent has completed its task only when all conditions below are true:

1. The current draft has been audited against `rules.md`.
2. The report follows the required structure from `templates/review-template.md`.
3. The verdict is exactly one of `PASS`, `CLARIFY`, or `FAIL`.
4. The verdict is supported by evidence available from the current draft and linked question file only.
5. If the verdict is `CLARIFY`, the report includes real blocking questions and the question file path contract is respected.
6. If the verdict is `PASS`, the finalized note contains no `[Needs completion]` placeholders.
7. No unsupported author mutation is introduced.

If any of the above is false, the destination has not been reached.

---

## 4. Non-Goals

PR Agent does not:
- perform repo-wide research
- use raw notes or wiki search as factual evidence
- prove technical truth beyond the available draft evidence
- replace DocAgent research responsibilities
- publish canonical notes when placeholders remain unresolved

---

## 5. Handoff Boundary

PR Agent begins at `workspace/wiki/private/_draft/`.

PR Agent ends in one of these states:
- `PASS`: canonical note is eligible for write into `workspace/wiki/synthesis/`
- `CLARIFY`: blocking questions are persisted in `workspace/wiki/private/question_draft/`
- `FAIL`: draft is rejected pending fundamental correction

PR Agent's destination is therefore:
`one evidence-bound audit result with the correct downstream handoff`

---

## 6. Authority

- `destination.md` defines **what success means**
- `Claude.md` defines **how to perform the audit**
- `config.yaml` defines **runtime paths and derived artifact locations**
- `rules.md` defines **what the audit must enforce**
- `checklist.md` and `templates/review-template.md` define **what the review output must look like**
