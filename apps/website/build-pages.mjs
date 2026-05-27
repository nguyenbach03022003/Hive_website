import "dotenv/config";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "../../shared/mysql.mjs";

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

function inlineMarkdown(value = "") {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function markdownToHtml(markdown = "") {
  const lines = markdown.split(/\r?\n/);
  const html = [];
  let inCode = false;
  let inList = false;
  let inOrderedList = false;
  let inQuote = false;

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

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      closeLists();
      closeQuote();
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
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      closeLists();
      closeQuote();
      const level = heading[1].length;
      html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    const listItem = line.match(/^\s*[-*]\s+(.*)$/);
    if (listItem) {
      closeQuote();
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${inlineMarkdown(listItem[1])}</li>`);
      continue;
    }

    const orderedItem = line.match(/^\s*\d+\.\s+(.*)$/);
    if (orderedItem) {
      closeQuote();
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (!inOrderedList) {
        html.push("<ol>");
        inOrderedList = true;
      }
      html.push(`<li>${inlineMarkdown(orderedItem[1])}</li>`);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeLists();
      if (!inQuote) {
        html.push("<blockquote>");
        inQuote = true;
      }
      html.push(`<p>${inlineMarkdown(quote[1])}</p>`);
      continue;
    }

    closeLists();
    closeQuote();
    html.push(`<p>${inlineMarkdown(line)}</p>`);
  }

  closeLists();
  closeQuote();
  if (inCode) html.push("</code></pre>");
  return html.join("");
}

function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
}

function htmlId(value) {
  return slugify(String(value).replace(/<[^>]+>/g, ""));
}

function collectHeadings(markdown = "") {
  return markdown
    .split(/\r?\n/)
    .map((line) => line.match(/^(#{2,3})\s+(.*)$/))
    .filter(Boolean)
    .map((match) => ({
      level: match[1].length,
      title: match[2].replace(/[*_`]/g, ""),
      id: htmlId(match[2]),
    }));
}

function markdownToArticleHtml(markdown = "") {
  let html = markdownToHtml(markdown);
  for (const heading of collectHeadings(markdown)) {
    const plain = inlineMarkdown(heading.title);
    html = html.replace(`<h${heading.level}>${plain}</h${heading.level}>`, `<h${heading.level} id="${heading.id}">${plain}</h${heading.level}>`);
  }
  return html;
}

function knowledgeNav(items, currentSlug) {
  return items.map((entry, index) => {
    const active = entry.slug === currentSlug ? ' class="is-active"' : "";
    const number = String(index + 1).padStart(2, "0");
    return `<li><a href="/knowledge/${encodeURIComponent(entry.slug)}/"${active}>${number} | ${escapeHtml(entry.title)}</a></li>`;
  }).join("");
}

function tocHtml(item) {
  const headings = collectHeadings(item.body || "");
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

function renderPage(item, items) {
  const tags = parseTags(item.tags_json).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
  const currentIndex = Math.max(0, items.findIndex((entry) => entry.slug === item.slug));
  const wordCount = String((item.body || "").trim().split(/\s+/).filter(Boolean).length);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(item.title)} | HIVE_WEB</title>
  <meta name="description" content="${escapeHtml(item.summary || item.title)}">
  <meta name="theme-color" content="#bb4f35">
  <link rel="stylesheet" href="/styles.css">
</head>
<body data-knowledge="${escapeHtml(item.slug)}">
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

    <main class="wiki__main">
      <header class="wiki__head">
        <nav class="wiki__crumbs">
          <a href="/">HIVE_WEB</a>
          <span class="sep">></span>
          <a href="/#library">Knowledge</a>
          <span class="sep">></span>
          <span>${String(currentIndex + 1).padStart(2, "0")}</span>
        </nav>
        <h1 class="wiki__title">${escapeHtml(item.title)}</h1>
        <p class="wiki__subtitle">${escapeHtml(item.summary || "")}</p>
        <div class="wiki__meta">
          <span><strong>${escapeHtml(item.type || "note")}</strong> | ${escapeHtml(item.status || "draft")}</span>
          <span><strong>${wordCount}</strong> words</span>
          ${item.project ? `<span>Project: <strong>${escapeHtml(item.project)}</strong></span>` : ""}
          ${item.chip ? `<span>Chip: <strong>${escapeHtml(item.chip)}</strong></span>` : ""}
        </div>
        <div class="wiki__actions">
          <a class="btn btn--primary" href="/#library">All Knowledge</a>
          ${item.source_path ? `<span class="btn btn--muted">${escapeHtml(item.source_path)}</span>` : ""}
        </div>
      </header>

      <aside class="exec-summary">
        <div class="exec-summary__label">Synthesis summary</div>
        <p>${escapeHtml(item.summary || "No summary is stored for this record yet.")}</p>
        <div class="tags">${tags}</div>
      </aside>

      <article class="prose">
        ${markdownToArticleHtml(item.body || "")}
      </article>
    </main>

    <aside class="wiki__right">
      <div class="toc">
        <div class="toc__heading">On this page</div>
        ${tocHtml(item)}
      </div>
    </aside>
  </div>

  <footer class="footer">
    <a href="/#library">&#8592; All knowledge</a>
  </footer>
  <button class="fab" title="Back to top" aria-label="Back to top">&#8593;</button>
  <script>
    const savedTheme = localStorage.getItem("hive-web-theme");
    if (savedTheme) document.documentElement.dataset.theme = savedTheme;
    document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
      const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = nextTheme;
      localStorage.setItem("hive-web-theme", nextTheme);
    });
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
  writeFileSync(resolve(pageDir, "index.html"), renderPage(item, rows), "utf8");
}

console.log(`Built ${rows.length} knowledge pages in apps/website/knowledge`);
