import "dotenv/config";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";
import { closePool, execute, query } from "../../shared/mysql.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SOURCE_DIR = resolve(ROOT, "workspace", "llm_wiki", "projects", "hive-web", "wiki", "sources");
const REPORT_DIR = resolve(ROOT, "workspace", "report");
const TRACE_DIR = resolve(REPORT_DIR, "agent_traces");
const AGENT_DIR = resolve(ROOT, "agents", "runtime");
const POLL_MS = Math.max(500, Number(process.env.BEE_SOURCE_POLL_MS || 60_000));
const SETTLE_MS = Math.max(500, Number(process.env.BEE_SOURCE_SETTLE_MS || 2_000));
let stopping = false;

function sqlDate(value = new Date()) {
  return value.toISOString().slice(0, 23).replace("T", " ");
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function quoteWindowsCmdArg(value) {
  const text = String(value);
  if (!text) return "\"\"";
  return `"${text.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/g, "$1$1")}"`;
}

function prepareSpawn(command, args) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args, windowsVerbatimArguments: false };
  }
  const comspec = process.env.ComSpec || "cmd.exe";
  return {
    command: comspec,
    args: ["/d", "/c", `"${[command, ...args].map(quoteWindowsCmdArg).join(" ")}"`],
    windowsVerbatimArguments: true,
  };
}

async function createEvent(caseId, actorEmail, eventType, details) {
  if (!caseId) return;
  await execute(
    `insert into workflow_events (case_id, actor_email, event_type, details, created_at)
     values (?, ?, ?, ?, ?)`,
    [caseId, actorEmail, eventType, String(details).slice(0, 12000), sqlDate()],
  );
}

async function updateCase(caseId, patch) {
  if (!caseId) return;
  const fields = Object.keys(patch);
  if (!fields.length) return;
  await execute(
    `update workflow_cases set ${fields.map((field) => `${field} = ?`).join(", ")}, updated_at = ? where id = ?`,
    [...fields.map((field) => patch[field]), sqlDate(), caseId],
  );
}

async function readReportField(reportPath, label) {
  if (!reportPath) return "";
  try {
    const content = await readFile(resolve(ROOT, reportPath), "utf8");
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = content.match(new RegExp(`${escaped}:\\s*([^\\n]+)`, "i"));
    return match ? match[1].trim().replace(/^`|`$/g, "") : "";
  } catch {
    return "";
  }
}

function extractField(details, label) {
  const match = String(details).match(new RegExp(`^${label}:\\s*(.+?)\\s*$`, "m"));
  return match ? match[1].trim() : "";
}

function parseFrontmatter(content) {
  const text = String(content || "");
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return { metadata: {}, body: text };
  const normalized = text.replaceAll("\r\n", "\n");
  const end = normalized.indexOf("\n---\n", 4);
  if (end === -1) return { metadata: {}, body: text };
  const metadata = {};
  for (const line of normalized.slice(4, end).split("\n")) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const value = match[2].trim();
    metadata[match[1]] = value.startsWith("[") && value.endsWith("]")
      ? value.slice(1, -1).split(",").map((item) => item.trim().replace(/^['\"]|['\"]$/g, "")).filter(Boolean)
      : value.replace(/^['\"]|['\"]$/g, "");
  }
  return { metadata, body: normalized.slice(end + 5) };
}

function firstHeading(body, fallback) {
  const match = String(body).match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : fallback;
}

async function sourceSnapshot(sourcePath) {
  const [content, details] = await Promise.all([readFile(sourcePath, "utf8"), stat(sourcePath)]);
  const { metadata, body } = parseFrontmatter(content);
  return {
    sourcePath,
    repoPath: relative(ROOT, sourcePath).replaceAll("\\", "/"),
    content,
    details,
    metadata,
    title: String(metadata.title || firstHeading(body, basename(sourcePath, ".md"))),
    sourceType: String(metadata.type || "source"),
    hash: createHash("sha256").update(content).digest("hex"),
  };
}

async function upsertSource(caseRow, snapshot, beeStatus = "processing") {
  const modifiedAt = sqlDate(new Date(snapshot.details.mtimeMs));
  await execute(
    `insert into sources
       (workflow_case_id, source_path, raw_source_path, file_name, title, source_type, metadata_json,
        content, content_sha256, file_size, file_mtime, bee_status, bee_attempts, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     on duplicate key update
       workflow_case_id = coalesce(values(workflow_case_id), workflow_case_id),
       raw_source_path = values(raw_source_path),
       file_name = values(file_name),
       title = values(title),
       source_type = values(source_type),
       metadata_json = values(metadata_json),
       content = values(content),
       content_sha256 = values(content_sha256),
       file_size = values(file_size),
       file_mtime = values(file_mtime),
       bee_status = values(bee_status),
       bee_attempts = bee_attempts + 1,
       bee_last_error = null,
       updated_at = values(updated_at)`,
    [
      caseRow?.id || null,
      snapshot.repoPath,
      String(caseRow?.llm_wiki_path || ""),
      basename(snapshot.sourcePath),
      snapshot.title,
      snapshot.sourceType,
      JSON.stringify(snapshot.metadata),
      snapshot.content,
      snapshot.hash,
      snapshot.details.size,
      modifiedAt,
      beeStatus,
      sqlDate(),
      sqlDate(),
    ],
  );
  const rows = await query("select id from sources where source_path = ? limit 1", [snapshot.repoPath]);
  return { id: rows[0]?.id, sourcePath: snapshot.repoPath };
}

async function linkPublishedKnowledgeItem(sourceRecord) {
  if (!sourceRecord?.id) return;
  const items = await query("select id from knowledge_items where source_path = ? limit 1", [sourceRecord.sourcePath]);
  if (!items[0]?.id) return;
  await execute(
    `insert ignore into knowledge_item_sources (knowledge_item_id, source_id, created_at) values (?, ?, ?)`,
    [items[0].id, sourceRecord.id, sqlDate()],
  );
}

async function runBeeAgent(sourcePath) {
  const args = ["trace_agent.py", "bee_agent", sourcePath, "--mode", "live", "--trace-dir", TRACE_DIR];
  const executables = process.env.PYTHON_EXECUTABLE
    ? [process.env.PYTHON_EXECUTABLE]
    : process.platform === "win32"
      ? ["py", "python"]
      : ["python3.9", "python3", "python"];
  let lastError;
  for (const executable of executables) {
    try {
      return await new Promise((done, fail) => {
        const prepared = prepareSpawn(executable, args);
        const child = spawn(prepared.command, prepared.args, {
          cwd: AGENT_DIR,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsVerbatimArguments: prepared.windowsVerbatimArguments,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          const text = String(chunk);
          stdout = (stdout + text).slice(-20 * 1024 * 1024);
          process.stdout.write(`[bee-worker:${basename(sourcePath)}] ${text}`);
        });
        child.stderr.on("data", (chunk) => {
          const text = String(chunk);
          stderr = (stderr + text).slice(-20 * 1024 * 1024);
          process.stderr.write(`[bee-worker:${basename(sourcePath)}] ${text}`);
        });
        child.on("error", fail);
        child.on("close", (code, signal) => {
          if (code === 0) done({ stdout, stderr });
          else fail(Object.assign(new Error(`bee_agent exited with code ${code}${signal ? ` signal ${signal}` : ""}`), { code, stdout, stderr }));
        });
      });
    } catch (error) {
      lastError = error;
      if (error.code === "ENOENT") continue;
      break;
    }
  }
  throw lastError || new Error("No Python executable available");
}

async function rebuildKnowledgeLibrary() {
  const scriptPath = resolve(ROOT, "apps", "website", "build-pages.mjs");
  return await new Promise((done, fail) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: resolve(ROOT, "apps"),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", fail);
    child.on("close", (code) => {
      if (code === 0) {
        if (stdout.trim()) console.log(`[bee-worker] ${stdout.trim()}`);
        done();
      } else {
        fail(new Error(`knowledge page rebuild exited with code ${code}: ${stderr.trim()}`));
      }
    });
  });
}

function sourceNamesFromSynthesis(content) {
  const names = new Set();
  for (const match of String(content).matchAll(/([A-Za-z0-9._-]+\.md)/g)) {
    const name = basename(match[1]);
    names.add(name);
    names.add(name.replace(/^\d{14}-/, ""));
  }
  return [...names].filter(Boolean);
}

async function findCaseForSource(snapshot, waitingCases) {
  const sourceName = basename(snapshot.sourcePath).toLowerCase();
  for (const caseRow of waitingCases) {
    if (basename(String(caseRow.llm_wiki_path || "")).toLowerCase() === sourceName) return caseRow;
    try {
      const synthesis = await readFile(resolve(ROOT, caseRow.synthesis_path), "utf8");
      const names = sourceNamesFromSynthesis(synthesis).map((name) => name.toLowerCase());
      if (names.includes(sourceName)) return caseRow;
    } catch {}
  }
  return null;
}

async function markSourceResult(sourceId, status, error = "") {
  await execute(
    `update sources
        set bee_status = ?, bee_last_error = ?, bee_processed_at = ?, updated_at = ?
      where id = ?`,
    [status, error, status === "published" ? sqlDate() : null, sqlDate(), sourceId],
  );
}

async function refreshSourceSnapshot(sourceId, snapshot) {
  const modifiedAt = sqlDate(new Date(snapshot.details.mtimeMs));
  await execute(
    `update sources
        set title = ?,
            source_type = ?,
            metadata_json = ?,
            content = ?,
            content_sha256 = ?,
            file_size = ?,
            file_mtime = ?,
            updated_at = ?
      where id = ?`,
    [
      snapshot.title,
      snapshot.sourceType,
      JSON.stringify(snapshot.metadata),
      snapshot.content,
      snapshot.hash,
      snapshot.details.size,
      modifiedAt,
      sqlDate(),
      sourceId,
    ],
  );
}

async function processSource(snapshot, caseRow) {
  const actor = caseRow?.owner_email || "bee-worker@hiveweb.local";
  await updateCase(caseRow?.id, { current_stage: "bee_running", last_error: "" });
  await createEvent(caseRow?.id, actor, "llm_wiki_generated", `New or changed llm_wiki source detected: ${snapshot.repoPath}`);
  await createEvent(caseRow?.id, actor, "bee_agent", "Bee worker started Bee_Agent for the detected source");
  let sourceRecord;
  try {
    sourceRecord = await upsertSource(caseRow, snapshot);
    await linkPublishedKnowledgeItem(sourceRecord);
    await createEvent(caseRow?.id, actor, "source_indexed", `Source indexed in MySQL: ${sourceRecord.sourcePath}`);
    console.log(`[bee-worker] processing ${snapshot.repoPath}${caseRow ? ` for case ${caseRow.id}` : ""}`);
    const result = await runBeeAgent(snapshot.sourcePath);
    await rebuildKnowledgeLibrary();
    const details = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n").slice(0, 12000) || "[no output]";
    const reportPath = extractField(details, "BEE_REPORT") || `workspace/report/coding_report_${basename(snapshot.sourcePath)}`;
    const pagePath = extractField(details, "BEE_PAGE") || await readReportField(reportPath, "Auto-published page");
    if (!pagePath || pagePath === "[none]") throw new Error("Bee_Agent did not report a published website page");
    await updateCase(caseRow?.id, {
      bee_page_path: pagePath,
      bee_report_path: reportPath,
      current_stage: "published",
      last_error: "",
    });
    await createEvent(caseRow?.id, actor, "bee_agent", details);
    await createEvent(caseRow?.id, actor, "auto_publish", `Background publish completed: ${pagePath}`);
    await linkPublishedKnowledgeItem(sourceRecord);
    await refreshSourceSnapshot(sourceRecord.id, await sourceSnapshot(snapshot.sourcePath));
    await markSourceResult(sourceRecord.id, "published");
    console.log(`[bee-worker] published ${snapshot.repoPath} -> ${pagePath}`);
  } catch (error) {
    if (sourceRecord?.id) await markSourceResult(sourceRecord.id, "failed", String(error.message || error));
    await updateCase(caseRow?.id, { current_stage: "llm_wiki_waiting", last_error: error.message || "Bee_Agent failed" });
    await createEvent(caseRow?.id, actor, "bee_agent_error", error.stack || error.message || error);
    console.error(`[bee-worker] failed ${snapshot.repoPath}: ${error.message || error}`);
  }
}

async function ensureSourceSchema() {
  const columns = await query("show columns from sources");
  const names = new Set(columns.map((column) => column.Field));
  const additions = [
    ["bee_status", "alter table sources add column bee_status varchar(32) not null default 'pending' after file_mtime"],
    ["bee_attempts", "alter table sources add column bee_attempts int unsigned not null default 0 after bee_status"],
    ["bee_last_error", "alter table sources add column bee_last_error text after bee_attempts"],
    ["bee_processed_at", "alter table sources add column bee_processed_at datetime(3) null after bee_last_error"],
  ];
  for (const [name, sql] of additions) {
    if (!names.has(name)) await execute(sql);
  }
  const indexes = await query("show index from sources where Key_name = 'idx_sources_bee_status'");
  if (!indexes.length) await execute("alter table sources add index idx_sources_bee_status (bee_status)");
}

async function recoverInterruptedWork() {
  await execute(
    "update workflow_cases set current_stage = 'llm_wiki_waiting' where current_stage = 'bee_running'",
  );
  await execute("update sources set bee_status = 'pending' where bee_status in ('processing', 'failed')");
}

async function detectSourceQueue() {
  const entries = await readdir(SOURCE_DIR, { withFileTypes: true }).catch(() => []);
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map((entry) => resolve(SOURCE_DIR, entry.name));
  const snapshots = [];
  for (const sourcePath of paths) {
    const snapshot = await sourceSnapshot(sourcePath);
    if (Date.now() - snapshot.details.mtimeMs < SETTLE_MS) continue;
    snapshots.push(snapshot);
  }
  if (!snapshots.length) return [];
  const rows = await query(
    `select source_path, content_sha256, bee_status from sources where source_path in (?)`,
    [snapshots.map((snapshot) => snapshot.repoPath)],
  );
  const stored = new Map(rows.map((row) => [row.source_path, row]));
  return snapshots
    .filter((snapshot) => {
      const row = stored.get(snapshot.repoPath);
      return !row || row.content_sha256 !== snapshot.hash || row.bee_status === "pending";
    })
    .sort((left, right) => left.details.mtimeMs - right.details.mtimeMs || left.repoPath.localeCompare(right.repoPath));
}

async function run() {
  await readdir(SOURCE_DIR).catch(() => []);
  await ensureSourceSchema();
  await recoverInterruptedWork();
  console.log(`[bee-worker] watching ${SOURCE_DIR}; MySQL comparison every ${Math.round(POLL_MS / 1000)}s`);
  while (!stopping) {
    const queue = await detectSourceQueue();
    console.log(`[bee-worker] scan complete: ${queue.length} new or changed source(s)`);
    const waiting = await query(
      "select * from workflow_cases where current_stage = 'llm_wiki_waiting' and approval_status in ('approved', 'ready') order by updated_at asc, id asc",
    );
    for (const snapshot of queue) {
      if (stopping) break;
      const caseRow = await findCaseForSource(snapshot, waiting);
      await processSource(snapshot, caseRow);
    }
    if (!stopping) await sleep(POLL_MS);
  }
}

async function shutdown() {
  stopping = true;
  await closePool();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

run().catch(async (error) => {
  process.stderr.write(`[bee-worker] ${error.stack || error.message || error}\n`);
  await closePool().catch(() => {});
  process.exitCode = 1;
});
