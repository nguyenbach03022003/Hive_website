import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");
const envPath = resolve(ROOT, ".env");
const examplePath = resolve(ROOT, ".env.example");
let content = existsSync(envPath) ? readFileSync(envPath, "utf8") : readFileSync(examplePath, "utf8");

function getValue(name) {
  const match = content.match(new RegExp(`^${name}=(.*)$`, "m"));
  return match ? match[1].trim() : "";
}

function setValue(name, value) {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  content = pattern.test(content) ? content.replace(pattern, line) : `${content.trimEnd()}\n${line}\n`;
}

if (!getValue("LLM_WIKI_API_TOKEN") || getValue("LLM_WIKI_API_TOKEN") === "mindhive-local-token") {
  setValue("LLM_WIKI_API_TOKEN", randomBytes(32).toString("base64url"));
}

writeFileSync(envPath, content, { encoding: "utf8", mode: 0o600 });

const deepseekKey = getValue("DEEPSEEK_API_KEY");
if (!deepseekKey || deepseekKey === "your_deepseek_api_key") {
  console.warn("DEEPSEEK_API_KEY is not configured; the stack will start, but LLM ingestion and live agents will remain unavailable.");
}
if (!getValue("SUPABASE_ANON_KEY") || !getValue("SUPABASE_SERVICE_ROLE_KEY")) {
  console.warn("SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY must be set from your Supabase local project before startup.");
}

const result = spawnSync("docker", ["compose", "up", "--build", "-d"], {
  cwd: ROOT,
  stdio: "inherit",
  shell: false,
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
