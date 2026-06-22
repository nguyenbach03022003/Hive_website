import "dotenv/config";
import { createServer } from "node:http";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir, access, readdir, stat } from "node:fs/promises";
import { resolve, relative, dirname, basename } from "node:path";
import Busboy from "busboy";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { execute, getSupabaseAnonClient, getSupabaseServiceClient, isStandaloneMode, one, query, runSqlFile, ensureStorageBucket } from "../../shared/supabase.mjs";
import { seedAuthUsers } from "../../ops/supabase-users.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const RAW_DIR = resolve(ROOT, "workspace", "raw");
const UPLOAD_DIR = resolve(ROOT, "workspace", "uploads");
const DRAFT_DIR = resolve(ROOT, "workspace", "wiki", "private", "_draft");
const QUESTION_DIR = resolve(ROOT, "workspace", "wiki", "private", "question_draft");
const SYNTHESIS_DIR = resolve(ROOT, "workspace", "wiki", "synthesis");
const REPORT_DIR = resolve(ROOT, "workspace", "report");
const TRACE_DIR = resolve(REPORT_DIR, "agent_traces");
const TEST_AGENT_DIR = resolve(ROOT, "agents", "runtime");
const ASK_AGENT_DIR = resolve(ROOT, "agents", "Ask_Agent");
const BUILD_SCRIPT = resolve(ROOT, "apps", "website", "build-pages.mjs");
const SCHEMA_PATH = resolve(ROOT, "ops", "schema-supabase.sql");
const LLM_WIKI_PROJECT_ROOT = resolve(ROOT, "workspace", "llm_wiki", "projects", "hive-web");
const LLM_WIKI_INGEST_DIR = resolve(LLM_WIKI_PROJECT_ROOT, "raw", "sources", "hive-web");
const LLM_WIKI_API_BASE = process.env.LLM_WIKI_API_BASE || "http://127.0.0.1:19828/api/v1";
const LLM_WIKI_API_TOKEN = process.env.LLM_WIKI_API_TOKEN || "";
const DEEPSEEK_API_BASE = (process.env.DEEPSEEK_API_BASE || "https://api.deepseek.com").replace(/\/$/, "");
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || "";
const DEFAULT_AI_PROVIDER = process.env.AI_PROVIDER || "deepseek";
const SEARCH_AGENT_MODEL = process.env.SEARCH_AGENT_MODEL || "deepseek-v4-flash";
const CODEX_CLI_COMMAND = process.env.CODEX_CLI_COMMAND || "codex";
const CODEX_CLI_MODEL = process.env.CODEX_CLI_MODEL || "";
const CODEX_CLI_REASONING_EFFORT = process.env.CODEX_CLI_REASONING_EFFORT || "medium";
const CLAUDE_CLI_COMMAND = process.env.CLAUDE_CLI_COMMAND || "claude";
const CLAUDE_CLI_MODEL = process.env.CLAUDE_CLI_MODEL || "";
const CLI_TIMEOUT_MS = Math.max(1_000, Number(process.env.CLI_TIMEOUT_MS || 300_000));
const STARTUP_PROBE_TIMEOUT_MS = Math.max(1_000, Number(process.env.STARTUP_PROBE_TIMEOUT_MS || 15_000));
const PORT = Number(process.env.WORKFLOW_PORT || process.env.PORT || 8014);
const ACCESS_COOKIE = "hive_web_access";
const REFRESH_COOKIE = "hive_web_refresh";
const LOCAL_SESSION_COOKIE = "hive_web_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SUPABASE_STORAGE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "hive-web";
const LLM_WIKI_PUBLISH_TIMEOUT_MS = Math.max(60_000, Number(process.env.LLM_WIKI_PUBLISH_TIMEOUT_MS || 30 * 60 * 1000));
const LLM_WIKI_PUBLISH_POLL_MS = Math.max(500, Number(process.env.LLM_WIKI_PUBLISH_POLL_MS || 5_000));
const LLM_WIKI_SETTLE_WINDOW_MS = Math.max(5_000, Number(process.env.LLM_WIKI_SETTLE_WINDOW_MS || 60_000));
const PUBLISH_QUEUE_STAGES = new Set(["auto_publish_queued", "hive_running"]);
const RECOVERABLE_PUBLISH_STAGES = new Set(["auto_publish_queued", "hive_running"]);
const publishQueue = [];
let activePublishCaseId = null;
let publishWorkerPromise = null;
let llmWikiHealthCache = null;

function normalizeProvider(value) {
  const normalized = String(value || "deepseek").trim().toLowerCase();
  if (["codex", "codexcli", "codex_cli"].includes(normalized)) return "codex_cli";
  if (["claude", "claudecli", "claude_cli"].includes(normalized)) return "claude_cli";
  return "deepseek";
}

const ASK_AGENT_PROVIDER = normalizeProvider(process.env.ASK_AGENT_PROVIDER || DEFAULT_AI_PROVIDER);
const RUNTIME_AGENT_PROVIDER = normalizeProvider(process.env.RUNTIME_AGENT_PROVIDER || DEFAULT_AI_PROVIDER);

function askAgentModelLabel() {
  if (ASK_AGENT_PROVIDER === "codex_cli") return CODEX_CLI_MODEL || "codex_cli";
  if (ASK_AGENT_PROVIDER === "claude_cli") return CLAUDE_CLI_MODEL || "claude_cli";
  return SEARCH_AGENT_MODEL;
}

function quoteWindowsCmdArg(value) {
  const text = String(value);
  if (!text) return "\"\"";
  return `"${text.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/g, "$1$1")}"`;
}

function prepareCliSpawn(command, args) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args, windowsVerbatimArguments: false };
  }

  const codexNpmScript = resolve(dirname(command), "node_modules", "@openai", "codex", "bin", "codex.js");
  if (/^codex\.(cmd|bat)$/i.test(basename(command)) && existsSync(codexNpmScript)) {
    return { command: process.execPath, args: [codexNpmScript, ...args], windowsVerbatimArguments: false };
  }

  const comspec = process.env.ComSpec || "cmd.exe";
  const commandLine = `"${[command, ...args].map(quoteWindowsCmdArg).join(" ")}"`;
  return { command: comspec, args: ["/d", "/c", commandLine], windowsVerbatimArguments: true };
}


function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

function ensureWithinRoot(path, root) {
  return path.startsWith(root);
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "untitled";
}

function extnameLower(filename = "") {
  const match = String(filename || "").match(/(\.[^.]+)$/);
  return match ? match[1].toLowerCase() : "";
}

function parseScalar(value) {
  const clean = value.trim();
  if ((clean.startsWith("\"") && clean.endsWith("\"")) || (clean.startsWith("'") && clean.endsWith("'"))) {
    return clean.slice(1, -1);
  }
  return clean;
}

function decodeTextBuffer(buffer) {
  return Buffer.from(buffer).toString("utf8").replace(/^\uFEFF/, "");
}

function parseFrontmatter(text) {
  const stripped = text.trimStart();
  let raw = "";
  let body = text;

  if (stripped.startsWith("```yaml")) {
    const end = stripped.indexOf("```", 7);
    if (end !== -1) {
      raw = stripped.slice(7, end);
      body = stripped.slice(end + 3).trim();
    }
  } else if (stripped.startsWith("---")) {
    const end = stripped.indexOf("---", 3);
    if (end !== -1) {
      raw = stripped.slice(3, end);
      body = stripped.slice(end + 3).trim();
    }
  }

  const data = {};
  let currentKey = "";
  raw.split(/\r?\n/).forEach((line) => {
    if (!line.trim()) return;
    if (line.startsWith("  - ") && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(parseScalar(line.slice(4)));
      return;
    }
    if (!line.includes(":")) return;
    const index = line.indexOf(":");
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    currentKey = key;
    if (!value) {
      data[key] = [];
    } else if (value.startsWith("[") && value.endsWith("]")) {
      data[key] = value.slice(1, -1).split(",").map(parseScalar).filter(Boolean);
    } else {
      data[key] = parseScalar(value);
    }
  });

  return { data, body };
}

function firstHeading(body, fallback) {
  const line = body.split(/\r?\n/).find((entry) => entry.startsWith("# "));
  return line ? line.slice(2).trim() : fallback;
}

function firstSummary(body) {
  let inCode = false;
  const line = body.split(/\r?\n/).find((entry) => {
    const clean = entry.trim();
    if (clean.startsWith("```")) {
      inCode = !inCode;
      return false;
    }
    if (clean.startsWith("<!--")) return false;
    if (clean.startsWith("> [!")) return false;
    if (/^\|.*\|\s*$/.test(clean)) return false;
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(clean)) return false;
    if (clean.startsWith(">")) return clean.replace(/^>\s*/, "").length > 24;
    return clean
      && !inCode
      && !clean.startsWith("#")
      && !clean.startsWith("-")
      && !/^\d+\.\s+/.test(clean);
  });
  return line ? line.replace(/^>\s*/, "").replace(/[*`]/g, "").slice(0, 240) : "";
}

function extractWikiLinks(markdown) {
  const matches = String(markdown || "").match(/\[\[([^[\]]+)\]\]/g) || [];
  return [...new Set(matches.map((entry) => entry.slice(2, -2).trim()).filter(Boolean))];
}

function secondTopHeading(body) {
  const headings = body
    .split(/\r?\n/)
    .filter((entry) => entry.startsWith("# "))
    .map((entry) => entry.slice(2).trim());
  return headings[1] || "";
}

function normalizeSourceTitle(title) {
  return String(title || "").replace(/^Analysis:\s*/i, "").trim();
}

function deriveWikiPageTitle(frontmatterTitle, body, fallback) {
  const genericSourceTitle = /^Source:\s+\d{4}-\d{2}-\d{2}-.+\.md$/i.test(String(frontmatterTitle || "").trim());
  if (genericSourceTitle) {
    const nextHeading = secondTopHeading(body);
    if (nextHeading) return normalizeSourceTitle(nextHeading);
  }
  return normalizeSourceTitle(String(frontmatterTitle || firstHeading(body, fallback)));
}

function deriveWikiPageBody(body) {
  const lines = body.split(/\r?\n/);
  if (lines[0]?.startsWith("# Source:")) {
    const nextTopHeadingIndex = lines.findIndex((line, index) => index > 0 && line.startsWith("# "));
    if (nextTopHeadingIndex > 0) return lines.slice(nextTopHeadingIndex).join("\n").trim();
  }
  return body.trim();
}

function compactText(value = "") {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizeExtractedMarkdown(value = "") {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/\u0000/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildExtractedMarkdown({ originalName, storedPath, extractedContent, extractorLabel, warnings = [] }) {
  const stem = basename(String(originalName || "source"), extnameLower(originalName));
  const title = stem.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim() || "Imported source";
  const lines = [
    `# ${title}`,
    "",
    `> Imported from \`${originalName}\` using ${extractorLabel}.`,
  ];
  if (storedPath) lines.push(`> Original upload saved at \`${storedPath}\`.`);
  if (warnings.length) lines.push(`> Extraction notes: ${warnings.join(" | ")}`);
  lines.push("", normalizeExtractedMarkdown(extractedContent));
  return `${lines.join("\n")}\n`;
}

function buildExcerpt(body = "", maxLength = 1200) {
  const excerpt = compactText(
    deriveWikiPageBody(String(body || ""))
      .replace(/\[\[([^[\]]+)\]\]/g, "$1")
      .replace(/`([^`]+)`/g, "$1"),
  );
  return excerpt.length > maxLength ? `${excerpt.slice(0, maxLength).trimEnd()}...` : excerpt;
}

function scoreWikiPageMatch(queryText, page) {
  const needle = compactText(queryText).toLowerCase();
  if (!needle) return 0;
  const haystacks = [
    compactText(page.title).toLowerCase(),
    compactText(page.project).toLowerCase(),
    compactText(page.chip).toLowerCase(),
    compactText(page.summary).toLowerCase(),
    compactText(page.body).toLowerCase().slice(0, 4000),
    compactText(page.relativePath).toLowerCase(),
  ];
  let score = 0;
  for (const haystack of haystacks) {
    if (!haystack) continue;
    if (haystack.includes(needle)) score += 8;
  }
  const tokens = needle.split(" ").filter((token) => token.length >= 2);
  for (const token of tokens) {
    for (const haystack of haystacks) {
      if (haystack.includes(token)) score += 1;
    }
  }
  return score;
}

function parseCookies(request) {
  const header = request.headers.cookie || "";
  const cookies = {};
  for (const pair of header.split(";")) {
    const [key, ...rest] = pair.trim().split("=");
    if (!key) continue;
    cookies[key] = decodeURIComponent(rest.join("="));
  }
  return cookies;
}

function roleRank(role) {
  return { operator: 1, senior: 2, admin: 3 }[role] || 0;
}

function hashPassword(password, salt) {
  return scryptSync(password, salt, 64).toString("hex");
}

function verifyPassword(password, record) {
  const [salt, expected] = String(record || "").split(":");
  if (!salt || !expected) return false;
  const actual = hashPassword(password, salt);
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function sqlDate(value = nowIso()) {
  return value.slice(0, 23).replace("T", " ");
}

function makeTraceRunId(agent) {
  return `${nowIso().replace(/[-:.]/g, "").slice(0, 15)}_${agent}_${randomBytes(4).toString("hex")}`;
}

async function initDb() {
  await runSqlFile(SCHEMA_PATH);
  await seedAuthUsers();
  await ensureStorageBucket(SUPABASE_STORAGE_BUCKET);
}

function cookieOptions(expiresAt) {
  const secure = process.env.COOKIE_SECURE === "true" ? "; Secure" : "";
  return `Path=/; HttpOnly; SameSite=Lax${secure}; Expires=${new Date(expiresAt).toUTCString()}`;
}

function setAuthCookies(response, session) {
  const expiresAt = new Date((session.expires_at || Math.floor(Date.now() / 1000) + session.expires_in) * 1000);
  response.setHeader("Set-Cookie", [
    `${ACCESS_COOKIE}=${encodeURIComponent(session.access_token)}; ${cookieOptions(expiresAt)}`,
    `${REFRESH_COOKIE}=${encodeURIComponent(session.refresh_token)}; ${cookieOptions(expiresAt)}`,
  ]);
}

function clearAuthCookies(response) {
  const expired = new Date(0).toUTCString();
  response.setHeader("Set-Cookie", [
    `${ACCESS_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=${expired}`,
    `${REFRESH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=${expired}`,
    `${LOCAL_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=${expired}`,
  ]);
}

async function getSessionUser(request) {
  if (isStandaloneMode()) {
    await execute("delete from sessions where expires_at <= ?", [new Date().toISOString()]);
    const token = parseCookies(request)[LOCAL_SESSION_COOKIE];
    if (!token) return null;
    return await one(
      `select profiles.id, profiles.email, profiles.display_name, profiles.role
       from sessions
       join profiles on profiles.id = sessions.user_id
       where sessions.token = ? and sessions.expires_at > ?`,
      [token, new Date().toISOString()],
    );
  }

  const token = parseCookies(request)[ACCESS_COOKIE];
  if (!token) return null;
  const { data, error } = await getSupabaseServiceClient().auth.getUser(token);
  if (error || !data?.user?.id) return null;
  const profile = await one("select id, email, display_name, role from profiles where id = ?", [data.user.id]);
  return profile || {
    id: data.user.id,
    email: data.user.email || "",
    display_name: data.user.user_metadata?.display_name || "",
    role: data.user.user_metadata?.role || "operator",
  };
}

async function requireUser(request) {
  const user = await getSessionUser(request);
  if (!user) throw Object.assign(new Error("Authentication required"), { status: 401 });
  return user;
}

async function requireRole(request, minimumRole) {
  const user = await requireUser(request);
  if (roleRank(user.role) < roleRank(minimumRole)) {
    throw Object.assign(new Error("Insufficient permissions"), { status: 403 });
  }
  return user;
}

function parseJsonArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function rowToChatSession(row) {
  return {
    id: row.id,
    user_id: row.user_id,
    title: row.title,
    created_at: row.created_at,
    updated_at: row.updated_at,
    message_count: Number(row.message_count || 0),
    last_message_at: row.last_message_at || null,
  };
}

function rowToChatMessage(row) {
  return {
    id: row.id,
    session_id: row.session_id,
    role: row.role,
    content: row.content,
    sources: parseJsonArray(row.sources_json),
    model: row.model || "",
    retrieval_mode: row.retrieval_mode || "",
    created_at: row.created_at,
  };
}

async function listChatSessions(userId) {
  const rows = await query(
    `select s.id, s.user_id, s.title, s.created_at, s.updated_at,
            count(m.id) as message_count, max(m.created_at) as last_message_at
       from chat_sessions s
       left join chat_messages m on m.session_id = s.id
      where s.user_id = ?
      group by s.id, s.user_id, s.title, s.created_at, s.updated_at
      order by s.updated_at desc, s.id desc`,
    [userId],
  );
  return rows.map(rowToChatSession);
}

async function createChatSession(userId, title = "") {
  const now = sqlDate();
  const trimmedTitle = String(title || "").trim().slice(0, 255);
  const result = await execute(
    "insert into chat_sessions (user_id, title, created_at, updated_at) values (?, ?, ?, ?) returning id",
    [userId, trimmedTitle, now, now],
  );
  const row = await one("select * from chat_sessions where id = ?", [result.insertId]);
  return rowToChatSession({ ...row, message_count: 0, last_message_at: null });
}

async function getOwnedChatSession(sessionId, userId) {
  const row = await one("select * from chat_sessions where id = ? and user_id = ?", [sessionId, userId]);
  if (!row) throw Object.assign(new Error("Chat session not found"), { status: 404 });
  return row;
}

async function deleteChatSession(sessionId, userId) {
  await getOwnedChatSession(sessionId, userId);
  await execute("delete from chat_sessions where id = ? and user_id = ?", [sessionId, userId]);
}

async function listChatMessages(sessionId, userId) {
  await getOwnedChatSession(sessionId, userId);
  const rows = await query(
    "select * from chat_messages where session_id = ? order by created_at asc, id asc",
    [sessionId],
  );
  return rows.map(rowToChatMessage);
}

async function appendChatMessage(sessionId, role, content, options = {}) {
  const now = sqlDate();
  await execute(
    `insert into chat_messages
     (session_id, role, content, sources_json, model, retrieval_mode, created_at)
     values (?, ?, ?, ?::jsonb, ?, ?, ?)`,
    [
      sessionId,
      role,
      String(content || ""),
      JSON.stringify(Array.isArray(options.sources) ? options.sources : []),
      String(options.model || ""),
      String(options.retrieval_mode || ""),
      now,
    ],
  );
  await execute("update chat_sessions set updated_at = ? where id = ?", [now, sessionId]);
}

async function renameChatSessionIfNeeded(sessionId, title) {
  const trimmedTitle = String(title || "").trim().slice(0, 255);
  if (!trimmedTitle) return;
  await execute("update chat_sessions set title = ? where id = ? and title = ''", [trimmedTitle, sessionId]);
}

async function askInChatSession(user, sessionId, question) {
  const session = await getOwnedChatSession(sessionId, user.id);
  const history = await listChatMessages(session.id, user.id);
  const reply = await askKnowledgeAgent(question, history, {
    session_id: session.id,
    user_id: user.id,
    user_email: user.email,
  });
  await appendChatMessage(session.id, "user", question);
  await appendChatMessage(session.id, "assistant", reply.answer, {
    sources: reply.sources,
    model: reply.model,
    retrieval_mode: reply.retrieval_mode,
  });
  await renameChatSessionIfNeeded(session.id, String(question || "").trim().slice(0, 80));
  return {
    session: rowToChatSession({
      ...session,
      title: session.title || String(question || "").trim().slice(0, 80),
      updated_at: sqlDate(),
      message_count: history.length + 2,
      last_message_at: sqlDate(),
    }),
    answer: reply.answer,
    sources: reply.sources,
    model: reply.model,
    retrieval_mode: reply.retrieval_mode,
    messages: await listChatMessages(session.id, user.id),
  };
}

function rowToCase(row) {
  return {
    id: row.id,
    title: row.title,
    owner_email: row.owner_email,
    raw_filename: row.raw_filename,
    raw_path: row.raw_path,
    draft_path: row.draft_path,
    question_path: row.question_path,
    synthesis_path: row.synthesis_path,
    llm_wiki_path: row.llm_wiki_path,
    hive_report_path: row.hive_report_path,
    handoff_path: row.handoff_path,
    bee_page_path: row.bee_page_path,
    bee_report_path: row.bee_report_path,
    current_stage: row.current_stage,
    pr_verdict: row.pr_verdict,
    approval_status: row.approval_status,
    llm_wiki_mode: row.llm_wiki_mode,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function publishQueueState() {
  return {
    active_case_id: activePublishCaseId,
    queued_case_ids: publishQueue.map((entry) => entry.caseId),
  };
}

function decorateCaseWithQueueState(item) {
  const state = publishQueueState();
  const queuedIndex = state.queued_case_ids.indexOf(item.id);
  const isActive = state.active_case_id === item.id;
  const isQueued = queuedIndex !== -1;
  return {
    ...item,
    publish_queue: {
      is_active: isActive,
      is_queued: isQueued,
      position: isActive ? 0 : (isQueued ? queuedIndex + 1 : null),
      active_case_id: state.active_case_id,
      total_waiting: state.queued_case_ids.length,
    },
  };
}

function decorateCasesWithQueueState(items) {
  return items.map(decorateCaseWithQueueState);
}

async function getCase(caseId) {
  const row = await one("select * from workflow_cases where id = ?", [caseId]);
  if (!row) throw Object.assign(new Error("Workflow case not found"), { status: 404 });
  return row;
}

async function listCases() {
  const rows = await query("select * from workflow_cases order by updated_at desc, id desc");
  return decorateCasesWithQueueState(rows.map(rowToCase));
}

async function listEvents(caseId) {
  return await query("select * from workflow_events where case_id = ? order by id desc", [caseId]);
}

async function updateCase(caseId, patch) {
  const current = await getCase(caseId);
  const next = { ...current, ...patch, updated_at: sqlDate() };
  await execute(
    `update workflow_cases
     set title = ?, owner_email = ?, raw_filename = ?, raw_path = ?, draft_path = ?, question_path = ?,
         synthesis_path = ?, llm_wiki_path = ?, hive_report_path = ?, handoff_path = ?, bee_page_path = ?,
         bee_report_path = ?, current_stage = ?, pr_verdict = ?, approval_status = ?, llm_wiki_mode = ?,
         last_error = ?, updated_at = ?
     where id = ?`,
    [
      next.title,
      next.owner_email,
      next.raw_filename,
      next.raw_path,
      next.draft_path,
      next.question_path,
      next.synthesis_path,
      next.llm_wiki_path,
      next.hive_report_path,
      next.handoff_path,
      next.bee_page_path,
      next.bee_report_path,
      next.current_stage,
      next.pr_verdict,
      next.approval_status,
      next.llm_wiki_mode,
      next.last_error,
      next.updated_at,
      caseId,
    ],
  );
  return rowToCase(await getCase(caseId));
}

async function createEvent(caseId, actorEmail, eventType, details) {
  await execute(
    `insert into workflow_events (case_id, actor_email, event_type, details, created_at)
     values (?, ?, ?, ?, ?)`,
    [caseId, actorEmail, eventType, details, sqlDate()],
  );
}

function isCaseQueuedOrRunning(caseId) {
  const normalizedCaseId = Number(caseId);
  return activePublishCaseId === normalizedCaseId || publishQueue.some((entry) => entry.caseId === normalizedCaseId);
}

function isPublishQueueBusy() {
  return activePublishCaseId !== null || publishQueue.length > 0;
}

async function ensureKnowledgeItemsTable() {}

function buildBeePublishPayload({ sourcePath, llmWikiTarget, mode, status, verification, content }) {
  const { data, body } = parseFrontmatter(content);
  const title = String(data.name || firstHeading(body, basename(sourcePath, ".md")));
  const tags = Array.isArray(data.tags) ? data.tags : [];
  return {
    version: 1,
    published_at: nowIso(),
    tracking_id: basename(sourcePath, ".md"),
    source_path: sourcePath,
    llm_wiki_target: llmWikiTarget,
    llm_wiki_mode: mode,
    hive_status: status,
    verification,
    item: {
      slug: slugify(title),
      title,
      type: String(data.type || "note"),
      project: String(data.project || ""),
      chip: String(data.chip || ""),
      status: String(data.status || "draft"),
      tags,
      related: Array.isArray(data.related) ? data.related : [],
      sources: Array.isArray(data.sources) ? data.sources : [],
      links: extractWikiLinks(body),
      summary: firstSummary(body),
      body,
      source_path: sourcePath,
    },
  };
}

async function writeKnowledgeItemFromBeePayload(payload) {
  await ensureKnowledgeItemsTable();
  const item = payload?.item || {};
  if (!item.slug || !item.title || !item.body || !item.source_path) {
    throw Object.assign(new Error("Hive handoff payload is missing required knowledge item fields"), { status: 500 });
  }
  await execute(
    `insert into knowledge_items
     (slug, title, type, project, chip, status, tags_json, related_json, wikilinks_json, sources_json, summary, body, source_path, updated_at)
     values (?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, ?, ?, ?, ?)
     on conflict (slug) do update set
       title = excluded.title,
       type = excluded.type,
       project = excluded.project,
       chip = excluded.chip,
       status = excluded.status,
       tags_json = excluded.tags_json,
       related_json = excluded.related_json,
       wikilinks_json = excluded.wikilinks_json,
       sources_json = excluded.sources_json,
       summary = excluded.summary,
       body = excluded.body,
       source_path = excluded.source_path,
       updated_at = excluded.updated_at`,
    [
      item.slug,
      item.title,
      item.type || "note",
      item.project || "",
      item.chip || "",
      item.status || "draft",
      JSON.stringify(Array.isArray(item.tags) ? item.tags : []),
      JSON.stringify(Array.isArray(item.related) ? item.related : []),
      JSON.stringify(Array.isArray(item.links) ? item.links : extractWikiLinks(item.body || "")),
      JSON.stringify(Array.isArray(item.sources) ? item.sources : []),
      item.summary || "",
      item.body,
      item.source_path,
      sqlDate(),
    ],
  );
  await execute("update knowledge_items set source_path = ? where slug = ?", [item.source_path, item.slug]);
  return item;
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function ensureDir(path) {
  await mkdir(path, { recursive: true });
}

async function parseMultipartUpload(request) {
  return await new Promise((resolvePromise, rejectPromise) => {
    const busboy = Busboy({ headers: request.headers });
    let fileBuffer = Buffer.alloc(0);
    let fileName = "";
    let mimeType = "";
    let fieldFilename = "";

    busboy.on("file", (_fieldName, file, info) => {
      fileName = info.filename || fileName;
      mimeType = info.mimeType || mimeType;
      const chunks = [];
      file.on("data", (chunk) => chunks.push(chunk));
      file.on("end", () => {
        fileBuffer = Buffer.concat(chunks);
      });
    });

    busboy.on("field", (name, value) => {
      if (name === "filename") fieldFilename = value;
    });

    busboy.on("error", rejectPromise);
    busboy.on("finish", () => {
      resolvePromise({
        buffer: fileBuffer,
        fileName: fileName || fieldFilename || "upload",
        mimeType,
      });
    });

    request.pipe(busboy);
  });
}

async function saveUploadedBinary(originalName, buffer) {
  await ensureDir(UPLOAD_DIR);
  const timestamp = nowIso().replace(/[-:.TZ]/g, "").slice(0, 14);
  const safeName = sanitizeUploadFilename(originalName, basename(originalName, extnameLower(originalName)));
  const uploadFilename = `${timestamp}-${safeName}`;
  const absolutePath = resolve(UPLOAD_DIR, uploadFilename);
  if (!ensureWithinRoot(absolutePath, UPLOAD_DIR)) throw Object.assign(new Error("Invalid upload path"), { status: 400 });
  await writeFile(absolutePath, buffer);
  if (isStandaloneMode()) return relative(ROOT, absolutePath).replaceAll("\\", "/");
  const storagePath = `uploads/${uploadFilename}`;
  const { error } = await getSupabaseServiceClient()
    .storage
    .from(SUPABASE_STORAGE_BUCKET)
    .upload(storagePath, buffer, { upsert: true, contentType: "application/octet-stream" });
  if (error) throw error;
  return `supabase://${SUPABASE_STORAGE_BUCKET}/${storagePath}`;
}

async function extractPdfToMarkdown(buffer, originalName, storedPath) {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const text = await parser.getText();
    const markdown = buildExtractedMarkdown({
      originalName,
      storedPath,
      extractedContent: text.text || "",
      extractorLabel: "pdf-parse",
    });
    return { markdown, warnings: [] };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

async function extractDocxToMarkdown(buffer, originalName, storedPath) {
  const result = await mammoth.convertToMarkdown({ buffer });
  const warnings = (result.messages || []).map((entry) => entry.message).filter(Boolean);
  return {
    markdown: buildExtractedMarkdown({
      originalName,
      storedPath,
      extractedContent: result.value || "",
      extractorLabel: "mammoth",
      warnings,
    }),
    warnings,
  };
}

async function extractUploadedSource(request) {
  const contentType = String(request.headers["content-type"] || "");
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw Object.assign(new Error("Expected multipart/form-data upload"), { status: 400 });
  }

  const { buffer, fileName } = await parseMultipartUpload(request);
  if (!buffer.length) throw Object.assign(new Error("No file uploaded"), { status: 400 });

  const originalName = String(fileName || "upload").trim() || "upload";
  const extension = extnameLower(originalName);
  if (![".pdf", ".docx", ".md", ".txt"].includes(extension)) {
    throw Object.assign(new Error("Unsupported file type. Use .pdf, .docx, .md, or .txt"), { status: 400 });
  }

  const storedPath = await saveUploadedBinary(originalName, buffer);
  let markdown = "";
  let warnings = [];

  if (extension === ".pdf") {
    ({ markdown, warnings } = await extractPdfToMarkdown(buffer, originalName, storedPath));
  } else if (extension === ".docx") {
    ({ markdown, warnings } = await extractDocxToMarkdown(buffer, originalName, storedPath));
  } else {
    markdown = buildExtractedMarkdown({
      originalName,
      storedPath,
      extractedContent: decodeTextBuffer(buffer),
      extractorLabel: "plain-text import",
    });
  }

  if (!normalizeExtractedMarkdown(markdown)) {
    throw Object.assign(new Error("Uploaded file was extracted but no usable text was produced"), { status: 422 });
  }

  return {
    filename: `${todayDate()}-${slugify(basename(originalName, extension))}.md`,
    content: markdown,
    upload_path: storedPath,
    original_name: originalName,
    warnings,
  };
}

async function listMarkdownFiles(rootDir) {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolutePath = resolve(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listMarkdownFiles(absolutePath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) files.push(absolutePath);
  }
  return files;
}

async function writeTracePayload(runId, callIndex, phase, payload) {
  await ensureDir(TRACE_DIR);
  const suffix = phase === "request" ? "_request.json" : "_response.json";
  const filename = `${runId}_${String(callIndex).padStart(3, "0")}${suffix}`;
  await writeFile(resolve(TRACE_DIR, filename), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

async function writeTraceManifest(runId, manifest) {
  await ensureDir(TRACE_DIR);
  await writeFile(resolve(TRACE_DIR, `${runId}_manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function writeBeeTrace({ handoffPath, payload, publishedItem, beePagePath }) {
  await ensureDir(TRACE_DIR);
  const runId = makeTraceRunId("bee_agent");
  const startedAt = nowIso();
  const manifest = {
    run_id: runId,
    started_at_utc: startedAt,
    agent: "bee_agent",
    target_file: handoffPath,
    mode: "live",
    engine: "workflow_server",
    trace_dir: relative(ROOT, TRACE_DIR).replace(/\\/g, "/"),
  };
  await writeTraceManifest(runId, manifest);

  await writeTracePayload(runId, 1, "request", {
    run_id: runId,
    call_index: 1,
    phase: "request",
    timestamp_utc: startedAt,
    agent: "bee_agent",
    target_file: handoffPath,
    mode: "live",
    engine: "workflow_server",
    model: "internal_publish",
    temperature: 0,
    system_prompt: "Publish Hive handoff payload into knowledge_items and rebuild static knowledge pages.",
    user_message: JSON.stringify(payload, null, 2),
  });

  const finishedAt = nowIso();
  await writeTracePayload(runId, 1, "response", {
    run_id: runId,
    call_index: 1,
    phase: "response",
    timestamp_utc: finishedAt,
    agent: "bee_agent",
    target_file: handoffPath,
    mode: "live",
    engine: "workflow_server",
    model: "internal_publish",
    temperature: 0,
    duration_ms: Date.parse(finishedAt) - Date.parse(startedAt),
    response_text: JSON.stringify({
      ok: true,
      slug: publishedItem.slug,
      title: publishedItem.title,
      source_path: publishedItem.source_path,
      bee_page_path: beePagePath,
    }, null, 2),
  });
}

function createAskAgentTraceContext(traceContext = {}) {
  if (!traceContext) return null;
  const sessionId = traceContext.session_id || traceContext.sessionId || "";
  const targetFile = String(traceContext.target_file || traceContext.targetFile || (sessionId ? `ask-agent/session-${sessionId}` : "ask-agent/standalone"));
  const startedAt = nowIso();
  return {
    runId: makeTraceRunId("ask_agent"),
    startedAt,
    callIndex: 1,
    targetFile,
    sessionId,
    userEmail: traceContext.user_email || traceContext.userEmail || "",
    userId: traceContext.user_id || traceContext.userId || "",
  };
}

async function writeAskAgentTraceManifest(trace) {
  if (!trace) return;
  try {
    await writeTraceManifest(trace.runId, {
      run_id: trace.runId,
      started_at_utc: trace.startedAt,
      agent: "ask_agent",
      target_file: trace.targetFile,
      mode: "live",
      engine: "workflow_server",
      trace_dir: relative(ROOT, TRACE_DIR).replace(/\\/g, "/"),
      session_id: trace.sessionId || undefined,
      user_id: trace.userId || undefined,
      user_email: trace.userEmail || undefined,
    });
  } catch (error) {
    console.warn(`Ask Agent trace manifest failed: ${error.message}`);
  }
}

async function writeAskAgentTracePayload(trace, phase, payload) {
  if (!trace) return;
  try {
    await writeTracePayload(trace.runId, Number(payload?.call_index || trace.callIndex || 1), phase, payload);
  } catch (error) {
    console.warn(`Ask Agent ${phase} trace failed: ${error.message}`);
  }
}

function askAgentTraceBase(trace, timestamp) {
  return {
    run_id: trace?.runId,
    call_index: trace?.callIndex,
    timestamp_utc: timestamp,
    agent: "ask_agent",
    target_file: trace?.targetFile || "",
    mode: "live",
    engine: "workflow_server",
    model: askAgentModelLabel(),
    temperature: 0.1,
    session_id: trace?.sessionId || undefined,
    user_email: trace?.userEmail || undefined,
  };
}

async function writeAskAgentTraceResponse(trace, { responseText, sources = [], rawResponse, retrievalPlan, searchRuns, rejectedSources, callIndex } = {}) {
  const finishedAt = nowIso();
  const payload = {
    ...askAgentTraceBase({ ...trace, callIndex: callIndex || trace?.callIndex || 1 }, finishedAt),
    phase: "response",
    duration_ms: Math.max(0, Date.parse(finishedAt) - Date.parse(trace?.startedAt || finishedAt)),
    response_text: String(responseText || ""),
    sources,
    retrieval_mode: "llm_wiki",
  };
  if (rawResponse !== undefined) payload.raw_response = rawResponse;
  if (retrievalPlan !== undefined) payload.retrieval_plan = retrievalPlan;
  if (searchRuns !== undefined) payload.search_runs = searchRuns;
  if (rejectedSources !== undefined) payload.rejected_sources = rejectedSources;
  await writeAskAgentTracePayload(trace, "response", payload);
}

async function readOptionalText(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function buildAskAgentHarnessPrompt() {
  const [claudeMd, toolsMd, configYaml] = await Promise.all([
    readOptionalText(resolve(ASK_AGENT_DIR, "Claude.md")),
    readOptionalText(resolve(ASK_AGENT_DIR, "tools.md")),
    readOptionalText(resolve(ASK_AGENT_DIR, "config.yaml")),
  ]);
  return [
    claudeMd || "You are Ask_Agent, the HIVE_WEB knowledge assistant. Use tools before answering factual questions.",
    "RUNTIME CONFIG:",
    configYaml || "[no config file found]",
    "AVAILABLE TOOLS:",
    toolsMd || "[tool definitions are provided by the API request]",
    "Host rule: answer only from tool results. If no tool result supports the answer, say the knowledge base does not contain enough information.",
  ].join("\n\n");
}

function askAgentToolDefinitions() {
  return [
    {
      type: "function",
      function: {
        name: "search_llm_wiki",
        description: "Search the local HIVE_WEB llm_wiki project for relevant markdown pages.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Focused search query. Prefer entity names, project names, chip names, or key concepts." },
            top_k: { type: "integer", description: "Maximum results to return, from 1 to 8.", minimum: 1, maximum: 8 },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_llm_wiki_page",
        description: "Read one llm_wiki markdown page returned by search_llm_wiki.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Path returned by search_llm_wiki." },
          },
          required: ["path"],
        },
      },
    },
  ];
}

function sourceForAnswer(source, sourceIndex) {
  return {
    source_index: sourceIndex,
    slug: source.slug,
    title: source.title,
    type: source.type,
    project: source.project,
    chip: source.chip,
    status: source.status,
    path: source.source_path,
    source_path: source.source_path,
    summary: source.summary,
    excerpt: source.excerpt,
  };
}

function buildAskAgentCliContext(sources = []) {
  if (!sources.length) {
    return "No supporting knowledge pages were found in llm_wiki. If the answer cannot be derived safely, say the knowledge base does not contain enough information.";
  }
  return sources.map((source, index) => [
    `SOURCE ${index + 1}`,
    `title: ${source.title || ""}`,
    `path: ${source.source_path || ""}`,
    `type: ${source.type || ""}`,
    `project: ${source.project || ""}`,
    `chip: ${source.chip || ""}`,
    `status: ${source.status || ""}`,
    `summary: ${source.summary || ""}`,
    `excerpt: ${source.body_excerpt || source.excerpt || ""}`,
  ].join("\n")).join("\n\n");
}

function buildAskAgentCliUserPrompt({ question, conversationBlock, sources }) {
  return [
    conversationBlock ? `Recent conversation:\n${conversationBlock}` : "",
    `Question:\n${question}`,
    "Grounding context from llm_wiki:",
    buildAskAgentCliContext(sources),
    "Answer only from the grounding context above.",
    "If the context is insufficient, say the knowledge base does not contain enough information.",
    "When citing evidence, use inline references like [1] or [2].",
  ].filter(Boolean).join("\n\n");
}

async function readLlmWikiPageByToolPath(pathValue) {
  const rawPath = String(pathValue || "").replaceAll("\\", "/").trim();
  if (!rawPath) throw Object.assign(new Error("path is required"), { status: 400 });
  let absolutePath;
  if (rawPath.startsWith("workspace/llm_wiki/projects/hive-web/")) {
    absolutePath = resolve(ROOT, rawPath);
  } else {
    absolutePath = resolve(LLM_WIKI_PROJECT_ROOT, rawPath);
  }
  if (!ensureWithinRoot(absolutePath, LLM_WIKI_PROJECT_ROOT) || !await fileExists(absolutePath)) {
    throw Object.assign(new Error(`llm_wiki page not found: ${rawPath}`), { status: 404 });
  }
  const page = await loadLlmWikiPageByAbsolutePath(absolutePath);
  const source = {
    slug: slugify(page.title),
    title: page.title,
    type: page.type,
    project: page.project,
    chip: page.chip,
    status: page.status,
    source_path: page.relativePath,
    summary: page.summary,
    excerpt: buildExcerpt(page.body, 2000),
    body_excerpt: buildExcerpt(page.body, 6000),
    links: page.links,
  };
  return source;
}

async function executeAskAgentToolCall(toolCall, sourceMap) {
  const name = toolCall?.function?.name || "";
  let args = {};
  try {
    args = JSON.parse(toolCall?.function?.arguments || "{}");
  } catch {
    return { ok: false, error: "Invalid tool JSON arguments" };
  }

  if (name === "search_llm_wiki") {
    const queryText = String(args.query || "").trim();
    const topK = Math.max(1, Math.min(8, Number(args.top_k || 5)));
    if (!queryText) return { ok: false, error: "query is required" };
    const results = await searchLlmWikiPages(queryText, topK);
    const mapped = results.map((source) => {
      const key = source.source_path || source.slug || source.title;
      if (!sourceMap.has(key)) sourceMap.set(key, { ...source, source_index: sourceMap.size + 1 });
      return sourceForAnswer(sourceMap.get(key), sourceMap.get(key).source_index);
    });
    return { ok: true, tool: name, query: queryText, results: mapped };
  }

  if (name === "read_llm_wiki_page") {
    try {
      const source = await readLlmWikiPageByToolPath(args.path);
      const key = source.source_path || source.slug || source.title;
      if (!sourceMap.has(key)) sourceMap.set(key, { ...source, source_index: sourceMap.size + 1 });
      const indexed = sourceMap.get(key);
      return {
        ok: true,
        tool: name,
        page: {
          ...sourceForAnswer(indexed, indexed.source_index),
          body_excerpt: source.body_excerpt,
          links: source.links,
        },
      };
    } catch (error) {
      return { ok: false, tool: name, error: error.message || "read failed" };
    }
  }

  return { ok: false, error: `Unknown Ask_Agent tool: ${name}` };
}

async function executeTracedAskAgentToolCall({ trace, callIndex, toolCall, sourceMap }) {
  const startedAt = nowIso();
  const name = toolCall?.function?.name || "";
  const rawArguments = toolCall?.function?.arguments || "{}";
  await writeAskAgentTracePayload(trace, "request", {
    ...askAgentTraceBase({ ...trace, callIndex }, startedAt),
    phase: "request",
    model: "host_tool",
    temperature: 0,
    system_prompt: "Host executes an Ask_Agent tool requested by the model.",
    user_message: JSON.stringify({
      tool_call_id: toolCall?.id || "",
      tool: name,
      arguments: rawArguments,
    }, null, 2),
  });

  let result;
  try {
    result = await executeAskAgentToolCall(toolCall, sourceMap);
  } catch (error) {
    result = { ok: false, tool: name, error: error.message || "tool execution failed" };
  }

  await writeAskAgentTracePayload(trace, "response", {
    ...askAgentTraceBase({ ...trace, callIndex }, nowIso()),
    phase: "response",
    model: "host_tool",
    temperature: 0,
    duration_ms: Math.max(0, Date.now() - Date.parse(startedAt)),
    response_text: JSON.stringify(result, null, 2),
    tool_call_id: toolCall?.id || "",
    tool_name: name,
  });
  return result;
}

async function callAskAgentModel({ trace, callIndex, messages, tools, toolChoice = "auto" }) {
  const startedAt = nowIso();
  const requestBody = {
    model: SEARCH_AGENT_MODEL,
    temperature: 0.1,
    messages,
  };
  if (tools?.length) {
    requestBody.tools = tools;
    requestBody.tool_choice = toolChoice;
  }

  await writeAskAgentTracePayload(trace, "request", {
    ...askAgentTraceBase({ ...trace, callIndex }, startedAt),
    phase: "request",
    system_prompt: messages.find((message) => message.role === "system")?.content || "",
    user_message: JSON.stringify(messages.filter((message) => message.role !== "system"), null, 2),
    tools: tools || [],
  });

  const response = await fetch(`${DEEPSEEK_API_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    await writeAskAgentTracePayload(trace, "response", {
      ...askAgentTraceBase({ ...trace, callIndex }, nowIso()),
      phase: "response",
      duration_ms: Math.max(0, Date.now() - Date.parse(startedAt)),
      response_text: `ERROR: DeepSeek API failed: ${response.status}${errorText ? `\n${errorText}` : ""}`,
    });
    throw Object.assign(new Error(`DeepSeek API failed: ${response.status}`), { status: 502 });
  }

  const payload = await response.json();
  const message = payload?.choices?.[0]?.message || {};
  await writeAskAgentTracePayload(trace, "response", {
    ...askAgentTraceBase({ ...trace, callIndex }, nowIso()),
    phase: "response",
    duration_ms: Math.max(0, Date.now() - Date.parse(startedAt)),
    response_text: String(message.content || ""),
    tool_calls: message.tool_calls || [],
    raw_response: payload,
  });
  return { payload, message };
}

async function runCliTextModel({ provider, systemPrompt, userPrompt, timeoutMs = CLI_TIMEOUT_MS }) {
  const normalizedProvider = normalizeProvider(provider);
  const args = [];
  let command = "";

  if (normalizedProvider === "codex_cli") {
    command = CODEX_CLI_COMMAND;
    args.push("exec", "--skip-git-repo-check", "--sandbox", "workspace-write", "--cd", ROOT);
    if (CODEX_CLI_MODEL) args.push("--model", CODEX_CLI_MODEL);
    if (CODEX_CLI_REASONING_EFFORT) args.push("--config", `reasoning.effort="${CODEX_CLI_REASONING_EFFORT}"`);
    args.push("-");
  } else if (normalizedProvider === "claude_cli") {
    command = CLAUDE_CLI_COMMAND;
    args.push("-p", "--output-format", "text", "--permission-mode", "bypassPermissions");
    if (CLAUDE_CLI_MODEL) args.push("--model", CLAUDE_CLI_MODEL);
    args.push("--system-prompt", systemPrompt);
  } else {
    throw new Error(`Unsupported CLI provider: ${provider}`);
  }

  return await new Promise((resolvePromise, rejectPromise) => {
    const spawnSpec = prepareCliSpawn(command, args);
    const child = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: ROOT,
      env: process.env,
      shell: false,
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) {
        const error = new Error(`${command} exited with signal ${signal}${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
        error.code = code;
        error.signal = signal;
        error.stderr = stderr;
        error.stdout = stdout;
        rejectPromise(error);
        return;
      }
      if (code === 0) {
        resolvePromise(stdout.trim());
        return;
      }
      const error = new Error(`${command} exited with code ${code}${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
      error.code = code;
      error.signal = signal;
      error.stderr = stderr;
      error.stdout = stdout;
      rejectPromise(error);
    });

    const prompt = normalizedProvider === "codex_cli"
      ? `${systemPrompt}\n\n${userPrompt}`
      : userPrompt;
    child.stdin?.end(prompt);
  });
}

async function probePostgresConnection() {
  const startedAt = Date.now();
  await one("select 1 as ok");
  return {
    name: "supabase/postgres",
    ok: true,
    duration_ms: Date.now() - startedAt,
    detail: process.env.DB_NAME || "postgres",
  };
}

async function probeDeepSeekConnection() {
  const startedAt = Date.now();
  if (!DEEPSEEK_API_KEY) {
    return {
      name: "deepseek",
      ok: false,
      duration_ms: Date.now() - startedAt,
      detail: "DEEPSEEK_API_KEY is not configured",
    };
  }
  const response = await fetch(`${DEEPSEEK_API_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: SEARCH_AGENT_MODEL,
      temperature: 0,
      max_tokens: 1,
      messages: [{ role: "user", content: "Reply with OK." }],
    }),
    signal: AbortSignal.timeout(STARTUP_PROBE_TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return {
      name: "deepseek",
      ok: false,
      duration_ms: Date.now() - startedAt,
      detail: `HTTP ${response.status}${text ? ` ${text.slice(0, 160)}` : ""}`,
    };
  }
  return {
    name: "deepseek",
    ok: true,
    duration_ms: Date.now() - startedAt,
    detail: SEARCH_AGENT_MODEL,
  };
}

async function probeCliConnection(provider) {
  const startedAt = Date.now();
  try {
    const output = await runCliTextModel({
      provider,
      systemPrompt: "Reply with exactly OK.",
      userPrompt: "Reply with exactly OK.",
      timeoutMs: STARTUP_PROBE_TIMEOUT_MS,
    });
    return {
      name: provider,
      ok: /^ok\b/i.test(String(output || "").trim()),
      duration_ms: Date.now() - startedAt,
      detail: String(output || "").trim().slice(0, 120) || "empty response",
    };
  } catch (error) {
    return {
      name: provider,
      ok: false,
      duration_ms: Date.now() - startedAt,
      detail: error.message || "CLI probe failed",
    };
  }
}

async function runStartupProbes() {
  const probes = [];
  try {
    probes.push(await probePostgresConnection());
  } catch (error) {
    probes.push({
      name: "supabase/postgres",
      ok: false,
      duration_ms: 0,
      detail: error.message || "connection failed",
    });
  }

  const providerTargets = [
    { label: "ask_agent", provider: ASK_AGENT_PROVIDER },
    { label: "runtime_agent", provider: RUNTIME_AGENT_PROVIDER },
  ];
  const seenProviders = new Set();
  for (const target of providerTargets) {
    const cacheKey = `${target.label}:${target.provider}`;
    if (seenProviders.has(cacheKey)) continue;
    seenProviders.add(cacheKey);
    let result;
    if (target.provider === "deepseek") {
      result = await probeDeepSeekConnection();
    } else {
      result = await probeCliConnection(target.provider);
    }
    probes.push({
      ...result,
      name: `${target.label}/${result.name}`,
    });
  }

  console.log("[startup] connection checks");
  for (const probe of probes) {
    console.log(`[startup] ${probe.name}: ${probe.ok ? "OK" : "FAIL"} (${probe.duration_ms}ms)${probe.detail ? ` - ${probe.detail}` : ""}`);
  }
}

async function callAskAgentCliModel({ trace, callIndex, question, conversationBlock, sources, systemPrompt }) {
  const startedAt = nowIso();
  const userPrompt = buildAskAgentCliUserPrompt({ question, conversationBlock, sources });
  await writeAskAgentTracePayload(trace, "request", {
    ...askAgentTraceBase({ ...trace, callIndex }, startedAt),
    phase: "request",
    model: askAgentModelLabel(),
    system_prompt: systemPrompt,
    user_message: userPrompt,
    tools: [],
  });

  try {
    const responseText = await runCliTextModel({
      provider: ASK_AGENT_PROVIDER,
      systemPrompt,
      userPrompt,
    });
    await writeAskAgentTracePayload(trace, "response", {
      ...askAgentTraceBase({ ...trace, callIndex }, nowIso()),
      phase: "response",
      duration_ms: Math.max(0, Date.now() - Date.parse(startedAt)),
      model: askAgentModelLabel(),
      response_text: responseText,
      raw_response: {
        provider: ASK_AGENT_PROVIDER,
        model: askAgentModelLabel(),
      },
    });
    return responseText;
  } catch (error) {
    await writeAskAgentTracePayload(trace, "response", {
      ...askAgentTraceBase({ ...trace, callIndex }, nowIso()),
      phase: "response",
      duration_ms: Math.max(0, Date.now() - Date.parse(startedAt)),
      model: askAgentModelLabel(),
      response_text: `ERROR: ${error.message || "CLI call failed"}`,
    });
    throw Object.assign(new Error(error.message || "CLI call failed"), { status: 502 });
  }
}

async function readTrackedFile(repoRelativePath) {
  if (!repoRelativePath) return null;
  const absolute = resolve(ROOT, repoRelativePath);
  if (!ensureWithinRoot(absolute, ROOT)) return null;
  try {
    return await readFile(absolute, "utf8");
  } catch {
    return null;
  }
}

function buildDraftFilename(rawNotePath, today) {
  const rawStem = basename(rawNotePath, ".md");
  if (rawStem.startsWith(`${today}-`)) return `${rawStem}.md`;
  return `${today}-${rawStem}.md`;
}

function guessQuestionPath(draftPath) {
  const stem = basename(draftPath, ".md");
  return resolve(QUESTION_DIR, `${stem}-questions.md`);
}

function extractCaseTitle(content, filename) {
  const { data, body } = parseFrontmatter(content);
  return String(data.name || firstHeading(body, basename(filename, ".md")));
}

function sanitizeFilename(input, fallbackTitle) {
  const clean = String(input || "").trim();
  if (clean) {
    const base = clean.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    return base.endsWith(".md") ? base : `${base || "note"}.md`;
  }
  return `${todayDate()}-${slugify(fallbackTitle || "note")}.md`;
}

function sanitizeUploadFilename(input, fallbackTitle) {
  const clean = String(input || "").trim();
  const extension = extnameLower(clean);
  const stem = extension ? clean.slice(0, -extension.length) : clean;
  const normalizedStem = String(stem || fallbackTitle || "upload")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${normalizedStem || "upload"}${extension}`;
}

async function writeTrackedFile(repoRelativePath, content) {
  const absolute = resolve(ROOT, repoRelativePath);
  if (!ensureWithinRoot(absolute, ROOT)) throw Object.assign(new Error("Invalid path"), { status: 400 });
  await ensureDir(dirname(absolute));
  await writeFile(absolute, content, "utf8");
}

async function createRawCase(ownerEmail, filename, content) {
  const title = extractCaseTitle(content, filename);
  const finalFilename = sanitizeFilename(filename, title);
  await ensureDir(RAW_DIR);
  const absoluteRawPath = resolve(RAW_DIR, finalFilename);
  if (!ensureWithinRoot(absoluteRawPath, RAW_DIR)) throw Object.assign(new Error("Invalid raw filename"), { status: 400 });
  await writeFile(absoluteRawPath, content, "utf8");
  const repoRawPath = relative(ROOT, absoluteRawPath).replaceAll("\\", "/");
  const createdAt = sqlDate();
  const result = await execute(
    `insert into workflow_cases (
      title, owner_email, raw_filename, raw_path, draft_path, question_path, synthesis_path,
      llm_wiki_path, hive_report_path, handoff_path, bee_page_path, bee_report_path,
      current_stage, pr_verdict, approval_status, llm_wiki_mode, last_error, created_at, updated_at
    ) values (?, ?, ?, ?, '', '', '', '', '', '', '', '', ?, '', 'pending', '', '', ?, ?)
    returning id`,
    [title, ownerEmail, finalFilename, repoRawPath, "raw_submitted", createdAt, createdAt],
  );
  await createEvent(result.insertId, ownerEmail, "raw_submitted", `Created raw note ${repoRawPath}`);
  return rowToCase(await getCase(result.insertId));
}

function logAgentChunk(agent, targetPath, streamName, chunk) {
  const text = String(chunk || "");
  if (!text) return;
  const prefix = `[${agent}:${basename(String(targetPath))}:${streamName}] `;
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line && index === lines.length - 1) continue;
    const output = `${prefix}${line}\n`;
    if (streamName === "stderr") process.stderr.write(output);
    else process.stdout.write(output);
  }
}

async function runAgent(agent, targetPath, args = []) {
  const baseArgs = ["trace_agent.py", agent, String(targetPath), "--mode", "live", "--trace-dir", String(TRACE_DIR), ...args];
  const executables = process.env.PYTHON_EXECUTABLE
    ? [process.env.PYTHON_EXECUTABLE]
    : process.platform === "win32"
      ? ["py", "python"]
      : ["python3.9", "python3", "python"];
  let lastError = null;
  for (const executable of executables) {
    try {
      const result = await new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(executable, baseArgs, {
          cwd: TEST_AGENT_DIR,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        const maxBuffer = 20 * 1024 * 1024;

        child.stdout?.on("data", (chunk) => {
          const text = String(chunk);
          stdout += text;
          if (stdout.length > maxBuffer) stdout = stdout.slice(-maxBuffer);
          logAgentChunk(agent, targetPath, "stdout", text);
        });

        child.stderr?.on("data", (chunk) => {
          const text = String(chunk);
          stderr += text;
          if (stderr.length > maxBuffer) stderr = stderr.slice(-maxBuffer);
          logAgentChunk(agent, targetPath, "stderr", text);
        });

        child.on("error", (error) => {
          rejectPromise(error);
        });

        child.on("close", (code, signal) => {
          if (code === 0) {
            resolvePromise({ stdout, stderr, code, signal });
            return;
          }
          const error = new Error(`${agent} exited with code ${code}${signal ? ` signal ${signal}` : ""}`);
          error.code = code;
          error.signal = signal;
          error.stdout = stdout;
          error.stderr = stderr;
          rejectPromise(error);
        });
      });
      return result;
    } catch (error) {
      lastError = error;
      if (error.code === "ENOENT") continue;
      break;
    }
  }
  throw lastError || new Error("No Python executable available");
}

async function readTraceRun(runId) {
  try {
    const entries = await readdir(TRACE_DIR);
    const files = entries
      .filter((name) => name.startsWith(`${runId}_`) && (name.endsWith("_request.json") || name.endsWith("_response.json")))
      .sort((left, right) => left.localeCompare(right));
    const calls = [];
    for (const name of files) {
      const payload = JSON.parse(await readFile(resolve(TRACE_DIR, name), "utf8"));
      const callIndex = Number(payload.call_index || 0);
      let call = calls.find((item) => item.call_index === callIndex);
      if (!call) {
        call = { call_index: callIndex, request: null, response: null };
        calls.push(call);
      }
      if (payload.phase === "request") call.request = payload;
      if (payload.phase === "response") call.response = payload;
    }
    calls.sort((left, right) => left.call_index - right.call_index);
    return calls;
  } catch {
    return [];
  }
}

async function readAgentTraces(caseItem, limit = 6) {
  try {
    const entries = await readdir(TRACE_DIR);
    const manifestFiles = entries
      .filter((name) => name.endsWith("_manifest.json"))
      .sort((left, right) => right.localeCompare(left));
    const validTargets = new Set([
      caseItem.raw_path,
      caseItem.draft_path,
      caseItem.synthesis_path,
      caseItem.handoff_path,
      caseItem.bee_report_path,
    ].filter(Boolean));
    const traces = [];
    for (const name of manifestFiles) {
      const manifestPath = resolve(TRACE_DIR, name);
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      if (!validTargets.has(String(manifest.target_file || ""))) continue;
      traces.push({
        manifest,
        calls: await readTraceRun(String(manifest.run_id || "")),
      });
      if (traces.length >= limit) break;
    }
    return traces;
  } catch {
    return [];
  }
}

async function readAllAgentTraces() {
  try {
    const entries = await readdir(TRACE_DIR);
    const manifestFiles = entries
      .filter((name) => name.endsWith("_manifest.json"))
      .sort((left, right) => right.localeCompare(left));
    const runs = [];
    for (const name of manifestFiles) {
      const manifest = JSON.parse(await readFile(resolve(TRACE_DIR, name), "utf8"));
      const runId = String(manifest.run_id || "");
      if (!runId) continue;
      runs.push({
        run_id: runId,
        manifest,
        calls: await readTraceRun(runId),
        started_at_utc: manifest.started_at_utc || "",
      });
    }
    return runs;
  } catch {
    return [];
  }
}

function summarizeExec(result) {
  const stdout = String(result.stdout || "").trim();
  const stderr = String(result.stderr || "").trim();
  return [stdout, stderr].filter(Boolean).join("\n").slice(0, 12000) || "[no output]";
}

function extractExecField(details = "", label) {
  const pattern = new RegExp(`^${label}:\\s*(.+?)\\s*$`, "m");
  const match = String(details || "").match(pattern);
  return match ? match[1].trim() : "";
}

async function readReportField(reportPath, label) {
  if (!reportPath) return "";
  const content = await readTrackedFile(reportPath);
  if (!content) return "";
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = content.match(new RegExp(`${escaped}:\\s*([^\\n]+)`, "i"));
  return match ? match[1].trim().replace(/^`|`$/g, "") : "";
}

function extractPrVerdict(details = "") {
  const match = String(details).match(/^\*\*Verdict:\*\*\s*(PASS|FAIL|CLARIFY)\b/m);
  return match ? match[1] : "";
}

async function derivePrVerdict(caseRow, details = "") {
  const direct = extractPrVerdict(details);
  if (direct) return direct;

  if (/\bPASS\.\s+PR Agent has finalized the draft\./i.test(String(details))) return "PASS";

  const draftPath = String(caseRow?.draft_path || "");
  if (draftPath) {
    const reportAbsolute = resolve(REPORT_DIR, `review_report_${basename(draftPath)}`);
    try {
      const reportContent = await readFile(reportAbsolute, "utf8");
      const fromReport = extractPrVerdict(reportContent);
      if (fromReport) return fromReport;
    } catch {}
  }

  return "";
}

async function refreshArtifacts(caseRow, options = {}) {
  const rawAbsolute = resolve(ROOT, caseRow.raw_path);
  const generatedDraftAbsolute = resolve(DRAFT_DIR, buildDraftFilename(rawAbsolute, todayDate()));
  const trackedDraftAbsolute = caseRow.draft_path ? resolve(ROOT, caseRow.draft_path) : generatedDraftAbsolute;
  const preferGeneratedDraft = options.preferGeneratedDraft === true;
  const draftAbsolute = preferGeneratedDraft && await fileExists(generatedDraftAbsolute)
    ? generatedDraftAbsolute
    : trackedDraftAbsolute;
  const questionAbsolute = guessQuestionPath(draftAbsolute);
  const synthesisAbsolute = resolve(SYNTHESIS_DIR, basename(draftAbsolute));
  return await updateCase(caseRow.id, {
    draft_path: await fileExists(draftAbsolute) ? relative(ROOT, draftAbsolute).replaceAll("\\", "/") : caseRow.draft_path,
    question_path: await fileExists(questionAbsolute) ? relative(ROOT, questionAbsolute).replaceAll("\\", "/") : "",
    synthesis_path: await fileExists(synthesisAbsolute) ? relative(ROOT, synthesisAbsolute).replaceAll("\\", "/") : "",
  });
}

async function runDoc(caseId, actor) {
  let caseRow = await getCase(caseId);
  const rawAbsolute = resolve(ROOT, caseRow.raw_path);
  const result = await runAgent("doc", rawAbsolute, ["--date", todayDate()]);
  caseRow = await refreshArtifacts(caseRow, { preferGeneratedDraft: true });
  caseRow = await updateCase(caseId, { current_stage: caseRow.draft_path ? "awaiting_author" : "raw_submitted", last_error: "" });
  await createEvent(caseId, actor.email, "doc_agent", summarizeExec(result));
  return caseRow;
}

async function runPr(caseId, actor) {
  let caseRow = await getCase(caseId);
  if (!caseRow.draft_path) throw Object.assign(new Error("Draft does not exist yet"), { status: 409 });
  const draftAbsolute = resolve(ROOT, caseRow.draft_path);
  const result = await runAgent("pr", draftAbsolute);
  const details = summarizeExec(result);
  const agentVerdict = await derivePrVerdict(caseRow, details);
  caseRow = await refreshArtifacts(caseRow);
  let currentStage = "awaiting_author";
  let verdict = agentVerdict || caseRow.pr_verdict;
  let approvalStatus = caseRow.approval_status || "pending";
  if (agentVerdict === "PASS") {
    if (caseRow.synthesis_path) {
      currentStage = "awaiting_approval";
      approvalStatus = "ready";
    } else {
      currentStage = "pr_clarify";
      verdict = "CLARIFY";
      approvalStatus = "pending";
    }
  } else if (agentVerdict === "CLARIFY") {
    currentStage = "pr_clarify";
    approvalStatus = "pending";
  } else if (agentVerdict === "FAIL") {
    currentStage = "pr_clarify";
    approvalStatus = "pending";
  }
  caseRow = await updateCase(caseId, {
    current_stage: currentStage,
    pr_verdict: verdict,
    approval_status: approvalStatus,
    synthesis_path: currentStage === "awaiting_approval" ? caseRow.synthesis_path : "",
    last_error: agentVerdict
      ? (agentVerdict === "PASS" && !caseRow.synthesis_path ? "PR returned PASS but no finalized synthesis note was written" : "")
      : "PR verdict not found in agent response",
  });
  await createEvent(caseId, actor.email, "pr_agent", details);
  return caseRow;
}

async function approve(caseId, actor) {
  let caseRow = await getCase(caseId);
  if (caseRow.pr_verdict !== "PASS") throw Object.assign(new Error("Draft is not ready for approval"), { status: 409 });
  if (!caseRow.synthesis_path) throw Object.assign(new Error("Approved note is missing"), { status: 409 });
  if (isCaseQueuedOrRunning(caseId)) throw Object.assign(new Error("This case is already in the publish queue"), { status: 409 });
  caseRow = await updateCase(caseId, { current_stage: "auto_publish_queued", approval_status: "approved", last_error: "" });
  await createEvent(caseId, actor.email, "approval", `Approved note for Hive_Agent handoff: ${caseRow.synthesis_path}`);
  await createEvent(caseId, actor.email, "auto_publish", "Case added to the sequential publish queue");
  enqueuePublishCase(caseId, actor.email);
  return caseRow;
}

async function restorePublishQueue() {
  const rows = await query(
    `select id, owner_email, current_stage
       from workflow_cases
      where approval_status = 'approved'
        and pr_verdict = 'PASS'
        and current_stage in (?, ?)
      order by updated_at asc, id asc`,
    [...RECOVERABLE_PUBLISH_STAGES],
  );
  if (!rows.length) return;
  for (const row of rows) {
    await updateCase(row.id, { current_stage: "auto_publish_queued" }).catch(() => {});
    enqueuePublishCase(row.id, row.owner_email || "system@hiveweb.local");
  }
}

function enqueuePublishCase(caseId, actorEmail) {
  const normalizedCaseId = Number(caseId);
  if (isCaseQueuedOrRunning(normalizedCaseId)) return false;
  publishQueue.push({ caseId: normalizedCaseId, actorEmail: actorEmail || "system@hiveweb.local" });
  ensurePublishWorker();
  return true;
}

function ensurePublishWorker() {
  if (publishWorkerPromise) return publishWorkerPromise;
  publishWorkerPromise = runPublishQueue()
    .catch((error) => {
      process.stderr.write(`[publish-queue] ${String(error?.stack || error?.message || error)}\n`);
    })
    .finally(() => {
      publishWorkerPromise = null;
      if (publishQueue.length) ensurePublishWorker();
    });
  return publishWorkerPromise;
}

async function runPublishQueue() {
  while (publishQueue.length) {
    const entry = publishQueue.shift();
    if (!entry) continue;
    const caseId = Number(entry.caseId);
    const actor = { email: entry.actorEmail || "system@hiveweb.local" };
    activePublishCaseId = caseId;
    await createEvent(caseId, actor.email, "auto_publish", "Publish queue started processing this case");
    try {
      await updateCase(caseId, { current_stage: "hive_running", last_error: "" });
      await createEvent(caseId, actor.email, "hive_agent", "Queued Hive_Agent execution started");
      const caseRow = await runHive(caseId, actor);
      await updateCase(caseId, { current_stage: "llm_wiki_waiting", last_error: "" });
      await createEvent(
        caseId,
        actor.email,
        "llm_wiki_wait",
        `Hive handoff completed. Bee worker is waiting for a new source matching ${basename(caseRow.llm_wiki_path || caseRow.synthesis_path)} in wiki/sources`,
      );
    } catch (error) {
      const caseRow = await getCase(caseId).catch(() => null);
      const fallbackStage = caseRow?.handoff_path ? "hive_staged" : "approved";
      await updateCase(caseId, {
        current_stage: caseRow?.current_stage && !PUBLISH_QUEUE_STAGES.has(caseRow.current_stage)
          ? caseRow.current_stage
          : fallbackStage,
        last_error: error.message || "Background publish failed",
      }).catch(() => {});
      await createEvent(
        caseId,
        actor.email,
        "auto_publish_error",
        String(error?.stack || error?.message || error || "Background publish failed"),
      ).catch(() => {});
    } finally {
      activePublishCaseId = null;
      await sleep(50);
    }
  }
}

async function getLlmWikiHealth() {
  if (llmWikiHealthCache) return llmWikiHealthCache;
  const attempts = [false];
  if (LLM_WIKI_API_TOKEN) attempts.push(true);
  let lastStatus = 0;

  for (const withAuth of attempts) {
    const headers = { "Content-Type": "application/json" };
    if (withAuth) headers.Authorization = `Bearer ${LLM_WIKI_API_TOKEN}`;
    const response = await fetch(`${LLM_WIKI_API_BASE}/health`, { headers });
    if (response.ok) {
      llmWikiHealthCache = await response.json();
      return llmWikiHealthCache;
    }
    lastStatus = response.status;
    if (response.status !== 401 && response.status !== 403) break;
  }

  throw new Error(`llm_wiki health failed: ${lastStatus || "unknown"}`);
}

async function callLlmWikiApi(path, options = {}) {
  const health = await getLlmWikiHealth();
  const prefersAuth = Boolean(health.authRequired) || (Boolean(health.authConfigured) && !Boolean(health.allowUnauthenticated));

  const performFetch = async (withAuth) => {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (withAuth && LLM_WIKI_API_TOKEN) headers.Authorization = `Bearer ${LLM_WIKI_API_TOKEN}`;
    const response = await fetch(`${LLM_WIKI_API_BASE}${path}`, { ...options, headers });
    if (!response.ok) {
      const error = new Error(`llm_wiki API failed: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  };

  const attempts = [];
  if (prefersAuth && LLM_WIKI_API_TOKEN) attempts.push(true);
  attempts.push(false);
  if (!prefersAuth && LLM_WIKI_API_TOKEN) attempts.push(true);

  let lastError = null;
  for (const withAuth of attempts) {
    try {
      return await performFetch(withAuth);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("llm_wiki API failed");
}

async function resolveLlmWikiProject() {
  const projectsPayload = await callLlmWikiApi("/projects");
  const expected = resolve(LLM_WIKI_PROJECT_ROOT);
  return (projectsPayload.projects || []).find((entry) => {
    const projectPath = resolve(entry.path);
    return projectPath === expected || projectPath.startsWith(`${expected}\\`) || projectPath.startsWith(`${expected}/`);
  }) || projectsPayload.currentProject || null;
}

async function confirmLlmWikiIngested({
  llmWikiTarget,
  title,
  sourcePath,
  timeoutMs = 8_000,
  pollMs = 500,
}) {
  const normalizedTarget = String(llmWikiTarget || "").replaceAll("\\", "/");
  const expectedWikiSourcePath = normalizedTarget
    ? `wiki/sources/${basename(normalizedTarget)}`
    : "";
  const fallbackAbsolutePath = expectedWikiSourcePath ? resolve(LLM_WIKI_PROJECT_ROOT, expectedWikiSourcePath) : "";
  let lastCandidateFingerprint = "";
  let stableConfirmations = 0;
  let sawCandidate = false;

  const attemptConfirm = async () => {
    if (fallbackAbsolutePath && await fileExists(fallbackAbsolutePath)) {
      return {
        projectEntry: null,
        resultPath: expectedWikiSourcePath,
        readiness: "disk-fallback",
      };
    }

    try {
      const projectEntry = await resolveLlmWikiProject();
      if (!projectEntry?.id) {
        throw Object.assign(new Error("llm_wiki project 'hive-web' is not registered in the local runtime"), { status: 409 });
      }

      const queries = [
        llmWikiTarget,
        title,
        basename(sourcePath || "", ".md"),
      ].filter(Boolean);

      for (const queryText of queries) {
        const payload = await callLlmWikiApi(`/projects/${encodeURIComponent(projectEntry.id)}/search`, {
          method: "POST",
          body: JSON.stringify({ query: queryText, topK: 8, includeContent: false }),
        });
        for (const result of payload.results || []) {
          const resultPath = String(result?.path || "").replaceAll("\\", "/");
          if (
            resultPath === normalizedTarget
            || resultPath === expectedWikiSourcePath
            || resultPath.endsWith(`/${basename(normalizedTarget)}`)
          ) {
            return { projectEntry, resultPath };
          }
        }
      }
    } catch (error) {
      if (fallbackAbsolutePath && await fileExists(fallbackAbsolutePath)) {
        return {
          projectEntry: null,
          resultPath: expectedWikiSourcePath,
          readiness: "disk-fallback",
        };
      }
      if (error?.status) throw error;
      throw Object.assign(new Error(`llm_wiki readiness check failed: ${error.message || "unknown error"}`), { status: 409 });
    }
    return null;
  };

  const candidateFingerprint = async (candidate) => {
    const absolutePath = resolve(LLM_WIKI_PROJECT_ROOT, String(candidate.resultPath || ""));
    if (!ensureWithinRoot(absolutePath, LLM_WIKI_PROJECT_ROOT)) return null;
    const fileStat = await stat(absolutePath);
    const page = await loadLlmWikiPageByAbsolutePath(absolutePath);
    const stagedAbsolutePath = normalizedTarget ? resolve(ROOT, normalizedTarget) : "";
    const stagedStat = stagedAbsolutePath && await fileExists(stagedAbsolutePath)
      ? await stat(stagedAbsolutePath)
      : null;
    const expectedSourceName = basename(normalizedTarget || sourcePath || "");
    const sourceNames = Array.isArray(page.sources) ? page.sources.map((entry) => basename(String(entry))) : [];
    const provenanceConfirmed = candidate.resultPath === expectedWikiSourcePath
      || sourceNames.includes(expectedSourceName);
    const generationErrors = [];
    if (!String(page.title || "").trim() || slugify(page.title) === "untitled") generationErrors.push("missing generated title");
    if (String(page.body || "").trim().length < 80) generationErrors.push("generated body is empty or too short");
    if (!String(page.summary || "").trim()) generationErrors.push("missing generated summary");
    if (!provenanceConfirmed) generationErrors.push(`generated page does not reference source ${expectedSourceName || "[unknown]"}`);
    if (stagedStat && fileStat.mtimeMs < stagedStat.mtimeMs) generationErrors.push("generated page is older than the staged source");
    if (generationErrors.length) {
      return {
        absolutePath,
        generationErrors,
        fingerprint: "",
        ageMs: Math.max(0, Date.now() - fileStat.mtimeMs),
      };
    }
    const relatedCount = Array.isArray(page.related) ? page.related.length : 0;
    return {
      absolutePath,
      fingerprint: [
        candidate.resultPath,
        String(fileStat.size),
        String(Math.round(fileStat.mtimeMs)),
        String(page.title || ""),
        String(page.summary || ""),
        String(page.links?.length || 0),
        String(relatedCount),
      ].join("|"),
      ageMs: Math.max(0, Date.now() - fileStat.mtimeMs),
      generationErrors: [],
    };
  };

  const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 8_000);
  while (Date.now() < deadline) {
    const confirmed = await attemptConfirm();
    if (confirmed) {
      sawCandidate = true;
      try {
        const details = await candidateFingerprint(confirmed);
        if (details?.generationErrors?.length) {
          lastCandidateFingerprint = `invalid:${details.generationErrors.join("|")}`;
          stableConfirmations = 0;
          await sleep(Math.max(250, Number(pollMs) || 500));
          continue;
        }
        if (details?.fingerprint) {
          if (details.fingerprint === lastCandidateFingerprint) stableConfirmations += 1;
          else stableConfirmations = 1;
          lastCandidateFingerprint = details.fingerprint;
          if (details.ageMs >= LLM_WIKI_SETTLE_WINDOW_MS && stableConfirmations >= 2) {
            return {
              ...confirmed,
              readiness: `${confirmed.readiness || "confirmed"}+settled`,
            };
          }
        }
      } catch {}
    }
    await sleep(Math.max(250, Number(pollMs) || 500));
  }

  const confirmed = await attemptConfirm();
  if (confirmed) {
    sawCandidate = true;
    try {
      const details = await candidateFingerprint(confirmed);
      if (details?.generationErrors?.length) {
        throw Object.assign(
          new Error(`llm_wiki output exists but generation validation failed: ${details.generationErrors.join("; ")}`),
          { status: 409 },
        );
      }
      if (details?.fingerprint && details.ageMs >= LLM_WIKI_SETTLE_WINDOW_MS && details.fingerprint === lastCandidateFingerprint) {
        return {
          ...confirmed,
          readiness: `${confirmed.readiness || "confirmed"}+settled`,
        };
      }
    } catch {}
  }
  if (sawCandidate) {
    throw Object.assign(
      new Error(`llm_wiki page exists but is still changing; Bee_Agent will wait until the page is stable for ${Math.round(LLM_WIKI_SETTLE_WINDOW_MS / 1000)}s`),
      { status: 409 },
    );
  }
  throw Object.assign(new Error("llm_wiki has not ingested this note yet, and no published wiki page exists on disk yet"), { status: 409 });
}

async function loadLlmWikiPublishedPage({ llmWikiTarget, title, sourcePath }) {
  const match = await confirmLlmWikiIngested({ llmWikiTarget, title, sourcePath });
  const absolutePath = resolve(LLM_WIKI_PROJECT_ROOT, match.resultPath);
  return loadLlmWikiPageByAbsolutePath(absolutePath);
}

async function loadLlmWikiPageByAbsolutePath(absolutePath) {
  const content = await readFile(absolutePath, "utf8");
  const { data, body } = parseFrontmatter(content);
  const normalizedBody = deriveWikiPageBody(body);
  const derivedTitle = deriveWikiPageTitle(data.title, body, basename(absolutePath, ".md"));
  return {
    relativePath: relative(ROOT, absolutePath).replaceAll("\\", "/"),
    title: derivedTitle,
    type: String(data.type || "source"),
    project: String(data.project || ""),
    chip: String(data.chip || ""),
    status: String(data.status || "review"),
    tags: Array.isArray(data.tags) ? data.tags : [],
    related: Array.isArray(data.related) ? data.related : [],
    sources: Array.isArray(data.sources) ? data.sources : [],
    body: normalizedBody,
    summary: firstSummary(normalizedBody),
    links: extractWikiLinks(normalizedBody),
  };
}

async function searchLlmWikiPages(queryText, limit = 5) {
  const pages = [];
  const seen = new Set();

  try {
    const projectEntry = await resolveLlmWikiProject();
    if (!projectEntry?.id) {
      throw Object.assign(new Error("llm_wiki project 'hive-web' is not registered in the local runtime"), { status: 409 });
    }

    const payload = await callLlmWikiApi(`/projects/${encodeURIComponent(projectEntry.id)}/search`, {
      method: "POST",
      body: JSON.stringify({ query: queryText, topK: limit, includeContent: false }),
    });

    for (const result of payload.results || []) {
      const rawPath = String(result?.path || "").replaceAll("\\", "/").trim();
      if (!rawPath || seen.has(rawPath)) continue;
      const absolutePath = resolve(LLM_WIKI_PROJECT_ROOT, rawPath);
      if (!ensureWithinRoot(absolutePath, LLM_WIKI_PROJECT_ROOT) || !await fileExists(absolutePath)) continue;
      const page = await loadLlmWikiPageByAbsolutePath(absolutePath);
      pages.push({
        slug: slugify(page.title),
        title: page.title,
        type: page.type,
        project: page.project,
        chip: page.chip,
        status: page.status,
        source_path: page.relativePath,
        summary: page.summary,
        excerpt: buildExcerpt(page.body),
      });
      seen.add(rawPath);
      if (pages.length >= limit) return pages;
    }
  } catch {}

  if (pages.length >= limit) {
    return pages.slice(0, limit);
  }

  const markdownFiles = await listMarkdownFiles(resolve(LLM_WIKI_PROJECT_ROOT, "wiki"));
  const scored = [];
  for (const absolutePath of markdownFiles) {
    const page = await loadLlmWikiPageByAbsolutePath(absolutePath);
    const score = scoreWikiPageMatch(queryText, page);
    if (score <= 0) continue;
    scored.push({ score, page });
  }
  scored.sort((left, right) => right.score - left.score || left.page.relativePath.localeCompare(right.page.relativePath));
  for (const item of scored.slice(0, limit)) {
    pages.push({
      slug: slugify(item.page.title),
      title: item.page.title,
      type: item.page.type,
      project: item.page.project,
      chip: item.page.chip,
      status: item.page.status,
      source_path: item.page.relativePath,
      summary: item.page.summary,
      excerpt: buildExcerpt(item.page.body),
    });
  }
  return pages;
}

async function askKnowledgeAgent(question, history = [], traceContext = null) {
  const trimmedQuestion = String(question || "").trim();
  if (!trimmedQuestion) {
    throw Object.assign(new Error("Question is required"), { status: 400 });
  }
  if (ASK_AGENT_PROVIDER === "deepseek" && !DEEPSEEK_API_KEY) {
    throw Object.assign(new Error("DEEPSEEK_API_KEY is not configured"), { status: 503 });
  }
  const trace = createAskAgentTraceContext(traceContext);
  const recentHistory = Array.isArray(history)
    ? history
      .filter((entry) => entry && typeof entry.content === "string" && typeof entry.role === "string")
      .slice(-8)
    : [];

  const conversationBlock = recentHistory.length
    ? recentHistory.map((entry) => `${entry.role === "assistant" ? "Assistant" : "User"}: ${entry.content}`).join("\n\n")
    : "";
  const systemPrompt = await buildAskAgentHarnessPrompt();
  if (ASK_AGENT_PROVIDER !== "deepseek") {
    const initialResults = await searchLlmWikiPages(trimmedQuestion, 5);
    const sourceMap = new Map();
    const cliSources = [];
    for (const result of initialResults.slice(0, 3)) {
      const detailed = await readLlmWikiPageByToolPath(result.source_path);
      const key = detailed.source_path || detailed.slug || detailed.title;
      if (!sourceMap.has(key)) sourceMap.set(key, { ...detailed, source_index: sourceMap.size + 1 });
      cliSources.push(sourceMap.get(key));
    }
    const searchRuns = [{
      id: "host_search_1",
      name: "host_search_llm_wiki",
      arguments: JSON.stringify({ query: trimmedQuestion, top_k: 5 }),
      result: {
        ok: true,
        tool: "host_search_llm_wiki",
        results: cliSources.map((source) => sourceForAnswer(source, source.source_index)),
      },
      trace_call_index: 1,
    }];
    await writeAskAgentTraceManifest(trace);
    const answer = String(await callAskAgentCliModel({
      trace,
      callIndex: 1,
      question: trimmedQuestion,
      conversationBlock,
      sources: cliSources,
      systemPrompt,
    }) || "").trim();
    const sources = [...sourceMap.values()]
      .sort((left, right) => left.source_index - right.source_index)
      .map((source) => sourceForAnswer(source, source.source_index));
    if (!answer) {
      await writeAskAgentTraceResponse(trace, {
        responseText: "ERROR: CLI provider returned an empty answer",
        sources,
        searchRuns,
        callIndex: 2,
      });
      throw Object.assign(new Error("CLI provider returned an empty answer"), { status: 502 });
    }
    await writeAskAgentTraceResponse(trace, {
      responseText: answer,
      sources,
      searchRuns,
      callIndex: 2,
    });
    return {
      answer,
      sources,
      model: askAgentModelLabel(),
      retrieval_mode: "llm_wiki",
    };
  }
  const tools = askAgentToolDefinitions();
  const messages = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: [
        conversationBlock ? `Recent conversation:\n${conversationBlock}` : "",
        `Question:\n${trimmedQuestion}`,
        "Use the available tools before answering. For entity/project questions, search the entity name first, then read the strongest page.",
      ].filter(Boolean).join("\n\n"),
    },
  ];
  const sourceMap = new Map();
  const toolRuns = [];
  let finalMessage = null;
  let nextCallIndex = 1;
  await writeAskAgentTraceManifest(trace);

  for (let turn = 1; turn <= 4; turn += 1) {
    const modelCallIndex = nextCallIndex;
    nextCallIndex += 1;
    const { message } = await callAskAgentModel({
      trace,
      callIndex: modelCallIndex,
      messages,
      tools,
      toolChoice: "auto",
    });
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    messages.push({
      role: "assistant",
      content: message.content || "",
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
    });
    if (!toolCalls.length) {
      if (!sourceMap.size && turn < 4) {
        messages.push({
          role: "user",
          content: "You have not used any Ask_Agent tools yet. Call search_llm_wiki before answering.",
        });
        continue;
      }
      finalMessage = message;
      break;
    }
    for (const toolCall of toolCalls) {
      const toolCallIndex = nextCallIndex;
      nextCallIndex += 1;
      const result = await executeTracedAskAgentToolCall({
        trace,
        callIndex: toolCallIndex,
        toolCall,
        sourceMap,
      });
      toolRuns.push({
        id: toolCall.id,
        name: toolCall?.function?.name || "",
        arguments: toolCall?.function?.arguments || "{}",
        result,
        trace_call_index: toolCallIndex,
      });
      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: JSON.stringify(result),
      });
    }
  }

  if (!finalMessage) {
    messages.push({
      role: "user",
      content: "Stop calling tools and provide the final answer from the tool results already returned. If the evidence is insufficient, say so.",
    });
    const modelCallIndex = nextCallIndex;
    nextCallIndex += 1;
    const { message } = await callAskAgentModel({
      trace,
      callIndex: modelCallIndex,
      messages,
      tools: [],
      toolChoice: "none",
    });
    finalMessage = message;
  }

  const sources = [...sourceMap.values()]
    .sort((left, right) => left.source_index - right.source_index)
    .map((source) => sourceForAnswer(source, source.source_index));
  const answer = String(finalMessage?.content || "").trim();
  if (!answer) {
    await writeAskAgentTraceResponse(trace, {
      responseText: "ERROR: Search agent returned an empty answer",
      sources,
      searchRuns: toolRuns,
      callIndex: nextCallIndex,
    });
    throw Object.assign(new Error("Search agent returned an empty answer"), { status: 502 });
  }
  await writeAskAgentTraceResponse(trace, {
    responseText: answer,
    sources,
    searchRuns: toolRuns,
    callIndex: nextCallIndex,
  });

  return {
    answer,
    sources,
    model: askAgentModelLabel(),
    retrieval_mode: "llm_wiki",
  };
}

async function findLlmWikiPageByLinkTarget(linkTarget) {
  const markdownFiles = await listMarkdownFiles(resolve(LLM_WIKI_PROJECT_ROOT, "wiki"));
  const exactSlug = String(linkTarget || "").trim().toLowerCase();
  for (const absolutePath of markdownFiles) {
    const stem = basename(absolutePath, ".md").toLowerCase();
    if (stem === exactSlug) return absolutePath;
  }
  for (const absolutePath of markdownFiles) {
    const content = await readFile(absolutePath, "utf8");
    const { data, body } = parseFrontmatter(content);
    const derivedTitle = deriveWikiPageTitle(data.title, body, basename(absolutePath, ".md"));
    if (slugify(derivedTitle) === exactSlug) return absolutePath;
  }
  return null;
}

async function knowledgeItemExistsForWikiPage(wikiPage) {
  const rows = await query(
    "select id from knowledge_items where slug = ? or source_path = ? limit 1",
    [slugify(wikiPage.title), wikiPage.relativePath],
  );
  return rows.length > 0;
}

async function publishLlmWikiPageToKnowledge(wikiPage, basePayload) {
  return writeKnowledgeItemFromBeePayload({
    ...basePayload,
    item: {
      ...basePayload.item,
      slug: slugify(wikiPage.title),
      title: wikiPage.title,
      type: wikiPage.type,
      project: wikiPage.project,
      chip: wikiPage.chip,
      status: wikiPage.status,
      tags: wikiPage.tags,
      related: wikiPage.related,
      sources: wikiPage.sources,
      links: wikiPage.links,
      summary: wikiPage.summary,
      body: wikiPage.body,
      source_path: wikiPage.relativePath,
    },
  });
}

async function publishMissingLinkedWikiPages(wikiPage, basePayload) {
  const published = [];
  for (const linkTarget of wikiPage.links || []) {
    const absolutePath = await findLlmWikiPageByLinkTarget(linkTarget);
    if (!absolutePath) continue;
    const linkedPage = await loadLlmWikiPageByAbsolutePath(absolutePath);
    if (await knowledgeItemExistsForWikiPage(linkedPage)) continue;
    const item = await publishLlmWikiPageToKnowledge(linkedPage, basePayload);
    published.push({ slug: item.slug, source_path: item.source_path });
  }
  return published;
}

function renderHiveIngestionRecord({ sourcePath, llmWikiTarget, title, tags, project, chip, mode, status, handoffPath, rescanCalled, registrationConfirmed }) {
  return [
    `# Hive Ingestion Record: ${title}`,
    "",
    `- Source file: \`${sourcePath}\``,
    `- Tracking ID: \`${basename(sourcePath, ".md")}\``,
    `- Status: \`${status}\``,
    `- Accepted note name: \`${title}\``,
    `- Tags: [${tags.join(", ")}]`,
    `- Project: \`${project || "unknown"}\``,
    `- Chip: \`${chip || "unknown"}\``,
    `- llm_wiki target: \`${llmWikiTarget}\``,
    `- Ingest mode: \`${mode}\``,
    `- Bee_Agent handoff: \`${handoffPath}\``,
    "",
    "## Verification",
    "",
    "- Source note path confirmed: `yes`",
    "- llm_wiki staging path confirmed: `yes`",
    "- Accepted metadata preserved: `yes`",
    `- Rescan API called: \`${rescanCalled}\``,
    `- Runtime registration confirmed: \`${registrationConfirmed}\``,
    "- Handoff artifact written: `yes`",
    "",
    "## Remaining Risk",
    "",
    mode === "API-assisted"
      ? "Hive_Agent triggered llm_wiki rescan, but downstream knowledge changes still depend on the local llm_wiki runtime completing ingest."
      : "File-only staging completed. llm_wiki still requires a later rescan or manual ingest pass.",
    "",
  ].join("\n");
}

function renderBeeHandoff(payload) {
  return JSON.stringify(payload, null, 2);
}

async function loadBeePublishPayload(caseRow) {
  if (!caseRow.handoff_path) {
    throw Object.assign(new Error("No Hive_Agent handoff payload is available for Bee_Agent"), { status: 409 });
  }

  const handoffAbsolute = resolve(ROOT, caseRow.handoff_path);
  const handoffContent = await readFile(handoffAbsolute, "utf8");
  try {
    return { payload: JSON.parse(handoffContent), handoffPath: caseRow.handoff_path };
  } catch {}

  if (!caseRow.synthesis_path) {
    throw Object.assign(new Error("Legacy Hive handoff is not valid JSON and no approved note is available for recovery"), { status: 409 });
  }

  const synthesisAbsolute = resolve(ROOT, caseRow.synthesis_path);
  const synthesisContent = await readFile(synthesisAbsolute, "utf8");
  const recoveredPayload = buildBeePublishPayload({
    sourcePath: caseRow.synthesis_path,
    llmWikiTarget: caseRow.llm_wiki_path || "",
    mode: caseRow.llm_wiki_mode || "file-only",
    status: "pending-host-sync",
    verification: "recovered from legacy markdown handoff",
    content: synthesisContent,
  });
  const jsonHandoffPath = `workspace/report/hive_handoff_${basename(caseRow.synthesis_path, ".md")}.json`;
  await writeTrackedFile(jsonHandoffPath, renderBeeHandoff(recoveredPayload));
  return { payload: recoveredPayload, handoffPath: jsonHandoffPath };
}

async function runHive(caseId, actor) {
  let caseRow = await getCase(caseId);
  if (caseRow.pr_verdict !== "PASS") throw Object.assign(new Error("Approved note has not passed PR_Agent yet"), { status: 409 });
  if (!caseRow.synthesis_path) throw Object.assign(new Error("No approved note is available for Hive handoff"), { status: 409 });
  const synthesisAbsolute = resolve(ROOT, caseRow.synthesis_path);
  const result = await runAgent("hive", synthesisAbsolute);
  const details = summarizeExec(result);
  const hiveReportRelative = extractExecField(details, "HIVE_REPORT") || `workspace/report/hive_ingestion_${basename(caseRow.synthesis_path)}`;
  const handoffRelative = extractExecField(details, "HIVE_HANDOFF") || `workspace/report/hive_handoff_${basename(caseRow.synthesis_path, ".md")}.json`;
  const llmWikiTarget = extractExecField(details, "LLM_WIKI_TARGET") || `workspace/llm_wiki/projects/hive-web/raw/sources/${basename(caseRow.synthesis_path)}`;
  const mode = extractExecField(details, "LLM_WIKI_MODE") || "file-only";
  caseRow = await updateCase(caseId, {
    llm_wiki_path: llmWikiTarget,
    hive_report_path: hiveReportRelative,
    handoff_path: handoffRelative,
    llm_wiki_mode: mode,
    current_stage: "hive_staged",
    last_error: "",
  });
  await createEvent(caseId, actor.email, "hive_agent", details);
  return caseRow;
}

async function queueBee(caseId, actor) {
  const caseRow = await getCase(caseId);
  if (!caseRow.synthesis_path) throw Object.assign(new Error("No approved note is available for Bee_Agent"), { status: 409 });
  if (!caseRow.handoff_path) throw Object.assign(new Error("No Hive_Agent handoff payload is available for Bee_Agent"), { status: 409 });
  const queued = await updateCase(caseId, { current_stage: "llm_wiki_waiting", last_error: "" });
  await createEvent(caseId, actor.email, "llm_wiki_wait", "Bee_Agent was queued for the independent source watcher");
  return queued;
}

async function caseToJson(row, includeFiles = false) {
  const item = decorateCaseWithQueueState(rowToCase(row));
  if (!includeFiles) return item;
  return {
    ...item,
    files: {
      raw: await readTrackedFile(item.raw_path),
      draft: await readTrackedFile(item.draft_path),
      question: await readTrackedFile(item.question_path),
      synthesis: await readTrackedFile(item.synthesis_path),
      hive_report: await readTrackedFile(item.hive_report_path),
      handoff: await readTrackedFile(item.handoff_path),
      bee_report: await readTrackedFile(item.bee_report_path),
    },
    trace_runs: await readAgentTraces(item),
  };
}

function sendJson(response, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": process.env.CORS_ORIGIN || "*",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    ...extraHeaders,
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function handle(request, response) {
  const { pathname } = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": process.env.CORS_ORIGIN || "*",
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      });
      response.end();
      return;
    }

    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, { ok: true, service: "workflow_server", time: nowIso() });
      return;
    }
    if (request.method === "GET" && pathname === "/api/traces") {
      await requireUser(request);
      sendJson(response, 200, {
        generated_at_utc: nowIso(),
        trace_dir: relative(ROOT, TRACE_DIR).replace(/\\/g, "/"),
        runs: await readAllAgentTraces(),
      });
      return;
    }
    if (request.method === "GET" && pathname === "/api/knowledge") {
      const rows = await query("select * from knowledge_items order by updated_at desc, id desc");
      sendJson(response, 200, rows.map((row) => ({
        ...row,
        tags: typeof row.tags_json === "string" ? JSON.parse(row.tags_json || "[]") : (row.tags_json || []),
      })));
      return;
    }
    if (request.method === "POST" && pathname === "/api/knowledge/ask") {
      const body = await readJson(request);
      const user = await getSessionUser(request);
      sendJson(response, 200, await askKnowledgeAgent(body.question, [], {
        user_id: user?.id || "",
        user_email: user?.email || "",
      }));
      return;
    }
    if (request.method === "GET" && pathname === "/api/chat/sessions") {
      const user = await requireUser(request);
      sendJson(response, 200, { sessions: await listChatSessions(user.id) });
      return;
    }
    if (request.method === "POST" && pathname === "/api/chat/sessions") {
      const user = await requireUser(request);
      const body = await readJson(request);
      sendJson(response, 201, { session: await createChatSession(user.id, body.title) });
      return;
    }
    if (request.method === "GET" && pathname === "/api/auth/session") {
      sendJson(response, 200, { user: await getSessionUser(request) });
      return;
    }
    if (request.method === "POST" && pathname === "/api/auth/login") {
      const body = await readJson(request);
      if (isStandaloneMode()) {
        const user = await one("select id, email, display_name, role, password_hash from profiles where email = ?", [String(body.email || "").trim().toLowerCase()]);
        if (!user || !verifyPassword(String(body.password || ""), user.password_hash)) {
          sendJson(response, 401, { error: "Invalid credentials" });
          return;
        }
        const token = randomBytes(24).toString("hex");
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        await execute("insert into sessions (token, user_id, expires_at, created_at) values (?, ?, ?, ?)", [token, user.id, expiresAt, new Date().toISOString()]);
        response.setHeader("Set-Cookie", `${LOCAL_SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieOptions(expiresAt)}`);
        sendJson(response, 200, { user: { id: user.id, email: user.email, display_name: user.display_name, role: user.role } });
        return;
      }

      const { data, error } = await getSupabaseAnonClient().auth.signInWithPassword({
        email: String(body.email || "").trim().toLowerCase(),
        password: String(body.password || ""),
      });
      if (error || !data?.session?.access_token || !data?.user?.id) {
        sendJson(response, 401, { error: "Invalid credentials" });
        return;
      }
      setAuthCookies(response, data.session);
      const profile = await one("select id, email, display_name, role from profiles where id = ?", [data.user.id]);
      sendJson(response, 200, {
        user: profile || {
          id: data.user.id,
          email: data.user.email || "",
          display_name: data.user.user_metadata?.display_name || "",
          role: data.user.user_metadata?.role || "operator",
        },
      });
      return;
    }
    if (request.method === "POST" && pathname === "/api/auth/logout") {
      const cookies = parseCookies(request);
      const token = cookies[ACCESS_COOKIE];
      const localToken = cookies[LOCAL_SESSION_COOKIE];
      if (isStandaloneMode() && localToken) await execute("delete from sessions where token = ?", [localToken]);
      if (!isStandaloneMode() && token) await getSupabaseServiceClient().auth.admin.signOut(token).catch(() => {});
      clearAuthCookies(response);
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method === "GET" && pathname === "/api/workflow/cases") {
      await requireUser(request);
      sendJson(response, 200, { cases: await listCases() });
      return;
    }
    if (request.method === "POST" && pathname === "/api/workflow/extract-source") {
      await requireUser(request);
      sendJson(response, 200, await extractUploadedSource(request));
      return;
    }
    if (request.method === "POST" && pathname === "/api/workflow/cases") {
      const user = await requireUser(request);
      const body = await readJson(request);
      if (!String(body.content || "").trim()) throw Object.assign(new Error("Raw markdown content is required"), { status: 400 });
      sendJson(response, 201, { case: await caseToJson(await createRawCase(user.email, body.filename, body.content)) });
      return;
    }

    const caseMatch = pathname.match(/^\/api\/workflow\/cases\/(\d+)(?:\/([a-z-]+))?$/);
    if (caseMatch) {
      const caseId = Number(caseMatch[1]);
      const action = caseMatch[2] || "";
      if (request.method === "GET" && !action) {
        await requireUser(request);
        sendJson(response, 200, { case: await caseToJson(await getCase(caseId), true), events: await listEvents(caseId) });
        return;
      }
      if (request.method === "POST" && action === "run-doc") {
        const user = await requireUser(request);
        sendJson(response, 200, { case: await caseToJson(await runDoc(caseId, user), true) });
        return;
      }
      if (request.method === "POST" && action === "save-draft") {
        const user = await requireUser(request);
        const row = await getCase(caseId);
        if (!row.draft_path) throw Object.assign(new Error("Draft does not exist yet"), { status: 409 });
        const body = await readJson(request);
        await writeTrackedFile(row.draft_path, String(body.content || ""));
        await createEvent(caseId, user.email, "draft_saved", `Saved ${row.draft_path}`);
        sendJson(response, 200, { case: await caseToJson(await updateCase(caseId, { current_stage: "awaiting_author", last_error: "" }), true) });
        return;
      }
      if (request.method === "POST" && action === "run-pr") {
        const user = await requireUser(request);
        sendJson(response, 200, { case: await caseToJson(await runPr(caseId, user), true) });
        return;
      }
      if (request.method === "POST" && action === "save-question") {
        const user = await requireUser(request);
        const row = await getCase(caseId);
        const targetPath = row.question_path || relative(ROOT, guessQuestionPath(resolve(ROOT, row.draft_path))).replaceAll("\\", "/");
        const body = await readJson(request);
        await writeTrackedFile(targetPath, String(body.content || ""));
        await createEvent(caseId, user.email, "question_saved", `Saved ${targetPath}`);
        sendJson(response, 200, { case: await caseToJson(await updateCase(caseId, { question_path: targetPath, current_stage: "pr_clarify", last_error: "" }), true) });
        return;
      }
      if (request.method === "POST" && action === "approve") {
        const user = await requireRole(request, "senior");
        sendJson(response, 200, { case: await caseToJson(await approve(caseId, user), true) });
        return;
      }
      if (request.method === "POST" && action === "run-hive") {
        const user = await requireRole(request, "senior");
        if (isPublishQueueBusy()) throw Object.assign(new Error("The sequential publish queue is busy"), { status: 409 });
        sendJson(response, 200, { case: await caseToJson(await runHive(caseId, user), true) });
        return;
      }
      if (request.method === "POST" && action === "run-bee") {
        const user = await requireRole(request, "senior");
        if (isPublishQueueBusy()) throw Object.assign(new Error("The sequential publish queue is busy"), { status: 409 });
        sendJson(response, 200, { case: await caseToJson(await queueBee(caseId, user), true) });
        return;
      }
    }

    const chatMatch = pathname.match(/^\/api\/chat\/sessions\/(\d+)(?:\/messages)?$/);
    if (chatMatch) {
      const user = await requireUser(request);
      const sessionId = Number(chatMatch[1]);
      const isMessagesRoute = pathname.endsWith("/messages");
      if (request.method === "GET" && !isMessagesRoute) {
        const session = await getOwnedChatSession(sessionId, user.id);
        sendJson(response, 200, {
          session: rowToChatSession({
            ...session,
            message_count: (await listChatMessages(sessionId, user.id)).length,
            last_message_at: session.updated_at,
          }),
        });
        return;
      }
      if (request.method === "DELETE" && !isMessagesRoute) {
        await deleteChatSession(sessionId, user.id);
        sendJson(response, 200, { ok: true });
        return;
      }
      if (request.method === "GET" && isMessagesRoute) {
        sendJson(response, 200, { messages: await listChatMessages(sessionId, user.id) });
        return;
      }
      if (request.method === "POST" && isMessagesRoute) {
        const body = await readJson(request);
        sendJson(response, 200, await askInChatSession(user, sessionId, body.question));
        return;
      }
    }

    sendJson(response, 404, { error: "not found" });
  } catch (error) {
    sendJson(response, error.status || 500, { error: error.message || "Internal server error" });
  }
}

await initDb();
await restorePublishQueue();
await runStartupProbes();

createServer(handle).listen(PORT, "127.0.0.1", () => {
  console.log(`HIVE_WEB workflow server listening at http://127.0.0.1:${PORT}`);
  console.log(`Supabase Postgres database: ${process.env.DB_NAME || "postgres"}`);
  console.log(`[startup] ask_agent provider: ${ASK_AGENT_PROVIDER}`);
  console.log(`[startup] runtime_agent provider: ${RUNTIME_AGENT_PROVIDER}`);
});
