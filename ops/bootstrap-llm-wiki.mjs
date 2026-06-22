import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PROJECT_ROOT = resolve(ROOT, "workspace", "llm_wiki", "projects", "hive-web");
const PROJECT_STATE = resolve(PROJECT_ROOT, ".llm-wiki", "project.json");
const APP_STATE = resolve(process.env.XDG_DATA_HOME || resolve(process.env.HOME || "/home/node", ".local", "share"), "com.llmwiki.app", "app-state.json");

async function readJson(path, fallback = {}) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    await chmod(path, 0o600);
  } catch (error) {
    // Docker Desktop bind mounts do not implement POSIX chmod. The file still
    // remains inside the non-public workspace/app-data mount.
    if (error?.code !== "EPERM" && error?.code !== "ENOTSUP") throw error;
  }
}

await Promise.all([
  mkdir(resolve(PROJECT_ROOT, "raw", "sources"), { recursive: true }),
  mkdir(resolve(PROJECT_ROOT, "raw", "assets"), { recursive: true }),
  ...["sources", "concepts", "entities", "comparisons", "queries", "synthesis"].map((name) =>
    mkdir(resolve(PROJECT_ROOT, "wiki", name), { recursive: true })
  ),
]);

const projectIdentity = await readJson(PROJECT_STATE, null) || { id: randomUUID(), createdAt: Date.now() };
await writeJson(PROJECT_STATE, projectIdentity);

const projectPath = PROJECT_ROOT.replaceAll("\\", "/");
const project = {
  id: projectIdentity.id,
  name: "hive-web",
  path: projectPath,
  lastOpened: Date.now(),
};
const state = await readJson(APP_STATE);

state.projectRegistry = { ...(state.projectRegistry || {}), [project.id]: project };
state.recentProjects = [project, ...(state.recentProjects || []).filter((entry) => entry?.id !== project.id)].slice(0, 10);
state.lastProject = project;
state.apiConfig = {
  enabled: true,
  allowUnauthenticated: false,
  mcpEnabled: false,
  token: state.apiConfig?.token || "",
};
state.sourceWatchConfig = {
  ...(state.sourceWatchConfig || {}),
  [project.id]: {
    enabled: true,
    autoIngest: true,
    ...(state.sourceWatchConfig?.[project.id] || {}),
  },
};

const apiKey = String(process.env.DEEPSEEK_API_KEY || "").trim();
if (apiKey && apiKey !== "your_deepseek_api_key") {
  state.llmConfig = {
    ...(state.llmConfig || {}),
    provider: "custom",
    apiMode: "chat_completions",
    customEndpoint: process.env.DEEPSEEK_API_BASE || "https://api.deepseek.com/v1",
    apiKey,
    model: process.env.LLM_WIKI_MODEL || process.env.SEARCH_AGENT_MODEL || "deepseek-chat",
    maxContextSize: Number(process.env.LLM_WIKI_MAX_CONTEXT_SIZE || 64_000),
  };
}

await writeJson(APP_STATE, state);
console.log(`LLM Wiki project bootstrap ready: ${projectPath}`);
