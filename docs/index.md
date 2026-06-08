# HIVE_WEB Documentation Index

This directory describes HIVE_WEB as an implemented system: what it is, how its services communicate, how data moves through the project, and how each agent participates in the knowledge lifecycle.

## Documents

- [Project Overview](project-overview.md): product purpose, user roles, major capabilities, and repository map.
- [System Architecture](architecture.md): service boundaries, runtime topology, module responsibilities, and deployment modes.
- [Protocols and APIs](protocols.md): HTTP endpoints, authentication, session cookies, upload format, chat protocol, workflow actions, trace format, and external provider protocols.
- [Data and Storage](data-storage.md): MySQL schema, filesystem layout, artifact ownership, path conventions, and generated knowledge pages.
- [Detailed Agent Workflow](agent-workflow-detailed.md): Doc_Agent, PR_Agent, Hive_Agent, Bee_Agent, Ask_Agent, stage transitions, handoff contracts, and failure modes.
- [Operations Guide](operations.md): setup, startup, daemon mode, health checks, tracing, troubleshooting, and common maintenance tasks.

## Reading Order

For a first pass:

1. Read [Project Overview](project-overview.md).
2. Read [System Architecture](architecture.md).
3. Read [Detailed Agent Workflow](agent-workflow-detailed.md).
4. Use [Protocols and APIs](protocols.md) when integrating with the server or debugging UI calls.
5. Use [Data and Storage](data-storage.md) when inspecting MySQL rows or workspace artifacts.
6. Use [Operations Guide](operations.md) when running or recovering the local stack.

## Source of Truth

These documents summarize the current codebase. When behavior conflicts with documentation, treat the code as authoritative and update the relevant document in the same change.

Primary implementation files:

- `run-stack.mjs`
- `apps/website/server.mjs`
- `apps/workflow/server.mjs`
- `apps/website/build-pages.mjs`
- `ops/schema.sql`
- `shared/mysql.mjs`
- `agents/runtime/runner.py`
- `agents/runtime/trace_agent.py`
- `agents/*/README.md`

