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
DEEPSEEK_API_KEY=your_deepseek_api_key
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

## Trace Helper

Use the helper below when you need to inspect exactly what was sent to the model and what came back.

Doc:

```powershell
py trace_agent.py doc workspace/raw/example.md
```

PR:

```powershell
py trace_agent.py pr workspace/wiki/private/_draft/example.md
```

Bee LangGraph:

```powershell
py trace_agent.py code workspace/wiki/synthesis/example.md --engine langgraph --max-turns 3
```

Trace files are written to `workspace/report/agent_traces/` by default:

- `*_manifest.json`
- `*_request.json`
- `*_response.json`

Live watcher for website-triggered runs:

```powershell
py trace_agent.py --watch
```

Then keep the watcher terminal open and use the website normally. New prompts and responses will be printed as they are traced.
Ask Agent chat turns are traced as `ask_agent` runs, including the signed-in user/session metadata and retrieved sources.

Desktop GUI for watcher mode:

```powershell
py trace_agent.py --watch --gui
```

The GUI includes run filtering, auto-refresh, call selection, and separate panes for manifest, request, response, and a compact preview.
