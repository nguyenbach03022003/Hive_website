# Ask_Agent Answer Templates

Use these shapes as defaults. Keep answers concise unless the user asks for detail.

## Direct Lookup

```markdown
[Entity] is [sourced definition or role]. [Source N]

Key details:
- [Sourced detail.] [Source N]
- [Sourced detail.] [Source N]

Known gaps:
- [Only include if relevant.]
```

## Explanation

```markdown
[Short explanation grounded in the read page.] [Source N]

Why it matters:
- [Sourced impact or context.] [Source N]
```

## Comparison

```markdown
| Aspect | [A] | [B] |
|---|---|---|
| [Sourced aspect] | [Fact with citation] | [Fact with citation] |

Bottom line: [Only include a conclusion when the sources support it.]

Known gaps:
- [Missing comparison axis.]
```

## No Result

```markdown
I did not find a matching wiki entry for `[query]`.

Searched:
- `[query 1]`
- `[query 2]`

Missing from the wiki:
- [Specific missing entity or fact.]
```

## Weak Result

```markdown
I found only weak wiki coverage for `[topic]`.

What the wiki does say:
- [Careful, limited claim.] [Source N]

Known gaps:
- [What remains unsupported.]
```
