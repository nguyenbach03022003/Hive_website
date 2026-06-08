const state = {
  items: [],
  libraryPage: 1,
};

const LIBRARY_PAGE_SIZE = 8;

const fallbackItems = [
  {
    id: 1,
    title: "SPI DMA cache-line misalignment on STM32H753",
    slug: "spi-dma-cache-line-misalignment-on-stm32h753",
    type: "bug",
    project: "Firmware_V2",
    chip: "STM32H753",
    status: "review",
    tags: ["bug", "stm32h7", "dma", "cache", "AP-004"],
    source_path: "workspace/wiki/synthesis/2026-05-22-spi-dma-cache-misalignment-demo.md",
    summary: "SPI DMA TX can send stale data when Cortex-M7 D-Cache cleaning does not cover full 32-byte cache lines.",
    body: "Run the local server to read this note from MySQL knowledge_items. The static fallback keeps the interface usable when opened directly.",
  },
  {
    id: 2,
    title: "STM32F4 Feature Rollout — Runtime Diagnostics and OTA-Safe Update",
    slug: "stm32f4-feature-rollout-runtime-diagnostics-and-ota-safe-update",
    type: "adr",
    project: "QTRM64",
    chip: "STM32F4 (STM32F407 / STM32F429)",
    status: "review",
    tags: ["adr", "stm32f4", "ota", "diagnostics", "rollback"],
    source_path: "workspace/wiki/synthesis/2026-05-28-stm32f4-feature-rollout.md",
    summary: "Runtime diagnostics and OTA rollback metadata need atomic writes to avoid bootloader/application mismatch failures.",
    body: "Run the local server to read this note from MySQL knowledge_items. The static fallback keeps the interface usable when opened directly.",
  },
];

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!response.ok) throw new Error(`API ${path} failed with ${response.status}`);
  return response.json();
}

function setupTheme() {
  const savedTheme = localStorage.getItem("hive-web-theme");
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;

  document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    localStorage.setItem("hive-web-theme", nextTheme);
  });
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function itemText(item) {
  return [
    item.title,
    item.status,
    item.project,
    item.chip,
    item.summary,
    item.body,
    ...allTags(item),
  ].join(" ").toLowerCase();
}

function allTags(item) {
  const values = [item.type, ...(Array.isArray(item.tags) ? item.tags : [])].filter(Boolean);
  return [...new Set(values.map((tag) => String(tag).trim()).filter(Boolean))];
}

function visibleTags(item, limit = 4) {
  return allTags(item).slice(0, limit);
}

function itemLabel(item) {
  return item.project || visibleTags(item, 1)[0] || "knowledge";
}

function filteredItems() {
  const query = document.querySelector("#filter-search")?.value.trim().toLowerCase() || "";
  const tag = document.querySelector("#filter-tag")?.value || "";
  const status = document.querySelector("#filter-status")?.value || "";
  return state.items.filter((item) => {
    if (tag && !allTags(item).includes(tag)) return false;
    if (status && item.status !== status) return false;
    return !query || itemText(item).includes(query);
  });
}

function paginationWindow(page, totalPages) {
  const pages = new Set([1, totalPages, page - 1, page, page + 1]);
  return [...pages].filter((value) => value >= 1 && value <= totalPages).sort((a, b) => a - b);
}

function renderOptions() {
  const tagSelect = document.querySelector("#filter-tag");
  const statusSelect = document.querySelector("#filter-status");
  if (!tagSelect || !statusSelect) return;

  const currentTag = tagSelect.value;
  const currentStatus = statusSelect.value;
  const tags = [...new Set(state.items.flatMap(allTags))].sort();
  const statuses = [...new Set(state.items.map((item) => item.status).filter(Boolean))].sort();

  tagSelect.innerHTML = '<option value="">All tags</option>' + tags.map((tag) => `<option value="${escapeHtml(tag)}">${escapeHtml(tag)}</option>`).join("");
  statusSelect.innerHTML = '<option value="">All statuses</option>' + statuses.map((status) => `<option value="${escapeHtml(status)}">${escapeHtml(status)}</option>`).join("");
  tagSelect.value = currentTag;
  statusSelect.value = currentStatus;
}

function emptyState() {
  return document.querySelector("#empty-state-template")?.content.cloneNode(true);
}

function renderPagination(totalItems) {
  const pagination = document.querySelector("#library-pagination");
  if (!pagination) return;

  const totalPages = Math.max(1, Math.ceil(totalItems / LIBRARY_PAGE_SIZE));
  state.libraryPage = Math.min(state.libraryPage, totalPages);

  if (totalItems <= LIBRARY_PAGE_SIZE) {
    pagination.innerHTML = "";
    pagination.hidden = true;
    return;
  }

  const page = state.libraryPage;
  const pages = paginationWindow(page, totalPages);
  pagination.hidden = false;
  pagination.innerHTML = `
    <div class="pagination__meta">Page ${page} / ${totalPages}</div>
    <div class="pagination__controls">
      <button class="button button-soft" type="button" data-page="${page - 1}" ${page === 1 ? "disabled" : ""}>Previous</button>
      ${pages.map((value) => `
        <button class="page-chip${value === page ? " is-active" : ""}" type="button" data-page="${value}" aria-current="${value === page ? "page" : "false"}">${value}</button>
      `).join("")}
      <button class="button button-soft" type="button" data-page="${page + 1}" ${page === totalPages ? "disabled" : ""}>Next</button>
    </div>
  `;
}

function renderKnowledgeList() {
  const list = document.querySelector("#knowledge-list");
  const counter = document.querySelector("[data-library-count]");
  if (!list) return;

  const items = filteredItems();
  const totalPages = Math.max(1, Math.ceil(items.length / LIBRARY_PAGE_SIZE));
  state.libraryPage = Math.min(state.libraryPage, totalPages);
  const start = (state.libraryPage - 1) * LIBRARY_PAGE_SIZE;
  const pageItems = items.slice(start, start + LIBRARY_PAGE_SIZE);
  if (counter) {
    counter.textContent = `${items.length} record${items.length === 1 ? "" : "s"} in view`;
  }

  list.innerHTML = "";
  if (!items.length) {
    list.append(emptyState());
    renderPagination(0);
    return;
  }

  pageItems.forEach((item) => {
    const tags = visibleTags(item);
    const link = document.createElement("a");
    link.className = "record-link fade-up";
    link.href = `/knowledge/${encodeURIComponent(item.slug)}/`;
    link.innerHTML = `
      <div class="record-topline">
        <span class="pill">${escapeHtml(item.status || "draft")}</span>
      </div>
      <h3>${escapeHtml(item.title)}</h3>
      <p>${escapeHtml(item.summary || item.source_path || "No summary yet.")}</p>
      <div class="record-meta">
        ${item.project ? `<span class="pill">${escapeHtml(item.project)}</span>` : ""}
        ${item.chip ? `<span class="pill">${escapeHtml(item.chip)}</span>` : ""}
        ${item.source_path ? `<span class="pill mono-pill">${escapeHtml(item.source_path)}</span>` : ""}
      </div>
      ${tags.length ? `<div class="tags">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
    `;
    list.appendChild(link);
  });
  renderPagination(items.length);
  revealNow(list);
}

function renderStats() {
  const projects = new Set(state.items.map((item) => item.project).filter(Boolean));
  const tags = new Set(state.items.flatMap(allTags));
  const stats = {
    articles: state.items.length,
    projects: projects.size,
    tags: tags.size,
    concepts: state.items.filter((item) => allTags(item).map((tag) => tag.toLowerCase()).includes("concept")).length,
  };
  Object.entries(stats).forEach(([key, value]) => {
    const node = document.querySelector(`[data-stat="${key}"]`);
    if (node) node.textContent = value;
  });
}

function classifyCollection(item) {
  const tags = allTags(item).map((tag) => tag.toLowerCase());
  if (tags.includes("bug")) return "bugs";
  if (tags.includes("concept")) return "concepts";
  return "implementation";
}

function renderBoard() {
  const board = document.querySelector("#synthesis-board");
  if (!board) return;
  const groups = [
    { id: "bugs", title: "Failure Notes", description: "Bugs, symptoms, and debugging findings." },
    { id: "concepts", title: "Design Notes", description: "Architecture, rollout, and decision records." },
    { id: "implementation", title: "Reference Notes", description: "Other implementation details and reusable technical guidance." },
  ];

  board.innerHTML = groups.map((group) => {
    const items = state.items.filter((item) => classifyCollection(item) === group.id);
    const visibleItems = items.slice(0, 6);
    const hiddenCount = Math.max(0, items.length - visibleItems.length);
    const body = visibleItems.length
      ? visibleItems.map((item) => `
          <a class="board-item" href="/knowledge/${encodeURIComponent(item.slug)}/">
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(itemLabel(item))}</span>
          </a>
        `).join("")
      : '<div class="empty-state"><strong>Empty</strong><span>No notes in this state.</span></div>';
    return `
      <article class="board-column fade-up">
        <h3>${group.title}<span>${items.length}</span></h3>
        <p class="muted">${group.description}</p>
        <div class="board-items">${body}</div>
        ${hiddenCount ? `<div class="board-footer"><span class="pill">+${hiddenCount} more</span><a class="board-link" href="#library">Browse full library</a></div>` : ""}
      </article>
    `;
  }).join("");
  revealNow(board);
}

function renderAll() {
  renderOptions();
  renderKnowledgeList();
  renderBoard();
  renderStats();
}

async function loadData() {
  try {
    const items = await api("/knowledge");
    state.items = items;
  } catch (error) {
    state.items = fallbackItems;
  }
  renderAll();
}

async function refreshLibrary() {
  try {
    state.items = await api("/knowledge");
    renderAll();
  } catch (error) {
    window.alert("Refresh requires the local Node server. Run: node apps/website/server.mjs");
  }
}

function clearFilters() {
  document.querySelector("#filter-search").value = "";
  document.querySelector("#filter-tag").value = "";
  document.querySelector("#filter-status").value = "";
  state.libraryPage = 1;
  renderKnowledgeList();
}

function setupFilters() {
  ["#filter-search", "#filter-tag", "#filter-status"].forEach((selector) => {
    document.querySelector(selector)?.addEventListener("input", () => {
      state.libraryPage = 1;
      renderKnowledgeList();
    });
  });
  document.querySelector("[data-sync]")?.addEventListener("click", refreshLibrary);
  document.querySelector("[data-clear-filters]")?.addEventListener("click", clearFilters);
  document.querySelector("#library-pagination")?.addEventListener("click", (event) => {
    const target = event.target.closest("[data-page]");
    if (!target) return;
    const nextPage = Number(target.dataset.page);
    if (!Number.isFinite(nextPage) || nextPage < 1) return;
    state.libraryPage = nextPage;
    renderKnowledgeList();
    document.querySelector("#library")?.scrollIntoView({ block: "start", behavior: "smooth" });
  });
}

function setupSearch() {
  const modal = document.querySelector("[data-search-modal]");
  const input = document.querySelector("#search-input");
  const results = document.querySelector("#search-results");
  const openButtons = document.querySelectorAll("[data-open-search]");
  if (!modal || !input || !results) return;

  const render = () => {
    const query = input.value.trim().toLowerCase();
    const matches = state.items.filter((item) => !query || itemText(item).includes(query)).slice(0, 8);
    results.innerHTML = matches.map((item) => `
      <a class="search-result" href="/knowledge/${encodeURIComponent(item.slug)}/">
        <strong>${escapeHtml(item.title)}</strong>
        <span>${escapeHtml(itemLabel(item))}</span>
      </a>
    `).join("");
  };

  const open = () => {
    modal.hidden = false;
    input.value = "";
    render();
    requestAnimationFrame(() => input.focus());
  };

  const close = () => {
    modal.hidden = true;
  };
  openButtons.forEach((button) => button.addEventListener("click", open));
  input.addEventListener("input", render);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) close();
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      open();
    }
    if (event.key === "Escape") close();
  });
}

function setupNavState() {
  const links = [...document.querySelectorAll(".nav a")];
  const sections = links.map((link) => document.querySelector(link.getAttribute("href"))).filter(Boolean);
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      links.forEach((link) => link.classList.toggle("is-active", link.getAttribute("href") === `#${entry.target.id}`));
    });
  }, { rootMargin: "-35% 0px -55% 0px" });
  sections.forEach((section) => observer.observe(section));
}

function setupReveal() {
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add("is-visible");
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.12 });
  document.querySelectorAll(".card, .panel, .board-column, .activity-card").forEach((item) => {
    item.classList.add("fade-up");
    observer.observe(item);
  });
}

function revealNow(root) {
  root.querySelectorAll(".fade-up").forEach((item) => requestAnimationFrame(() => item.classList.add("is-visible")));
}

setupTheme();
setupFilters();
setupSearch();
setupNavState();
setupReveal();
loadData();
