# STYLE.md - Website Style Discovery

The Coding Agent must learn the target project style from the repository before writing files.

## Discovery Order

1. Inspect `apps/website/index.html` for page structure, section naming, and copy density.
2. Inspect `apps/website/styles.css` for tokens, layout primitives, spacing, radius, typography, and responsive rules.
3. Inspect `apps/website/app.js` for client-side behavior, data shape, filtering, search, and rendering style.
4. Inspect `apps/website/server.mjs` and `apps/website/build-pages.mjs` for import, parsing, routing, and page generation.
5. Inspect an existing generated page under `apps/website/knowledge/*/index.html` only as output reference. Prefer source files when editing.
6. Inspect the requested input file and at least one nearby file in `workspace/wiki/synthesis/`.

## Mind Hive Website Contract

The current website is a dependency-free Node/static app. Preserve these conventions:

- Use the existing color tokens in `:root` and `[data-theme="dark"]`.
- Use existing classes such as `topbar`, `hero`, `section`, `workspace`, `panel`, `record-link`, `wiki`, `wiki__main`, `exec-summary`, `prose`, `toc`, and `fab`.
- Keep cards at `8px` radius or below, matching existing CSS.
- Keep content pages in the existing knowledge layout instead of adding a separate article template.
- Keep JavaScript dependency-free and written in the same plain function style as `apps/website/app.js`.
- Keep server and build scripts in ESM and use Node built-ins already present in the repository.
- Do not introduce a new framework, bundler, CSS library, icon library, or markdown package unless the user explicitly asks.

## Input Content Contract

Default input is one markdown file shaped like `workspace/wiki/synthesis/*.md`:

- Canonical YAML frontmatter uses plain `---` delimiters.
- The harness may recover from fenced YAML frontmatter for compatibility, but new canonical files should not use fenced frontmatter.
- Use frontmatter fields already supported by the website: `type`, `name`, `status`, `tags`, `project`, and `chip`.
- Preserve additional frontmatter fields when present.
- Use the first `# ` heading as title fallback when `name` is missing.
- Use the first substantial body line or blockquote as summary fallback.
- Preserve markdown body content. Do not invent missing technical claims.

## Output Requirements

The Coding Agent does not directly edit files. It emits one fenced JSON block per write:

```coding_agent_tool
{
  "tool": "write_file",
  "path": "workspace/wiki/synthesis/2026-05-25-example-topic.md",
  "content": "---\ntype: concept\nname: Example topic\nstatus: review\ntags: [concept]\n---\n\n# Concept: Example topic\n..."
}
```

Do not include file content outside tool calls. Keep paths repository-relative unless the user explicitly gives an absolute path inside the repository.
