const state = {
  user: null,
  sessions: [],
  activeSessionId: null,
  messages: [],
  busy: false,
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

function setupTheme() {
  const savedTheme = localStorage.getItem("hive-web-theme");
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    localStorage.setItem("hive-web-theme", nextTheme);
  });
}

function setStatus(message, isError = false) {
  const node = document.getElementById("agent-status");
  if (!node) return;
  if (!message) {
    node.hidden = true;
    node.textContent = "";
    node.classList.remove("is-error");
    return;
  }
  node.hidden = false;
  node.textContent = message;
  node.classList.toggle("is-error", isError);
}

function setBusy(busy) {
  state.busy = busy;
  const button = document.getElementById("agent-send-button");
  const textarea = document.getElementById("agent-question");
  if (button) button.disabled = busy;
  if (textarea) textarea.disabled = busy;
}

function formatDateTime(value) {
  if (!value) return "";
  const parsed = new Date(String(value).replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

function renderUser() {
  const node = document.getElementById("agent-user");
  if (!node || !state.user) return;
  node.innerHTML = `<strong>${escapeHtml(state.user.display_name)}</strong><span>${escapeHtml(state.user.role)} | ${escapeHtml(state.user.email)}</span>`;
}

function activeSession() {
  return state.sessions.find((item) => item.id === state.activeSessionId) || null;
}

function renderSessions() {
  const list = document.getElementById("agent-session-list");
  if (!list) return;
  if (!state.sessions.length) {
    list.innerHTML = '<div class="empty-state"><strong>No sessions yet.</strong><span>Create a new chat to start saving history.</span></div>';
    return;
  }
  list.innerHTML = state.sessions.map((session) => `
    <div class="agent-session${session.id === state.activeSessionId ? " is-active" : ""}">
      <button class="agent-session-select" type="button" data-session-id="${session.id}">
        <strong>${escapeHtml(session.title || `Session ${session.id}`)}</strong>
        <span>${escapeHtml(`${session.message_count || 0} messages`)}</span>
        <span>${escapeHtml(formatDateTime(session.updated_at || session.last_message_at || session.created_at))}</span>
      </button>
      <button class="agent-session-delete" type="button" data-delete-session-id="${session.id}" aria-label="Delete ${escapeHtml(session.title || `Session ${session.id}`)}">Delete</button>
    </div>
  `).join("");
}

function setupSessionListEvents() {
  const list = document.getElementById("agent-session-list");
  if (!list) return;
  list.addEventListener("click", (event) => {
    const deleteButton = event.target.closest("[data-delete-session-id]");
    if (deleteButton) {
      event.preventDefault();
      event.stopPropagation();
      deleteSession(Number(deleteButton.dataset.deleteSessionId));
      return;
    }
    const selectButton = event.target.closest("[data-session-id]");
    if (selectButton) {
      selectSession(Number(selectButton.dataset.sessionId));
    }
  });
}

function renderMessages() {
  const thread = document.getElementById("agent-thread");
  const title = document.getElementById("agent-session-title");
  const meta = document.getElementById("agent-session-meta");
  const session = activeSession();
  if (title) title.textContent = session?.title || "New session";
  if (meta) meta.textContent = session ? `Session #${session.id} | ${session.message_count || state.messages.length} messages` : "No session selected";
  if (!thread) return;
  if (!state.messages.length) {
    thread.innerHTML = `
      <div class="empty-state">
        <strong>Empty conversation.</strong>
        <span>Nhập câu hỏi để tạo session mới hoặc tiếp tục session đang chọn.</span>
      </div>
    `;
    return;
  }
  thread.innerHTML = state.messages.map((message) => `
    <article class="agent-message agent-message-${escapeHtml(message.role)}">
      <div class="agent-message-head">
        <strong>${escapeHtml(message.role === "assistant" ? "Agent" : "You")}</strong>
        <span>${escapeHtml(formatDateTime(message.created_at))}</span>
      </div>
      <div class="agent-message-body">${escapeHtml(message.content || "").replace(/\n/g, "<br>")}</div>
      ${message.role === "assistant" && Array.isArray(message.sources) && message.sources.length ? `
        <div class="agent-message-sources">
          ${message.sources.map((source, index) => `
            <a class="agent-source" href="/knowledge/${encodeURIComponent(source.slug || "")}/">
              <strong>[Source ${index + 1}] ${escapeHtml(source.title || source.slug || "Untitled")}</strong>
              <span>${escapeHtml(source.project || source.type || "")}</span>
            </a>
          `).join("")}
        </div>
      ` : ""}
    </article>
  `).join("");
  thread.scrollTop = thread.scrollHeight;
}

async function loadSessions(preferredSessionId = state.activeSessionId) {
  const payload = await api("/api/chat/sessions");
  state.sessions = payload.sessions || [];
  if (preferredSessionId && state.sessions.some((item) => item.id === preferredSessionId)) {
    state.activeSessionId = preferredSessionId;
  } else if (!state.activeSessionId && state.sessions[0]) {
    state.activeSessionId = state.sessions[0].id;
  }
  renderSessions();
}

async function selectSession(sessionId) {
  state.activeSessionId = sessionId;
  const payload = await api(`/api/chat/sessions/${sessionId}/messages`);
  state.messages = payload.messages || [];
  renderSessions();
  renderMessages();
}

async function createSession() {
  const payload = await api("/api/chat/sessions", {
    method: "POST",
    body: JSON.stringify({ title: "" }),
  });
  await loadSessions(payload.session.id);
  state.messages = [];
  renderMessages();
}

async function ensureSession() {
  if (state.activeSessionId) return state.activeSessionId;
  const payload = await api("/api/chat/sessions", {
    method: "POST",
    body: JSON.stringify({ title: "" }),
  });
  state.activeSessionId = payload.session.id;
  await loadSessions(payload.session.id);
  return state.activeSessionId;
}

async function deleteSession(sessionId) {
  if (!sessionId) return;
  const session = state.sessions.find((item) => item.id === sessionId);
  const label = session?.title || `Session ${sessionId}`;
  if (!window.confirm(`Delete "${label}" and its messages?`)) return;
  try {
    setBusy(true);
    await api(`/api/chat/sessions/${sessionId}`, { method: "DELETE" });
    if (state.activeSessionId === sessionId) {
      state.activeSessionId = null;
      state.messages = [];
    }
    await loadSessions(null);
    if (state.activeSessionId) {
      await selectSession(state.activeSessionId);
    } else {
      renderMessages();
    }
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    setBusy(false);
  }
}

async function submitQuestion(event) {
  event.preventDefault();
  const textarea = document.getElementById("agent-question");
  const question = textarea.value.trim();
  if (!question || state.busy) return;
  try {
    setBusy(true);
    setStatus("Ask Agent is using llm_wiki tools and saving to session...");
    const sessionId = await ensureSession();
    const payload = await api(`/api/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      body: JSON.stringify({ question }),
    });
    textarea.value = "";
    state.activeSessionId = payload.session.id;
    state.messages = payload.messages || [];
    await loadSessions(payload.session.id);
    renderMessages();
    setStatus("");
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    setBusy(false);
  }
}

async function logout() {
  await api("/api/auth/logout", { method: "POST", body: "{}" });
  window.location.href = "/login.html";
}

async function init() {
  setupTheme();
  const session = await api("/api/auth/session");
  if (!session.user) {
    window.location.href = "/login.html";
    return;
  }
  state.user = session.user;
  renderUser();
  setupSessionListEvents();
  document.getElementById("agent-form").addEventListener("submit", submitQuestion);
  document.getElementById("new-chat-button").addEventListener("click", createSession);
  document.getElementById("agent-logout").addEventListener("click", logout);
  await loadSessions();
  if (state.activeSessionId) {
    await selectSession(state.activeSessionId);
  } else {
    renderMessages();
  }
}

init().catch((error) => {
  setStatus(error.message, true);
});
