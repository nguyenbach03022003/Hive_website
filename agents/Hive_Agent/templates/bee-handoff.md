# Bee_Agent Handoff Payload

The runtime handoff is now a structured JSON payload written by `Hive_Agent`.

Bee_Agent should:
- read only the received payload
- upsert exactly one record into Supabase `knowledge_items`
- build `apps/website/knowledge/<slug>/index.html` from that database record
- avoid scanning `workspace/wiki/synthesis/` as a publish source
