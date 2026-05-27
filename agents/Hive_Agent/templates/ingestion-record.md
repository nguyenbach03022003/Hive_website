# Hive Ingestion Record: <Accepted Note Name>

- Source file: `workspace/wiki/synthesis/<filename>.md`
- Tracking ID: `<filename-stem>`
- Status: `registered | pending-host-sync | simulated | blocked`
- Accepted note name: `<frontmatter.name>`
- Tags: `[tag1, tag2]`
- Project: `<project or unknown>`
- Chip: `<chip or unknown>`
- llm_wiki target: `workspace/llm_wiki/<project>/raw/sources/hive-web/<filename>.md`
- Ingest mode: `file-only | API-assisted`
- Bee_Agent handoff: `workspace/report/hive_handoff_<filename-stem>.md`

## Verification

- Source note path confirmed: `yes | no`
- llm_wiki staging path confirmed: `yes | no`
- Accepted metadata preserved: `yes | no`
- Rescan API called: `yes | no | not-available`
- Runtime registration confirmed: `yes | no | pending`
- Handoff artifact written: `yes | no`

## Remaining Risk

<State any host-side sync dependency, missing runtime confirmation, or downstream publish dependency.>
