# runtime

Unified runtime tool for HIVE_WEB agents.

It runs:

- `Doc_Agent`
- `PR_Agent`
- `Bee_Agent`

For Bee/Coding execution, one CLI supports two engines:

- `classic`: single-loop runner
- `langgraph`: multi-turn LangGraph loop

## Setup

```powershell
cd agents\runtime
python -m pip install -r requirements.txt
```

Preferred: use the shared root file `HIVE_WEB/.env`:

```env
DEEPSEEK_API_KEY=your_key_here
```

Optional fallback: `agents/runtime/.env`

The runtime loads root `.env` first, then local `agents/runtime/.env` if present.

## Runtime Paths

- raw input: `workspace/raw/*.md`
- draft output: `workspace/wiki/private/_draft/*.md`
- question files: `workspace/wiki/private/question_draft/*.md`
- review reports: `workspace/report/*.md`
- finalized output: `workspace/wiki/synthesis/*.md`
- website output: `apps/website/*`

## Interactive Mode

```powershell
cd agents\runtime
py runner.py
```

## CLI

Doc:

```powershell
py runner.py doc workspace/raw/example.md
```

PR:

```powershell
py runner.py pr workspace/wiki/private/_draft/example.md
```

Bee classic:

```powershell
py runner.py code workspace/wiki/synthesis/example.md --engine classic
```

Bee LangGraph:

```powershell
py runner.py code workspace/wiki/synthesis/example.md --engine langgraph --max-turns 3
```

Optional sample-response mode:

```powershell
py runner.py doc workspace/raw/example.md --mode fixture --response-file samples/doc_response.md
```
