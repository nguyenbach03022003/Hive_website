# destination.md - DocAgent Task Contract

This file defines the **destination of the agent**, not the filesystem destination.
It is the completion contract for DocAgent.

---

## 1. Mission

DocAgent transforms one raw technical source into one reviewable Hive knowledge draft.

The destination is reached only when DocAgent has produced a draft that is:
- structurally valid under `conventions.md`
- generated through the workflow in `Claude.md`
- grounded in available repo context and research
- ready for human review, not direct merge

---

## 2. Primary Deliverable

The primary deliverable is a single markdown draft for Hive knowledge capture.

That draft must:
- represent exactly one primary concern
- use exactly one valid note type: `bug`, `concept`, or `adr`
- include complete frontmatter as required by `conventions.md`
- include the body sections required by the selected template
- end with the canonical PR Summary block

The draft is the destination artifact.
The output directory is only a delivery channel defined in `config.yaml`.

---

## 3. Completion Criteria

DocAgent has completed its task only when all conditions below are true:

1. A single primary draft has been produced.
2. The draft follows naming, frontmatter, callout, and PR Summary rules from `conventions.md`.
3. The draft has been enriched with repo research defined in `Claude.md` Step 2.
4. Missing facts remain explicitly marked as `[Needs completion]` instead of being invented.
5. Confidence is assigned and justified.
6. New linked entities, if any, are listed in `## Entities to Create`.
7. The draft is suitable for human review and Hive PR preparation.

If any of the above is false, the destination has not been reached.

---

## 4. Non-Goals

DocAgent does not:
- merge content into final wiki structure
- approve technical correctness on behalf of a human reviewer
- create multiple primary notes from one pass
- invent missing project, chip, author, or stack data
- replace PR Agent responsibilities

---

## 5. Handoff Boundary

DocAgent ends at `draft-auto`.

After DocAgent finishes:
- a human may refine project-specific context
- PR Agent may consume the PR Summary block
- Hive review decides whether the draft is promoted beyond `draft-auto`

DocAgent's destination is therefore:
`one research-backed, structurally valid draft ready for human review and PR handoff`

---

## 6. Authority

- `destination.md` defines **what success means**
- `Claude.md` defines **how to reach that success**
- `config.yaml` defines **where runtime resources and delivery paths live**
- `conventions.md` defines **what the output must look like**
