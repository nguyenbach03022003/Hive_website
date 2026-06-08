const state = {
  user: null,
  traces: [],
  selectedRunId: "",
  selectedCallIndex: 1,
  traceTab: "summary",
  autoRefreshTimer: null,
  loadingConfig: false,
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed: ${response.status}`);
  return payload;
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function setText(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = value;
}

function setValue(id, value) {
  const node = document.getElementById(id);
  if (node) node.value = value ?? "";
}

function setChecked(id, value) {
  const node = document.getElementById(id);
  if (node) node.checked = Boolean(value);
}

function showConsole(show) {
  document.getElementById("login-panel").classList.toggle("hidden", show);
  document.getElementById("console-main").classList.toggle("hidden", !show);
}

function readDraftConfig() {
  const apiKey = document.getElementById("api-key").value.trim();
  const config = {
    provider: document.getElementById("provider-select").value,
    api: {
      baseUrl: document.getElementById("api-base-url").value.trim(),
      clearApiKey: document.getElementById("api-clear-key").checked,
    },
    cli: {
      codexCommand: document.getElementById("codex-command").value.trim(),
      claudeCommand: document.getElementById("claude-command").value.trim(),
    },
    model: {
      name: document.getElementById("model-name").value.trim(),
      thinkingMode: document.getElementById("thinking-mode").value,
      thinkingBudgetTokens: Number(document.getElementById("thinking-budget").value || 0),
    },
    trace: {
      enabled: document.getElementById("trace-enabled").checked,
      maxRuns: Number(document.getElementById("trace-limit").value || 30),
    },
  };
  if (apiKey) config.api.apiKey = apiKey;
  return config;
}

function renderProviderPanels() {
  const provider = document.getElementById("provider-select").value;
  document.querySelectorAll("[data-provider-panel]").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.providerPanel !== provider);
  });
}

function renderConfig(config) {
  state.loadingConfig = true;
  setValue("provider-select", config.provider);
  setValue("model-name", config.model?.name);
  setValue("thinking-mode", config.model?.thinkingMode || (config.model?.thinking ? "auto" : "off"));
  setValue("thinking-budget", config.model?.thinkingBudgetTokens || 0);
  setValue("api-base-url", config.api?.baseUrl);
  setValue("api-key", "");
  setChecked("api-clear-key", false);
  setText("api-key-state", config.api?.apiKeyConfigured ? "API key is configured on the server." : "No API key is configured.");
  setValue("codex-command", config.cli?.codexCommand || "codex.cmd");
  setValue("claude-command", config.cli?.claudeCommand || "claude.cmd");
  setChecked("trace-enabled", config.trace?.enabled);
  setValue("trace-limit", config.trace?.maxRuns || 30);
  renderProviderPanels();
  setText("save-state", `Saved: ${config.model?.name || ""}`);
  state.loadingConfig = false;
}

function renderUser(user) {
  state.user = user;
  setText("user-label", user ? `${user.display_name || user.email} | ${user.role}` : "No session");
}

function stringify(value) {
  return JSON.stringify(value, null, 2);
}

function getSelectedTrace() {
  return state.traces.find((trace) => trace.manifest?.run_id === state.selectedRunId) || state.traces[0] || null;
}

function getSelectedCall(trace) {
  return (trace?.calls || []).find((call) => Number(call.call_index) === Number(state.selectedCallIndex)) || trace?.calls?.[0] || null;
}

function callStatus(call) {
  if (call?.request && call?.response) return "request + response";
  if (call?.request) return "request pending response";
  if (call?.response) return "response without request";
  return "empty";
}

function traceSummary(trace) {
  const manifest = trace.manifest || {};
  return [
    `Run: ${manifest.run_id || ""}`,
    `Agent: ${manifest.agent || ""}`,
    `Target: ${manifest.target_file || ""}`,
    `Mode: ${manifest.mode || ""}`,
    `Engine: ${manifest.engine || ""}`,
    `Started: ${manifest.started_at_utc || ""}`,
    `Calls: ${(trace.calls || []).length}`,
    "",
    ...(trace.calls || []).map((call) => {
      const request = call.request || {};
      const response = call.response || {};
      return [
        `Call ${call.call_index}`,
        `  model: ${request.model || response.model || ""}`,
        `  temperature: ${request.temperature ?? ""}`,
        `  request: ${request.timestamp_utc || "missing"}`,
        `  response: ${response.timestamp_utc || "missing"}`,
      ].join("\n");
    }),
  ].join("\n");
}

function traceTabText(trace) {
  if (!trace) return "Select a trace run.";
  const call = getSelectedCall(trace);
  if (state.traceTab === "summary") return traceSummary(trace);
  if (state.traceTab === "manifest") return stringify(trace.manifest || {});
  if (state.traceTab === "request") return stringify(call?.request || {});
  if (state.traceTab === "response") return stringify(call?.response || {});
  return traceSummary(trace);
}

function filteredTraces() {
  const agent = document.getElementById("trace-agent-filter").value;
  const query = document.getElementById("trace-search").value.trim().toLowerCase();
  return state.traces.filter((trace) => {
    const manifest = trace.manifest || {};
    if (agent && manifest.agent !== agent) return false;
    if (!query) return true;
    const haystack = [
      manifest.run_id,
      manifest.agent,
      manifest.target_file,
      manifest.mode,
      manifest.engine,
      ...(trace.calls || []).map((call) => `${call.request?.model || ""} ${call.response?.model || ""}`),
    ].join(" ").toLowerCase();
    return haystack.includes(query);
  });
}

function renderTraceFilters() {
  const select = document.getElementById("trace-agent-filter");
  const current = select.value;
  const agents = [...new Set(state.traces.map((trace) => trace.manifest?.agent).filter(Boolean))].sort();
  select.innerHTML = '<option value="">All agents</option>' + agents.map((agent) => `<option value="${escapeHtml(agent)}">${escapeHtml(agent)}</option>`).join("");
  if (agents.includes(current)) select.value = current;
}

function renderTraces() {
  const list = document.getElementById("trace-list");
  const calls = document.getElementById("trace-call-list");
  const detail = document.getElementById("trace-detail");
  renderTraceFilters();
  const traces = filteredTraces();
  setText("trace-count-label", `${traces.length} of ${state.traces.length} runs`);
  if (!traces.length) {
    list.innerHTML = '<p class="muted">No traces found.</p>';
    calls.innerHTML = "";
    detail.textContent = "No trace runs are available.";
    setText("trace-selection-label", "No run selected");
    return;
  }
  if (!traces.some((trace) => trace.manifest?.run_id === state.selectedRunId)) {
    state.selectedRunId = traces[0].manifest?.run_id || "";
    state.selectedCallIndex = traces[0].calls?.[0]?.call_index || 1;
    state.traceTab = traces[0].calls?.[0]?.response ? "summary" : "request";
  }
  list.innerHTML = traces.map((trace) => {
    const manifest = trace.manifest || {};
    const active = manifest.run_id === state.selectedRunId ? " active" : "";
    const hasRequest = (trace.calls || []).some((call) => call.request);
    const hasResponse = (trace.calls || []).some((call) => call.response);
    const status = hasResponse ? "complete" : hasRequest ? "request captured" : "manifest only";
    return `
      <button class="trace-item${active}" type="button" data-run-id="${escapeHtml(manifest.run_id || "")}">
        <strong>${escapeHtml(manifest.agent || "agent")}</strong>
        <span>${escapeHtml(manifest.started_at_utc || "")}</span>
        <span>${escapeHtml(status)}</span>
        <code>${escapeHtml(manifest.target_file || "")}</code>
      </button>
    `;
  }).join("");
  const selected = getSelectedTrace();
  const selectedCalls = selected?.calls || [];
  if (!selectedCalls.some((call) => Number(call.call_index) === Number(state.selectedCallIndex))) {
    state.selectedCallIndex = selectedCalls[0]?.call_index || 1;
    state.traceTab = selectedCalls[0]?.response ? state.traceTab : "request";
  }
  calls.innerHTML = selectedCalls.length
    ? selectedCalls.map((call) => {
      const active = Number(call.call_index) === Number(state.selectedCallIndex) ? " active" : "";
      const model = call.request?.model || call.response?.model || "";
      return `<button class="trace-call${active}" type="button" data-call-index="${call.call_index}">Call ${call.call_index}<br><span class="muted">${escapeHtml(callStatus(call))}</span><br><span class="muted">${escapeHtml(model)}</span></button>`;
    }).join("")
    : '<p class="muted">No calls in this run.</p>';
  detail.textContent = traceTabText(selected);
  setText("trace-selection-label", selected?.manifest?.run_id || "No run selected");
  document.querySelectorAll("[data-trace-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.traceTab === state.traceTab);
  });
  list.querySelectorAll("[data-run-id]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedRunId = button.dataset.runId;
      state.selectedCallIndex = 1;
      const selectedAfterClick = getSelectedTrace();
      state.traceTab = selectedAfterClick?.calls?.[0]?.response ? "summary" : "request";
      renderTraces();
    });
  });
  calls.querySelectorAll("[data-call-index]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedCallIndex = Number(button.dataset.callIndex);
      const clickedCall = getSelectedCall(getSelectedTrace());
      if (clickedCall?.request && !clickedCall?.response) state.traceTab = "request";
      renderTraces();
    });
  });
}

async function loadConfig() {
  const payload = await api("/api/admin/config");
  renderUser(payload.user);
  renderConfig(payload.config);
  showConsole(true);
  setText("save-state", "Loaded");
}

async function loadSession() {
  const payload = await api("/api/auth/session");
  if (!payload.user) {
    showConsole(false);
    return;
  }
  renderUser(payload.user);
  await loadConfig();
  await loadTraces();
}

async function login(event) {
  event.preventDefault();
  setText("login-status", "Signing in...");
  try {
    await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: document.getElementById("login-email").value,
        password: document.getElementById("login-password").value,
      }),
    });
    setText("login-status", "");
    await loadSession();
  } catch (error) {
    setText("login-status", error.message);
  }
}

async function logout() {
  await api("/api/auth/logout", { method: "POST", body: "{}" });
  renderUser(null);
  showConsole(false);
}

async function saveConfig(event) {
  event.preventDefault();
  setText("save-state", "Saving...");
  try {
    const payload = await api("/api/admin/config", {
      method: "POST",
      body: JSON.stringify({ config: readDraftConfig() }),
    });
    renderConfig(payload.config);
    setText("save-state", `Saved: ${payload.config.model?.name || ""}`);
  } catch (error) {
    setText("save-state", error.message);
  }
}

async function testConnection() {
  setText("test-label", "Testing...");
  setText("test-output", "Running connection test...");
  try {
    const payload = await api("/api/admin/config/test", {
      method: "POST",
      body: JSON.stringify({ config: readDraftConfig() }),
    });
    setText("test-label", "OK");
    setText("test-output", stringify(payload.result));
  } catch (error) {
    setText("test-label", "Failed");
    setText("test-output", error.message);
  }
}

async function loadTraces() {
  const limit = Number(document.getElementById("trace-limit").value || 30);
  const payload = await api(`/api/admin/traces?limit=${encodeURIComponent(limit)}`);
  state.traces = payload.traces || [];
  if (!state.traces.some((trace) => trace.manifest?.run_id === state.selectedRunId)) {
    state.selectedRunId = "";
  }
  renderTraces();
}

function toggleAutoRefresh() {
  if (state.autoRefreshTimer) {
    clearInterval(state.autoRefreshTimer);
    state.autoRefreshTimer = null;
  }
  if (document.getElementById("trace-auto-refresh").checked) {
    state.autoRefreshTimer = setInterval(() => loadTraces().catch(() => {}), 2500);
  }
}

document.getElementById("login-form").addEventListener("submit", login);
document.getElementById("logout-button").addEventListener("click", logout);
document.getElementById("server-config-form").addEventListener("submit", saveConfig);
document.getElementById("provider-select").addEventListener("change", renderProviderPanels);
document.getElementById("server-config-form").addEventListener("input", () => {
  if (!state.loadingConfig) setText("save-state", "Unsaved changes");
});
document.getElementById("test-connection").addEventListener("click", testConnection);
document.getElementById("refresh-traces").addEventListener("click", loadTraces);
document.getElementById("trace-agent-filter").addEventListener("change", renderTraces);
document.getElementById("trace-search").addEventListener("input", renderTraces);
document.getElementById("trace-auto-refresh").addEventListener("change", toggleAutoRefresh);
document.querySelectorAll("[data-trace-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    state.traceTab = button.dataset.traceTab;
    renderTraces();
  });
});

loadSession().catch((error) => {
  setText("login-status", error.message);
  showConsole(false);
});
