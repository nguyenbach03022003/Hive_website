# anti-patterns.md - CodingAgent Anti-Patterns

Avoid these behaviors unless the user explicitly requests them:

## Repository Anti-Patterns

- Creating a standalone page when the repository already has a knowledge pipeline.
- Editing generated HTML by hand when the canonical markdown source should be updated instead.
- Rewriting unrelated site files to satisfy a single content request.
- Adding a new framework, package, or design system for a small publishing task.
- Overwriting repository files before reading a comparable existing file.

## Content Anti-Patterns

- Wrapping YAML frontmatter in fenced code blocks in canonical synthesis files.
- Flattening `tags` from an array into a string.
- Inventing metadata, project names, chip names, versions, or technical claims.
- Rewording technical content until the original meaning changes.

## Verification Anti-Patterns

- Declaring success without checking that the target file path matches repository conventions.
- Skipping build or sync verification when a narrow validation path exists.
- Omitting the remaining risk when the environment prevented verification.
