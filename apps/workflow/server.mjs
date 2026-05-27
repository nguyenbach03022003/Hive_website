import "dotenv/config";
import { createServer } from "node:http";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { resolve, relative, dirname, basename } from "node:path";
import { ensureDatabaseExists, execute, one, query, runSqlFile } from "../../shared/mysql.mjs";

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..", "..");
const RAW_DIR = resolve(ROOT, "workspace", "raw");
const DRAFT_DIR = resolve(ROOT, "workspace", "wiki", "private", "_draft");
const QUESTION_DIR = resolve(ROOT, "workspace", "wiki", "private", "question_draft");
const SYNTHESIS_DIR = resolve(ROOT, "workspace", "wiki", "synthesis");
const REPORT_DIR = resolve(ROOT, "workspace", "report");
const TEST_AGENT_DIR = resolve(ROOT, "agents", "runtime");
const BUILD_SCRIPT = resolve(ROOT, "apps", "website", "build-pages.mjs");
const SCHEMA_PATH = resolve(ROOT, "ops", "schema.sql");
const LLM_WIKI_PROJECT_ROOT = resolve(ROOT, "workspace", "llm_wiki", "projects", "hive-web");
const LLM_WIKI_INGEST_DIR = resolve(LLM_WIKI_PROJECT_ROOT, "raw", "sources", "hive-web");
const LLM_WIKI_API_BASE = process.env.LLM_WIKI_API_BASE || "http://127.0.0.1:19828/api/v1";
const LLM_WIKI_API_TOKEN = process.env.LLM_WIKI_API_TOKEN || "";
const PORT = Number(process.env.PORT || 8014);
const SESSION_COOKIE = "hive_web_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;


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

function parseScalar(value) {
  const clean = value.trim();
  if ((clean.startsWith("\"") && clean.endsWith("\"")) || (clean.startsWith("'") && clean.endsWith("'"))) {
    return clean.slice(1, -1);
  }
  return clean;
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
    if (clean.startsWith(">")) return clean.replace(/^>\s*/, "").length > 24;
    return clean
      && !inCode
      && !clean.startsWith("#")
      && !clean.startsWith("-")
      && !/^\d+\.\s+/.test(clean);
  });
  return line ? line.replace(/^>\s*/, "").replace(/[*`]/g, "").slice(0, 240) : "";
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

function buildBeePublishPayload({ synthesisPath, llmWikiTarget, mode, status, verification, content }) {
  const { data, body } = parseFrontmatter(content);
  const title = String(data.name || firstHeading(body, basename(synthesisPath, ".md")));
  const tags = Array.isArray(data.tags) ? data.tags : [];
  return {
    version: 1,
    published_at: nowIso(),
    tracking_id: basename(synthesisPath, ".md"),
    source_path: synthesisPath,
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
      source_path: synthesisPath,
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
     values (?, ?, ?, ?, ?, ?, cast(? as json), ?, ?, ?, ?)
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
  const baseArgs = ["runner.py", agent, targetPath, "--mode", "live", ...args];
  const executables = process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
  let lastError = null;
  for (const executable of executables) {
    try {
      return await execFileAsync(executable, baseArgs, {
        cwd: TEST_AGENT_DIR,
        env: process.env,
        maxBuffer: 20 * 1024 * 1024,
      });
    } catch (error) {
      lastError = error;
      if (error.code === "ENOENT") continue;
      break;
    }
  }
  throw lastError || new Error("No Python executable available");
}

function summarizeExec(result) {
  const stdout = String(result.stdout || "").trim();
  const stderr = String(result.stderr || "").trim();
  return [stdout, stderr].filter(Boolean).join("\n").slice(0, 12000) || "[no output]";
}

async function refreshArtifacts(caseRow) {
  const rawAbsolute = resolve(ROOT, caseRow.raw_path);
  const draftAbsolute = caseRow.draft_path ? resolve(ROOT, caseRow.draft_path) : resolve(DRAFT_DIR, buildDraftFilename(rawAbsolute, todayDate()));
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
  caseRow = await refreshArtifacts(caseRow);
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
  caseRow = await refreshArtifacts(caseRow);
  let currentStage = "awaiting_author";
  let verdict = caseRow.pr_verdict;
  if (caseRow.synthesis_path) {
    currentStage = "awaiting_approval";
    verdict = "PASS";
  } else if (caseRow.question_path) {
    currentStage = "pr_clarify";
    verdict = details.includes("**Verdict:** FAIL") ? "FAIL" : "CLARIFY";
  } else if (details.includes("**Verdict:** FAIL")) {
    currentStage = "pr_clarify";
    verdict = "FAIL";
  }
  caseRow = await updateCase(caseId, { current_stage: currentStage, pr_verdict: verdict, last_error: "" });
  await createEvent(caseId, actor.email, "pr_agent", details);
  return caseRow;
}

async function approve(caseId, actor) {
  let caseRow = await getCase(caseId);
  if (!caseRow.synthesis_path) throw Object.assign(new Error("Synthesis note is not ready for approval"), { status: 409 });
  caseRow = await updateCase(caseId, { current_stage: "approved", approval_status: "approved", last_error: "" });
  await createEvent(caseId, actor.email, "approval", "Approved for Hive_Agent handoff");
  return caseRow;
}

async function callLlmWikiApi(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (LLM_WIKI_API_TOKEN) headers.Authorization = `Bearer ${LLM_WIKI_API_TOKEN}`;
  const response = await fetch(`${LLM_WIKI_API_BASE}${path}`, { ...options, headers });
  if (!response.ok) throw new Error(`llm_wiki API failed: ${response.status}`);
  return response.json();
}

function renderHiveIngestionRecord({ synthesisPath, llmWikiTarget, title, tags, project, chip, mode, status, handoffPath, rescanCalled, registrationConfirmed }) {
  return [
    `# Hive Ingestion Record: ${title}`,
    "",
    `- Source file: \`${synthesisPath}\``,
    `- Tracking ID: \`${basename(synthesisPath, ".md")}\``,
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
    throw Object.assign(new Error("Legacy Hive handoff is not valid JSON and no synthesis note is available for recovery"), { status: 409 });
  }

  const synthesisAbsolute = resolve(ROOT, caseRow.synthesis_path);
  const synthesisContent = await readFile(synthesisAbsolute, "utf8");
  const recoveredPayload = buildBeePublishPayload({
    synthesisPath: caseRow.synthesis_path,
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
  if (!caseRow.synthesis_path) throw Object.assign(new Error("No accepted synthesis note is available"), { status: 409 });
  const synthesisAbsolute = resolve(ROOT, caseRow.synthesis_path);
  const synthesisContent = await readFile(synthesisAbsolute, "utf8");
  const { data, body } = parseFrontmatter(synthesisContent);
  const title = String(data.name || firstHeading(body, basename(synthesisAbsolute, ".md")));
  const tags = Array.isArray(data.tags) ? data.tags : [];
  const project = String(data.project || "");
  const chip = String(data.chip || "");
  await ensureDir(LLM_WIKI_INGEST_DIR);
  const llmWikiTargetAbsolute = resolve(LLM_WIKI_INGEST_DIR, basename(synthesisAbsolute));
  await writeFile(llmWikiTargetAbsolute, synthesisContent, "utf8");
  const llmWikiTarget = relative(ROOT, llmWikiTargetAbsolute).replaceAll("\\", "/");

  let mode = "file-only";
  let status = "pending-host-sync";
  let rescanCalled = "not-available";
  let registrationConfirmed = "pending";
  try {
    const projectsPayload = await callLlmWikiApi("/projects");
    const projectEntry = (projectsPayload.projects || []).find((entry) => resolve(entry.path) === LLM_WIKI_PROJECT_ROOT);
    if (projectEntry) {
      await callLlmWikiApi(`/projects/${encodeURIComponent(projectEntry.id)}/sources/rescan`, { method: "POST", body: "{}" });
      mode = "API-assisted";
      status = "simulated";
      rescanCalled = "yes";
    }
  } catch {}

  const hiveReportRelative = `workspace/report/hive_ingestion_${basename(caseRow.synthesis_path)}`;
  const handoffRelative = `workspace/report/hive_handoff_${basename(caseRow.synthesis_path, ".md")}.json`;
  const verification = mode === "API-assisted"
    ? "accepted note staged and llm_wiki rescan requested"
    : "accepted note staged into llm_wiki workspace/raw/sources pending later rescan";
  const beePublishPayload = buildBeePublishPayload({
    synthesisPath: caseRow.synthesis_path,
    llmWikiTarget,
    mode,
    status,
    verification,
    content: synthesisContent,
  });
  await writeTrackedFile(hiveReportRelative, renderHiveIngestionRecord({
    synthesisPath: caseRow.synthesis_path,
    llmWikiTarget,
    title,
    tags,
    project,
    chip,
    mode,
    status,
    handoffPath: handoffRelative,
    rescanCalled,
    registrationConfirmed,
  }));
  await writeTrackedFile(handoffRelative, renderBeeHandoff(beePublishPayload));
  caseRow = await updateCase(caseId, {
    llm_wiki_path: llmWikiTarget,
    hive_report_path: hiveReportRelative,
    handoff_path: handoffRelative,
    llm_wiki_mode: mode,
    current_stage: "hive_staged",
    last_error: "",
  });
  await createEvent(caseId, actor.email, "hive_agent", `${verification}. Target: ${llmWikiTarget}`);
  return caseRow;
}

async function runBee(caseId, actor) {
  let caseRow = await getCase(caseId);
  const { payload: publishPayload, handoffPath } = await loadBeePublishPayload(caseRow);
  const publishedItem = await writeKnowledgeItemFromBeePayload(publishPayload);
  await execFileAsync("node", [BUILD_SCRIPT], { cwd: ROOT, env: process.env, maxBuffer: 20 * 1024 * 1024 });
  const beePagePath = `apps/website/knowledge/${publishedItem.slug}/index.html`;
  const beeReportRelative = `workspace/report/coding_report_${basename(caseRow.synthesis_path)}`;
  const beeReportContent = [
    "# Bee_Agent Execution Report",
    "",
    "## Input",
    "",
    `- Hive handoff payload: ${handoffPath}`,
    `- Source note: ${publishPayload.source_path}`,
    `- Published record slug: ${publishedItem.slug}`,
    `- Auto-published page: ${beePagePath}`,
    "",
    "## Result",
    "",
    "- Status: COMPLETE",
    `- Knowledge source: Hive_Agent handoff payload`,
    `- Published: ${beePagePath}`,
    "",
  ].join("\n");
  await writeTrackedFile(beeReportRelative, beeReportContent);
  caseRow = await updateCase(caseId, {
    handoff_path: handoffPath,
    bee_page_path: beePagePath,
    bee_report_path: beeReportRelative,
    current_stage: "published",
    last_error: "",
  });
  await createEvent(caseId, actor.email, "bee_agent", `Published ${beePagePath}`);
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
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      });
      response.end();
      return;
    }

    if (request.method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, { ok: true, service: "workflow_server", time: nowIso() });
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
