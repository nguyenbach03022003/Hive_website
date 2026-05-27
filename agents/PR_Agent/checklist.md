# PR Agent - Submission Checklist

Use this checklist to generate your review output.

| Category | Requirement | Pass/Fail |
|---|---|---|
| **Structure** | Correct Filename (ISO-8601) | |
| **Structure** | Mandatory Frontmatter (Status: review) | |
| **Consistency** | Claims are internally consistent within the draft | |
| **Evidence** | Claims are supported by draft or linked answers | |
| **Logic** | Root Cause explains "Why" based on available evidence | |
| **Integration** | Linked answers were incorporated where applicable | |
| **Interview** | Interview File Checked/Incorporated | |
| **Scope** | No claims sourced from outside draft and question file | |
| **Completion** | No `[Needs completion]` placeholders remain | |

## Verdict Template
At the end of every `/review`, output:

**Verdict:** [PASS | FAIL | CLARIFY]
**Primary Auditor:** PR Agent (Claude)

### Auditor's Inquiry (The Interview)
- Ask no questions if nothing blocks the verdict.
- If questions are needed, ask only the minimum blocking questions.
- Prefer Yes/No questions.
- Use an open question only when the missing item is an exact fact that cannot be checked as Yes/No.

**Action for Author:**
- [ ] ...
