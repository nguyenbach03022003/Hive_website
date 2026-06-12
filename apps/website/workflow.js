const state = {
  user: null,
  cases: [],
  selectedCaseId: null,
  selectedCase: null,
  events: [],
  activeTab: "raw",
};
const BACKGROUND_PUBLISH_STAGES = new Set(["auto_publish_queued", "hive_running", "llm_wiki_waiting", "bee_running"]);

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Request failed: ${response.status}`);
  }
  return payload;
}

async function uploadApi(path, formData) {
  const response = await fetch(path, {
    method: "POST",
    body: formData,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Upload failed: ${response.status}`);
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

function canApprove() {
  return ["senior", "admin"].includes(state.user?.role);
}

function isOperator() {
  return state.user?.role === "operator";
}

function canManagePublishing() {
  return ["senior", "admin"].includes(state.user?.role);
}

function formatStageLabel(stage) {
  const normalized = String(stage || "").toLowerCase();
  return {
    raw_submitted: "Raw submitted",
    awaiting_author: "Awaiting author",
    pr_clarify: "Need clarification",
    awaiting_approval: "Awaiting approval",
    auto_publish_queued: "Queued",
    hive_running: "Hive running",
    llm_wiki_waiting: "Waiting for llm_wiki",
    bee_running: "Bee running",
    hive_staged: "Hive staged",
    approved: "Approved",
    published: "Published",
  }[normalized] || stage || "Unknown";
}

function queueStatusText(item) {
  const queue = item?.publish_queue;
  if (!queue) return "";
  if (queue.is_active) return "Processing now";
  if (queue.is_queued && queue.position) return `Queue #${queue.position}`;
  return "";
}

function publishReasonText(item) {
  if (!item) return "";
  const stage = String(item.current_stage || "").toLowerCase();
  const queue = item.publish_queue || {};
  if (stage === "auto_publish_queued") {
    if (queue.position && queue.position > 1) return `Waiting for ${queue.position - 1} file(s) ahead in the publish queue`;
    return "Queued and waiting for the publish worker";
  }
  if (stage === "hive_running") {
    return "Hive_Agent is preparing the llm_wiki handoff";
  }
  if (stage === "llm_wiki_waiting") {
    return "Bee_Agent has not started yet because llm_wiki ingest is still running";
  }
  if (stage === "bee_running") {
    return "Bee_Agent is publishing the website page now";
  }
  if (stage === "published") {
    return "Publish completed";
  }
  if (stage === "hive_staged") {
    return item.last_error
      ? "Hive finished, but publish stopped before Bee_Agent could complete"
      : "Hive finished and Bee_Agent has not completed yet";
  }
  return "";
}

function setStatus(message, isError = false) {
  const node = document.getElementById("case-error");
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

function setUserUI() {
  const userNode = document.getElementById("workspace-user");
  const roleNode = document.getElementById("case-role-pill");
  if (userNode) {
    userNode.innerHTML = state.user
      ? `<strong>${escapeHtml(state.user.display_name)}</strong><span>${escapeHtml(state.user.role)} | ${escapeHtml(state.user.email)}</span>`
      : "";
  }
  if (roleNode) {
    roleNode.textContent = state.user ? state.user.role : "No session";
  }
  applyRoleUI();
}

function toggleHidden(id, hidden) {
  const node = document.getElementById(id);
  if (node) node.hidden = hidden;
}

function applyRoleUI() {
  toggleHidden("event-log-card", isOperator());
}

function renderCaseList() {
  const list = document.getElementById("case-list");
  const count = document.getElementById("case-count");
  if (!list || !count) return;
  count.textContent = `${state.cases.length} case${state.cases.length === 1 ? "" : "s"}`;
  list.innerHTML = state.cases.map((item) => {
    const active = item.id === state.selectedCaseId ? " is-active" : "";
    const queueText = queueStatusText(item);
    const reasonText = publishReasonText(item);
    return `
      <button class="workflow-case${active}" type="button" data-case-id="${item.id}">
        <strong>${escapeHtml(item.title)}</strong>
        <span>${escapeHtml(formatStageLabel(item.current_stage))}</span>
        <span>${escapeHtml(reasonText || queueText || "No publish job")}</span>
        <span>${escapeHtml(item.owner_email)}</span>
      </button>
    `;
  }).join("");
  list.querySelectorAll("[data-case-id]").forEach((button) => {
    button.addEventListener("click", () => selectCase(Number(button.dataset.caseId)));
  });
}

function renderSummary() {
  const item = state.selectedCase;
  const approvalLabel = item
    ? ((item.pr_verdict === "PASS" && ["pending", ""].includes(String(item.approval_status || "").toLowerCase()))
      ? "ready"
      : (item.approval_status || "pending"))
    : "pending";
  document.getElementById("case-title").textContent = item ? item.title : "Select a case";
  const stagePill = document.getElementById("case-stage-pill");
  if (stagePill) {
    stagePill.textContent = item ? formatStageLabel(item.current_stage) : "Idle";
    stagePill.className = `workflow-badge ${stageBadgeClass(item?.current_stage)}`;
  }
  const queueText = queueStatusText(item);
  const reasonText = publishReasonText(item);
  document.getElementById("case-meta").innerHTML = item ? `
    <span><strong>Owner:</strong> ${escapeHtml(item.owner_email)}</span>
    <span><strong>Raw:</strong> ${escapeHtml(item.raw_filename)}</span>
    <span><strong>PR:</strong> <span class="workflow-badge ${verdictBadgeClass(item.pr_verdict)}">${escapeHtml(item.pr_verdict || "pending")}</span></span>
    <span><strong>Approval:</strong> ${escapeHtml(approvalLabel)}</span>
    <span><strong>llm_wiki:</strong> ${escapeHtml(item.llm_wiki_mode || "not-started")}</span>
    ${queueText ? `<span><strong>Publish queue:</strong> ${escapeHtml(queueText)}</span>` : ""}
    ${reasonText ? `<span><strong>Reason:</strong> ${escapeHtml(reasonText)}</span>` : ""}
  ` : "";

  const actions = document.getElementById("case-actions");
  if (!actions) return;
  if (!item) {
    actions.innerHTML = "";
    return;
  }
  const buttons = isOperator()
    ? [
      { id: "run-doc", label: "Generate Draft" },
      { id: "run-pr", label: item.pr_verdict === "PASS" ? "Re-run PR" : (item.question_path ? "Submit Answers" : "Submit for PR"), disabled: !item.draft_path },
    ]
    : [
      { id: "run-doc", label: "Run Doc_Agent" },
      { id: "run-pr", label: "Run PR_Agent", disabled: !item.draft_path },
      {
        id: "approve",
        label: "Approve Note",
        disabled: item.pr_verdict !== "PASS"
          || !item.synthesis_path
          || !canApprove()
          || String(item.approval_status || "").toLowerCase() === "approved"
          || BACKGROUND_PUBLISH_STAGES.has(String(item.current_stage || "").toLowerCase())
          || String(item.current_stage || "").toLowerCase() === "published",
      },
    ];
  actions.innerHTML = buttons.map((button) => `
    <button class="button button-soft" type="button" data-action="${button.id}" ${button.disabled ? "disabled" : ""}>${button.label}</button>
  `).join("");
  actions.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", () => performAction(button.dataset.action));
  });
}

function fillEditor(id, value) {
  const node = document.getElementById(id);
  if (!node) return;
  const nextValue = value || "";
  const isFocusedEditable = document.activeElement === node && !node.readOnly && !node.disabled;
  if (isFocusedEditable) return;
  if (node.value !== nextValue) node.value = nextValue;
}

function formatTraceRuns(traceRuns = []) {
  if (!traceRuns.length) return "";
  return traceRuns.map((trace, index) => {
    const lines = [
      `######## TRACE RUN ${index + 1} ########`,
      `Run ID: ${trace.manifest?.run_id || ""}`,
      `Agent: ${trace.manifest?.agent || ""}`,
      `Target: ${trace.manifest?.target_file || ""}`,
      `Mode: ${trace.manifest?.mode || ""}`,
      `Engine: ${trace.manifest?.engine || ""}`,
      `Started: ${trace.manifest?.started_at_utc || ""}`,
      "",
    ];

    (trace.calls || []).forEach((call) => {
      lines.push(`===== CALL ${call.call_index || "?"} REQUEST =====`);
      lines.push(JSON.stringify(call.request || {}, null, 2));
      lines.push("");
      lines.push(`===== CALL ${call.call_index || "?"} RESPONSE =====`);
      lines.push(JSON.stringify(call.response || {}, null, 2));
      lines.push("");
    });

    return lines.join("\n").trim();
  }).join("\n\n");
}

function setPaneVisibility(contentId, emptyId, hasContent) {
  const contentNode = document.getElementById(contentId);
  const emptyNode = document.getElementById(emptyId);
  if (contentNode) contentNode.hidden = !hasContent;
  if (emptyNode) emptyNode.hidden = hasContent;
}

function setLabel(id, value, fallback) {
  const node = document.getElementById(id);
  if (node) node.textContent = value || fallback;
}

function verdictBadgeClass(verdict) {
  const normalized = String(verdict || "").toLowerCase();
  if (normalized === "pass") return "workflow-badge-ok";
  if (normalized === "clarify") return "workflow-badge-warn";
  return "workflow-badge-neutral";
}

function stageBadgeClass(stage) {
  const normalized = String(stage || "").toLowerCase();
  if (["approved", "published"].includes(normalized)) return "workflow-badge-ok";
  if (BACKGROUND_PUBLISH_STAGES.has(normalized)) return "workflow-badge-info";
  if (normalized === "awaiting_approval") return "workflow-badge-info";
  if (["pr_clarify", "review", "clarify"].includes(normalized)) return "workflow-badge-warn";
  return "workflow-badge-neutral";
}

function switchTab(name) {
  state.activeTab = name;
  document.querySelectorAll(".workflow-tab").forEach((tab) => {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".workflow-panel").forEach((panel) => {
    panel.classList.toggle("is-active", panel.id === `panel-${name}`);
  });
}

function parseQuestionBlocks(content = "") {
  const source = String(content || "");
  const items = [];
  const questionRegex =
    /\*\*((?:Q\d+|QN):\s.+?)\*\*\s*\r?\n\*\*Answer:\*\*\s*([^\r\n]*)\r?\n(?:\r?\n)*(?:\*\*Reasoning(?:\s*\([^)]*\))?:\*\*\s*(.*?))?(?=\r?\n(?:\r?\n)*\*\*(?:Q\d+|QN):|\r?\n(?:\r?\n)*##\s+Author's Answers|\r?\n(?:\r?\n)*---|$)/gs;
  let match;

  while ((match = questionRegex.exec(source))) {
    const fullBlock = match[0];
    const question = match[1].trim();
    const answer = (match[2] || "").trim();
    const reasoning = (match[3] || "").trim();
    const idMatch = question.match(/^((?:Q\d+|QN)):/);
    items.push({
      id: idMatch ? idMatch[1] : `Q${items.length + 1}`,
      question,
      answer,
      reasoning,
      type: /\(yes\/no\)/i.test(question) ? "boolean" : "open",
      block: fullBlock,
    });
  }

  const noteMatch = source.match(/## Author's Answers[\s\S]*$/);
  const firstQuestionIndex = items.length ? source.indexOf(items[0].block) : -1;
  return {
    items,
    prefix: firstQuestionIndex >= 0 ? source.slice(0, firstQuestionIndex).trimEnd() : source.trimEnd(),
    note: noteMatch ? noteMatch[0] : "",
  };
}

function questionStatusLabel(item) {
  if (state.selectedCase?.pr_verdict === "PASS") return "Resolved";
  if (item.type === "boolean") {
    const answer = String(item.answer || "").trim().toLowerCase();
    if (answer === "yes" || answer === "no") return answer.toUpperCase();
    return "Pending";
  }
  return item.answer ? "Answered" : "Open";
}

function renderQuestionBlock(item) {
  const lines = [
    `**${item.question}**`,
    `**Answer:** ${item.answer || answerPlaceholder(item)}`,
  ];
  if (item.block.includes("**Reasoning")) {
    lines.push(`**Reasoning (Required if No):** ${item.reasoning || "[Provide technical justification here ONLY if you answered No]"}`);
  }
  return lines.join("\n");
}

function serializeQuestionContent(model) {
  const questionSection = model.items.map((item) => {
    const rendered = renderQuestionBlock(item);
    item.block = rendered;
    return rendered;
  }).join("\n\n");

  return [model.prefix, questionSection, model.note].filter(Boolean).join("\n\n").trimEnd();
}

function answerPlaceholder(item) {
  return item.type === "boolean" ? "[Yes/No]" : "[Fill in the missing fact only]";
}

function buildQuestionQuiz(content) {
  const quiz = document.getElementById("question-quiz");
  const textarea = document.getElementById("question-content");
  if (!quiz || !textarea) return;

  const model = parseQuestionBlocks(content);
  if (!model.items.length) {
    quiz.innerHTML = '<div class="workflow-qa-empty"><strong>No questions yet.</strong><span>PR_Agent clarification content will appear here when needed.</span></div>';
    return;
  }

  const syncTextarea = () => {
    textarea.value = serializeQuestionContent(model);
  };

  quiz.innerHTML = `
    ${model.items.map((item, index) => `
      <article class="workflow-qa-card" data-question-index="${index}">
        <div class="workflow-qa-card-top">
          <div>
            <p class="workflow-qa-card-title">${escapeHtml(item.question)}</p>
            <div class="workflow-qa-card-meta">
              <span class="workflow-badge workflow-badge-neutral">${escapeHtml(item.id)}</span>
              <span class="workflow-badge ${item.type === "boolean" ? "workflow-badge-info" : "workflow-badge-warn"}">${item.type === "boolean" ? "Yes / No" : "Open question"}</span>
              <span class="workflow-badge workflow-badge-neutral" data-status-label>${escapeHtml(questionStatusLabel(item))}</span>
            </div>
          </div>
        </div>
        <div class="workflow-qa-fields">
          ${item.type === "boolean" ? `
            <div class="workflow-qa-choice" role="group" aria-label="${escapeHtml(item.question)}">
              <button type="button" data-choice="Yes" class="${String(item.answer).trim().toLowerCase() === "yes" ? "is-selected" : ""}">
                <strong>Yes</strong>
                <span>Accept the current statement as correct.</span>
              </button>
              <button type="button" data-choice="No" class="${String(item.answer).trim().toLowerCase() === "no" ? "is-selected" : ""}">
                <strong>No</strong>
                <span>Reject it and provide technical justification.</span>
              </button>
            </div>
          ` : ""}
          <div class="workflow-qa-field">
            <label>${item.type === "boolean" ? "Answer" : "Your answer"}</label>
            ${item.type === "boolean"
              ? `<input type="text" data-answer-input value="${escapeHtml(item.answer)}" placeholder="Yes or No">`
              : `<textarea rows="3" data-answer-input placeholder="${escapeHtml(answerPlaceholder(item))}">${escapeHtml(item.answer)}</textarea>`}
            <span class="workflow-qa-help">${item.type === "boolean" ? "Use Yes/No. If No, fill the reasoning field below." : "Fill only the missing fact. Avoid rewriting unrelated content."}</span>
          </div>
          ${item.block.includes("**Reasoning") ? `
            <div class="workflow-qa-field" data-reasoning-wrap ${String(item.answer).trim().toLowerCase() === "no" ? "" : "hidden"}>
              <label>Reasoning</label>
              <textarea rows="4" data-reasoning-input placeholder="Provide technical justification here ONLY if you answered No">${escapeHtml(item.reasoning)}</textarea>
              <span class="workflow-qa-help">Required only when the answer is No.</span>
            </div>
          ` : ""}
        </div>
      </article>
    `).join("")}
    ${model.note ? `<div class="workflow-qa-note">${escapeHtml(model.note)}</div>` : ""}
  `;

  quiz.querySelectorAll("[data-question-index]").forEach((card) => {
    const index = Number(card.dataset.questionIndex);
    const item = model.items[index];
    const statusLabel = card.querySelector("[data-status-label]");
    const answerInput = card.querySelector("[data-answer-input]");
    const reasoningWrap = card.querySelector("[data-reasoning-wrap]");
    const reasoningInput = card.querySelector("[data-reasoning-input]");
    const choiceButtons = [...card.querySelectorAll("[data-choice]")];

    const refresh = () => {
      if (statusLabel) statusLabel.textContent = questionStatusLabel(item);
      if (reasoningWrap) reasoningWrap.hidden = String(item.answer || "").trim().toLowerCase() !== "no";
      choiceButtons.forEach((button) => {
        button.classList.toggle("is-selected", button.dataset.choice.toLowerCase() === String(item.answer || "").trim().toLowerCase());
      });
      syncTextarea();
    };

    choiceButtons.forEach((button) => {
      button.addEventListener("click", () => {
        item.answer = button.dataset.choice;
        if (answerInput) answerInput.value = item.answer;
        refresh();
      });
    });

    answerInput?.addEventListener("input", (event) => {
      item.answer = event.target.value.trim();
      refresh();
    });

    reasoningInput?.addEventListener("input", (event) => {
      item.reasoning = event.target.value;
      syncTextarea();
    });
  });
}

function renderDetail() {
  const item = state.selectedCase;
  renderSummary();
  if (!item) {
    ["raw-content", "draft-content", "question-content", "synthesis-content", "hive-content", "bee-content", "trace-content"].forEach((id) => fillEditor(id, ""));
    setLabel("raw-path-label", "", "Not created");
    setLabel("draft-path-label", "", "Not generated");
    setLabel("question-path-label", "", "No question file");
    setLabel("synthesis-path-label", "", "No synthesis yet");
    setLabel("hive-path-label", "", "No Hive handoff");
    setLabel("bee-path-label", "", "No publish report");
    setLabel("trace-label", "", "No trace yet");
    buildQuestionQuiz("");
    setPaneVisibility("synthesis-content", "synthesis-empty", false);
    setPaneVisibility("hive-content", "hive-empty", false);
    setPaneVisibility("bee-content", "bee-empty", false);
    setPaneVisibility("trace-content", "trace-empty", false);
    return;
  }
  const hasApprovedNote = item.pr_verdict === "PASS" && Boolean(item.synthesis_path);
  fillEditor("raw-content", item.files?.raw);
  fillEditor("draft-content", item.files?.draft);
  fillEditor("question-content", item.files?.question);
  fillEditor("synthesis-content", item.files?.synthesis);
  fillEditor("hive-content", item.files?.hive_report || item.files?.handoff);
  fillEditor("bee-content", item.files?.bee_report);
  fillEditor("trace-content", formatTraceRuns(item.trace_runs || []));
  setLabel("raw-path-label", item.raw_path, "Not created");
  setLabel("draft-path-label", hasApprovedNote ? (item.synthesis_path || item.draft_path) : item.draft_path, hasApprovedNote ? "No approved note yet" : "Not generated");
  setLabel(
    "question-path-label",
    hasApprovedNote && item.question_path ? `${item.question_path} (archived after approved note)` : item.question_path,
    hasApprovedNote ? "No active question file" : "No question file",
  );
  setLabel("synthesis-path-label", item.synthesis_path, "No approved note yet");
  setLabel("hive-path-label", item.hive_report_path || item.handoff_path, "No Hive handoff");
  setLabel("bee-path-label", item.bee_report_path || item.bee_page_path, "No publish report");
  setLabel("trace-label", item.trace_runs?.[0]?.manifest?.run_id, "No trace yet");
  setPaneVisibility("synthesis-content", "synthesis-empty", Boolean(item.files?.synthesis));
  setPaneVisibility("hive-content", "hive-empty", Boolean(item.files?.hive_report || item.files?.handoff));
  setPaneVisibility("bee-content", "bee-empty", Boolean(item.files?.bee_report));
  setPaneVisibility("trace-content", "trace-empty", Boolean(item.trace_runs?.length));
  const questionEditor = document.getElementById("question-content");
  const questionQuiz = document.getElementById("question-quiz");
  const isEditingQuestion = document.activeElement === questionEditor || questionQuiz?.contains(document.activeElement);
  if (!isEditingQuestion) buildQuestionQuiz(hasApprovedNote ? "" : (item.files?.question || ""));

  document.getElementById("save-draft-button").disabled = !item.draft_path;
  document.getElementById("save-question-button").disabled = !item.draft_path || hasApprovedNote;
  document.getElementById("save-question-button").textContent = hasApprovedNote
    ? "Archived after approval"
    : (isOperator() ? "Save Answers" : "Save Questions");
  if (!isOperator()) renderEvents();
}

function renderEvents() {
  const log = document.getElementById("event-log");
  if (!log) return;
  if (!state.events.length) {
    log.innerHTML = '<div class="empty-state"><strong>No events yet.</strong><span>Run an agent to create workflow history.</span></div>';
    return;
  }
  log.innerHTML = state.events.map((event) => `
    <article class="workflow-log-item">
      <div class="workflow-log-top">
        <strong>${escapeHtml(event.event_type)}</strong>
        <span>${escapeHtml(event.actor_email)}</span>
        <span>${escapeHtml(event.created_at)}</span>
      </div>
      <pre>${escapeHtml(event.details)}</pre>
    </article>
  `).join("");
}

async function loadCases(selectId = state.selectedCaseId) {
  const payload = await api("/api/workflow/cases");
  state.cases = payload.cases;
  if (!state.selectedCaseId && state.cases[0]) {
    state.selectedCaseId = state.cases[0].id;
  } else if (selectId) {
    state.selectedCaseId = selectId;
  }
  renderCaseList();
  if (state.selectedCaseId) {
    await loadCaseDetail(state.selectedCaseId);
  } else {
    state.selectedCase = null;
    state.events = [];
    renderDetail();
  }
}

async function loadCaseDetail(caseId) {
  const payload = await api(`/api/workflow/cases/${caseId}`);
  state.selectedCaseId = caseId;
  state.selectedCase = payload.case;
  state.events = payload.events;
  renderCaseList();
  renderDetail();
}

async function selectCase(caseId) {
  await loadCaseDetail(caseId);
}

async function persistQuestionContent() {
  if (!state.selectedCaseId) return;
  await api(`/api/workflow/cases/${state.selectedCaseId}/save-question`, {
    method: "POST",
    body: JSON.stringify({ content: document.getElementById("question-content").value }),
  });
}

async function persistDraftContent() {
  if (!state.selectedCaseId || !state.selectedCase?.draft_path) return;
  await api(`/api/workflow/cases/${state.selectedCaseId}/save-draft`, {
    method: "POST",
    body: JSON.stringify({ content: document.getElementById("draft-content").value }),
  });
}

async function performAction(action) {
  if (!state.selectedCaseId) return;
  const actionLabel = {
    "run-doc": isOperator() ? "Generating draft..." : "Running Doc_Agent...",
    "run-pr": isOperator()
      ? (state.selectedCase?.question_path ? "Submitting answers..." : "Submitting for PR...")
      : "Running PR_Agent...",
    "approve": "Approving and starting background publish...",
  }[action] || `Running ${action}...`;
  setStatus(actionLabel);
  try {
    if (action === "run-pr") {
      await persistDraftContent();
      if (isOperator() && state.selectedCase?.question_path) {
        await persistQuestionContent();
      }
    }
    const payload = await api(`/api/workflow/cases/${state.selectedCaseId}/${action}`, {
      method: "POST",
      body: "{}",
    });
    await loadCases(payload.case.id);
    if (action === "run-doc") switchTab("draft");
    if (action === "run-pr") {
      if (payload.case.pr_verdict === "PASS") switchTab("synthesis");
      else if (payload.case.question_path) switchTab("qa");
    }
    setStatus(
      action === "approve"
        ? "Approved. Case added to the publish queue."
        : (isOperator() && action === "run-pr" ? "Submission completed." : `${action} completed.`),
    );
  } catch (error) {
    setStatus(error.message, true);
  }
}

function shouldPollSelectedCase() {
  return state.cases.some((item) => BACKGROUND_PUBLISH_STAGES.has(String(item.current_stage || "").toLowerCase()));
}

async function createCase(event) {
  event.preventDefault();
  const filename = document.getElementById("new-case-filename").value;
  const content = document.getElementById("new-case-content").value;
  setStatus("Creating workflow case...");
  try {
    const payload = await api("/api/workflow/cases", {
      method: "POST",
      body: JSON.stringify({ filename, content }),
    });
    document.getElementById("new-case-form").reset();
    await loadCases(payload.case.id);
    setStatus("Workflow case created.");
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function extractUpload() {
  const input = document.getElementById("new-case-upload");
  const status = document.getElementById("extract-upload-status");
  const file = input?.files?.[0];
  if (!file) {
    if (status) status.textContent = "Choose a PDF, DOCX, MD, or TXT file first.";
    return;
  }

  const formData = new FormData();
  formData.append("file", file, file.name);
  if (status) status.textContent = `Extracting ${file.name}...`;
  try {
    const payload = await uploadApi("/api/workflow/extract-source", formData);
    document.getElementById("new-case-filename").value = payload.filename || "";
    document.getElementById("new-case-content").value = payload.content || "";
    if (status) {
      status.textContent = payload.warnings?.length
        ? `Extracted with notes: ${payload.warnings.join(" | ")}`
        : `Extracted ${payload.original_name} to markdown.`;
    }
  } catch (error) {
    if (status) status.textContent = error.message;
  }
}

async function saveDraft() {
  if (!state.selectedCase?.draft_path) return;
  setStatus("Saving draft...");
  try {
    await persistDraftContent();
    await loadCases(state.selectedCaseId);
    setStatus("Draft saved.");
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function saveQuestion() {
  if (!state.selectedCaseId) return;
  setStatus(isOperator() ? "Saving answers..." : "Saving question file...");
  try {
    await persistQuestionContent();
    await loadCases(state.selectedCaseId);
    setStatus(isOperator() ? "Answers saved." : "Question file saved.");
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function logout() {
  await api("/api/auth/logout", { method: "POST", body: "{}" });
  window.location.href = "/login.html";
}

async function init() {
  const session = await api("/api/auth/session");
  if (!session.user) {
    window.location.href = "/login.html";
    return;
  }
  state.user = session.user;
  setUserUI();
  document.querySelectorAll(".workflow-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  });
  document.getElementById("new-case-form").addEventListener("submit", createCase);
  document.getElementById("extract-upload-button").addEventListener("click", extractUpload);
  document.getElementById("save-draft-button").addEventListener("click", saveDraft);
  document.getElementById("save-question-button").addEventListener("click", saveQuestion);
  document.getElementById("question-content").addEventListener("input", (event) => {
    buildQuestionQuiz(event.target.value);
  });
  document.getElementById("logout-button").addEventListener("click", logout);
  switchTab(state.activeTab);
  await loadCases();
  window.setInterval(async () => {
    if (!state.selectedCaseId || !shouldPollSelectedCase()) return;
    try {
      await loadCases(state.selectedCaseId);
    } catch {}
  }, 4000);
}

init().catch((error) => {
  setStatus(error.message, true);
});
