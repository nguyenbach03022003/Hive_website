import "dotenv/config";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { startManagedLlmWiki } from "./apps/llm-wiki/manager.mjs";

const ROOT = import.meta.dirname;
const WORKFLOW_PORT = process.env.WORKFLOW_PORT || "8014";
const WEB_PORT = process.env.WEB_PORT || "8000";
const WEB_HOST = process.env.WEB_HOST || "0.0.0.0";
const BEE_WORKER_ENABLED = String(process.env.BEE_WORKER_ENABLED || "true").toLowerCase() !== "false";
const DAEMON = process.argv.includes("--daemon");
const REPORT_DIR = resolve(ROOT, "workspace", "report");

if (DAEMON) {
  mkdirSync(REPORT_DIR, { recursive: true });
}

function start(name, command, args, options = {}) {
  console.log("starting version 1.0.1")
  if (DAEMON && process.platform === "win32") {
    const outLog = resolve(REPORT_DIR, `${name}.daemon.out.log`);
    const errLog = resolve(REPORT_DIR, `${name}.daemon.err.log`);
    const pidFile = resolve(REPORT_DIR, `${name}.daemon.pid`);
    const psQuote = (value) => `'${String(value).replaceAll("'", "''")}'`;
    const wrapperPath = resolve(REPORT_DIR, `${name}.daemon.ps1`);
    const envLines = Object.entries(options.env || {})
      .map(([key, value]) => `$env:${key}=${psQuote(value)}`);
    const outputRedirect = options.visibleTerminal
      ? ""
      : ` 1>> ${psQuote(outLog)} 2>> ${psQuote(errLog)}`;
    const scriptLines = [
      ...envLines,
      ...(options.visibleTerminal ? [`$Host.UI.RawUI.WindowTitle=${psQuote(options.windowTitle || name)}`] : []),
      `Set-Location ${psQuote(options.cwd || ROOT)}`,
      `Set-Content -Path ${psQuote(pidFile)} -Value $PID -Encoding ascii`,
      `& ${psQuote(command)} ${args.map((value) => psQuote(value)).join(" ")}${outputRedirect}`,
    ];
    writeFileSync(wrapperPath, `${scriptLines.join("\r\n")}\r\n`, "utf8");
    const startArgs = ["/c", "start", options.windowTitle || ""];
    if (!options.visibleTerminal) startArgs.push("/b");
    startArgs.push("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", wrapperPath);
    const result = spawnSync("cmd", startArgs, {
      cwd: ROOT,
      encoding: "utf8",
      windowsHide: !options.visibleTerminal,
      stdio: "ignore",
    });
    if (result.status !== 0) {
      throw new Error(`Failed to daemonize ${name}: ${result.stderr || result.stdout}`);
    }
    const started = Date.now();
    let pid = null;
    while (Date.now() - started < 2000) {
      try {
        if (existsSync(pidFile)) {
          pid = Number(String(readFileSync(pidFile, "utf8")).trim());
          if (Number.isFinite(pid) && pid > 0) break;
        }
      } catch {}
    }
    return { pid, kill() {} };
  }

  const stdio = DAEMON
    ? [
        "ignore",
        openSync(resolve(REPORT_DIR, `${name}.daemon.out.log`), "a"),
        openSync(resolve(REPORT_DIR, `${name}.daemon.err.log`), "a"),
      ]
    : "inherit";
  const child = spawn(command, args, {
    cwd: options.cwd || ROOT,
    shell: false,
    stdio,
    detached: DAEMON,
    env: { ...process.env, ...options.env },
    windowsHide: options.windowsHide ?? DAEMON,
  });
  if (!DAEMON) {
    child.on("exit", (code, signal) => {
      console.log(`[${name}] exited code=${code} signal=${signal ?? "none"}`);
      process.exitCode = process.exitCode || code || 0;
    });
  } else {
    child.unref();
  }
  return child;
}

const nodeCmd = process.execPath;
const llmWiki = await startManagedLlmWiki({ root: ROOT, startProcess: start });
const workflow = start("workflow", nodeCmd, [resolve(ROOT, "apps", "workflow", "server.mjs")], {
  env: { PORT: WORKFLOW_PORT, LLM_WIKI_API_TOKEN: process.env.LLM_WIKI_API_TOKEN || "mindhive-local-token" },
});
const beeWorker = BEE_WORKER_ENABLED
  ? start("bee-worker", nodeCmd, [resolve(ROOT, "apps", "workflow", "bee-worker.mjs")], {
      visibleTerminal: true,
      windowTitle: "HIVE Bee Agent Logs",
    })
  : { pid: null, kill() {} };
const website = start("website", nodeCmd, [resolve(ROOT, "apps", "website", "server.mjs")], {
  env: { PORT: WEB_PORT, HOST: WEB_HOST, WORKFLOW_SERVER_BASE: `http://127.0.0.1:${WORKFLOW_PORT}` },
});

if (DAEMON) {
  writeFileSync(
    resolve(REPORT_DIR, "stack.daemon.json"),
    JSON.stringify(
      {
        startedAt: new Date().toISOString(),
        llmWiki: { pid: llmWiki.child?.pid || null, owned: llmWiki.owned, port: 19828 },
        workflow: { pid: workflow.pid, port: WORKFLOW_PORT },
        beeWorker: { pid: beeWorker.pid },
        website: { pid: website.pid, host: WEB_HOST, port: WEB_PORT },
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  console.log(`Daemonized stack. Workflow PID=${workflow.pid} Bee worker PID=${beeWorker.pid} Website PID=${website.pid}`);
  process.exit(0);
}

function shutdown(signal) {
  console.log(`Stopping stack on ${signal}...`);
  if (llmWiki.owned) llmWiki.child?.kill();
  workflow.kill();
  beeWorker.kill();
  website.kill();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
