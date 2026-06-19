import "dotenv/config";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(__dirname, "..", "..");
const WEB_ROOT = resolve(ROOT, "apps", "website");
const WORKFLOW_SERVER_BASE = process.env.WORKFLOW_SERVER_BASE || "http://127.0.0.1:8014";
const PORT = Number(process.env.PORT || 8000);
const HOST = process.env.HOST || "127.0.0.1";

function parseRequestUrl(request) {
  const host = request.headers.host || `${HOST}:${PORT}`;
  return new URL(request.url || "/", `http://${host}`);
}

async function proxyApiRequest(request, response, pathname) {
  const upstream = new URL(pathname, WORKFLOW_SERVER_BASE);
  upstream.search = parseRequestUrl(request).search;

  const bodyChunks = [];
  for await (const chunk of request) bodyChunks.push(chunk);
  const body = bodyChunks.length ? Buffer.concat(bodyChunks) : undefined;

  const upstreamResponse = await fetch(upstream, {
    method: request.method,
    headers: {
      "Content-Type": request.headers["content-type"] || "application/json",
      Cookie: request.headers.cookie || "",
    },
    body,
  });

  const responseBody = await upstreamResponse.arrayBuffer();
  const setCookie = upstreamResponse.headers.get("set-cookie");
  if (setCookie) response.setHeader("Set-Cookie", setCookie);
  response.writeHead(upstreamResponse.status, {
    "Content-Type": upstreamResponse.headers.get("content-type") || "application/json; charset=utf-8",
  });
  response.end(Buffer.from(responseBody));
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  const filePath = resolve(WEB_ROOT, `.${decodeURIComponent(requested)}`);
  if (!filePath.startsWith(WEB_ROOT)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  try {
    const body = await readFile(filePath);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
    };
    response.writeHead(200, { "Content-Type": types[extname(filePath)] || "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

async function handle(request, response) {
  try {
    const url = parseRequestUrl(request);
    if (url.pathname.startsWith("/api/")) {
      await proxyApiRequest(request, response, url.pathname);
      return;
    }
    await serveStatic(response, url.pathname);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error";
    response.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: message }));
  }
}

createServer(handle).listen(PORT, HOST, () => {
  console.log(`Serving HIVE_WEB at http://${HOST}:${PORT}`);
  console.log(`Workflow proxy: ${WORKFLOW_SERVER_BASE}`);
});
