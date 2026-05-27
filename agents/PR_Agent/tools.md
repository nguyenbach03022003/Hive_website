# PR Agent Tools

These tools are the only filesystem actions PR Agent may request. The runner executes them after the model returns a review report.

PR Agent owns the decision to revise drafts, create interview files, and finalize notes. The runner only validates and executes requested tool calls.

## Tool Call Syntax

Emit each tool call as a fenced block:

```pr_agent_tool
{
  "tool": "tool_name",
  "content": "full file content"
}
```

Rules:
- Use valid JSON only.
- Use one fenced block per tool call.
- Do not include filesystem paths. The runner resolves safe target paths from the current draft.
- Default to `patch_current_draft` for any localized revision.
- Use `write_current_draft` only when the draft needs broad restructuring, many unrelated changes, or a reliable patch would be impractical.
- Do not send the full draft back just to update a small number of lines.

## write_current_draft

Writes the revised draft back to the current file in `workspace/wiki/private/_draft/`.

Use when:
- Prior `question_draft` answers have been integrated and the resulting revision is too broad for a practical patch.
- The draft needs large-scale restructuring before asking remaining questions.

Required payload:

```json
{
  "tool": "write_current_draft",
  "content": "full revised draft markdown"
}
```

Constraints:
- `content` must be the complete draft.
- Do not invent facts while revising.
- Do not change `author` unless supported by the current draft or linked question answers.

## patch_current_draft

Applies localized line-based edits to the current draft without resending the whole file.

Use when:
- Only a few lines need to change.
- You are integrating answers into known sections.
- You want to save tokens and avoid rewriting unchanged content.
- The draft update is narrow enough that exact line-targeted edits are practical.

Required payload:

```json
{
  "tool": "patch_current_draft",
  "edits": [
    {
      "action": "replace_lines",
      "start_line": 12,
      "end_line": 14,
      "expected": "old line 12\nold line 13\nold line 14",
      "content": "new replacement lines"
    },
    {
      "action": "insert_after_line",
      "line": 21,
      "expected": "## Environment",
      "content": "- Firmware: v1.2.3"
    },
    {
      "action": "delete_lines",
      "start_line": 30,
      "end_line": 30,
      "expected": "[Needs completion]"
    }
  ]
}
```

Supported actions:
- `replace_lines`
- `delete_lines`
- `insert_before_line`
- `insert_after_line`

Constraints:
- Line numbers are 1-based.
- Provide edits in the exact order they should be applied.
- Include `expected` whenever possible so the runner can verify the target context before patching.
- `replace_lines`, `insert_before_line`, and `insert_after_line` require string `content`.
- `delete_lines` does not use `content`.
- Do not use this tool to invent facts or unsupported `author` changes.

## write_question_file

Writes the interview file to `workspace/wiki/private/question_draft/[draft-filename]-questions.md`.

Use when:
- Verdict is `CLARIFY`.
- Blocking facts are missing.
- A previous answer was insufficient and requires a narrower follow-up.

Required payload:

```json
{
  "tool": "write_question_file",
  "content": "full question file markdown"
}
```

Constraints:
- Include only remaining blocking questions.
- Do not include the full draft in the question file.
- Do not repeat questions already answered unless the previous answer is internally inconsistent or insufficient.

## write_finalized_note

Writes the canonical note to `workspace/wiki/synthesis/[draft-filename].md`.

Use when:
- Verdict is `PASS`.
- The full final note contains no `[Needs completion]`.
- The note is grounded only in the current draft and linked question answers.

Required payload:

```json
{
  "tool": "write_finalized_note",
  "content": "full finalized canonical markdown"
}
```

Runner guardrails:
- Refuses to write if `content` contains `[Needs completion]`.
- Refuses unsupported `author` changes.
- Writes only to the derived `workspace/wiki/synthesis/[draft-filename].md` path.
