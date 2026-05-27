# HIVE_WEB Workflow Server

This service runs the internal 4-agent workflow for HIVE_WEB:

- `Doc_Agent`
- `PR_Agent`
- `Hive_Agent`
- `Bee_Agent`

The website is not the workflow runtime. It is only the user-facing interaction layer.

## Role

`workflow_server` owns:

- login/session state for operator roles
- workflow case storage and event log
- execution of agent steps on the server
- llm_wiki staging and Bee publish orchestration

The public website owns:

- public knowledge browsing
- static pages and rendered knowledge pages
- proxying `/api/auth/*` and `/api/workflow/*` to this service

## Default Port

`8014`

Override with:

```powershell
$env:PORT='8014'; node apps/workflow/server.mjs
```

## Start

```powershell
node apps/workflow/server.mjs
```

## Run With Website

From repo root:

```powershell
node run-stack.mjs
```
