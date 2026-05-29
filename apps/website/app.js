const state = {
  items: [],
};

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
    item.type,
    item.status,
    item.project,
    item.chip,
    item.summary,
    item.body,
    ...(item.tags || []),
  ].join(" ").toLowerCase();
}

function filteredItems() {
  const query = document.querySelector("#filter-search")?.value.trim().toLowerCase() || "";
  const type = document.querySelector("#filter-type")?.value || "";
  const status = document.querySelector("#filter-status")?.value || "";
  return state.items.filter((item) => {
    if (type && item.type !== type) return false;
    if (status && item.status !== status) return false;
    return !query || itemText(item).includes(query);
  });
}

function renderOptions() {
  const typeSelect = document.querySelector("#filter-type");
  const statusSelect = document.querySelector("#filter-status");
  if (!typeSelect || !statusSelect) return;

  const currentType = typeSelect.value;
  const currentStatus = statusSelect.value;
  const types = [...new Set(state.items.map((item) => item.type).filter(Boolean))].sort();
  const statuses = [...new Set(state.items.map((item) => item.status).filter(Boolean))].sort();

  typeSelect.innerHTML = '<option value="">All types</option>' + types.map((type) => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join("");
  statusSelect.innerHTML = '<option value="">All statuses</option>' + statuses.map((status) => `<option value="${escapeHtml(status)}">${escapeHtml(status)}</option>`).join("");
  typeSelect.value = currentType;
  statusSelect.value = currentStatus;
}

function emptyState() {
  return document.querySelector("#empty-state-template")?.content.cloneNode(true);
}

function renderKnowledgeList() {
  const list = document.querySelector("#knowledge-list");
  const counter = document.querySelector("[data-library-count]");
  if (!list) return;

  const items = filteredItems();
  if (counter) {
    counter.textContent = `${items.length} record${items.length === 1 ? "" : "s"} in view`;
  }

  list.innerHTML = "";
  if (!items.length) {
    list.append(emptyState());
    return;
  }

  items.forEach((item) => {
    const link = document.createElement("a");
    link.className = "record-link fade-up";
    link.href = `/knowledge/${encodeURIComponent(item.slug)}/`;
    link.innerHTML = `
      <div class="record-topline">
        <span class="pill type">${escapeHtml(item.type || "note")}</span>
        <span class="pill">${escapeHtml(item.status || "draft")}</span>
      </div>
      <h3>${escapeHtml(item.title)}</h3>
      <p>${escapeHtml(item.summary || item.source_path || "No summary yet.")}</p>
      <div class="record-meta">
        ${item.project ? `<span class="pill">${escapeHtml(item.project)}</span>` : ""}
        ${item.chip ? `<span class="pill">${escapeHtml(item.chip)}</span>` : ""}
        ${item.source_path ? `<span class="pill mono-pill">${escapeHtml(item.source_path)}</span>` : ""}
      </div>
    `;
    list.appendChild(link);
  });
  revealNow(list);
}

function renderStats() {
  const projects = new Set(state.items.map((item) => item.project).filter(Boolean));
  const tags = new Set(state.items.flatMap((item) => item.tags || []).filter(Boolean));
  const stats = {
    articles: state.items.length,
    projects: projects.size,
    tags: tags.size,
    concepts: state.items.filter((item) => item.type === "concept").length,
  };
  Object.entries(stats).forEach(([key, value]) => {
    const node = document.querySelector(`[data-stat="${key}"]`);
    if (node) node.textContent = value;
  });
}

function classifyCollection(item) {
  const type = String(item.type || "").toLowerCase();
  if (type === "bug") return "bugs";
  if (type === "concept") return "concepts";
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
    const body = items.length
      ? items.map((item) => `
          <a class="board-item" href="/knowledge/${encodeURIComponent(item.slug)}/">
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(item.project || item.type || "knowledge")}</span>
          </a>
        `).join("")
      : '<div class="empty-state"><strong>Empty</strong><span>No notes in this state.</span></div>';
    return `<article class="board-column fade-up"><h3>${group.title}<span>${items.length}</span></h3><p class="muted">${group.description}</p><div class="board-items">${body}</div></article>`;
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
  document.querySelector("#filter-type").value = "";
  document.querySelector("#filter-status").value = "";
  renderKnowledgeList();
}

function setupFilters() {
  ["#filter-search", "#filter-type", "#filter-status"].forEach((selector) => {
    document.querySelector(selector)?.addEventListener("input", renderKnowledgeList);
  });
  document.querySelector("[data-sync]")?.addEventListener("click", refreshLibrary);
  document.querySelector("[data-clear-filters]")?.addEventListener("click", clearFilters);
}

function setupSearch() {
  const modal = document.querySelector("[data-search-modal]");
  const input = document.querySelector("#search-input");
  const results = document.querySelector("#search-results");
  const askButton = document.querySelector("#ask-agent-button");
  const agentPanel = document.querySelector("#search-agent-panel");
  const agentStatus = document.querySelector("#search-agent-status");
  const agentAnswer = document.querySelector("#search-agent-answer");
  const agentSources = document.querySelector("#search-agent-sources");
  const openButtons = document.querySelectorAll("[data-open-search]");
  if (!modal || !input || !results || !askButton || !agentPanel || !agentStatus || !agentAnswer || !agentSources) return;

  const clearAgentPanel = () => {
    agentPanel.hidden = true;
    agentStatus.textContent = "Idle";
    agentAnswer.innerHTML = "";
    agentSources.innerHTML = "";
  };

  const renderAgentResponse = (payload) => {
    agentPanel.hidden = false;
    agentStatus.textContent = `${payload.model || "agent"} | ${payload.retrieval_mode || "search"}`;
    agentAnswer.innerHTML = escapeHtml(payload.answer || "").replace(/\n/g, "<br>");
    const sources = Array.isArray(payload.sources) ? payload.sources : [];
    agentSources.innerHTML = sources.map((source, index) => `
      <a class="search-agent-source" href="/knowledge/${encodeURIComponent(source.slug || "")}/">
        <strong>[Source ${index + 1}] ${escapeHtml(source.title || source.slug || "Untitled")}</strong>
        <span>${escapeHtml(source.project || source.type || "")}</span>
        <span>${escapeHtml(source.source_path || "")}</span>
      </a>
    `).join("");
  };

  const render = () => {
    const query = input.value.trim().toLowerCase();
    const matches = state.items.filter((item) => !query || itemText(item).includes(query)).slice(0, 8);
    results.innerHTML = matches.map((item) => `
      <a class="search-result" href="/knowledge/${encodeURIComponent(item.slug)}/">
        <strong>${escapeHtml(item.title)}</strong>
        <span>${escapeHtml(item.project || item.type || "knowledge")}</span>
      </a>
    `).join("");
  };

  const open = () => {
    modal.hidden = false;
    input.value = "";
    clearAgentPanel();
    render();
    requestAnimationFrame(() => input.focus());
  };

  const close = () => {
    modal.hidden = true;
  };

  const askAgent = async () => {
    const question = input.value.trim();
    if (!question) return;
    askButton.disabled = true;
    agentPanel.hidden = false;
    agentStatus.textContent = "Searching llm_wiki...";
    agentAnswer.innerHTML = "";
    agentSources.innerHTML = "";
    try {
      const payload = await api("/knowledge/ask", {
        method: "POST",
        body: JSON.stringify({ question }),
      });
      renderAgentResponse(payload);
    } catch (error) {
      agentPanel.hidden = false;
      agentStatus.textContent = "Failed";
      agentAnswer.textContent = error.message;
      agentSources.innerHTML = "";
    } finally {
      askButton.disabled = false;
    }
  };

  openButtons.forEach((button) => button.addEventListener("click", open));
  input.addEventListener("input", render);
  askButton.addEventListener("click", askAgent);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) close();
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      open();
    }
    if (modal.hidden === false && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      askAgent();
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
