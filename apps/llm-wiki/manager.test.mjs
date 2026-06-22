import assert from "node:assert/strict";
import test from "node:test";
import { executableCandidates, startManagedLlmWiki, waitForLlmWiki } from "./manager.mjs";

test("prefers an explicitly configured executable", () => {
  const candidates = executableCandidates({
    root: "C:\\repo",
    platform: "win32",
    env: { LLM_WIKI_EXECUTABLE: "C:\\custom\\llm-wiki.exe", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
  });
  assert.equal(candidates[0], "C:\\custom\\llm-wiki.exe");
});

test("reuses a healthy runtime without spawning another process", async () => {
  let starts = 0;
  const fetchImpl = async (url) => ({
    ok: true,
    async json() {
      return url.endsWith("/health") ? { status: "ok" } : { projects: [] };
    },
  });
  const result = await startManagedLlmWiki({
    root: process.cwd(),
    env: {},
    fetchImpl,
    startProcess() { starts += 1; },
    logger: { log() {}, warn() {} },
  });
  assert.equal(starts, 0);
  assert.equal(result.owned, false);
});

test("waits until the health endpoint becomes available", async () => {
  let calls = 0;
  const status = await waitForLlmWiki({
    timeoutMs: 500,
    pollMs: 1,
    fetchImpl: async (url) => {
      calls += 1;
      if (calls === 1) throw new Error("not ready");
      return {
        ok: true,
        async json() { return url.endsWith("/health") ? { status: "ok" } : { projects: [] }; },
      };
    },
  });
  assert.equal(status.health.status, "ok");
  assert.ok(calls >= 3);
});

