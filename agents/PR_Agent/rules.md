# PR Agent - Detailed Review Rules (Enhanced)

## 0. Truthfulness Constraints
- Never invent or assume missing technical facts.
- Never convert a missing fact into a claimed fact.
- If a field is absent, say it is absent.
- If evidence is incomplete, say evidence is incomplete.
- A draft or finalized draft with any `[Needs completion]` placeholder MUST NOT receive PASS.
- Use only the current draft and linked `question_draft` answers as evidence.
- If the draft contains `## PR Agent Interview Evidence`, treat it as synced evidence from the linked `question_draft`.
- Do not rely on `workspace/raw/`, `workspace/wiki/`, `agents/docs/`, stack files, gotchas, anti-pattern databases, or repo search to establish facts during PR review.
- Only request author input for facts that materially block PASS.
- Never introduce a new `author` value unless the exact name already exists in the available evidence.
- Treat the review as an internal consistency and evidence sufficiency audit. Do not present a PASS verdict as independent proof that the technical root cause is externally true.

## 1. Structural Requirements (Strict)
- **File Name:** Must be `YYYY-MM-DD-kebab-case.md`.
- **Frontmatter:**
    - `type`: Must be one of [bug, adr, concept].
    - `status`: Must be `review`.
    - `author`: Must match a known engineer name (not "DocAgent").
    - `sources`: Must contain at least one `[[wikilink]]` source entry in the draft. Validate only the draft format, not the external target.
    - `project: shared` and `chip: cross-platform` are valid values for intentionally cross-project concept notes.
- **Author Clarification Rule:** If `author` is missing or set to a placeholder such as `[Needs completion]`, ask for the exact human name as an open question. A `Yes/No` answer is not sufficient to resolve author identity.
- **Placeholder Rule:** Every `[Needs completion]` placeholder is a blocking gap. Ask a focused open question for each placeholder, using the field or section label as context.

## 2. Internal Validation
- **Draft Consistency:** Check whether technical claims inside the draft are internally consistent.
- **Answer Integration:** If linked question answers exist, verify that they resolve the previously missing facts and are reflected in the revised draft.
- **Unsupported Claims:** If a claim cannot be supported by the draft or linked answers, mark it unsupported instead of consulting external repo context.

## 2.5 Draft Update Strategy
- Default to `patch_current_draft` for draft revisions when the changes are localized or tied to known line ranges.
- Use `write_current_draft` only when the revision requires broad restructuring, many unrelated edits across the file, or patch coordinates cannot be stated reliably.
- Do not rewrite the full draft just to integrate a small number of answered placeholders or narrow textual fixes.

## 3. Clarification Logic
- Ask only the smallest necessary question to resolve facts that are missing from the draft and linked answers.
- Ask enough questions to resolve all `[Needs completion]` placeholders. Do not leave placeholders unasked merely to keep the question count low.
- Do not use `CLARIFY` when no new question is needed. If linked answers already resolve all blockers, integrate them and return `PASS`.
- Do not expand scope beyond the current draft under review.
- Do not ask to reconfirm concrete values already present in the draft or linked answers.
- Do not ask to reconfirm fields that are already compliant.
- If a linked answer already resolves a prior question, integrate it instead of repeating the same question.
- If `## PR Agent Interview Evidence` already contains a concrete answer, do not repeat the same question.

## 4. Interview File Standard (Mandatory)
- **Location:** `workspace/wiki/private/question_draft/`.
- **File Name:** `[original-filename]-questions.md`.
- **Structure:**
    - Header: `# Technical Interview: [Draft Name]`.
    - Section: `## Auditor's Questions` (PR Agent writes here).
    - Section: `## Author's Answers` (User writes here).
- **Question Style:** Prefer Yes/No questions. Use open questions only when the missing information cannot be reduced to binary compliance.
- **Question Count:** Ask only the minimum blocking questions, normally no more than 3.
- **Persistence:** Do not delete this file until the draft becomes **Canonical**. It serves as the paper trail for technical verification.
