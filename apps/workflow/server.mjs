import "dotenv/config";
import { createServer } from "node:http";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, access, readdir } from "node:fs/promises";
import { resolve, relative, dirname, basename, extname } from "node:path";
import Busboy from "busboy";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { ensureDatabaseExists, execute, one, query, runSqlFile } from "../../shared/mysql.mjs";

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..", "..");
const ROOT_ENV_PATH = resolve(ROOT, ".env");
const ADMIN_UI_DIR = resolve(ROOT, "apps", "workflow", "admin");
const RAW_DIR = resolve(ROOT, "workspace", "raw");
const UPLOAD_DIR = resolve(ROOT, "workspace", "uploads");
const DRAFT_DIR = resolve(ROOT, "workspace", "wiki", "private", "_draft");
const QUESTION_DIR = resolve(ROOT, "workspace", "wiki", "private", "question_draft");
const SYNTHESIS_DIR = resolve(ROOT, "workspace", "wiki", "synthesis");
const REPORT_DIR = resolve(ROOT, "workspace", "report");
const TRACE_DIR = resolve(REPORT_DIR, "agent_traces");
const SERVER_CONFIG_PATH = resolve(REPORT_DIR, "server_config.json");
const TEST_AGENT_DIR = resolve(ROOT, "agents", "runtime");
const BUILD_SCRIPT = resolve(ROOT, "apps", "website", "build-pages.mjs");
const SCHEMA_PATH = resolve(ROOT, "ops", "schema.sql");
const LLM_WIKI_PROJECT_ROOT = resolve(ROOT, "workspace", "llm_wiki", "projects", "hive-web");
const LLM_WIKI_INGEST_DIR = resolve(LLM_WIKI_PROJECT_ROOT, "raw", "sources", "hive-web");
const LLM_WIKI_API_BASE = process.env.LLM_WIKI_API_BASE || "http://127.0.0.1:19828/api/v1";
const LLM_WIKI_API_TOKEN = process.env.LLM_WIKI_API_TOKEN || "";
const DEEPSEEK_API_BASE = (process.env.DEEPSEEK_API_BASE || "https://api.deepseek.com").replace(/\/$/, "");
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || "";
const SEARCH_AGENT_MODEL = process.env.SEARCH_AGENT_MODEL || "deepseek-v4-flash";
const PORT = Number(process.env.PORT || 8014);
const SESSION_COOKIE = "hive_web_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const DEFAULT_SERVER_CONFIG = {
  provider: "api",
  api: {
    baseUrl: DEEPSEEK_API_BASE,
    apiKey: "",
  },
  cli: {
    codexCommand: process.platform === "win32" ? "codex.cmd" : "codex",
    claudeCommand: process.platform === "win32" ? "claude.cmd" : "claude",
  },
  model: {
    name: "deepseek-v4-flash",
    thinking: false,
    thinkingMode: "off",
    thinkingBudgetTokens: 0,
  },
  trace: {
    enabled: true,
    maxRuns: 30,
  },
};


function nowIso() {
  return new Date().toISOString();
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

function clampNumber(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

function usableApiKey(value) {
  const key = String(value || "").trim();
  if (!key) return "";
  if (/^https?:\/\//i.test(key)) return "";
  if (/^(your_|replace_|sk-?example|example|changeme)/i.test(key)) return "";
  if (key === "your_deepseek_api_key") return "";
  return key;
}

function mergeServerConfig(input = {}, previous = DEFAULT_SERVER_CONFIG) {
  const provider = ["api", "codex_cli", "claude_cli"].includes(String(input.provider || previous.provider))
    ? String(input.provider || previous.provider)
    : "api";
  let apiKeyInput = String(previous.api?.apiKey || "");
  if (input.api?.clearApiKey) {
    apiKeyInput = "";
  } else if (input.api && Object.prototype.hasOwnProperty.call(input.api, "apiKey")) {
    apiKeyInput = String(input.api.apiKey || "").trim();
  }
  if (/^https?:\/\//i.test(apiKeyInput)) {
    throw Object.assign(new Error("API key field contains a URL. Paste the provider API key, not the server config page address."), { status: 400 });
  }
  const modelName = String(input.model?.name || previous.model?.name || DEFAULT_SERVER_CONFIG.model.name).trim();
  const legacyThinking = Boolean(input.model?.thinking ?? previous.model?.thinking ?? DEFAULT_SERVER_CONFIG.model.thinking);
  const requestedThinkingMode = String(input.model?.thinkingMode || previous.model?.thinkingMode || (legacyThinking ? "auto" : "off"));
  const thinkingMode = ["off", "auto", "low", "medium", "high"].includes(requestedThinkingMode) ? requestedThinkingMode : "off";
  return {
    provider,
    api: {
      baseUrl: String(input.api?.baseUrl || previous.api?.baseUrl || DEFAULT_SERVER_CONFIG.api.baseUrl).trim().replace(/\/$/, ""),
      apiKey: apiKeyInput,
    },
    cli: {
      codexCommand: String(input.cli?.codexCommand || previous.cli?.codexCommand || DEFAULT_SERVER_CONFIG.cli.codexCommand).trim(),
      claudeCommand: String(input.cli?.claudeCommand || previous.cli?.claudeCommand || DEFAULT_SERVER_CONFIG.cli.claudeCommand).trim(),
    },
    model: {
      name: modelName || DEFAULT_SERVER_CONFIG.model.name,
      thinking: thinkingMode !== "off",
      thinkingMode,
      thinkingBudgetTokens: clampNumber(input.model?.thinkingBudgetTokens ?? previous.model?.thinkingBudgetTokens, 0, 0, 200000),
    },
    trace: {
      enabled: Boolean(input.trace?.enabled ?? previous.trace?.enabled ?? DEFAULT_SERVER_CONFIG.trace.enabled),
      maxRuns: clampNumber(input.trace?.maxRuns ?? previous.trace?.maxRuns, DEFAULT_SERVER_CONFIG.trace.maxRuns, 5, 100),
    },
  };
}

function publicServerConfig(config) {
  return {
    ...config,
    api: {
      baseUrl: config.api.baseUrl,
      apiKey: "",
      apiKeyConfigured: Boolean(usableApiKey(config.api.apiKey) || usableApiKey(DEEPSEEK_API_KEY)),
    },
  };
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

function hashPassword(password, salt) {
  return scryptSync(password, salt, 64).toString("hex");
}

function makePasswordRecord(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${hashPassword(password, salt)}`;
}

function verifyPassword(password, record) {
  const [salt, expected] = String(record || "").split(":");
  if (!salt || !expected) return false;
  const actual = hashPassword(password, salt);
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function roleRank(role) {
  return { operator: 1, senior: 2, admin: 3 }[role] || 0;
}

function sqlDate(value = nowIso()) {
  return value.slice(0, 23).replace("T", " ");
}

function makeTraceRunId(agent) {
  return `${nowIso().replace(/[-:.]/g, "").slice(0, 15)}_${agent}_${randomBytes(4).toString("hex")}`;
}

async function seedUsers() {
  const users = [
    ["operator@hiveweb.local", "Workflow Operator", "operator", "operator123"],
    ["senior@hiveweb.local", "Senior Reviewer", "senior", "senior123"],
    ["admin@hiveweb.local", "Admin Operator", "admin", "admin123"],
  ];
  for (const [email, displayName, role, password] of users) {
    await execute(
      `insert into users (email, display_name, role, password_hash, created_at)
       values (?, ?, ?, ?, ?)
       on duplicate key update
         display_name = values(display_name),
         role = values(role),
         password_hash = values(password_hash)`,
      [email, displayName, role, makePasswordRecord(password), sqlDate()],
    );
  }
}

async function initDb() {
  await ensureDatabaseExists();
  await runSqlFile(SCHEMA_PATH);
  await seedUsers();
  await cleanupExpiredSessions();
}

async function cleanupExpiredSessions() {
  await execute("delete from sessions where expires_at <= ?", [sqlDate()]);
}

function setSessionCookie(response, token, expiresAt) {
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(expiresAt).toUTCString()}`);
}

function clearSessionCookie(response) {
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(0).toUTCString()}`);
}

async function getSessionUser(request) {
  await cleanupExpiredSessions();
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  const row = await one(
    `select users.id, users.email, users.display_name, users.role
     from sessions
     join users on users.id = sessions.user_id
     where sessions.token = ? and sessions.expires_at > ?`,
    [token, sqlDate()],
  );
  return row || null;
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
    "insert into chat_sessions (user_id, title, created_at, updated_at) values (?, ?, ?, ?)",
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
     values (?, ?, ?, ?, ?, ?, ?)`,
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
  const reply = await askKnowledgeAgent(question, history);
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

async function getCase(caseId) {
  const row = await one("select * from workflow_cases where id = ?", [caseId]);
  if (!row) throw Object.assign(new Error("Workflow case not found"), { status: 404 });
  return row;
}

async function listCases() {
  const rows = await query("select * from workflow_cases order by updated_at desc, id desc");
  return rows.map(rowToCase);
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
       (slug, title, type, project, chip, status, tags_json, summary, body, source_path, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on duplicate key update
       slug = values(slug),
       title = values(title),
       type = values(type),
       project = values(project),
       chip = values(chip),
       status = values(status),
       tags_json = values(tags_json),
       summary = values(summary),
       body = values(body),
       source_path = values(source_path),
       updated_at = values(updated_at)`,
    [
      item.slug,
      item.title,
      item.type || "note",
      item.project || "",
      item.chip || "",
      item.status || "draft",
      JSON.stringify(Array.isArray(item.tags) ? item.tags : []),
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

function serializeEnvValue(value) {
  const text = String(value ?? "");
  if (!text) return "";
  if (/[\s#"']/u.test(text)) return JSON.stringify(text);
  return text;
}

async function upsertEnvFile(updates) {
  let content = "";
  try {
    content = await readFile(ROOT_ENV_PATH, "utf8");
  } catch {}
  const lines = content ? content.replace(/\r\n/g, "\n").split("\n") : [];
  const seen = new Set();
  const nextLines = lines.map((line) => {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
    if (!match) return line;
    const key = match[1];
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line;
    seen.add(key);
    return `${key}=${serializeEnvValue(updates[key])}`;
  });
  const missing = Object.entries(updates)
    .filter(([key]) => !seen.has(key))
    .map(([key, value]) => `${key}=${serializeEnvValue(value)}`);
  if (missing.length) {
    if (nextLines.length && nextLines[nextLines.length - 1] !== "") nextLines.push("");
    nextLines.push("# HIVE_WEB server console");
    nextLines.push(...missing);
  }
  await writeFile(ROOT_ENV_PATH, `${nextLines.join("\n").replace(/\n+$/u, "")}\n`, "utf8");
}

function configToEnvUpdates(config) {
  const apiKey = usableApiKey(config.api.apiKey);
  return {
    HIVE_AGENT_PROVIDER: config.provider,
    HIVE_AGENT_MODEL: config.model.name,
    HIVE_DOC_AGENT_MODEL: config.model.name,
    HIVE_PR_AGENT_MODEL: config.model.name,
    HIVE_HIVE_AGENT_MODEL: config.model.name,
    HIVE_BEE_AGENT_MODEL: config.model.name,
    HIVE_THINKING_ENABLED: config.model.thinking ? "1" : "0",
    HIVE_THINKING_MODE: config.model.thinkingMode,
    HIVE_THINKING_BUDGET_TOKENS: String(config.model.thinkingBudgetTokens || 0),
    HIVE_CODEX_COMMAND: config.cli.codexCommand,
    HIVE_CLAUDE_COMMAND: config.cli.claudeCommand,
    DEEPSEEK_API_BASE: config.api.baseUrl,
    DEEPSEEK_API_KEY: apiKey,
  };
}

async function readServerConfig() {
  try {
    const content = await readFile(SERVER_CONFIG_PATH, "utf8");
    return mergeServerConfig(JSON.parse(content), DEFAULT_SERVER_CONFIG);
  } catch {
    return mergeServerConfig({}, DEFAULT_SERVER_CONFIG);
  }
}

async function saveServerConfig(input) {
  const previous = await readServerConfig();
  const next = mergeServerConfig(input, previous);
  await ensureDir(REPORT_DIR);
  await writeFile(SERVER_CONFIG_PATH, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await upsertEnvFile(configToEnvUpdates(next));
  return next;
}

function buildAgentEnv(config) {
  const apiKey = usableApiKey(config.api.apiKey) || usableApiKey(DEEPSEEK_API_KEY);
  const apiBase = config.api.baseUrl || DEEPSEEK_API_BASE;
  return {
    HIVE_AGENT_PROVIDER: config.provider,
    HIVE_AGENT_MODEL: config.model.name,
    HIVE_DOC_AGENT_MODEL: config.model.name,
    HIVE_PR_AGENT_MODEL: config.model.name,
    HIVE_HIVE_AGENT_MODEL: config.model.name,
    HIVE_BEE_AGENT_MODEL: config.model.name,
    HIVE_THINKING_ENABLED: config.model.thinking ? "1" : "0",
    HIVE_THINKING_MODE: config.model.thinkingMode,
    HIVE_THINKING_BUDGET_TOKENS: String(config.model.thinkingBudgetTokens || 0),
    HIVE_CODEX_COMMAND: config.cli.codexCommand,
    HIVE_CLAUDE_COMMAND: config.cli.claudeCommand,
    DEEPSEEK_API_BASE: apiBase,
    ...(apiKey ? { DEEPSEEK_API_KEY: apiKey } : {}),
  };
}

async function testCliCommand(command) {
  let cleanCommand = String(command || "").trim();
  cleanCommand = cleanCommand.replace(/^"(.*)"$/, "$1");
  if (process.platform === "win32" && /^[a-z0-9_-]+$/i.test(cleanCommand)) {
    cleanCommand = `${cleanCommand}.cmd`;
  }
  if (!cleanCommand) throw Object.assign(new Error("CLI command is empty"), { status: 400 });
  if (/[\r\n&|<>^%]/.test(cleanCommand)) {
    throw Object.assign(new Error("CLI command contains unsupported shell characters"), { status: 400 });
  }
  const isWindowsCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(cleanCommand);
  const executable = isWindowsCmd ? "cmd.exe" : cleanCommand;
  const commandLine = /\s/.test(cleanCommand) ? `call "${cleanCommand}" --version` : `${cleanCommand} --version`;
  const args = isWindowsCmd ? ["/d", "/s", "/c", commandLine] : ["--version"];
  const result = await execFileAsync(executable, args, {
    cwd: ROOT,
    env: process.env,
    timeout: 12000,
    maxBuffer: 1024 * 1024,
  });
  return {
    ok: true,
    command: cleanCommand,
    output: [String(result.stdout || "").trim(), String(result.stderr || "").trim()].filter(Boolean).join("\n").slice(0, 2000),
  };
}

async function testApiConfig(config) {
  const apiKey = usableApiKey(config.api.apiKey) || usableApiKey(DEEPSEEK_API_KEY);
  const baseUrl = String(config.api.baseUrl || DEEPSEEK_API_BASE).replace(/\/$/, "");
  if (!apiKey) throw Object.assign(new Error("API key is not configured"), { status: 400 });
  const started = Date.now();
  const upstream = await fetch(`${baseUrl}/models`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
  });
  const text = await upstream.text();
  if (!upstream.ok) {
    throw Object.assign(new Error(`API returned ${upstream.status}: ${text.slice(0, 500)}`), { status: 502 });
  }
  return {
    ok: true,
    provider: "api",
    baseUrl,
    latency_ms: Date.now() - started,
    sample: text.slice(0, 1200),
  };
}

async function testServerConfig(input = null) {
  const config = input ? mergeServerConfig(input, await readServerConfig()) : await readServerConfig();
  if (config.provider === "codex_cli") return await testCliCommand(config.cli.codexCommand);
  if (config.provider === "claude_cli") return await testCliCommand(config.cli.claudeCommand);
  return await testApiConfig(config);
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
  return relative(ROOT, absolutePath).replaceAll("\\", "/");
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
  await writeFile(resolve(TRACE_DIR, `${runId}_manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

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
    ) values (?, ?, ?, ?, '', '', '', '', '', '', '', '', ?, '', 'pending', '', '', ?, ?)`,
    [title, ownerEmail, finalFilename, repoRawPath, "raw_submitted", createdAt, createdAt],
  );
  await createEvent(result.insertId, ownerEmail, "raw_submitted", `Created raw note ${repoRawPath}`);
  return rowToCase(await getCase(result.insertId));
}

async function runAgent(agent, targetPath, args = []) {
  const serverConfig = await readServerConfig();
  if (serverConfig.provider === "api" && !(usableApiKey(serverConfig.api.apiKey) || usableApiKey(DEEPSEEK_API_KEY))) {
    throw Object.assign(new Error("API provider is selected but no API key is configured"), { status: 409 });
  }
  const agentEnv = buildAgentEnv(serverConfig);
  const baseArgs = serverConfig.trace.enabled
    ? ["trace_agent.py", agent, String(targetPath), "--mode", "live", "--trace-dir", String(TRACE_DIR), ...args]
    : ["runner.py", agent, String(targetPath), "--mode", "live", ...args];
  const executables = process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
  let lastError = null;
  for (const executable of executables) {
    try {
      return await execFileAsync(executable, baseArgs, {
        cwd: TEST_AGENT_DIR,
        env: { ...process.env, ...agentEnv },
        maxBuffer: 20 * 1024 * 1024,
      });
    } catch (error) {
      lastError = error;
      if (error.code === "ENOENT") continue;
      const stderr = String(error.stderr || "");
      if (process.platform === "win32" && executable === "py" && stderr.includes("No installed Python found")) continue;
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

async function readAllAgentTraces(limit = 30) {
  try {
    const entries = await readdir(TRACE_DIR);
    const manifestFiles = entries
      .filter((name) => name.endsWith("_manifest.json"))
      .sort((left, right) => right.localeCompare(left))
      .slice(0, clampNumber(limit, 30, 5, 100));
    const traces = [];
    for (const name of manifestFiles) {
      const manifest = JSON.parse(await readFile(resolve(TRACE_DIR, name), "utf8"));
      traces.push({
        manifest,
        calls: await readTraceRun(String(manifest.run_id || "")),
      });
    }
    return traces;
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
  caseRow = await updateCase(caseId, { current_stage: "approved", approval_status: "approved", last_error: "" });
  await createEvent(caseId, actor.email, "approval", `Approved note for Hive_Agent handoff: ${caseRow.synthesis_path}`);
  return caseRow;
}

async function callLlmWikiApi(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (LLM_WIKI_API_TOKEN) headers.Authorization = `Bearer ${LLM_WIKI_API_TOKEN}`;
  const response = await fetch(`${LLM_WIKI_API_BASE}${path}`, { ...options, headers });
  if (!response.ok) throw new Error(`llm_wiki API failed: ${response.status}`);
  return response.json();
}

async function resolveLlmWikiProject() {
  const projectsPayload = await callLlmWikiApi("/projects");
  return (projectsPayload.projects || []).find((entry) => resolve(entry.path) === LLM_WIKI_PROJECT_ROOT) || null;
}

async function confirmLlmWikiIngested({ llmWikiTarget, title, sourcePath }) {
  const normalizedTarget = String(llmWikiTarget || "").replaceAll("\\", "/");
  const expectedWikiSourcePath = normalizedTarget
    ? `wiki/sources/${basename(normalizedTarget)}`
    : "";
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
    const fallbackAbsolutePath = expectedWikiSourcePath ? resolve(LLM_WIKI_PROJECT_ROOT, expectedWikiSourcePath) : "";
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

  const fallbackAbsolutePath = expectedWikiSourcePath ? resolve(LLM_WIKI_PROJECT_ROOT, expectedWikiSourcePath) : "";
  if (fallbackAbsolutePath && await fileExists(fallbackAbsolutePath)) {
    return {
      projectEntry: null,
      resultPath: expectedWikiSourcePath,
      readiness: "disk-fallback",
    };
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

async function askKnowledgeAgent(question, history = []) {
  const trimmedQuestion = String(question || "").trim();
  if (!trimmedQuestion) {
    throw Object.assign(new Error("Question is required"), { status: 400 });
  }
  const serverConfig = await readServerConfig();
  const apiKey = usableApiKey(serverConfig.api.apiKey) || usableApiKey(DEEPSEEK_API_KEY);
  const apiBase = (serverConfig.api.baseUrl || DEEPSEEK_API_BASE).replace(/\/$/, "");
  const modelName = serverConfig.model.name || SEARCH_AGENT_MODEL;
  if (!apiKey) {
    throw Object.assign(new Error("API key is not configured"), { status: 503 });
  }

  const recentHistory = Array.isArray(history)
    ? history
      .filter((entry) => entry && typeof entry.content === "string" && typeof entry.role === "string")
      .slice(-8)
    : [];
  const retrievalQuery = [...recentHistory.filter((entry) => entry.role === "user").map((entry) => entry.content), trimmedQuestion]
    .join("\n")
    .trim();

  const sources = await searchLlmWikiPages(retrievalQuery || trimmedQuestion, 5);
  if (!sources.length) {
    return {
      answer: "No matching llm_wiki context was found for that question.",
      sources: [],
      model: SEARCH_AGENT_MODEL,
      retrieval_mode: "llm_wiki",
    };
  }

  const contextBlocks = sources.map((source, index) => [
    `[Source ${index + 1}]`,
    `Title: ${source.title}`,
    `Type: ${source.type || ""}`,
    `Project: ${source.project || ""}`,
    `Chip: ${source.chip || ""}`,
    `Path: ${source.source_path}`,
    `Summary: ${source.summary || ""}`,
    `Excerpt: ${source.excerpt || ""}`,
  ].join("\n")).join("\n\n");

  const conversationBlock = recentHistory.length
    ? recentHistory.map((entry) => `${entry.role === "assistant" ? "Assistant" : "User"}: ${entry.content}`).join("\n\n")
    : "";

  const response = await fetch(`${apiBase}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelName,
      temperature: 0.1,
      messages: [
        {
          role: "system",
          content: [
            "You answer user questions using only retrieved llm_wiki context.",
            "Do not invent facts outside the provided sources.",
            "If the sources are insufficient, say that directly.",
            "Cite sources inline as [Source N] and keep the answer concise.",
          ].join(" "),
        },
        {
          role: "user",
          content: [
            conversationBlock ? `Recent conversation:\n${conversationBlock}` : "",
            `Question:\n${trimmedQuestion}`,
            `Retrieved llm_wiki context:\n\n${contextBlocks}`,
          ].filter(Boolean).join("\n\n"),
        },
      ],
    }),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`DeepSeek API failed: ${response.status}`), { status: 502 });
  }

  const payload = await response.json();
  const answer = String(payload?.choices?.[0]?.message?.content || "").trim();
  if (!answer) {
    throw Object.assign(new Error("Search agent returned an empty answer"), { status: 502 });
  }

  return {
    answer,
    sources,
    model: SEARCH_AGENT_MODEL,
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
  const llmWikiTarget = extractExecField(details, "LLM_WIKI_TARGET") || `workspace/llm_wiki/projects/hive-web/raw/sources/hive-web/${basename(caseRow.synthesis_path)}`;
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

async function runBee(caseId, actor) {
  let caseRow = await getCase(caseId);
  if (!caseRow.synthesis_path) throw Object.assign(new Error("No approved note is available for Bee_Agent"), { status: 409 });
  if (!caseRow.handoff_path) throw Object.assign(new Error("No Hive_Agent handoff payload is available for Bee_Agent"), { status: 409 });
  const synthesisAbsolute = resolve(ROOT, caseRow.synthesis_path);
  const result = await runAgent("bee_agent", synthesisAbsolute);
  const details = summarizeExec(result);
  const beeReportRelative = extractExecField(details, "BEE_REPORT") || `workspace/report/coding_report_${basename(caseRow.synthesis_path)}`;
  const beePagePath = extractExecField(details, "BEE_PAGE") || await readReportField(beeReportRelative, "Auto-published page");
  if (!beePagePath || beePagePath === "[none]") {
    throw Object.assign(new Error("Bee_Agent did not report a published website page"), { status: 409 });
  }
  caseRow = await updateCase(caseId, {
    handoff_path: caseRow.handoff_path,
    bee_page_path: beePagePath,
    bee_report_path: beeReportRelative,
    current_stage: "published",
    last_error: "",
  });
  await createEvent(caseId, actor.email, "bee_agent", details);
  return caseRow;
}

async function caseToJson(row, includeFiles = false) {
  const item = rowToCase(row);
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
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    ...extraHeaders,
  });
  response.end(body);
}

async function serveAdminUi(response, pathname) {
  const requested = pathname === "/server-config" ? "/server-config.html" : pathname;
  const filePath = resolve(ADMIN_UI_DIR, `.${decodeURIComponent(requested)}`);
  if (!ensureWithinRoot(filePath, ADMIN_UI_DIR)) {
    response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Forbidden");
    return;
  }
  try {
    const types = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
    };
    response.writeHead(200, {
      "Content-Type": types[extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store, max-age=0",
    });
    response.end(await readFile(filePath));
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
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
    if (request.method === "GET" && ["/server-config", "/server-config.html", "/server-config.js"].includes(pathname)) {
      await serveAdminUi(response, pathname);
      return;
    }

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": process.env.CORS_ORIGIN || "*",
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      });
      response.end();
      return;
    }

    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, { ok: true, service: "workflow_server", time: nowIso() });
      return;
    }
    if (request.method === "GET" && pathname === "/api/admin/config") {
      const user = await requireUser(request);
      sendJson(response, 200, {
        config: publicServerConfig(await readServerConfig()),
        user: { email: user.email, display_name: user.display_name, role: user.role },
      });
      return;
    }
    if (request.method === "POST" && pathname === "/api/admin/config") {
      await requireRole(request, "admin");
      const body = await readJson(request);
      sendJson(response, 200, { config: publicServerConfig(await saveServerConfig(body.config || body)) });
      return;
    }
    if (request.method === "POST" && pathname === "/api/admin/config/test") {
      await requireRole(request, "admin");
      const body = await readJson(request);
      sendJson(response, 200, { result: await testServerConfig(body.config || null) });
      return;
    }
    if (request.method === "GET" && pathname === "/api/admin/traces") {
      await requireUser(request);
      const search = new URL(request.url, `http://${request.headers.host}`).searchParams;
      sendJson(response, 200, { traces: await readAllAgentTraces(search.get("limit") || 30) }, { "Cache-Control": "no-store, max-age=0" });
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
      sendJson(response, 200, await askKnowledgeAgent(body.question));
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
      const user = await one("select * from users where email = ?", [String(body.email || "").trim().toLowerCase()]);
      if (!user || !verifyPassword(String(body.password || ""), user.password_hash)) {
        sendJson(response, 401, { error: "Invalid credentials" });
        return;
      }
      const token = randomBytes(24).toString("hex");
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      await execute("insert into sessions (token, user_id, expires_at, created_at) values (?, ?, ?, ?)", [token, user.id, sqlDate(expiresAt), sqlDate()]);
      setSessionCookie(response, token, expiresAt);
      sendJson(response, 200, { user: { email: user.email, display_name: user.display_name, role: user.role } });
      return;
    }
    if (request.method === "POST" && pathname === "/api/auth/logout") {
      const token = parseCookies(request)[SESSION_COOKIE];
      if (token) await execute("delete from sessions where token = ?", [token]);
      clearSessionCookie(response);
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
        sendJson(response, 200, { case: await caseToJson(await runHive(caseId, user), true) });
        return;
      }
      if (request.method === "POST" && action === "run-bee") {
        const user = await requireRole(request, "senior");
        sendJson(response, 200, { case: await caseToJson(await runBee(caseId, user), true) });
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

createServer(handle).listen(PORT, "127.0.0.1", () => {
  console.log(`HIVE_WEB workflow server listening at http://127.0.0.1:${PORT}`);
  console.log(`MySQL database: ${process.env.DB_NAME || "hive_web"}`);
});
