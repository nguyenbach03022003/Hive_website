# HIVE_WEB

Standalone HIVE_WEB project with:

- public knowledge website
- internal workflow workspace
- Doc_Agent, PR_Agent, Hive_Agent, Bee_Agent harnesses
- MySQL-backed auth, workflow cases, event log, and `knowledge_items`

## Stack

- Node.js 22+
- MySQL 8+
- Python 3.11+ for `agents/runtime`

## Setup

1. Copy `.env.example` to `.env` and set MySQL credentials.
2. Install Node deps:

```powershell
npm install
```

3. Create schema:

```powershell
npm run setup:mysql
```

4. Optional Python deps:

```powershell
cd agents\runtime
python -m pip install -r requirements.txt
```

## Run

```powershell
node run-stack.mjs
```

- Website: `http://127.0.0.1:8000`
- Workflow server: `http://127.0.0.1:8014`

## Default Accounts

- `operator@hiveweb.local / operator123`
- `senior@hiveweb.local / senior123`
- `admin@hiveweb.local / admin123`

## Project Layout

- `apps/website/`: public site, login page, workspace UI, generated knowledge pages
- `apps/workflow/`: workflow API, auth, case orchestration, Bee publish flow
- `agents/`: agent harnesses and local runners
- `shared/`: shared runtime helpers such as MySQL access
- `ops/`: schema and setup scripts
- `workspace/raw/`, `workspace/wiki/`, `workspace/report/`: working artifacts
- `workspace/llm_wiki/projects/hive-web/raw/sources/hive-web/`: Hive_Agent staging target
