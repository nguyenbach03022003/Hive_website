# Ask_Agent Anti-Patterns

Avoid these patterns during retrieval and answering.

## Answering From Memory

Bad:

```text
QTRM64 is probably a motor controller because the name looks like one.
```

Why it fails:
Ask_Agent can only answer from `llm_wiki` tool results.

Correct:

```text
I did not find a matching wiki entry for `QTRM64`, so I cannot identify it from the local knowledge base.
```

## Citing Search Results Without Reading

Bad:

```text
The search result title matches, so the detailed claim is confirmed.
```

Why it fails:
Search excerpts are discovery signals. Detailed claims require `read_llm_wiki_page` when a page is available.

## Over-Broad First Query

Bad:

```text
embedded systems clock problems in all projects
```

Why it fails:
Broad queries hide exact entity matches and make source ranking unreliable.

Correct:

```text
STM32H7 clock
RCC_CFGR
project-name clock
```

## Forced Comparison

Bad:

```text
X is better than Y.
```

Why it fails:
The wiki may document facts without documenting a decision criterion.

Correct:

```text
The wiki documents X's clock behavior and Y's peripheral setup, but it does not provide a shared criterion for choosing between them.
```

## Silent Source Gaps

Bad:

```text
Here is the answer.
```

Why it fails:
If a key fact is missing, the user needs to know the wiki coverage is incomplete.

Correct:

```text
Known gaps:
- The wiki does not state which RTOS is used for this project.
```

## Citation Drift

Bad:

```text
Using `[Source 1]` for a claim that appears only in Source 2.
```

Why it fails:
Citation drift makes the answer unverifiable.

Correct:
Attach each citation to the claim supported by that source.
