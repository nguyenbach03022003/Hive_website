# Changelog

## 2026-05-25
- Introduced `config.yaml` as the single source of truth for runtime paths and completion messaging.
- Added `destination.md` as the single source of truth for DocAgent task destination, completion criteria, and handoff boundary.
- Renamed the main operating instructions from `Gemini.md` to `Claude.md` for Claude-compatible harness loading.
- Updated `Claude.md` to resolve stack, gotcha, wiki search, and output destinations from config instead of hard-coded paths.
- Updated `Claude.md` so workflow completion explicitly depends on satisfying `destination.md`.
- Updated `tools.md` to require config loading before tool execution.
- Moved `gotcha-note.md` under `docs/gotchas/` to match the documented harness layout.
