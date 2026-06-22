import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

const DEFAULT_API_BASE = "http://127.0.0.1:19828/api/v1";

function enabled(value, fallback) {
  if (value == null || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(String(value).trim().toLowerCase());
}

function normalizedApiBase(value) {
  return String(value || DEFAULT_API_BASE).replace(/\/+$/, "");
}

export function executableCandidates({ root, env = process.env, platform = process.platform } = {}) {
  const candidates = [];
  if (env.LLM_WIKI_EXECUTABLE) candidates.push(resolve(env.LLM_WIKI_EXECUTABLE));

  if (platform === "win32") {
    candidates.push(resolve(root, "workspace", "runtime", "llm-wiki", "llm-wiki.exe"));
    if (env.LOCALAPPDATA) candidates.push(resolve(env.LOCALAPPDATA, "LLM Wiki", "llm-wiki.exe"));
  } else if (platform === "darwin") {
    candidates.push(resolve(root, "workspace", "runtime", "llm-wiki", "LLM Wiki.app", "Contents", "MacOS", "llm-wiki"));
    candidates.push("/Applications/LLM Wiki.app/Contents/MacOS/llm-wiki");
  } else {
    candidates.push(resolve(root, "workspace", "runtime", "llm-wiki", "llm-wiki"));
    if (env.HOME) candidates.push(resolve(env.HOME, ".local", "bin", "llm-wiki"));
    candidates.push("/usr/local/bin/llm-wiki", "/usr/bin/llm-wiki");
  }

  return [...new Set(candidates)];
}

export function findExecutable(options) {
  return executableCandidates(options).find((candidate) => existsSync(candidate)) || null;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export async function probeLlmWiki({ apiBase, token = "", fetchImpl = fetch }) {
  const base = normalizedApiBase(apiBase);
  const healthResponse = await fetchImpl(`${base}/health`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(2_000),
  });
  if (!healthResponse.ok) return null;

  const health = await readJson(healthResponse);
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const projectResponse = await fetchImpl(`${base}/projects`, {
    headers,
    signal: AbortSignal.timeout(2_000),
  });

  return {
    health,
    projects: projectResponse.ok ? (await readJson(projectResponse)).projects || [] : [],
  };
}

export async function waitForLlmWiki(options = {}) {
  const timeoutMs = Number(options.timeoutMs || 30_000);
  const pollMs = Number(options.pollMs || 400);
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    if (options.child?.exitCode != null) {
      throw new Error(`LLM Wiki exited during startup (code ${options.child.exitCode})`);
    }
    try {
      const status = await probeLlmWiki(options);
      if (status) return status;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, pollMs));
  }

  throw new Error(`LLM Wiki did not become ready within ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`);
}

export async function startManagedLlmWiki({
  root,
  env = process.env,
  startProcess,
  fetchImpl = fetch,
  logger = console,
} = {}) {
  if (!enabled(env.LLM_WIKI_MANAGED, true)) {
    logger.log("[llm-wiki] managed runtime disabled");
    return { child: null, owned: false, disabled: true };
  }

  const apiBase = normalizedApiBase(env.LLM_WIKI_API_BASE);
  const token = env.LLM_WIKI_API_TOKEN || "";
  try {
    const current = await probeLlmWiki({ apiBase, token, fetchImpl });
    if (current) {
      logger.log("[llm-wiki] using runtime already listening on 127.0.0.1:19828");
      return { child: null, owned: false, status: current };
    }
  } catch {
    // Expected when the managed runtime has not started yet.
  }

  const executable = findExecutable({ root, env });
  if (!executable) {
    const message = "LLM Wiki executable was not found. Install it or set LLM_WIKI_EXECUTABLE.";
    if (enabled(env.LLM_WIKI_REQUIRED, false)) throw new Error(message);
    logger.warn(`[llm-wiki] ${message} Continuing without API-assisted ingestion.`);
    return { child: null, owned: false, unavailable: true };
  }

  logger.log(`[llm-wiki] starting managed runtime (${basename(executable)})`);
  const child = startProcess("llm-wiki", executable, [], {
    cwd: dirname(executable),
    env: { LLM_WIKI_API_TOKEN: token },
    windowsHide: true,
  });
  const status = await waitForLlmWiki({
    apiBase,
    token,
    fetchImpl,
    child,
    timeoutMs: env.LLM_WIKI_STARTUP_TIMEOUT_MS,
  });

  const expectedProject = resolve(root, "workspace", "llm_wiki", "projects", "hive-web").replaceAll("\\", "/").toLowerCase();
  const registered = status.projects.some((project) =>
    String(project?.path || "").replaceAll("\\", "/").toLowerCase() === expectedProject
  );
  if (!registered) {
    logger.warn(`[llm-wiki] runtime is ready, but project 'hive-web' is not registered: ${expectedProject}`);
  } else {
    logger.log("[llm-wiki] runtime ready; project 'hive-web' registered");
  }

  return { child, owned: true, status, registered };
}
