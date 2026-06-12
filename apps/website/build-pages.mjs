import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, execute, query } from "../../shared/mysql.mjs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(__dirname, "..", "..");
const WEB_ROOT = resolve(ROOT, "apps", "website");

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizeText(value = "") {
  return String(value)
    .replaceAll("Ã¢â‚¬â€", "-")
    .replaceAll("Ã¢â‚¬â€œ", "-")
    .replaceAll("Ã¢â‚¬Ëœ", "'")
    .replaceAll("Ã¢â‚¬â„¢", "'")
    .replaceAll("Ã¢â‚¬Å“", '"')
    .replaceAll("Ã¢â‚¬Â", '"')
    .replaceAll("â€”", "—")
    .replaceAll("â€“", "–")
    .replaceAll("â€˜", "'")
    .replaceAll("â€™", "'")
    .replaceAll("â€œ", '"')
    .replaceAll("â€", '"')
    .replaceAll("Âµ", "µ");
}

function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
}

function resolveWikiLinkTarget(label, linkIndex) {
  const normalized = String(label || "").split("|", 1)[0].trim();
  return linkIndex.get(normalized.toLowerCase()) || linkIndex.get(slugify(normalized)) || null;
}

function inlineMarkdown(value = "", linkIndex = new Map()) {
  return escapeHtml(normalizeText(value))
    .replace(/\[\[([^\]]+)\]\]/g, (_, label) => {
      const targetSlug = resolveWikiLinkTarget(label, linkIndex);
      return targetSlug
        ? `<a class="wikilink" href="/knowledge/${encodeURIComponent(targetSlug)}/">${escapeHtml(label)}</a>`
        : `<span class="wikilink">${escapeHtml(label)}</span>`;
    })
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function isTableLine(line = "") {
  const clean = line.trim();
  return clean.startsWith("|") && clean.endsWith("|");
}

function isTableSeparator(line = "") {
  const clean = line.trim();
  return /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(clean);
}

function parseTableCells(line = "") {
  return line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
}

function markdownToHtml(markdown = "", linkIndex = new Map()) {
  const lines = normalizeText(markdown).split(/\r?\n/);
  const html = [];
  let inCode = false;
  let inList = false;
  let inOrderedList = false;
  let inQuote = false;
  let inTable = false;

  const closeLists = () => {
    if (inList) {
      html.push("</ul>");
      inList = false;
    }
    if (inOrderedList) {
      html.push("</ol>");
      inOrderedList = false;
    }
  };

  const closeQuote = () => {
    if (inQuote) {
      html.push("</blockquote>");
      inQuote = false;
    }
  };

  const closeTable = () => {
    if (inTable) {
      html.push("</tbody></table>");
      inTable = false;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().startsWith("```")) {
      closeLists();
      closeQuote();
      closeTable();
      html.push(inCode ? "</code></pre>" : "<pre><code>");
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      html.push(escapeHtml(line));
      continue;
    }
    if (!line.trim()) {
      closeLists();
      closeQuote();
      closeTable();
      continue;
    }

    if (isTableLine(line) && isTableSeparator(lines[index + 1] || "")) {
      closeLists();
      closeQuote();
      closeTable();
      const headers = parseTableCells(line);
      html.push("<table><thead><tr>");
      for (const header of headers) html.push(`<th>${inlineMarkdown(header, linkIndex)}</th>`);
      html.push("</tr></thead><tbody>");
      inTable = true;
      index += 1;
      continue;
    }

    if (inTable && isTableLine(line)) {
      const cells = parseTableCells(line);
      html.push("<tr>");
      for (const cell of cells) html.push(`<td>${inlineMarkdown(cell, linkIndex)}</td>`);
      html.push("</tr>");
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      closeLists();
      closeQuote();
      closeTable();
      const level = heading[1].length;
      html.push(`<h${level}>${inlineMarkdown(heading[2], linkIndex)}</h${level}>`);
      continue;
    }

    const listItem = line.match(/^\s*[-*]\s+(.*)$/);
    if (listItem) {
      closeQuote();
      closeTable();
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${inlineMarkdown(listItem[1], linkIndex)}</li>`);
      continue;
    }

    const orderedItem = line.match(/^\s*\d+\.\s+(.*)$/);
    if (orderedItem) {
      closeQuote();
      closeTable();
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (!inOrderedList) {
        html.push("<ol>");
        inOrderedList = true;
      }
      html.push(`<li>${inlineMarkdown(orderedItem[1], linkIndex)}</li>`);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeLists();
      closeTable();
      if (!inQuote) {
        html.push("<blockquote>");
        inQuote = true;
      }
      html.push(`<p>${inlineMarkdown(quote[1], linkIndex)}</p>`);
      continue;
    }

    closeLists();
    closeQuote();
    closeTable();
    html.push(`<p>${inlineMarkdown(line, linkIndex)}</p>`);
  }

  closeLists();
  closeQuote();
  closeTable();
  if (inCode) html.push("</code></pre>");
  return html.join("");
}

function htmlId(value) {
  return slugify(String(value).replace(/<[^>]+>/g, ""));
}

function collectHeadings(markdown = "") {
  return normalizeText(markdown)
    .split(/\r?\n/)
    .map((line) => line.match(/^(#{2,3})\s+(.*)$/))
    .filter(Boolean)
    .map((match) => ({
      level: match[1].length,
      title: match[2].replace(/[*_`]/g, ""),
      id: htmlId(match[2]),
    }));
}

function markdownToArticleHtml(markdown = "", linkIndex = new Map()) {
  const normalized = normalizeText(markdown);
  let html = markdownToHtml(normalized, linkIndex);
  for (const heading of collectHeadings(normalized)) {
    const plain = inlineMarkdown(heading.title, linkIndex);
    html = html.replace(`<h${heading.level}>${plain}</h${heading.level}>`, `<h${heading.level} id="${heading.id}">${plain}</h${heading.level}>`);
  }
  return html;
}

function firstHeading(markdown = "") {
  return normalizeText(markdown)
    .split(/\r?\n/)
    .find((line) => line.startsWith("# "))
    ?.slice(2)
    .trim() || "";
}

function secondHeading(markdown = "") {
  const headings = normalizeText(markdown)
    .split(/\r?\n/)
    .filter((line) => line.startsWith("# "))
    .map((line) => line.slice(2).trim());
  return headings[1] || "";
}

function stripSourceWrapper(markdown = "") {
  const lines = normalizeText(markdown).split(/\r?\n/);
  if (lines[0]?.startsWith("# Source:")) {
    const nextTopHeadingIndex = lines.findIndex((line, index) => index > 0 && line.startsWith("# "));
    if (nextTopHeadingIndex > 0) {
      const sliced = lines.slice(nextTopHeadingIndex);
      if (sliced[0]?.startsWith("# Analysis:")) {
        sliced[0] = `# ${sliced[0].slice("# Analysis:".length).trim()}`;
      }
      return sliced.join("\n").trim();
    }
  }
  return normalizeText(markdown).trim();
}

function deriveDisplayTitle(item) {
  const genericSourceTitle = /^Source:\s+\d{4}-\d{2}-\d{2}-.+\.md$/i.test(String(item.title || "").trim());
  if (genericSourceTitle) {
    return secondHeading(item.body || "").replace(/^Analysis:\s*/i, "") || firstHeading(item.body || "") || item.title;
  }
  return normalizeText(String(item.title || "").replace(/^Analysis:\s*/i, "").trim());
}

function deriveDisplaySummary(item) {
  const source = normalizeText(String(item.summary || "").trim());
  if (source && !/^\|.*\|\s*$/.test(source)) return source;
  let inCode = false;
  for (const line of stripSourceWrapper(item.body || "").split(/\r?\n/)) {
    const clean = line.trim();
    if (clean.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (!clean || inCode || clean.startsWith("#") || clean.startsWith("-") || /^\d+\.\s+/.test(clean)) continue;
    if (/^\|.*\|\s*$/.test(clean) || /^\|?[\s:-]+\|[\s|:-]*$/.test(clean)) continue;
    return clean.replace(/[*`]/g, "").slice(0, 240);
  }
  return deriveDisplayTitle(item);
}

function buildLinkIndex(items) {
  const index = new Map();
  for (const item of items) {
    const slug = String(item.slug || "").trim();
    const title = String(item.title || "").trim();
    const displayTitle = deriveDisplayTitle(item);
    const sourceStem = item.source_path ? basename(String(item.source_path), ".md") : "";
    if (!slug) continue;
    index.set(slug, slug);
    if (title) {
      index.set(title.toLowerCase(), slug);
      index.set(slugify(title), slug);
    }
    if (displayTitle) {
      index.set(displayTitle.toLowerCase(), slug);
      index.set(slugify(displayTitle), slug);
    }
    if (sourceStem) {
      index.set(sourceStem.toLowerCase(), slug);
      index.set(slugify(sourceStem), slug);
    }
    if (item.source_path) {
      const sourcePath = String(item.source_path).replaceAll("\\", "/");
      index.set(sourcePath.toLowerCase(), slug);
      index.set(slugify(sourcePath), slug);
      index.set(slugify(sourcePath.replace(/\.md$/i, "")), slug);
    }
  }
  return index;
}

function extractWikiLinks(markdown = "") {
  const matches = String(markdown || "").match(/\[\[([^[\]]+)\]\]/g) || [];
  return [...new Set(matches.map((entry) => entry.slice(2, -2).trim()).filter(Boolean))];
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function relationReferences(item) {
  return [
    ...parseJsonArray(item.related_json),
    ...parseJsonArray(item.wikilinks_json),
  ];
}

function relationSlugs(item, linkIndex) {
  const slugs = new Set();
  for (const reference of relationReferences(item)) {
    const slug = resolveWikiLinkTarget(reference, linkIndex);
    if (slug && slug !== item.slug) slugs.add(slug);
  }
  return slugs;
}

function fallbackRelatedItemsFor(item, items, limit = 6) {
  const itemTags = new Set(allTags(item).map((tag) => String(tag).toLowerCase()));
  const itemLinks = new Set(extractWikiLinks(item.body || "").map((entry) => entry.toLowerCase()));
  const itemProject = String(item.project || "").trim().toLowerCase();
  const itemChip = String(item.chip || "").trim().toLowerCase();

  return items
    .filter((entry) => entry.slug !== item.slug)
    .map((entry) => {
      let score = 0;
      if (itemProject && String(entry.project || "").trim().toLowerCase() === itemProject) score += 4;
      if (itemChip && String(entry.chip || "").trim().toLowerCase() === itemChip) score += 4;

      const entryTags = allTags(entry).map((tag) => String(tag).toLowerCase());
      for (const tag of entryTags) {
        if (itemTags.has(tag)) score += 2;
      }

      const entryTitle = deriveDisplayTitle(entry).toLowerCase();
      const entrySlug = String(entry.slug || "").toLowerCase();
      if (itemLinks.has(entryTitle) || itemLinks.has(entrySlug)) score += 5;

      return { entry, score };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score || String(left.entry.title || "").localeCompare(String(right.entry.title || "")))
    .slice(0, limit)
    .map((candidate) => candidate.entry);
}

function relatedItemsFor(item, items, limit = 6) {
  const linkIndex = buildLinkIndex(items);
  const bySlug = new Map(items.map((entry) => [String(entry.slug || ""), entry]));
  const selected = [];
  const selectedSlugs = new Set([String(item.slug || "")]);

  const addSlug = (slug) => {
    const entry = bySlug.get(slug);
    if (!entry || selectedSlugs.has(slug) || selected.length >= limit) return;
    selected.push(entry);
    selectedSlugs.add(slug);
  };

  for (const slug of relationSlugs(item, linkIndex)) addSlug(slug);

  for (const entry of items) {
    if (selected.length >= limit || entry.slug === item.slug) continue;
    if (relationSlugs(entry, linkIndex).has(item.slug)) addSlug(entry.slug);
  }

  for (const entry of fallbackRelatedItemsFor(item, items, limit)) {
    addSlug(entry.slug);
  }

  return selected;
}

function formatUpdatedAt(value) {
  const normalized = String(value || "").trim();
  if (!normalized) return "";
  if (/^\d{4}-\d{2}-\d{2}T/.test(normalized)) {
    return normalized.replace("T", " ").replace(/\.\d+Z?$/, "");
  }
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  }
  return normalized;
}

function renderTagChips(tags = []) {
  if (!tags.length) return "";
  return `<div class="tags">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>`;
}

function knowledgeNav(items, currentSlug) {
  return items.map((entry, index) => {
    const active = entry.slug === currentSlug ? ' class="is-active"' : "";
    const number = String(index + 1).padStart(2, "0");
    return `<li><a href="/knowledge/${encodeURIComponent(entry.slug)}/"${active}>${number} | ${escapeHtml(deriveDisplayTitle(entry))}</a></li>`;
  }).join("");
}

function collectHtmlHeadings(html = "", requireId = false) {
  return [...String(html).matchAll(/<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/gi)].map((match) => {
    const idMatch = match[2].match(/\bid=["']([^"']+)["']/i);
    if (requireId && !idMatch) return null;
    return {
      level: Number(match[1]),
      title: match[3].replace(/<[^>]+>/g, "").trim(),
      id: idMatch?.[1] || htmlId(match[3]),
    };
  }).filter((heading) => heading?.title);
}

function addHeadingIds(html = "") {
  return String(html).replace(/<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/gi, (full, level, attributes, content) => {
    if (/\bid=["'][^"']+["']/i.test(attributes)) return full;
    return `<h${level}${attributes} id="${htmlId(content)}">${content}</h${level}>`;
  });
}

function tocHtml(headings) {
  if (!headings.length) return '<span class="toc__empty">No headings</span>';
  return headings.map((heading) => {
    const indent = heading.level === 3 ? " toc__link--child" : "";
    return `<a class="toc__link${indent}" href="#${heading.id}">${escapeHtml(heading.title)}</a>`;
  }).join("");
}

function parseTags(tagsValue) {
  if (Array.isArray(tagsValue)) return tagsValue;
  if (typeof tagsValue === "string") {
    try {
      const parsed = JSON.parse(tagsValue);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function allTags(item) {
  const values = [item.type, ...parseTags(item.tags_json)].filter(Boolean);
  return [...new Set(values.map((tag) => String(tag).trim()).filter(Boolean))];
}

function itemLabel(item) {
  return item.project || item.chip || allTags(item)[0] || "knowledge";
}

const BEE_PAGE_MARKER = "<!-- HIVE:BEE_PAGE -->";
const LIBRARY_START = "<!-- HIVE:LIBRARY:START -->";
const LIBRARY_END = "<!-- HIVE:LIBRARY:END -->";
const TOC_START = "<!-- HIVE:TOC:START -->";
const TOC_END = "<!-- HIVE:TOC:END -->";

async function ensureKnowledgeRelationColumns() {
  const columns = await query("show columns from knowledge_items");
  const names = new Set(columns.map((column) => column.Field));
  const additions = [
    ["related_json", "alter table knowledge_items add column related_json json null after tags_json"],
    ["wikilinks_json", "alter table knowledge_items add column wikilinks_json json null after related_json"],
    ["sources_json", "alter table knowledge_items add column sources_json json null after wikilinks_json"],
  ];
  for (const [name, sql] of additions) {
    if (!names.has(name)) await execute(sql);
  }
}

function libraryRailHtml(item, items) {
  return `${LIBRARY_START}
    <aside class="wiki__left">
      <div class="sidenav__group">
        <div class="sidenav__heading">Knowledge Library</div>
        <ul class="sidenav__list">
          ${knowledgeNav(items, item.slug)}
        </ul>
      </div>
      <div class="sidenav__group">
        <div class="sidenav__heading">Database</div>
        <ul class="sidenav__list">
          <li><a href="/#database">Schema</a></li>
          <li><a href="/#synthesis">Collections</a></li>
        </ul>
      </div>
    </aside>
    ${LIBRARY_END}`;
}

function tocRailHtml(headings) {
  return `${TOC_START}
    <aside class="wiki__right">
      <div class="toc">
        <div class="toc__heading">On this page</div>
        ${tocHtml(headings)}
      </div>
    </aside>
    ${TOC_END}`;
}

function replaceManagedRegion(html, startMarker, endMarker, replacement) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + startMarker.length);
  if (start === -1 || end === -1) return null;
  return html.slice(0, start) + replacement + html.slice(end + endMarker.length);
}

function tagDepthBeforeMarker(html, tagName, marker) {
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) return -1;
  const tokens = html.slice(0, markerIndex).match(new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi")) || [];
  return tokens.reduce((depth, token) => depth + (/^<\//.test(token) ? -1 : 1), 0);
}

function managedRailsAreTopLevel(html) {
  return tagDepthBeforeMarker(html, "aside", LIBRARY_START) === 0
    && tagDepthBeforeMarker(html, "aside", LIBRARY_END) === 0
    && tagDepthBeforeMarker(html, "aside", TOC_START) === 0
    && tagDepthBeforeMarker(html, "aside", TOC_END) === 0;
}

function updateBeePageRails(html, item, items) {
  if (!managedRailsAreTopLevel(html)) return null;
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const mainHtml = mainMatch?.[1] || "";
  const headings = collectHtmlHeadings(mainHtml, true);
  const withLibrary = replaceManagedRegion(
    html,
    LIBRARY_START,
    LIBRARY_END,
    libraryRailHtml(item, items),
  );
  if (withLibrary === null) return null;
  return replaceManagedRegion(withLibrary, TOC_START, TOC_END, tocRailHtml(headings));
}

function renderPage(item, items) {
  const linkIndex = buildLinkIndex(items);
  const displayTitle = deriveDisplayTitle(item);
  const displaySummary = deriveDisplaySummary(item);
  const displayBody = stripSourceWrapper(item.body || "");
  const articleHtml = markdownToArticleHtml(displayBody, linkIndex);
  const articleHeadings = collectHtmlHeadings(articleHtml);
  const parsedTags = allTags(item);
  const tags = renderTagChips(parsedTags);
  const currentIndex = Math.max(0, items.findIndex((entry) => entry.slug === item.slug));
  const wordCount = String(displayBody.trim().split(/\s+/).filter(Boolean).length);
  const relatedItems = relatedItemsFor(item, items);
  const headings = collectHeadings(displayBody).filter((heading) => heading.level === 2).slice(0, 5);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(displayTitle)} | HIVE_WEB</title>
  <meta name="description" content="${escapeHtml(displaySummary)}">
  <meta name="theme-color" content="#f8f9fa">
  <script>
    try {
      const savedTheme = localStorage.getItem("hive-web-theme");
      const theme = savedTheme || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
      document.documentElement.dataset.theme = theme;
    } catch {}
  </script>
  <link rel="stylesheet" href="/styles.css">
  <script src="/theme.js" defer></script>
</head>
<body data-knowledge="${escapeHtml(item.slug)}">
  ${BEE_PAGE_MARKER.replace("BEE", "SERVER")}
  <div class="reading-progress"><div class="reading-progress__bar"></div></div>
  <header class="topbar">
    <a class="brand" href="/#top" aria-label="HIVE_WEB Knowledge Base">
      <span class="brand-mark">HW</span>
      <span>HIVE_WEB</span>
    </a>
    <nav class="nav" aria-label="Primary navigation">
      <a href="/#library">Library</a>
      <a href="/#database">Structure</a>
      <a href="/#synthesis">Collections</a>
    </nav>
    <div class="actions">
      <a class="button button-soft" href="/login.html">Sign in</a>
      <button class="theme-toggle" type="button" data-theme-toggle aria-label="Toggle theme"></button>
    </div>
  </header>
  <div class="wiki">
    ${libraryRailHtml(item, items)}

    <main class="wiki__main">
      <header class="wiki__head">
        <nav class="wiki__crumbs">
          <a href="/">HIVE_WEB</a>
          <span class="sep">></span>
          <a href="/#library">Knowledge</a>
          <span class="sep">></span>
          <span>${String(currentIndex + 1).padStart(2, "0")}</span>
        </nav>
        <h1 class="wiki__title">${escapeHtml(displayTitle)}</h1>
        <p class="wiki__subtitle">${escapeHtml(displaySummary)}</p>
        <div class="wiki__meta">
          <span>Status: <strong>${escapeHtml(item.status || "draft")}</strong></span>
          <span><strong>${wordCount}</strong> words</span>
          ${item.project ? `<span>Project: <strong>${escapeHtml(item.project)}</strong></span>` : ""}
          ${item.chip ? `<span>Chip: <strong>${escapeHtml(item.chip)}</strong></span>` : ""}
          ${item.updated_at ? `<span>Updated: <strong>${escapeHtml(formatUpdatedAt(item.updated_at))}</strong></span>` : ""}
        </div>
        <div class="wiki__actions">
          <a class="btn btn--primary" href="/#library">All Knowledge</a>
          ${item.source_path ? `<span class="btn btn--muted">${escapeHtml(item.source_path)}</span>` : ""}
        </div>
      </header>

      <aside class="exec-summary">
        <div class="exec-summary__label">Synthesis summary</div>
        <p>${escapeHtml(displaySummary || "No summary is stored for this record yet.")}</p>
        ${tags}
      </aside>

      <aside class="exec-summary">
        <div class="exec-summary__label">Technical context</div>
        <div class="wiki__meta">
          ${item.project ? `<span><strong>Project</strong> | ${escapeHtml(item.project)}</span>` : ""}
          ${item.chip ? `<span><strong>Chip</strong> | ${escapeHtml(item.chip)}</span>` : ""}
          ${item.status ? `<span><strong>Status</strong> | ${escapeHtml(item.status)}</span>` : ""}
          ${item.source_path ? `<span><strong>Source</strong> | ${escapeHtml(item.source_path)}</span>` : ""}
        </div>
        ${headings.length ? `
          <div class="exec-summary__label" style="margin-top:14px;">Key sections</div>
          <div class="tags">${headings.map((heading) => `<a class="btn btn--muted" href="#${heading.id}">${escapeHtml(heading.title)}</a>`).join("")}</div>
        ` : ""}
      </aside>

      <article class="prose">
        ${articleHtml}
      </article>

      ${relatedItems.length ? `
        <section class="exec-summary">
          <div class="exec-summary__label">Related knowledge</div>
          <div class="board-items">
            ${relatedItems.map((entry) => `
              <a class="board-item" href="/knowledge/${encodeURIComponent(entry.slug)}/">
                <strong>${escapeHtml(deriveDisplayTitle(entry))}</strong>
                <span>${escapeHtml(itemLabel(entry))}</span>
              </a>
            `).join("")}
          </div>
        </section>
      ` : ""}
    </main>

    ${tocRailHtml(articleHeadings)}
  </div>

  <footer class="footer">
    <a href="/#library">&#8592; All knowledge</a>
  </footer>
  <button class="fab" title="Back to top" aria-label="Back to top">&#8593;</button>
  <script>
    const progress = document.querySelector(".reading-progress__bar");
    const updateProgress = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      progress.style.width = max > 0 ? Math.min(100, scrollY / max * 100) + "%" : "0%";
    };
    addEventListener("scroll", updateProgress, { passive: true });
    updateProgress();
    document.querySelector(".fab")?.addEventListener("click", () => scrollTo({ top: 0, behavior: "smooth" }));
  </script>
</body>
</html>`;
}

try {
  await ensureKnowledgeRelationColumns();
  const rows = await query("select * from knowledge_items order by id");
  const knowledgeDir = resolve(WEB_ROOT, "knowledge");
  mkdirSync(knowledgeDir, { recursive: true });

  for (const item of rows) {
    const legacyFile = resolve(knowledgeDir, item.slug);
    try {
      rmSync(legacyFile, { force: true });
    } catch {}
    const pageDir = resolve(knowledgeDir, item.slug);
    mkdirSync(pageDir, { recursive: true });
    const pagePath = resolve(pageDir, "index.html");
    const currentPage = existsSync(pagePath) ? readFileSync(pagePath, "utf8") : "";
    if (currentPage.includes(BEE_PAGE_MARKER)) {
      const updatedBeePage = updateBeePageRails(currentPage, item, rows);
      if (updatedBeePage === null) {
        throw new Error(`Bee page has invalid managed rail markers: ${pagePath}`);
      }
      writeFileSync(pagePath, updatedBeePage, "utf8");
    } else {
      writeFileSync(pagePath, renderPage(item, rows), "utf8");
    }
  }

  console.log(`Built ${rows.length} knowledge pages in apps/website/knowledge`);
} finally {
  await closePool();
}
