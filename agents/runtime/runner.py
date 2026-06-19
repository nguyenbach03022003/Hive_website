from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from dotenv import load_dotenv
from openai import AuthenticationError, OpenAI


SCRIPT_DIR = Path(__file__).resolve().parent
AGENTS_DIR = SCRIPT_DIR.parent
REPO_ROOT = AGENTS_DIR.parent
INTERVIEW_EVIDENCE_HEADING = "## PR Agent Interview Evidence"
NEEDS_COMPLETION = "[Needs completion]"
ROOT_ENV_PATH = REPO_ROOT / ".env"
LOCAL_ENV_PATH = SCRIPT_DIR / ".env"
_LLM_WIKI_HEALTH_CACHE: dict[str, object] | None = None


@dataclass(frozen=True)
class RunnerConfig:
    raw_dir: Path
    drafts_dir: Path
    questions_dir: Path
    synthesis_dir: Path
    llm_wiki_project_root: Path
    reports_dir: Path
    stack_file: Path
    doc_agent_dir: Path
    pr_agent_dir: Path
    hive_agent_dir: Path
    coding_agent_dir: Path
    website_dir: Path
    database_path: Path


def build_default_config(
    output_dir: Path | None = None,
    report_dir: Path | None = None,
    synthesis_dir: Path | None = None,
) -> RunnerConfig:
    private_root = (output_dir.parent if output_dir else REPO_ROOT / "workspace" / "wiki" / "private").resolve()
    return RunnerConfig(
        raw_dir=(REPO_ROOT / "workspace" / "raw").resolve(),
        drafts_dir=(output_dir or private_root / "_draft").resolve(),
        questions_dir=(private_root / "question_draft").resolve(),
        synthesis_dir=(synthesis_dir or REPO_ROOT / "workspace" / "wiki" / "synthesis").resolve(),
        llm_wiki_project_root=(REPO_ROOT / "workspace" / "llm_wiki" / "projects" / "hive-web").resolve(),
        reports_dir=(report_dir or REPO_ROOT / "workspace" / "report").resolve(),
        stack_file=(SCRIPT_DIR / "sample_stack.md").resolve(),
        doc_agent_dir=(AGENTS_DIR / "Doc_Agent").resolve(),
        pr_agent_dir=(AGENTS_DIR / "PR_Agent").resolve(),
        hive_agent_dir=(AGENTS_DIR / "Hive_Agent").resolve(),
        coding_agent_dir=(AGENTS_DIR / "Bee_Agent").resolve(),
        website_dir=(REPO_ROOT / "apps" / "website").resolve(),
        database_path=(REPO_ROOT / "ops" / "schema.sql").resolve(),
    )


def read_file(filepath: Path) -> str | None:
    if not filepath.is_file():
        return None
    try:
        return filepath.read_text(encoding="utf-8")
    except OSError:
        return None


def normalize_text(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def extract_config_value(config_text: str, key: str) -> str | None:
    match = re.search(rf"(?m)^\s*{re.escape(key)}:\s*\"([^\"]+)\"", config_text)
    if match:
        return match.group(1)
    match = re.search(rf"(?m)^\s*{re.escape(key)}:\s*'([^']+)'", config_text)
    if match:
        return match.group(1)
    return None


def extract_config_list(config_text: str, key: str) -> list[str]:
    lines = config_text.splitlines()
    items: list[str] = []
    in_block = False
    key_indent = 0
    for line in lines:
        stripped = line.strip()
        indent = len(line) - len(line.lstrip(" "))
        if not in_block:
            if re.match(rf"^\s*{re.escape(key)}:\s*$", line):
                in_block = True
                key_indent = indent
            continue
        if stripped and indent <= key_indent and not stripped.startswith("-"):
            break
        match = re.match(r'^\s*-\s*"([^"]+)"\s*$', line) or re.match(r"^\s*-\s*'([^']+)'\s*$", line)
        if match:
            items.append(match.group(1))
    return items


def resolve_repo_path(relative_path: str) -> Path:
    return (REPO_ROOT / Path(relative_path)).resolve()


def format_repo_relative(path: Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


def extract_raw_metadata(raw_content: str, raw_note_path: Path) -> dict[str, str]:
    metadata: dict[str, str] = {
        "filename_stem": raw_note_path.stem,
    }
    title_match = re.search(r"(?m)^#\s+(.+)$", raw_content)
    if title_match:
        metadata["title"] = title_match.group(1).strip()
    for field in ["Project", "Chip", "Toolchain", "RTOS", "Author"]:
        match = re.search(rf"(?mi)^{field}:\s*(.+)$", raw_content)
        if match:
            metadata[field.lower()] = match.group(1).strip()
    return metadata


def collect_search_terms(metadata: dict[str, str]) -> list[str]:
    terms: list[str] = []
    for key in ["filename_stem", "title", "project", "chip"]:
        value = metadata.get(key)
        if value:
            terms.append(value)
    return terms


def score_markdown_match(path: Path, terms: list[str], content: str | None = None) -> int:
    relative_path = format_repo_relative(path)
    haystacks = [normalize_text(path.stem), normalize_text(relative_path)]
    if content:
        haystacks.append(normalize_text(content[:4000]))
    score = 0
    if "/synthesis/" in relative_path:
        score += 8
    elif "/_draft/" in relative_path:
        score += 2
    elif "/question_draft/" in relative_path:
        score -= 1
    elif relative_path.startswith("agents/"):
        score -= 2
    for term in terms:
        normalized_term = normalize_text(term)
        if not normalized_term:
            continue
        if any(normalized_term in haystack for haystack in haystacks):
            score += 5
            continue
        term_tokens = [token for token in normalized_term.split() if len(token) >= 3]
        if term_tokens and any(all(token in haystack for token in term_tokens) for haystack in haystacks):
            score += 3
            continue
        overlap = 0
        for haystack in haystacks:
            overlap = max(overlap, sum(1 for token in term_tokens if token in haystack))
        score += overlap
    return score


def search_markdown_roots(roots: list[str], terms: list[str], limit: int = 8) -> list[Path]:
    candidates: list[tuple[int, Path]] = []
    seen: set[Path] = set()
    for root in roots:
        root_path = resolve_repo_path(root)
        if not root_path.exists():
            continue
        for path in root_path.rglob("*.md"):
            resolved = path.resolve()
            if resolved in seen:
                continue
            score = score_markdown_match(resolved, terms)
            if score > 0:
                candidates.append((score, resolved))
                seen.add(resolved)
    candidates.sort(key=lambda item: (-item[0], str(item[1])))
    return [path for _, path in candidates[:limit]]


def llm_wiki_api_base() -> str:
    return os.environ.get("LLM_WIKI_API_BASE", "http://127.0.0.1:19828/api/v1").rstrip("/")


def llm_wiki_api_token() -> str:
    return os.environ.get("LLM_WIKI_API_TOKEN", "mindhive-local-token")


def llm_wiki_health(timeout: float = 3.0) -> dict[str, object]:
    global _LLM_WIKI_HEALTH_CACHE
    if _LLM_WIKI_HEALTH_CACHE is not None:
        return _LLM_WIKI_HEALTH_CACHE
    url = f"{llm_wiki_api_base()}/health"
    token = llm_wiki_api_token()
    attempts = [False]
    if token:
        attempts.append(True)

    last_error: Exception | None = None
    for with_auth in attempts:
        headers = {"Content-Type": "application/json"}
        if with_auth:
            headers["Authorization"] = f"Bearer {token}"
        request = Request(url, headers=headers, method="GET")
        try:
            with urlopen(request, timeout=timeout) as response:
                charset = response.headers.get_content_charset() or "utf-8"
                _LLM_WIKI_HEALTH_CACHE = json.loads(response.read().decode(charset))
                return _LLM_WIKI_HEALTH_CACHE
        except HTTPError as exc:
            last_error = exc
            if exc.code not in {401, 403}:
                raise
    if last_error is not None:
        raise last_error
    raise RuntimeError("llm_wiki health failed")


def llm_wiki_project_id() -> str:
    project_root = Path(os.environ.get("LLM_WIKI_PROJECT_ROOT", REPO_ROOT / "workspace" / "llm_wiki" / "projects" / "hive-web")).resolve()
    return str(project_root).replace("\\", "/")


def mysql_connection_config() -> dict[str, object]:
    return {
        "host": os.environ.get("DB_HOST", "127.0.0.1"),
        "port": int(os.environ.get("DB_PORT", "3306")),
        "user": os.environ.get("DB_USER", "root"),
        "password": os.environ.get("DB_PASSWORD", ""),
        "database": os.environ.get("DB_NAME", "hive_web"),
    }


def connect_mysql():
    try:
        import mysql.connector
    except ModuleNotFoundError as exc:
        raise ModuleNotFoundError(
            "Missing dependency 'mysql-connector-python'. "
            "Install agents/runtime/requirements.txt or run "
            "`.venv\\Scripts\\python.exe -m pip install mysql-connector-python`."
        ) from exc
    return mysql.connector.connect(**mysql_connection_config())


def call_llm_wiki_api(path: str, *, method: str = "GET", payload: dict[str, object] | None = None, timeout: float = 5.0) -> dict[str, object]:
    url = f"{llm_wiki_api_base()}{path}"
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"}
    health = llm_wiki_health(timeout=min(timeout, 3.0))
    token = llm_wiki_api_token()

    def perform_request(with_auth: bool) -> dict[str, object]:
        request_headers = dict(headers)
        if with_auth and token:
            request_headers["Authorization"] = f"Bearer {token}"
        request = Request(url, data=body, headers=request_headers, method=method)
        with urlopen(request, timeout=timeout) as response:
            charset = response.headers.get_content_charset() or "utf-8"
            return json.loads(response.read().decode(charset))

    prefers_auth = bool(health.get("authRequired")) or (
        bool(health.get("authConfigured")) and not bool(health.get("allowUnauthenticated"))
    )
    attempts: list[bool] = []
    if prefers_auth and token:
        attempts.append(True)
    attempts.append(False)
    if not prefers_auth and token:
        attempts.append(True)

    last_error: Exception | None = None
    seen: set[bool] = set()
    for with_auth in attempts:
        if with_auth in seen:
            continue
        seen.add(with_auth)
        try:
            return perform_request(with_auth)
        except HTTPError as exc:
            last_error = exc
            continue
    if last_error is not None:
        raise last_error
    return perform_request(False)


def search_llm_wiki(terms: list[str], *, limit: int = 8) -> tuple[list[str], str]:
    project_id = quote(llm_wiki_project_id(), safe="")
    seen: set[str] = set()
    matches: list[str] = []
    mode = "unavailable"
    for term in terms:
        query = term.strip()
        if not query:
            continue
        response = call_llm_wiki_api(
            f"/projects/{project_id}/search",
            method="POST",
            payload={"query": query, "topK": limit, "includeContent": False},
        )
        mode = str(response.get("mode") or mode)
        for result in response.get("results", []):
            if not isinstance(result, dict):
                continue
            path = result.get("path")
            if not isinstance(path, str) or not path.strip() or path in seen:
                continue
            seen.add(path)
            matches.append(path)
            if len(matches) >= limit:
                return matches, mode
    return matches, mode


def infer_vendor_family(chip: str) -> tuple[str | None, str | None]:
    upper_chip = chip.upper()
    if upper_chip.startswith("STM32"):
        family_match = re.match(r"STM32([A-Z0-9]+)", upper_chip)
        if family_match:
            family = family_match.group(1).lower()
            return "stm32", family[0] if family else None
    return None, None


def current_time_snapshot(today: str | None = None) -> str:
    local_now = dt.datetime.now().astimezone()
    utc_now = dt.datetime.now(dt.timezone.utc)
    date_value = today or local_now.strftime("%Y-%m-%d")
    return (
        f"- get_current_datetime:\n"
        f"  current_date: {date_value}\n"
        f"  current_time_local: {local_now.isoformat()}\n"
        f"  current_time_utc: {utc_now.isoformat()}\n"
        f"  current_timezone: {local_now.tzname() or '[unknown]'}"
    )


def build_doc_tool_outputs(config: RunnerConfig, raw_note_path: Path, raw_content: str, today: str) -> str:
    config_text = read_file(config.doc_agent_dir / "config.yaml") or ""
    wiki_roots = extract_config_list(config_text, "wiki_search_roots")
    project_stack_pattern = extract_config_value(config_text, "project_stack_pattern") or "agents/projects/[project]/stack.md"
    global_stack = extract_config_value(config_text, "global_stack") or "agents/docs/stack.md"
    gotcha_root = extract_config_value(config_text, "gotcha_root") or "agents/docs/gotchas"

    metadata = extract_raw_metadata(raw_content, raw_note_path)
    search_terms = collect_search_terms(metadata)
    wiki_match_mode = "llm_wiki"
    try:
        llm_wiki_matches, api_mode = search_llm_wiki(search_terms)
        wiki_matches = [resolve_repo_path(path) for path in llm_wiki_matches]
    except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
        if isinstance(exc, HTTPError):
            exc.close()
        wiki_match_mode = "local-fallback"
        wiki_matches = search_markdown_roots(wiki_roots, search_terms)
    else:
        if api_mode and api_mode != "unavailable":
            wiki_match_mode = f"llm_wiki:{api_mode}"

    project = metadata.get("project")
    project_stack_path = resolve_repo_path(project_stack_pattern.replace("[project]", project)) if project else None
    global_stack_path = resolve_repo_path(global_stack)
    stack_status = "[stack.md NOT FOUND]"
    stack_content = None
    if project_stack_path and project_stack_path.exists():
        stack_status = f"FOUND: {project_stack_path.relative_to(REPO_ROOT)}"
        stack_content = read_file(project_stack_path)
    elif global_stack_path.exists():
        stack_status = f"FOUND: {global_stack_path.relative_to(REPO_ROOT)}"
        stack_content = read_file(global_stack_path)

    gotcha_matches: list[Path] = []
    chip = metadata.get("chip")
    if chip:
        vendor, family = infer_vendor_family(chip)
        if vendor and family:
            gotcha_matches = search_markdown_roots([f"{gotcha_root}/{vendor}/{family}"], [chip, vendor, family], limit=5)

    wiki_lines = "\n".join(f"  - {format_repo_relative(path)}" for path in wiki_matches) if wiki_matches else "  - [No wiki matches found]"
    gotcha_lines = "\n".join(f"  - {format_repo_relative(path)}" for path in gotcha_matches) if gotcha_matches else "  - [No gotcha matches found]"
    stack_excerpt = stack_content[:1200].strip() if stack_content else "[stack.md NOT FOUND]"

    return (
        f"{current_time_snapshot(today)}\n"
        f"- search_wiki:\n"
        f"  Backend: {wiki_match_mode}\n"
        f"  Search roots: {', '.join(wiki_roots) if wiki_roots else '[NOT CONFIGURED]'}\n"
        f"  Terms: {', '.join(search_terms) if search_terms else '[none extracted]'}\n"
        f"  Note: Prefer canonical matches under workspace/wiki/synthesis over drafts or question files when the same issue appears multiple times.\n"
        f"  Matches:\n{wiki_lines}\n"
        f"- read_stack_config:\n"
        f"  Status: {stack_status}\n"
        f"  Content excerpt:\n{stack_excerpt}\n"
        f"- search_gotchas:\n"
        f"  Root: {gotcha_root}\n"
        f"  Matches:\n{gotcha_lines}"
    )


def excerpt_text(content: str | None, limit: int = 500) -> str:
    if not content:
        return "[not available]"
    compact = content.strip()
    if len(compact) <= limit:
        return compact
    return compact[:limit].rstrip() + "\n[truncated]"


def list_relative_entries(directory: Path, *, limit: int = 8) -> list[str]:
    if not directory.exists() or not directory.is_dir():
        return []
    entries = sorted(directory.iterdir(), key=lambda item: item.name.lower())
    return [format_repo_relative_or_absolute(path) for path in entries[:limit]]


def list_relative_files(directory: Path, pattern: str, *, limit: int = 8) -> list[str]:
    if not directory.exists():
        return []
    items = sorted(path for path in directory.rglob(pattern) if path.is_file())
    return [format_repo_relative_or_absolute(path) for path in items[:limit]]


def build_coding_tool_outputs(
    config: RunnerConfig,
    synthesis_path: Path,
    synthesis_content: str,
    *,
    changed_paths: list[Path] | None = None,
    turn: int = 1,
) -> str:
    changed_paths = changed_paths or []
    hive_handoff_path = config.reports_dir / f"hive_handoff_{synthesis_path.stem}.json"
    hive_handoff_content = read_file(hive_handoff_path)
    website_files = [
        config.website_dir / "index.html",
        config.website_dir / "styles.css",
        config.website_dir / "app.js",
        config.website_dir / "server.mjs",
        config.website_dir / "build-pages.mjs",
    ]
    website_sections = []
    for path in website_files:
        website_sections.append(
            f"  - {format_repo_relative_or_absolute(path)}\n"
            f"    excerpt:\n{excerpt_text(read_file(path), 320)}"
        )

    nearby_synthesis = list_relative_files(config.synthesis_dir, "*.md", limit=5)
    knowledge_pages = list_relative_files(config.website_dir / "knowledge", "index.html", limit=5)
    knowledge_dirs = list_relative_entries(config.website_dir / "knowledge", limit=5)
    llm_wiki_pages = list_relative_files(config.llm_wiki_project_root / "wiki", "*.md", limit=8)

    changed_sections = []
    for path in changed_paths[:6]:
        changed_sections.append(
            f"  - {format_repo_relative_or_absolute(path)}\n"
            f"    excerpt:\n{excerpt_text(read_file(path), 320)}"
        )

    return (
        f"{current_time_snapshot()}\n"
        f"- read_harness_config:\n"
        f"  synthesis_root: {format_repo_relative_or_absolute(config.synthesis_dir)}\n"
        f"  llm_wiki_project_root: {format_repo_relative_or_absolute(config.llm_wiki_project_root)}\n"
        f"  llm_wiki_wiki_root: {format_repo_relative_or_absolute(config.llm_wiki_project_root / 'wiki')}\n"
        f"  website_root: {format_repo_relative_or_absolute(config.website_dir)}\n"
        f"  knowledge_pages_root: {format_repo_relative_or_absolute(config.website_dir / 'knowledge')}\n"
        f"  knowledge_page_pattern: {format_repo_relative_or_absolute(config.website_dir / 'knowledge' / '<slug>' / 'index.html')}\n"
        f"  database_file: {format_repo_relative_or_absolute(config.database_path)}\n"
        f"- current_input:\n"
        f"  turn: {turn}\n"
        f"  synthesis_path: {format_repo_relative_or_absolute(synthesis_path)}\n"
        f"  synthesis_in_repo: {'yes' if is_relative_to(synthesis_path, REPO_ROOT) else 'no'}\n"
        f"  hive_handoff_path: {format_repo_relative_or_absolute(hive_handoff_path) if hive_handoff_content else '[not found]'}\n"
        f"  hive_handoff_excerpt:\n{excerpt_text(hive_handoff_content, 500)}\n"
        f"  synthesis_excerpt:\n{excerpt_text(synthesis_content, 500)}\n"
        f"- list_repository_directory:\n"
        f"  nearby_synthesis:\n"
        + ("\n".join(f"    - {item}" for item in nearby_synthesis) if nearby_synthesis else "    - [none]") + "\n"
        + f"  knowledge_dirs:\n"
        + ("\n".join(f"    - {item}" for item in knowledge_dirs) if knowledge_dirs else "    - [none]") + "\n"
        + f"  generated_pages:\n"
        + ("\n".join(f"    - {item}" for item in knowledge_pages) if knowledge_pages else "    - [none]") + "\n"
        + f"  llm_wiki_pages:\n"
        + ("\n".join(f"    - {item}" for item in llm_wiki_pages) if llm_wiki_pages else "    - [none]") + "\n"
        + f"- read_repository_files:\n"
        + "\n".join(website_sections) + "\n"
        + f"- changed_files_since_last_turn:\n"
        + ("\n".join(changed_sections) if changed_sections else "  - [none]")
    )


def format_source_graph_prompt(
    graph: list[dict[str, object]],
    progress: dict[str, str] | None = None,
) -> str:
    progress = progress or {}
    lines = ["SOURCE GRAPH"]
    for node in graph:
        node_id = str(node["id"])
        related = ", ".join(str(item) for item in node.get("related_ids", [])) or "none"
        linked = ", ".join(str(item) for item in node.get("linked_ids", [])) or "none"
        state = progress.get(node_id, "")
        edge_type = str(node.get("edge_type") or "")
        lines.extend(
            [
                f"{node_id}. {node['path']}",
                f"   edge_type: {edge_type}",
                f"   related: {related}",
                f"   linked: {linked}",
                f"   status: {state}",
            ]
        )
    return "\n".join(lines)


def build_coding_agent_user_prompt(
    config: RunnerConfig,
    synthesis_path: Path,
    synthesis_content: str,
    *,
    progress: dict[str, str] | None = None,
    tool_observations: list[str] | None = None,
    turn: int = 1,
) -> tuple[str, list[dict[str, object]], str | None]:
    graph = get_source_graph(config, synthesis_path, synthesis_content)
    normalized_progress = None if progress is None else {str(key): str(value) for key, value in progress.items()}
    progress = refresh_source_graph_progress(config, graph, normalized_progress)
    current_node = next((node for node in graph if not graph_node_is_terminal(progress, node["id"])), None)

    current_content = "[source unavailable]"
    current_id: str | None = None
    current_path = "[source unavailable]"
    if current_node is not None:
        current_id = str(current_node["id"])
        current_path = str(current_node["path"])
        resolved = resolve_coding_target_path(current_path)
        if resolved is not None:
            current_content = read_file(resolved) or current_content

    progress_lines = [
        f"{node['id']}: {progress.get(str(node['id']), '')}"
        for node in graph
    ]
    observation_block = "\n\n".join((tool_observations or [])[-8:]) or "[none]"
    progress_template = "\n".join(f"{node['id']}: " for node in graph) if graph else "[empty graph]"
    prompt = (
        f"{format_source_graph_prompt(graph, progress)}\n\n"
        "TOOLS\n"
        "- get_source_graph: refresh the related/linked filename graph for the source.\n"
        "- read_file: read one repository file before semantic repair, pipeline patch, or verification.\n"
        "- list_files: list repository files under a directory.\n"
        "- search_repo: search repository filenames and text for a query.\n"
        "- edit_file: apply bounded line edits to the current source markdown.\n"
        "- write_file: write one complete repository source file when line edits are not enough.\n"
        "- sync_graph_node: sync the current graph node into knowledge_items and run build-pages for generated HTML.\n"
        "- verify_page: verify a generated page path or slug exists and is readable.\n\n"
        "LLM-WIKI API TOOLS\n"
        "- llm_wiki_health: GET /api/v1/health.\n"
        "- llm_wiki_projects: GET /api/v1/projects.\n"
        "- llm_wiki_list_files: GET /api/v1/projects/{id}/files with root, recursive, maxFiles.\n"
        "- llm_wiki_read_file: GET /api/v1/projects/{id}/files/content with path.\n"
        "- llm_wiki_search: POST /api/v1/projects/{id}/search with query, topK, includeContent.\n"
        "- llm_wiki_graph: GET /api/v1/projects/{id}/graph with query, nodeType, limit.\n"
        "- llm_wiki_rescan: POST /api/v1/projects/{id}/sources/rescan.\n\n"
        "TOOL OBSERVATIONS\n"
        f"{observation_block}\n\n"
        "CURRENT SOURCE\n"
        f"turn: {turn}\n"
        f"node: {current_id or '[none]'}\n"
        f"path: {current_path}\n\n"
        f"{current_content}\n\n"
        "INSTRUCTIONS\n"
        "Process the primary source plus direct related pages only: direct frontmatter `related` entries and direct body `[[wikilinks]]`. "
        "Do not expand related-of-related pages or call graph APIs recursively. Focus only on CURRENT SOURCE in this call. "
        "Use the graph only to understand direct connections. Do not request or process another source file in the same response. "
        "Emit `get_source_graph` if the direct graph must be refreshed. Reused related nodes are already complete for this run. "
        "Respect the graph and turn budget. If the budget is nearly exhausted, finish node 1 first and leave non-terminal unrelated nodes blank rather than expanding the run. "
        "Decide whether the current source should be published, repaired, skipped, or blocked. Prefer `edit_file` for source repairs; emit `write_file` only when line edits are not enough. "
        "requires a repository change. Repair semantic issues before publish: stale `related` entries, unresolved wikilinks, invalid metadata arrays, "
        "missing title, missing summary, or body content too thin to be useful. Add concise source markdown highlights/callouts and markdown tables "
        "where the content has comparable stages, states, parameters, categories, or tradeoffs. Do not edit website layout, styles, app shell, or generated HTML. "
        "Emit `sync_graph_node` after the source is acceptable; the host syncs `knowledge_items`, runs `apps/website/build-pages.mjs`, and injects a compact `read_built_page` audit of the generated HTML. "
        "Read that built-page observation before emitting `verify_page`. Mark the current node COMPLETE only after the built page has been read and verified. "
        "End with the full progress block and one control status.\n\n"
        "BEE PAGE CONTRACT\n"
        "- Bee owns source quality and final approval; `build-pages.mjs` owns HTML structure, shell layout, styles, navigation, and TOC.\n"
        "- Do not write `apps/website/knowledge/<slug>/index.html`, `apps/website/styles.css`, `apps/website/build-pages.mjs`, or other layout files.\n"
        "- Use source markdown only for highlights, clarifying wording, missing tables, metadata/link repair, and concise technical structure.\n"
        "- Preserve technical meaning; do not add facts that are not supported by the source or llm-wiki evidence.\n"
        "- A page is complete only when Bee has read the server-built page observation, emitted `verify_page`, verification passes, and the graph node is marked COMPLETE.\n\n"
        "PAGE QUALITY CONTRACT\n"
        "- Include at least one highlight/callout block for the main takeaway or risk.\n"
        "- Include a usable right-side table of contents with links to the main sections.\n"
        "- Use a table when the source contains comparable dimensions, states, stages, parameters, pros/cons, or categories.\n"
        "- Use dense but readable sections: short headings, scannable lists, and no marketing hero layout.\n"
        "- Keep the page work-focused and technical; do not use decorative hero sections or external fonts.\n\n"
        "PROGRESS STATUS\n"
        + ("\n".join(progress_lines) if progress_lines else "[empty graph]")
        + "\nSTATUS: CONTINUE or STATUS: COMPLETE\n\n"
        "REQUIRED RESPONSE TEMPLATE\n"
        "DECISION: [PUBLISH | REPAIR | SKIP | BLOCK]\n"
        "REASON: [one concise paragraph]\n\n"
        "[zero or more coding_agent_tool blocks]\n\n"
        "PROGRESS STATUS\n"
        f"{progress_template}\n"
        "STATUS: CONTINUE\n\n"
        "Use plain text for the final status line. Do not bold it."
    )
    return prompt, graph, current_id


class BaseClient:
    def provider_name(self) -> str:
        return self.__class__.__name__

    def effective_model(self, requested_model: str) -> str:
        return requested_model

    def generate(self, *, model: str, system_prompt: str, user_message: str, temperature: float) -> str:
        raise NotImplementedError


class AgentGenerationTimeout(ValueError):
    pass


def normalize_provider(value: str | None) -> str:
    normalized = (value or "deepseek").strip().lower()
    if normalized in {"codex", "codexcli", "codex_cli"}:
        return "codex_cli"
    if normalized in {"claude", "claudecli", "claude_cli"}:
        return "claude_cli"
    return "deepseek"


class DeepSeekClient(BaseClient):
    def __init__(self, api_key: str, base_url: str = "https://api.deepseek.com") -> None:
        self._client = OpenAI(api_key=api_key, base_url=base_url)

    def provider_name(self) -> str:
        return "deepseek"

    def generate(self, *, model: str, system_prompt: str, user_message: str, temperature: float) -> str:
        try:
            response = self._client.chat.completions.create(
                model=model,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_message},
                ],
                temperature=temperature,
            )
        except AuthenticationError as exc:
            raise ValueError(
                "DeepSeek authentication failed. Check DEEPSEEK_API_KEY in "
                f"{ROOT_ENV_PATH} or {LOCAL_ENV_PATH}. The configured key was rejected by the API."
            ) from exc
        return response.choices[0].message.content


class CliClient(BaseClient):
    def __init__(
        self,
        provider: str,
        *,
        command: str,
        model_override: str = "",
        codex_reasoning_effort: str = "medium",
        timeout_ms: int = 300000,
    ) -> None:
        self._provider = normalize_provider(provider)
        self._command = command
        self._model_override = model_override.strip()
        self._codex_reasoning_effort = codex_reasoning_effort.strip()
        self._timeout_ms = max(1000, timeout_ms)

    def provider_name(self) -> str:
        return self._provider

    def effective_model(self, requested_model: str) -> str:
        return self._model_override or requested_model

    def generate(self, *, model: str, system_prompt: str, user_message: str, temperature: float) -> str:
        if self._provider == "codex_cli":
            args = [
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "--cd",
                str(REPO_ROOT),
            ]
            selected_model = self._model_override or ""
            if selected_model:
                args.extend(["--model", selected_model])
            if self._codex_reasoning_effort:
                args.extend(["--config", f'reasoning.effort="{self._codex_reasoning_effort}"'])
            args.append("-")
            prompt = f"{system_prompt}\n\n{user_message}"
        elif self._provider == "claude_cli":
            args = [
                "-p",
                "--output-format",
                "text",
                "--permission-mode",
                "bypassPermissions",
                "--system-prompt",
                system_prompt,
            ]
            selected_model = self._model_override or ""
            if selected_model:
                args.extend(["--model", selected_model])
            prompt = user_message
        else:
            raise ValueError(f"Unsupported CLI provider: {self._provider}")

        timeout_seconds = self._timeout_ms / 1000
        try:
            result = subprocess.run(
                [self._command, *args],
                input=prompt,
                cwd=REPO_ROOT,
                env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"},
                text=True,
                encoding="utf-8",
                errors="replace",
                capture_output=True,
                check=False,
                timeout=timeout_seconds,
            )
        except subprocess.TimeoutExpired as exc:
            command_line = " ".join([self._command, *args])
            raise AgentGenerationTimeout(
                f"{self._command} timed out after {timeout_seconds:.1f}s while running: {command_line}"
            ) from exc
        if result.returncode != 0:
            stderr = result.stderr.strip()
            stdout = result.stdout.strip()
            detail = stderr or stdout or f"exit code {result.returncode}"
            raise ValueError(f"{self._command} failed: {detail}")
        return result.stdout.strip()


class FixtureClient(BaseClient):
    def __init__(self, response_file: Path) -> None:
        self._response_file = response_file.resolve()
        self._responses: list[str] | None = None
        self._index = 0

    def generate(self, *, model: str, system_prompt: str, user_message: str, temperature: float) -> str:
        if self._responses is None:
            content = read_file(self._response_file)
            if content is None:
                raise FileNotFoundError(f"Fixture response not found: {self._response_file}")
            self._responses = split_fixture_responses(content)
        if not self._responses:
            raise FileNotFoundError(f"Fixture response not found: {self._response_file}")
        if self._index < len(self._responses):
            response = self._responses[self._index]
            self._index += 1
            return response
        return self._responses[-1]


def split_fixture_responses(content: str) -> list[str]:
    parts = re.split(r"(?m)^=== RESPONSE \d+ ===\s*$", content)
    responses = [part.strip() for part in parts if part.strip()]
    return responses or [content]


def build_doc_system_prompt(config: RunnerConfig, today: str, tool_outputs: str) -> str:
    claude_md = read_file(config.doc_agent_dir / "Claude.md")
    config_yaml = read_file(config.doc_agent_dir / "config.yaml")
    destination_md = read_file(config.doc_agent_dir / "destination.md")
    conventions_md = read_file(config.doc_agent_dir / "conventions.md")
    tools_md = read_file(config.doc_agent_dir / "tools.md")
    anti_patterns_md = read_file(config.doc_agent_dir / "docs" / "anti-patterns.md")
    bug_template = read_file(config.doc_agent_dir / "templates" / "bug-note.md")

    return f"""
    {claude_md}

    RUNTIME CONFIG:
    {config_yaml}

    DESTINATION CONTRACT:
    {destination_md}

    AVAILABLE TOOLS:
    {tools_md}

    TOOL OUTPUTS (Simulated):
    {tool_outputs}

    CRITICAL RULES (AUTHORITY):
    {conventions_md}

    ANTI-PATTERNS DATABASE:
    {anti_patterns_md}

    OUTPUT CONTRACT:
    - Return exactly one markdown draft and nothing else.
    - Line 1 of the draft must be `---`.
    - Frontmatter must be raw markdown frontmatter, not a fenced code block.
    - Never emit ```yaml, ```yml, or any other markdown fence around the frontmatter.
    - Do not include startup narration, completion narration, or explanatory prose before the frontmatter.

    TARGET TEMPLATE TO USE:
    {bug_template}
    """


def build_pr_system_prompt(config: RunnerConfig) -> str:
    claude_md = read_file(config.pr_agent_dir / "Claude.md") or ""
    config_yaml = read_file(config.pr_agent_dir / "config.yaml") or ""
    destination_md = read_file(config.pr_agent_dir / "destination.md") or ""
    rules_md = read_file(config.pr_agent_dir / "rules.md") or ""
    tools_md = read_file(config.pr_agent_dir / "tools.md") or ""
    checklist_md = read_file(config.pr_agent_dir / "checklist.md") or ""
    review_template_md = read_file(config.pr_agent_dir / "templates" / "review-template.md") or ""
    changelog_md = read_file(config.pr_agent_dir / "CHANGELOG.md") or ""

    return f"""
    {config_yaml}

    CURRENT TIME SNAPSHOT:
    {current_time_snapshot()}

    REVIEW DESTINATION CONTRACT:
    {destination_md}

    {claude_md}

    STRICT REVIEW RULES:
    {rules_md}

    AVAILABLE FILE TOOLS:
    {tools_md}

    OUTPUT FORMAT CHECKLIST:
    {checklist_md}

    MANDATORY REVIEW OUTPUT TEMPLATE:
    {review_template_md}

    HARNESS CHANGELOG (REFERENCE ONLY):
    {changelog_md}
    """


def build_hive_system_prompt(config: RunnerConfig, tool_outputs: str = "") -> str:
    readme_md = read_file(config.hive_agent_dir / "README.md") or ""
    config_yaml = read_file(config.hive_agent_dir / "config.yaml") or ""
    destination_md = read_file(config.hive_agent_dir / "destination.md") or ""
    conventions_md = read_file(config.hive_agent_dir / "conventions.md") or ""
    claude_md = read_file(config.hive_agent_dir / "Claude.md") or ""
    tools_md = read_file(config.hive_agent_dir / "tools.md") or ""
    workflow_md = read_file(config.hive_agent_dir / "docs" / "workflow.md") or ""
    anti_patterns_md = read_file(config.hive_agent_dir / "docs" / "anti-patterns.md") or ""
    ingestion_template = read_file(config.hive_agent_dir / "templates" / "ingestion-record.md") or ""
    handoff_template = read_file(config.hive_agent_dir / "templates" / "bee-handoff.md") or ""
    changelog_md = read_file(config.hive_agent_dir / "CHANGELOG.md") or ""

    return f"""
    {readme_md}

    RUNTIME CONFIG:
    {config_yaml}

    DESTINATION CONTRACT:
    {destination_md}

    TOOL OUTPUTS (Host snapshot):
    {tool_outputs}

    EXECUTION BEHAVIOR:
    {claude_md}

    CRITICAL RULES (AUTHORITY):
    {conventions_md}

    WORKFLOW:
    {workflow_md}

    ANTI-PATTERNS:
    {anti_patterns_md}

    AVAILABLE FILE/API TOOLS:
    {tools_md}

    INGESTION TEMPLATE:
    {ingestion_template}

    HANDOFF TEMPLATE:
    {handoff_template}

    HARNESS CHANGELOG (REFERENCE ONLY):
    {changelog_md}

    OUTPUT CONTRACT:
    - Act as Hive_Agent, not as the host runner.
    - Emit fenced `hive_agent_tool` JSON blocks for the actions the host should apply.
    - Use `copy_source_to_llm_wiki` for the accepted source copy; do not reprint the full accepted note content.
    - Use `write_file` only for ingestion reports and Bee_Agent handoff artifacts.
    - You may request `call_local_api` for `sources/rescan`, but the host decides whether the local runtime is available.
    - Do not emit website files.
    - Finish with one plain text line: `STATUS: COMPLETE` or `STATUS: BLOCKED`.
    """


def runtime_provider() -> str:
    return normalize_provider(os.getenv("RUNTIME_AGENT_PROVIDER") or os.getenv("AI_PROVIDER") or "deepseek")


def runtime_model(configured_model: str, default_model: str = "deepseek-v4-flash") -> str:
    provider = runtime_provider()
    if provider == "codex_cli":
        return os.getenv("CODEX_CLI_MODEL", "").strip() or configured_model or default_model
    if provider == "claude_cli":
        return os.getenv("CLAUDE_CLI_MODEL", "").strip() or configured_model or default_model
    return configured_model or default_model


def pr_agent_model(config: RunnerConfig) -> str:
    config_yaml = read_file(config.pr_agent_dir / "config.yaml") or ""
    return runtime_model(extract_config_value(config_yaml, "model"))


def hive_agent_model(config: RunnerConfig) -> str:
    config_yaml = read_file(config.hive_agent_dir / "config.yaml") or ""
    return runtime_model(extract_config_value(config_yaml, "model"))


def doc_agent_model(config: RunnerConfig) -> str:
    config_yaml = read_file(config.doc_agent_dir / "config.yaml") or ""
    return runtime_model(extract_config_value(config_yaml, "model"))


def build_coding_system_prompt(config: RunnerConfig, tool_outputs: str = "") -> str:
    readme_md = read_file(config.coding_agent_dir / "README.md") or ""
    config_yaml = read_file(config.coding_agent_dir / "config.yaml") or ""
    destination_md = read_file(config.coding_agent_dir / "destination.md") or ""
    conventions_md = read_file(config.coding_agent_dir / "conventions.md") or ""
    claude_md = read_file(config.coding_agent_dir / "Claude.md") or read_file(config.coding_agent_dir / "AGENT.md") or ""
    workflow_md = read_file(config.coding_agent_dir / "docs" / "workflow.md") or read_file(config.coding_agent_dir / "WORKFLOW.md") or ""
    anti_patterns_md = read_file(config.coding_agent_dir / "docs" / "anti-patterns.md") or ""
    tools_md = read_file(config.coding_agent_dir / "tools.md") or read_file(config.coding_agent_dir / "TOOLS.md") or ""
    template_md = read_file(config.coding_agent_dir / "templates" / "knowledge-update.md") or read_file(config.coding_agent_dir / "EXAMPLES.md") or ""
    legacy_style_md = read_file(config.coding_agent_dir / "STYLE.md") or ""
    legacy_style_rules_md = read_file(config.coding_agent_dir / "STYLE-RULES.md") or ""
    changelog_md = read_file(config.coding_agent_dir / "CHANGELOG.md") or ""

    return f"""
    {readme_md}

    RUNTIME CONFIG:
    {config_yaml}

    DESTINATION CONTRACT:
    {destination_md}

    EXECUTION BEHAVIOR:
    {claude_md}

    CRITICAL RULES (AUTHORITY):
    {conventions_md}

    RUNTIME CONTRACT:
    - Input is a PR_Agent-accepted synthesis note, but website publishing should prefer the corresponding page already ingested under workspace/llm_wiki/projects/hive-web/wiki when available.
    - Add the accepted note to the existing HIVE_WEB website through the current llm_wiki-backed publish flow.
    - Use apps/website/ as the style source; do not create a separate visual style.
    - Prefer the existing llm_wiki page -> MySQL knowledge_items -> apps/website/knowledge pipeline over publishing the raw synthesis body.
    - Preserve live wiki connections: publish the selected llm_wiki page together with direct frontmatter related pages and direct body [[wikilinks]] when those pages already exist in llm_wiki; do not expand related-of-related pages.
    - Bee repairs source markdown only. The host syncs `knowledge_items` and runs `apps/website/build-pages.mjs` to produce HTML in the existing format.
    - Do not write generated HTML, website layout, CSS, website app code, or build pipeline files unless the user explicitly asks for a pipeline change.
    - Use `edit_file` for semantic repairs, highlights, and missing markdown tables; use `write_file` only for complete source markdown replacement.
    - Use llm-wiki API tools for evidence and graph/file lookup before making source repairs.
    - Every user prompt starts with the complete source graph, contains exactly one current source file, and ends with the graph progress status.
    - Treat every call as stateless. Do not depend on prior messages; use only the graph and progress block in the current prompt.
    - Focus on the current source node only. Never process two source files in one response.
    - Use `get_source_graph` when the source graph must be refreshed.
    - Emit file writes with fenced coding_agent_tool JSON blocks only.
    - End with every graph node as `<id>: COMPLETE`, `<id>: REUSED`, `<id>: BLOCKED_WITH_REASON`, or `<id>:` followed by `STATUS: CONTINUE` or `STATUS: COMPLETE`.
    - The final line must be plain text exactly `STATUS: CONTINUE` or `STATUS: COMPLETE`. Do not wrap the status line in Markdown formatting.
    - Use this response shape every turn:
      DECISION: [PUBLISH | REPAIR | SKIP | BLOCK]
      REASON: [one concise paragraph]
      [zero or more coding_agent_tool blocks]
      PROGRESS STATUS
      <id>: [COMPLETE, REUSED, BLOCKED_WITH_REASON, or blank]
      STATUS: [CONTINUE | COMPLETE]
    - Default website target: {format_repo_relative(config.website_dir)}

    WORKFLOW:
    {workflow_md}

    ANTI-PATTERNS:
    {anti_patterns_md}

    AVAILABLE FILE TOOLS:
    {tools_md}

    TARGET TEMPLATE TO USE:
    {template_md}

    LEGACY STYLE DISCOVERY (REFERENCE):
    {legacy_style_md}

    LEGACY STYLE RULES (REFERENCE):
    {legacy_style_rules_md}

    HARNESS CHANGELOG (REFERENCE ONLY):
    {changelog_md}
    """


def save_text(filepath: Path, content: str) -> None:
    filepath.parent.mkdir(parents=True, exist_ok=True)
    filepath.write_text(content, encoding="utf-8")


def save_text_if_changed(filepath: Path, content: str) -> bool:
    existing = read_file(filepath)
    if existing == content:
        return False
    save_text(filepath, content)
    return True


def is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def resolve_coding_target_path(path_value: str) -> Path | None:
    if not path_value.strip():
        return None
    candidate = Path(path_value)
    if candidate.is_absolute():
        resolved = candidate.resolve()
    else:
        resolved = (REPO_ROOT / candidate).resolve()
    if not is_relative_to(resolved, REPO_ROOT):
        return None
    return resolved


def list_markdown_files(directory: Path) -> list[Path]:
    if not directory.exists():
        return []
    return sorted(path for path in directory.rglob("*.md") if path.is_file())


def choose_from_menu(title: str, items: list[Path], root: Path) -> Path | None:
    if not items:
        print(f"Khong tim thay file nao trong: {root}")
        return None

    print(f"\n{title}")
    for index, item in enumerate(items, start=1):
        print(f"{index}. {item.relative_to(root)}")
    print("0. Thoat")

    while True:
        choice = input("Chon so: ").strip()
        if choice == "0":
            return None
        if choice.isdigit():
            selected = int(choice)
            if 1 <= selected <= len(items):
                return items[selected - 1]
        print("Lua chon khong hop le. Thu lai.")


def extract_questions_section(review_output: str) -> str | None:
    q_headers = [
        "## Auditor's Inquiry",
        "## Technical Interview",
        "### Technical Interview",
        "### Auditor's Questions",
        "## Auditor's Questions",
    ]
    q_start = next((review_output.find(header) for header in q_headers if review_output.find(header) != -1), -1)
    if q_start == -1:
        return None

    stop_headers = [
        "## Verdict",
        "# Verdict",
        "## Finalized Draft",
        "## Revised Draft",
        "## Detailed Findings",
        "**Action for Author:**",
    ]
    end_candidates = [review_output.find(header, q_start) for header in stop_headers]
    end_candidates = [index for index in end_candidates if index != -1]
    q_end = min(end_candidates) if end_candidates else len(review_output)
    return review_output[q_start:q_end].strip()


def extract_question_blocks(review_output: str) -> list[str]:
    section = extract_questions_section(review_output)
    if not section:
        return []

    blocks = []
    matches = list(re.finditer(r"(?m)^\*\*QN: .+?(?=^\*\*QN: |\Z)", section, re.DOTALL))
    for match in matches:
        block = match.group(0).strip()
        if block:
            blocks.append(block)

    if blocks:
        return blocks

    qn_matches = list(re.finditer(r"(?m)^\*\*(?:Q\d+|QN):\s*.+?(?=^\*\*(?:Q\d+|QN):\s*|\Z)", section, re.DOTALL))
    for match in qn_matches:
        block = match.group(0).strip()
        if block:
            blocks.append(block)

    if blocks:
        return blocks

    return []


def extract_pr_agent_tool_calls(review_output: str) -> list[dict[str, object]]:
    calls: list[dict[str, object]] = []
    for match in re.finditer(r"(?ms)^```pr_agent_tool\s*\n(.*?)\n```", review_output):
        raw_payload = match.group(1).strip()
        try:
            payload = json.loads(raw_payload)
        except json.JSONDecodeError as exc:
            print(f"WARNING: Ignored invalid PR Agent tool JSON: {exc}")
            continue

        if not isinstance(payload, dict):
            print("WARNING: Ignored PR Agent tool call because payload is not an object.")
            continue

        tool = payload.get("tool")
        if not isinstance(tool, str):
            print("WARNING: Ignored PR Agent tool call because `tool` is missing.")
            continue

        calls.append(payload)
    return calls


def extract_coding_agent_tool_calls(agent_output: str) -> tuple[list[dict[str, object]], list[str]]:
    calls: list[dict[str, object]] = []
    diagnostics: list[str] = []
    path_optional_tools = {
        "get_source_graph",
        "read_file",
        "list_files",
        "search_repo",
        "sync_graph_node",
        "verify_page",
        "llm_wiki_health",
        "llm_wiki_projects",
        "llm_wiki_list_files",
        "llm_wiki_read_file",
        "llm_wiki_search",
        "llm_wiki_graph",
        "llm_wiki_rescan",
    }
    for match in re.finditer(r"(?ms)^```coding_agent_tool\s*\n(.*?)\n```", agent_output):
        raw_payload = match.group(1).strip()
        try:
            payload = json.loads(raw_payload, strict=False)
        except json.JSONDecodeError as exc:
            message = f"Ignored invalid Coding Agent tool JSON: {exc}. Raw block: {raw_payload[:200]}"
            print(f"WARNING: {message}")
            diagnostics.append(message)
            continue

        if not isinstance(payload, dict):
            message = f"Ignored Coding Agent tool call because payload is not an object. Raw block: {raw_payload[:200]}"
            print(f"WARNING: {message}")
            diagnostics.append(message)
            continue

        tool = payload.get("tool")
        path = payload.get("path")
        content = payload.get("content")
        if isinstance(tool, str) and tool in path_optional_tools:
            calls.append({
                "tool": tool,
                "path": str(path or ""),
                "query": str(payload.get("query") or ""),
                "node_id": str(payload.get("node_id") or ""),
                "slug": str(payload.get("slug") or ""),
                "root": str(payload.get("root") or ""),
                "recursive": bool(payload.get("recursive", True)),
                "maxFiles": int(payload.get("maxFiles") or 200),
                "topK": int(payload.get("topK") or 8),
                "includeContent": bool(payload.get("includeContent", False)),
                "nodeType": str(payload.get("nodeType") or ""),
                "limit": int(payload.get("limit") or 50),
            })
            continue
        if tool == "edit_file" and isinstance(path, str):
            calls.append({"tool": tool, "path": path, "edits": payload.get("edits")})
            continue
        if not isinstance(tool, str) or not isinstance(path, str) or not isinstance(content, str):
            missing_fields = [
                name for name, value in (("tool", tool), ("path", path), ("content", content))
                if not isinstance(value, str)
            ]
            message = (
                "Ignored Coding Agent tool call because required field(s) are missing or not strings: "
                + ", ".join(missing_fields)
                + f". Raw block: {raw_payload[:200]}"
            )
            print(f"WARNING: {message}")
            diagnostics.append(message)
            continue

        calls.append({"tool": tool, "path": path, "content": content})
    return calls, diagnostics


def extract_hive_agent_tool_calls(agent_output: str) -> tuple[list[dict[str, object]], list[str]]:
    calls: list[dict[str, object]] = []
    diagnostics: list[str] = []
    for match in re.finditer(r"(?ms)^```hive_agent_tool\s*\n(.*?)\n```", agent_output):
        raw_payload = match.group(1).strip()
        try:
            payload = json.loads(raw_payload)
        except json.JSONDecodeError as exc:
            message = f"Ignored invalid Hive Agent tool JSON: {exc}. Raw block: {raw_payload[:200]}"
            print(f"WARNING: {message}")
            diagnostics.append(message)
            continue

        if not isinstance(payload, dict):
            message = f"Ignored Hive Agent tool call because payload is not an object. Raw block: {raw_payload[:200]}"
            print(f"WARNING: {message}")
            diagnostics.append(message)
            continue

        tool = payload.get("tool")
        if not isinstance(tool, str):
            message = f"Ignored Hive Agent tool call because `tool` is missing. Raw block: {raw_payload[:200]}"
            print(f"WARNING: {message}")
            diagnostics.append(message)
            continue

        calls.append(payload)
    return calls, diagnostics


def extract_section(review_output: str, headings: list[str], stop_patterns: list[str]) -> str | None:
    start = -1
    matched_heading = ""
    for heading in headings:
        start = review_output.find(heading)
        if start != -1:
            matched_heading = heading
            break
    if start == -1:
        return None

    content_start = start + len(matched_heading)
    end = len(review_output)
    for pattern in stop_patterns:
        index = review_output.find(pattern, content_start)
        if index != -1 and index < end:
            end = index

    section = review_output[content_start:end].strip()
    return section or None


def strip_markdown_fence(text: str | None) -> str | None:
    if not text:
        return text
    match = re.match(r"(?s)\A```[^\n]*\s*\n(.*?)\n```\s*\Z", text.strip())
    if not match:
        return text
    return match.group(1).strip()


def extract_doc_draft_output(agent_output: str) -> str:
    end_marker = "<!-- END PR SUMMARY -->"
    fenced_frontmatter_match = re.search(r"(?ms)^```(?:yaml|yml)\s*\n(---\n.*?\n---)\n```\s*", agent_output)
    if fenced_frontmatter_match:
        content = (
            agent_output[:fenced_frontmatter_match.start()]
            + fenced_frontmatter_match.group(1)
            + "\n\n"
            + agent_output[fenced_frontmatter_match.end():]
        )
    else:
        content = agent_output

    start_match = re.search(r"(?m)^---\s*$", content)
    if not start_match:
        return content.strip()

    end_index = content.rfind(end_marker)
    if end_index != -1 and end_index >= start_match.start():
        end_index += len(end_marker)
        return content[start_match.start():end_index].strip()

    return content[start_match.start():].strip()


def extract_revised_draft(review_output: str) -> str | None:
    return strip_markdown_fence(extract_section(
        review_output,
        ["## Revised Draft", "## Updated Draft"],
        ["## Technical Interview", "## Auditor's Inquiry", "## Verdict", "# Verdict", "**Action for Author:**"],
    ))


def extract_finalized_draft(review_output: str) -> str | None:
    finalized = strip_markdown_fence(extract_section(
        review_output,
        ["## Finalized Draft"],
        ["## Technical Interview", "## Auditor's Inquiry", "## Verdict", "# Verdict", "### Summary", "**Action for Author:**"],
    ))
    if finalized:
        return finalized

    yaml_block = re.search(r"(?s)\n---\n.*", review_output)
    if yaml_block:
        return yaml_block.group(0).strip()
    return None


def extract_pr_verdict(review_output: str) -> str | None:
    match = re.search(r"(?m)^\*\*Verdict:\*\*\s*(PASS|FAIL|CLARIFY)\b", review_output)
    return match.group(1) if match else None


def extract_frontmatter_author(text: str | None) -> str | None:
    return extract_frontmatter_field(text, "author")


def extract_frontmatter_block(text: str) -> tuple[str | None, str]:
    match = re.match(r"(?s)\A---\n(.*?)\n---\n?", text)
    if match:
        return match.group(1), text[match.end():]

    fenced_match = re.match(r"(?s)\A```(?:yaml|yml)\s*\n(.*?)\n```\n?", text)
    if not fenced_match:
        return None, text

    fenced_content = fenced_match.group(1)
    fenced_frontmatter = re.match(r"(?s)\A---\n(.*?)\n---\n?", fenced_content)
    if not fenced_frontmatter:
        return None, text
    return fenced_frontmatter.group(1), text[fenced_match.end():]


def extract_frontmatter_field(text: str | None, field: str) -> str | None:
    if not text:
        return None
    match = re.search(rf"(?mi)^{re.escape(field)}:\s*(.+?)\s*$", text)
    if not match:
        return None
    value = match.group(1).strip().strip('"').strip("'")
    return value or None


def normalize_synthesis_frontmatter(text: str) -> str:
    frontmatter, body = extract_frontmatter_block(text)
    if frontmatter is None:
        return text
    return f"---\n{frontmatter.strip()}\n---\n\n{body.lstrip()}"


def normalize_general_concept_frontmatter(text: str, raw_content: str | None = None) -> str:
    note_type = (extract_frontmatter_field(text, "type") or "").strip().lower()
    if note_type != "concept":
        return text

    metadata = extract_raw_metadata(raw_content or "", Path("unknown.md"))
    updated = text

    current_project = extract_frontmatter_field(updated, "project")
    if current_project == NEEDS_COMPLETION and not metadata.get("project"):
        updated = upsert_frontmatter_field(updated, "project", "shared")

    current_chip = extract_frontmatter_field(updated, "chip")
    if current_chip == NEEDS_COMPLETION and not metadata.get("chip"):
        updated = upsert_frontmatter_field(updated, "chip", "cross-platform")

    return updated


def upsert_frontmatter_field(text: str, field: str, value: str) -> str:
    frontmatter, body = extract_frontmatter_block(text)
    if frontmatter is None:
        return f"---\n{field}: {value}\n---\n\n{body.lstrip()}"

    pattern = re.compile(rf"(?mi)^{re.escape(field)}:\s*.*$")
    if pattern.search(frontmatter):
        updated_frontmatter = pattern.sub(f"{field}: {value}", frontmatter)
    else:
        updated_frontmatter = f"{frontmatter}\n{field}: {value}".strip()
    return f"---\n{updated_frontmatter}\n---\n{body}"


def extract_answer_authors(text: str | None) -> set[str]:
    if not text:
        return set()

    authors: set[str] = set()

    # Direct author declarations anywhere in the question file are valid evidence.
    direct_matches = re.findall(r"(?mi)^(?:author|author name)\s*:\s*(.+?)\s*$", text)
    for value in direct_matches:
        cleaned = value.strip().strip('"').strip("'")
        if cleaned:
            authors.add(cleaned)

    # Only accept open author questions that ask for the exact name.
    author_answer_matches = re.findall(
        r"(?ms)\*\*(?:QN|Q\d+):\s*What exact human name should populate the `author` field\?\*\*\s*\n\*\*Answer:\*\*\s*(.+?)(?:\s*\n\*\*(?:Reasoning|QN|Q\d+):|\s*\Z)",
        text,
    )
    for value in author_answer_matches:
        cleaned = value.strip().strip('"').strip("'")
        if cleaned and cleaned.lower() not in {
            "yes",
            "no",
            "[yes/no]",
            "[fill in the missing fact only]",
            "[answer]",
        }:
            authors.add(cleaned)

    author_yes_matches = re.findall(
        r"(?ms)\*\*(?:QN|Q\d+):\s*Is the `author` field correctly set to `([^`]+)`\? \(Yes/No\)\*\*\s*\n\*\*Answer:\*\*\s*Yes\b",
        text,
    )
    for value in author_yes_matches:
        cleaned = value.strip().strip('"').strip("'")
        if cleaned:
            authors.add(cleaned)

    # Allow explicit answer lines in the author's answer section.
    author_answers_section = extract_section(text, ["## Author's Answers"], ["---"]) or ""
    section_matches = re.findall(r"(?mi)^(?:author|author name)\s*:\s*(.+?)\s*$", author_answers_section)
    for value in section_matches:
        cleaned = value.strip().strip('"').strip("'")
        if cleaned:
            authors.add(cleaned)

    for item in extract_answered_interview_items(text):
        question = normalize_question_text(item["question"])
        answer = item["answer"].strip().strip('"').strip("'")
        if answer.lower() in {"yes", "no"}:
            continue
        if "author" in question and "name" in question:
            authors.add(answer)
    return authors


def extract_answered_status(text: str | None) -> str | None:
    if not text:
        return None

    direct_status = extract_frontmatter_field(text, "status")
    if direct_status:
        return direct_status

    status_yes_match = re.search(
        r"(?ms)\*\*(?:QN|Q\d+):\s*Is the `status` field set to `review`\? \(Yes/No\)\*\*\s*\n\*\*Answer:\*\*\s*Yes\b",
        text,
    )
    if status_yes_match:
        return "review"

    for item in extract_answered_interview_items(text):
        question = normalize_question_text(item["question"])
        answer = item["answer"].strip().strip('"').strip("'")
        if "status" not in question:
            continue
        if answer.lower() == "yes" and "review" in question:
            return "review"
        if answer.lower() not in {"yes", "no"}:
            return answer
    return None


def extract_answered_project(text: str | None) -> str | None:
    if not text:
        return None

    direct_project = extract_frontmatter_field(text, "project")
    if direct_project and direct_project != NEEDS_COMPLETION:
        return direct_project

    for item in extract_answered_interview_items(text):
        question = normalize_question_text(item["question"])
        answer = item["answer"].strip().strip('"').strip("'")
        if answer.lower() in {"yes", "no"}:
            continue
        if "project" in question and "name" in question:
            return answer
        if "`project` field" in item["question"]:
            return answer
    return None


def extract_answered_chip(text: str | None) -> str | None:
    if not text:
        return None

    direct_chip = extract_frontmatter_field(text, "chip")
    if direct_chip and direct_chip != NEEDS_COMPLETION:
        return direct_chip

    for item in extract_answered_interview_items(text):
        question = normalize_question_text(item["question"])
        answer = item["answer"].strip().strip('"').strip("'")
        if answer.lower() in {"yes", "no"}:
            continue
        if "chip" in question:
            return answer
        if "`chip` field" in item["question"]:
            return answer
    return None


def is_placeholder_answer(value: str) -> bool:
    normalized = value.strip().strip('"').strip("'").lower()
    return normalized in {
        "",
        "[yes/no]",
        "[answer]",
        "[fill in the missing fact only]",
        "[provide technical justification here only if you answered no]",
        "[provide justification]",
    }


def extract_answered_interview_items(text: str | None) -> list[dict[str, str]]:
    if not text:
        return []

    items: list[dict[str, str]] = []
    block_pattern = re.compile(
        r"(?ms)^\*\*(?:QN|Q\d+):\s*(.+?)\*\*[^\n]*\n(.*?)(?=^\*\*(?:QN|Q\d+):|\n## |\Z)"
    )
    for match in block_pattern.finditer(text):
        question = " ".join(match.group(1).strip().split())
        body = match.group(2)
        answer_match = re.search(r"(?mi)^\*\*Answer:\*\*\s*(.+?)\s*$", body)
        if not answer_match:
            continue

        answer = answer_match.group(1).strip()
        if is_placeholder_answer(answer):
            continue

        item = {
            "question": question,
            "answer": answer,
        }
        reasoning_match = re.search(r"(?mi)^\*\*Reasoning.*?:\*\*\s*(.+?)\s*$", body)
        if reasoning_match:
            reasoning = reasoning_match.group(1).strip()
            if not is_placeholder_answer(reasoning):
                item["reasoning"] = reasoning
        items.append(item)
    return items


def looks_like_question_file(text: str | None) -> bool:
    if not text:
        return False

    markers = [
        "# Technical Interview:",
        "## Auditor's Questions",
        "## Author's Answers",
        "Once complete, request another `/review`",
    ]
    return any(marker in text for marker in markers)


def looks_like_agent_meta_response(text: str | None) -> bool:
    if not text:
        return False

    normalized = text.strip().lower()
    prefixes = [
        "i need to read",
        "let me request",
        "i'll read",
        "actually, i need",
        "i cannot complete",
    ]
    return any(normalized.startswith(prefix) for prefix in prefixes)


def looks_like_markdown_draft(text: str | None) -> bool:
    if not text:
        return False

    body = remove_interview_evidence_section(text).strip()
    if not body:
        return False

    frontmatter, frontmatter_body = extract_frontmatter_block(body)
    if frontmatter is not None:
        body = frontmatter_body.strip()

    return bool(re.search(r"(?m)^#\s+\S", body))


def normalize_question_text(value: str) -> str:
    text = re.sub(r"\s+", " ", value).strip().lower()
    text = re.sub(r"\s*\(yes/no\)\s*$", "", text)
    text = re.sub(r"\s*\(open question\)\s*$", "", text)
    text = text.rstrip("?")
    return text.strip(" *")


def extract_question_text_from_block(block: str) -> str | None:
    match = re.search(r"(?ms)^\*\*(?:QN|Q\d+):\s*(.+?)\*\*", block.strip())
    if not match:
        return None
    return match.group(1).strip()


def filter_answered_question_blocks(question_blocks: list[str], interview_text: str | None) -> list[str]:
    answered_questions = {
        normalize_question_text(item["question"])
        for item in extract_answered_interview_items(interview_text)
    }
    if not answered_questions:
        return question_blocks

    filtered_blocks = []
    for block in question_blocks:
        question_text = extract_question_text_from_block(block)
        if question_text and normalize_question_text(question_text) in answered_questions:
            continue
        filtered_blocks.append(block)
    return filtered_blocks


def unresolved_placeholder_lines(text: str | None) -> list[tuple[int, str]]:
    if not text:
        return []

    text = remove_interview_evidence_section(text)
    items: list[tuple[int, str]] = []
    for index, line in enumerate(text.splitlines(), start=1):
        if NEEDS_COMPLETION not in line:
            continue
        if f"`{NEEDS_COMPLETION}`" in line:
            continue
        items.append((index, line.strip()))
    return items


def remove_interview_evidence_section(text: str) -> str:
    pattern = re.compile(
        rf"(?ms)\n{{0,2}}{re.escape(INTERVIEW_EVIDENCE_HEADING)}\n.*?(?=\n## |\Z)"
    )
    return pattern.sub("", text).rstrip()


def sync_interview_evidence_into_draft(draft_text: str, interview_text: str | None) -> tuple[str, list[str]]:
    answered_items = extract_answered_interview_items(interview_text)
    if not answered_items:
        return draft_text, []

    body = remove_interview_evidence_section(draft_text)
    lines = [
        INTERVIEW_EVIDENCE_HEADING,
        "",
        "The following answers were supplied by the human author in `question_draft` and are available as PR review evidence.",
        "Do not ask these same questions again unless the answer is internally inconsistent with the draft.",
        "",
    ]
    for index, item in enumerate(answered_items, start=1):
        lines.extend(
            [
                f"### Answered Question {index}",
                f"- **Question:** {item['question']}",
                f"- **Answer:** {item['answer']}",
            ]
        )
        if "reasoning" in item:
            lines.append(f"- **Reasoning:** {item['reasoning']}")
        lines.append("")

    synced = f"{body}\n\n{chr(10).join(lines).rstrip()}\n"
    if synced == draft_text:
        return draft_text, []
    return synced, [f"interview_evidence={len(answered_items)}"]


def sync_question_answers_into_draft(draft_text: str, interview_text: str | None) -> tuple[str, list[str]]:
    if not interview_text:
        return draft_text, []

    updated_text = draft_text
    changes: list[str] = []

    current_author = extract_frontmatter_author(updated_text)
    answered_authors = extract_answer_authors(interview_text)
    if answered_authors:
        author_value = sorted(answered_authors)[0]
        if current_author != author_value:
            updated_text = upsert_frontmatter_field(updated_text, "author", author_value)
            changes.append(f"author={author_value}")

    current_project = extract_frontmatter_field(updated_text, "project")
    answered_project = extract_answered_project(interview_text)
    if answered_project and current_project != answered_project:
        updated_text = upsert_frontmatter_field(updated_text, "project", answered_project)
        changes.append(f"project={answered_project}")

    current_chip = extract_frontmatter_field(updated_text, "chip")
    answered_chip = extract_answered_chip(interview_text)
    if answered_chip and current_chip != answered_chip:
        updated_text = upsert_frontmatter_field(updated_text, "chip", answered_chip)
        changes.append(f"chip={answered_chip}")

    current_status = extract_frontmatter_field(updated_text, "status")
    answered_status = extract_answered_status(interview_text)
    if answered_status and current_status != answered_status:
        updated_text = upsert_frontmatter_field(updated_text, "status", answered_status)
        changes.append(f"status={answered_status}")

    updated_text, evidence_changes = sync_interview_evidence_into_draft(updated_text, interview_text)
    changes.extend(evidence_changes)

    return updated_text, changes


def validate_candidate_author(candidate_text: str, draft_text: str, interview_text: str | None) -> tuple[bool, str | None]:
    candidate_author = extract_frontmatter_author(candidate_text)
    if not candidate_author:
        return True, None

    allowed_authors = set()
    current_author = extract_frontmatter_author(draft_text)
    if current_author:
        allowed_authors.add(current_author)
    allowed_authors.update(extract_answer_authors(interview_text))

    if candidate_author in allowed_authors:
        return True, None

    if not allowed_authors:
        return False, candidate_author

    return False, candidate_author


def validate_candidate_draft(candidate_text: str, draft_text: str, interview_text: str | None) -> tuple[bool, str]:
    if looks_like_question_file(candidate_text):
        return False, "content looks like a question_draft interview file"
    if looks_like_agent_meta_response(candidate_text):
        return False, "content is an agent meta-response, not a draft"
    if not looks_like_markdown_draft(candidate_text):
        return False, "content does not look like a complete markdown draft"

    is_valid_author, bad_author = validate_candidate_author(candidate_text, draft_text, interview_text)
    if not is_valid_author:
        return False, f"author '{bad_author}' is not supported by draft/question evidence"

    return True, ""


def render_question_file(config: RunnerConfig, draft_path: Path, question_blocks: list[str]) -> str:
    template_path = config.pr_agent_dir / "templates" / "questions-template.md"
    template = read_file(template_path)
    joined_blocks = "\n\n".join(question_blocks).strip()
    if not template:
        return (
            f"# Technical Interview: {draft_path.name}\n\n"
            "## Auditor's Questions\n"
            f"{joined_blocks}\n\n"
            "## Author's Answers\n"
            "*Fill in your answers under each question.*\n"
        )

    rendered = template.replace("[Draft Name]", draft_path.name)
    rendered = rendered.replace(
        "[QUESTION_BLOCKS]",
        joined_blocks
        or "**QN: [No extracted question. Review the report and add the missing blocking question.] (Yes/No)**\n**Answer:** [Yes/No]\n**Reasoning (Required if No):** [Provide justification]",
    )
    return rendered


def finalize_pass_output(review_output: str) -> str:
    if "---" not in review_output:
        return review_output.strip()
    return review_output.split("---")[-1].strip()


def build_draft_filename(raw_note_path: Path, today: str) -> str:
    raw_stem = raw_note_path.stem
    if raw_stem.startswith(f"{today}-"):
        return f"{raw_stem}.md"
    return f"{today}-{raw_stem}.md"


def find_question_file(config: RunnerConfig, draft_path: Path) -> Path | None:
    candidates = [
        config.questions_dir / f"{draft_path.stem}-questions.md",
        config.questions_dir / draft_path.name.replace(".md", "-questions.md"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate.resolve()

    if not config.questions_dir.exists():
        return None

    stem = draft_path.stem
    fallback_candidates: list[tuple[int, Path]] = []
    for candidate in config.questions_dir.glob("*-questions.md"):
        candidate_stem = candidate.stem.removesuffix("-questions")
        if candidate_stem.startswith(stem) or stem.startswith(candidate_stem):
            score = abs(len(candidate_stem) - len(stem))
            fallback_candidates.append((score, candidate))

    if fallback_candidates:
        fallback_candidates.sort(key=lambda item: (item[0], str(item[1])))
        return fallback_candidates[0][1].resolve()
    return None


def question_output_path(config: RunnerConfig, draft_path: Path) -> Path:
    return config.questions_dir / f"{draft_path.stem}-questions.md"


def _split_text_lines(text: str) -> tuple[list[str], bool]:
    has_trailing_newline = text.endswith("\n")
    lines = text.split("\n")
    if has_trailing_newline:
        lines = lines[:-1]
    return lines, has_trailing_newline


def _join_text_lines(lines: list[str], has_trailing_newline: bool) -> str:
    body = "\n".join(lines)
    if has_trailing_newline:
        return body + "\n"
    return body


def apply_draft_line_edits(draft_text: str, edits: object) -> tuple[str | None, str]:
    if not isinstance(edits, list) or not edits:
        return None, "edits must be a non-empty array"

    lines, has_trailing_newline = _split_text_lines(draft_text)
    updated_lines = lines[:]

    for index, edit in enumerate(edits, start=1):
        if not isinstance(edit, dict):
            return None, f"edit #{index} is not an object"

        action = edit.get("action")
        if action not in {"replace_lines", "delete_lines", "insert_before_line", "insert_after_line"}:
            return None, f"edit #{index} has unsupported action '{action}'"

        expected = edit.get("expected")
        if expected is not None and not isinstance(expected, str):
            return None, f"edit #{index} has non-string expected value"

        if action in {"replace_lines", "delete_lines"}:
            start_line = edit.get("start_line", edit.get("start"))
            end_line = edit.get("end_line", edit.get("end"))
            if not isinstance(start_line, int) or not isinstance(end_line, int):
                return None, f"edit #{index} requires integer start_line and end_line"
            if start_line < 1 or end_line < start_line or end_line > len(updated_lines):
                return None, f"edit #{index} references invalid line range {start_line}-{end_line}"

            current_text = "\n".join(updated_lines[start_line - 1:end_line])
            if expected is not None and current_text != expected:
                return None, f"edit #{index} expected text did not match lines {start_line}-{end_line}"

            if action == "replace_lines":
                content = edit.get("content")
                if not isinstance(content, str):
                    return None, f"edit #{index} requires string content"
                replacement_lines, _ = _split_text_lines(content)
                updated_lines[start_line - 1:end_line] = replacement_lines
            else:
                del updated_lines[start_line - 1:end_line]
            continue

        line = edit.get("line")
        content = edit.get("content")
        if not isinstance(line, int):
            return None, f"edit #{index} requires integer line"
        if not isinstance(content, str):
            return None, f"edit #{index} requires string content"
        if line < 1 or line > len(updated_lines):
            return None, f"edit #{index} references invalid line {line}"

        current_line = updated_lines[line - 1]
        if expected is not None and current_line != expected:
            return None, f"edit #{index} expected text did not match line {line}"

        insert_lines, _ = _split_text_lines(content)
        insert_at = line - 1 if action == "insert_before_line" else line
        updated_lines[insert_at:insert_at] = insert_lines

    return _join_text_lines(updated_lines, has_trailing_newline), ""


def execute_coding_agent_tool_calls(
    tool_calls: list[dict[str, object]],
    *,
    write_output: bool,
    config: RunnerConfig | None = None,
    synthesis_path: Path | None = None,
    synthesis_content: str = "",
    build_cache: dict[str, Path] | None = None,
) -> tuple[list[Path], list[str]]:
    written_paths: list[Path] = []
    observations: list[str] = []
    expected_page_path: Path | None = None
    for call in tool_calls:
        tool = str(call["tool"])
        if tool == "get_source_graph":
            observations.append("get_source_graph: refreshed automatically before the next model turn.")
            continue
        if tool == "llm_wiki_health":
            try:
                observations.append("llm_wiki_health:\n" + json.dumps(llm_wiki_health(), ensure_ascii=True, indent=2)[:8000])
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_health: failed: {exc}")
            continue
        if tool == "llm_wiki_projects":
            try:
                observations.append(
                    "llm_wiki_projects:\n"
                    + json.dumps(call_llm_wiki_api("/projects"), ensure_ascii=True, indent=2)[:12000]
                )
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_projects: failed: {exc}")
            continue
        if tool == "llm_wiki_list_files":
            try:
                project_id = quote(llm_wiki_project_id(), safe="")
                root = str(call.get("root") or "wiki")
                recursive = "true" if call.get("recursive", True) else "false"
                max_files = max(1, min(int(call.get("maxFiles") or 200), 10000))
                payload = call_llm_wiki_api(
                    f"/projects/{project_id}/files?root={quote(root)}&recursive={recursive}&maxFiles={max_files}"
                )
                observations.append("llm_wiki_list_files:\n" + json.dumps(payload, ensure_ascii=True, indent=2)[:12000])
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_list_files: failed: {exc}")
            continue
        if tool == "llm_wiki_read_file":
            try:
                project_id = quote(llm_wiki_project_id(), safe="")
                target = str(call.get("path") or "").strip()
                if not target:
                    observations.append("llm_wiki_read_file: path is required.")
                    continue
                payload = call_llm_wiki_api(f"/projects/{project_id}/files/content?path={quote(target)}")
                if isinstance(payload, dict):
                    content = payload.get("content") or payload.get("text") or payload.get("body") or payload
                else:
                    content = payload
                observations.append(f"llm_wiki_read_file: {target}\n{excerpt_text(str(content or ''), 12000)}")
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_read_file: failed: {exc}")
            continue
        if tool == "llm_wiki_search":
            try:
                project_id = quote(llm_wiki_project_id(), safe="")
                query = str(call.get("query") or call.get("path") or "").strip()
                if not query:
                    observations.append("llm_wiki_search: query is required.")
                    continue
                payload = call_llm_wiki_api(
                    f"/projects/{project_id}/search",
                    method="POST",
                    payload={
                        "query": query,
                        "topK": max(1, min(int(call.get("topK") or 8), 50)),
                        "includeContent": bool(call.get("includeContent", False)),
                    },
                )
                observations.append("llm_wiki_search:\n" + json.dumps(payload, ensure_ascii=True, indent=2)[:12000])
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_search: failed: {exc}")
            continue
        if tool == "llm_wiki_graph":
            try:
                project_id = quote(llm_wiki_project_id(), safe="")
                params = []
                query = str(call.get("query") or "").strip()
                node_type = str(call.get("nodeType") or "").strip()
                if query:
                    params.append(f"q={quote(query)}")
                if node_type:
                    params.append(f"nodeType={quote(node_type)}")
                params.append(f"limit={max(1, min(int(call.get('limit') or 50), 500))}")
                payload = call_llm_wiki_api(f"/projects/{project_id}/graph?{'&'.join(params)}")
                observations.append("llm_wiki_graph:\n" + json.dumps(payload, ensure_ascii=True, indent=2)[:12000])
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_graph: failed: {exc}")
            continue
        if tool == "llm_wiki_rescan":
            try:
                project_id = quote(llm_wiki_project_id(), safe="")
                payload = call_llm_wiki_api(f"/projects/{project_id}/sources/rescan", method="POST", payload={})
                observations.append("llm_wiki_rescan:\n" + json.dumps(payload, ensure_ascii=True, indent=2)[:8000])
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
                observations.append(f"llm_wiki_rescan: failed: {exc}")
            continue
        if tool == "read_file":
            target_path = resolve_coding_target_path(str(call.get("path") or ""))
            if target_path is None:
                observations.append(f"read_file: refused path outside repository: {call.get('path') or '[missing]'}")
                continue
            if target_path.is_dir():
                observations.append(
                    "read_file: path is a directory; use list_files instead: "
                    + format_repo_relative_or_absolute(target_path)
                )
                continue
            content = read_file(target_path)
            if content is None:
                observations.append(f"read_file: missing or unreadable: {format_repo_relative_or_absolute(target_path)}")
                continue
            excerpt = excerpt_text(content, 8000)
            observations.append(
                f"read_file: {format_repo_relative_or_absolute(target_path)}\n{excerpt}"
            )
            continue
        if tool == "list_files":
            target_path = resolve_coding_target_path(str(call.get("path") or ""))
            if target_path is None or not target_path.exists() or not target_path.is_dir():
                observations.append(f"list_files: directory not found: {call.get('path') or '[missing]'}")
                continue
            files = sorted(path for path in target_path.rglob("*") if path.is_file())
            lines = [format_repo_relative_or_absolute(path) for path in files[:120]]
            if len(files) > len(lines):
                lines.append(f"[truncated: {len(files) - len(lines)} more file(s)]")
            observations.append(
                "list_files: "
                + format_repo_relative_or_absolute(target_path)
                + "\n"
                + ("\n".join(lines) if lines else "[empty]")
            )
            continue
        if tool == "search_repo":
            query = str(call.get("query") or call.get("path") or "").strip()
            if not query:
                observations.append("search_repo: query is required.")
                continue
            root_path = resolve_coding_target_path(str(call.get("path") or "")) or REPO_ROOT
            if not root_path.exists():
                observations.append(f"search_repo: root not found: {call.get('path') or '[repository]'}")
                continue
            matches: list[str] = []
            lower_query = query.lower()
            skip_parts = {".git", "node_modules", "__pycache__", ".venv"}
            for path in root_path.rglob("*") if root_path.is_dir() else [root_path]:
                if len(matches) >= 40:
                    break
                if any(part in skip_parts for part in path.parts):
                    continue
                if not path.is_file():
                    continue
                relative = format_repo_relative_or_absolute(path)
                if lower_query in path.name.lower() or lower_query in relative.lower():
                    matches.append(f"{relative}: filename")
                    continue
                try:
                    content = path.read_text(encoding="utf-8", errors="ignore")
                except OSError:
                    continue
                for line_number, line in enumerate(content.splitlines(), start=1):
                    if lower_query in line.lower():
                        matches.append(f"{relative}:{line_number}: {line.strip()[:240]}")
                        break
            observations.append(
                f"search_repo: {query}\n"
                + ("\n".join(matches) if matches else "[no matches]")
            )
            continue
        if tool == "sync_graph_node":
            if config is None:
                message = f"Ignored {tool} because runtime config is unavailable."
                print(f"WARNING: {message}")
                observations.append(f"{tool}: {message}")
                continue
            target_path = resolve_coding_target_path(str(call.get("path") or ""))
            if target_path is None and synthesis_path is not None:
                target_path = synthesis_path.resolve()

            page_path: Path | None = None
            if target_path is not None and target_path.exists():
                source_content = read_file(target_path) or synthesis_content
                semantic_problems = semantic_publish_problems(config, target_path, source_content)
                if semantic_problems:
                    message = "Bee_Agent publish blocked by semantic validation: " + "; ".join(semantic_problems)
                    print(f"WARNING: {message}")
                    observations.append(f"{tool}: {message}")
                else:
                    is_synthesis = is_relative_to(target_path, config.synthesis_dir)
                    is_llm_wiki_page = is_relative_to(target_path, config.llm_wiki_project_root / "wiki")
                    if is_llm_wiki_page:
                        slug = publish_llm_wiki_page_set(config, target_path, source_content)
                    elif is_synthesis:
                        clean_content = normalize_synthesis_frontmatter(remove_interview_evidence_section(source_content))
                        if clean_content != source_content and write_output:
                            save_text(target_path, clean_content)
                        slug = sync_synthesis_file_to_db(config, target_path, clean_content)
                    else:
                        slug = None
                    cache_key = f"{format_repo_relative_or_absolute(target_path)}:{target_path.stat().st_mtime_ns if target_path.exists() else 0}"
                    cached_page = build_cache.get(cache_key) if build_cache is not None else None
                    if slug and cached_page is not None and cached_page.exists():
                        page_path = cached_page
                        expected_page_path = page_path
                        observations.append(
                            "sync_graph_node: reused previously built page for unchanged source: "
                            + format_repo_relative_or_absolute(page_path)
                        )
                        generated_content = read_file(page_path)
                        if generated_content is not None:
                            observations.append(built_page_observation(page_path, generated_content))
                    elif slug and (not write_output or build_knowledge_pages(config)):
                        page_path = config.website_dir / "knowledge" / slug / "index.html"
                        expected_page_path = page_path
                        if build_cache is not None:
                            build_cache[cache_key] = page_path
                        observations.append(
                            "sync_graph_node: synced "
                            + format_repo_relative_or_absolute(target_path)
                            + " to knowledge_items and ran build-pages; generated page: "
                            + format_repo_relative_or_absolute(page_path)
                        )
                        generated_content = read_file(page_path)
                        if generated_content is None:
                            observations.append(
                                "sync_graph_node: generated page is missing or unreadable after build: "
                                + format_repo_relative_or_absolute(page_path)
                            )
                        else:
                            observations.append(built_page_observation(page_path, generated_content))
                    elif slug:
                        observations.append("sync_graph_node: synced knowledge item but build-pages failed.")
                    else:
                        observations.append(
                            "sync_graph_node: could not sync "
                            + format_repo_relative_or_absolute(target_path)
                        )

            if page_path is not None:
                message = f"Bee_Agent generated page through build-pages: {format_repo_relative_or_absolute(page_path)}"
                print(f"-> {message}")
                observations.append(f"{tool}: {message}")
                written_paths.append(page_path)
            else:
                message = f"Bee_Agent could not sync/build graph node: {call.get('path') or '[current source]'}"
                print(f"WARNING: {message}")
                observations.append(f"{tool}: {message}")
            continue
        if tool == "verify_page":
            if config is None:
                message = "Ignored verify_page because runtime config is unavailable."
                print(f"WARNING: {message}")
                observations.append(f"verify_page: {message}")
                continue
            target_path = resolve_coding_target_path(str(call.get("path") or ""))
            slug = str(call.get("slug") or "")
            if expected_page_path is not None:
                target_path = expected_page_path
            elif target_path is None and slug:
                target_path = config.website_dir / "knowledge" / slug / "index.html"
            if target_path is not None:
                observations.append(f"verify_page: queued {format_repo_relative_or_absolute(target_path)} for verification.")
                written_paths.append(target_path)
            else:
                message = "Bee_Agent verify_page had no usable path or slug."
                print(f"WARNING: {message}")
                observations.append(f"verify_page: {message}")
            continue
        if tool == "edit_file":
            target_path = resolve_coding_target_path(str(call.get("path") or ""))
            if target_path is None:
                message = f"Refused edit_file outside repo: {call.get('path') or '[missing]'}"
                print(f"WARNING: {message}")
                observations.append(f"edit_file: {message}")
                continue
            if config is not None and is_relative_to(target_path, config.website_dir):
                message = "Refused edit_file inside apps/website; Bee may repair source markdown, not layout/build files."
                print(f"WARNING: {message}")
                observations.append(f"edit_file: {message}")
                continue
            current = read_file(target_path)
            if current is None:
                message = f"edit_file target missing or unreadable: {format_repo_relative_or_absolute(target_path)}"
                print(f"WARNING: {message}")
                observations.append(f"edit_file: {message}")
                continue
            updated, edit_error = apply_draft_line_edits(current, call.get("edits"))
            if updated is None:
                message = f"edit_file failed for {format_repo_relative_or_absolute(target_path)}: {edit_error}"
                print(f"WARNING: {message}")
                observations.append(f"edit_file: {message}")
                continue
            if write_output and updated != current:
                save_text(target_path, updated)
                written_paths.append(target_path)
                print(f"-> Bee_Agent edited: {target_path}")
                observations.append(f"edit_file: updated {format_repo_relative_or_absolute(target_path)}")
            else:
                observations.append(f"edit_file: no content change for {format_repo_relative_or_absolute(target_path)}")
            continue
        if tool != "write_file":
            message = f"Ignored unknown Coding Agent tool: {tool}"
            print(f"WARNING: {message}")
            observations.append(message)
            continue

        target_path = resolve_coding_target_path(str(call["path"]))
        if target_path is None:
            message = f"Refused write_file outside repo: {call['path']}"
            print(f"WARNING: {message}")
            observations.append(f"write_file: {message}")
            continue

        obsolete_content_root = config.website_dir / "knowledge-content" if config is not None else None
        if obsolete_content_root is not None and is_relative_to(target_path, obsolete_content_root):
            message = "Refused obsolete knowledge-content path; Bee must repair source markdown and use sync_graph_node."
            print(f"WARNING: {message}")
            observations.append(f"write_file: {message}")
            continue

        if config is not None and is_relative_to(target_path, config.website_dir):
            message = "Refused write_file inside apps/website; Bee must let build-pages own generated layout."
            print(f"WARNING: {message}")
            observations.append(f"write_file: {message}")
            continue

        if write_output:
            save_text(target_path, str(call["content"]))
            print(f"-> Coding Agent wrote: {target_path}")
            observations.append(f"write_file: wrote {format_repo_relative_or_absolute(target_path)}")
        written_paths.append(target_path)
    return written_paths, observations


def format_repo_relative_or_absolute(path: Path) -> str:
    try:
        return format_repo_relative(path)
    except ValueError:
        return str(path)


def verify_coding_agent_outputs(paths: list[Path]) -> list[str]:
    checks: list[str] = []
    for path in paths:
        if path.exists():
            checks.append(f"PASS exists: {format_repo_relative_or_absolute(path)}")
            content = read_file(path)
            if content is not None:
                checks.append(f"PASS readable: {format_repo_relative_or_absolute(path)} ({len(content)} chars)")
                if path.name == "index.html" and "apps/website/knowledge" in path.as_posix().replace("\\", "/"):
                    checks.extend(verify_generated_page_semantics(path, content))
            else:
                checks.append(f"FAIL unreadable: {format_repo_relative_or_absolute(path)}")
        else:
            checks.append(f"FAIL missing: {format_repo_relative_or_absolute(path)}")
    return checks


def built_page_observation(path: Path, content: str) -> str:
    title_match = re.search(r"<h1[^>]*>(.*?)</h1>", content, re.IGNORECASE | re.DOTALL)
    title = re.sub(r"<[^>]+>", " ", title_match.group(1)).strip() if title_match else "[missing]"
    source_match = re.search(r"(?:Source</strong>\s*[|:]\s*|source_path[\"']?\s*[:=]\s*[\"']?)([^<\"'\n]+)", content, re.IGNORECASE)
    source = source_match.group(1).strip() if source_match else "[missing]"
    headings = [
        re.sub(r"<[^>]+>", " ", match.group(2)).strip()
        for match in re.finditer(r"<h([23])\b[^>]*>(.*?)</h\1>", content, re.IGNORECASE | re.DOTALL)
    ][:12]
    toc_links = len(re.findall(r'href=["\']#[^"\']+["\']', content, re.IGNORECASE))
    has_table = "<table" in content.lower()
    has_callout = any(marker in content.lower() for marker in ("blockquote", "callout", "highlight", "important", "note", "risk"))
    article_match = re.search(r'<article class="prose">\s*(.*?)\s*</article>', content, re.IGNORECASE | re.DOTALL)
    article_text = re.sub(r"<[^>]+>", " ", article_match.group(1)).strip() if article_match else re.sub(r"<[^>]+>", " ", content)
    article_text = re.sub(r"\s+", " ", article_text).strip()
    checks = verify_generated_page_semantics(path, content)
    failures = [check for check in checks if check.startswith("FAIL")][:8]
    return (
        f"read_built_page: {format_repo_relative_or_absolute(path)}\n"
        f"title: {title}\n"
        f"source: {source}\n"
        f"headings: {json.dumps(headings, ensure_ascii=True)}\n"
        f"toc_links: {toc_links}\n"
        f"has_table: {'yes' if has_table else 'no'}\n"
        f"has_callout: {'yes' if has_callout else 'no'}\n"
        f"verification_failures: {json.dumps(failures, ensure_ascii=True)}\n"
        f"article_excerpt: {excerpt_text(article_text, 1800)}"
    )


def verify_generated_page_semantics(path: Path, content: str) -> list[str]:
    checks: list[str] = []
    relative = format_repo_relative_or_absolute(path)
    checks.extend(verify_page_css_coverage(path, content))
    checks.extend(verify_page_shell_contract(path, content))
    checks.extend(verify_page_quality_contract(path, content))
    checks.extend(verify_managed_rail_contract(path, content))
    mojibake_markers = ["Ã", "Â", "â€", "â€”", "â€œ", "â€\x9d", "âŒ"]
    if any(marker in content for marker in mojibake_markers):
        checks.append(f"FAIL mojibake encoding artifacts: {relative}")
    else:
        checks.append(f"PASS no mojibake artifacts: {relative}")
    if re.search(r'https?://(?:fonts\.googleapis|fonts\.gstatic|cdn\.|unpkg\.|jsdelivr\.)', content, re.IGNORECASE):
        checks.append(f"FAIL external visual dependency: {relative}")
    else:
        checks.append(f"PASS no external visual dependency: {relative}")
    if re.search(r'href=["\'][^"\']*workspace/', content, re.IGNORECASE):
        checks.append(f"FAIL browser link points into workspace filesystem: {relative}")
    else:
        checks.append(f"PASS no workspace filesystem links: {relative}")
    if 'href="/styles.css"' in content:
        checks.append(f"PASS shell stylesheet path: {relative}")
    else:
        checks.append(f"FAIL shell stylesheet path must be /styles.css: {relative}")
    if 'src="/theme.js"' in content:
        checks.append(f"PASS shell theme script path: {relative}")
    else:
        checks.append(f"FAIL shell theme script missing or not absolute: {relative}")
    if 'class="brand"' in content and 'class="wiki' in content and 'class="wiki__main"' in content:
        checks.append(f"PASS shell layout classes: {relative}")
    else:
        checks.append(f"FAIL shell layout must use existing brand/wiki/wiki__main classes: {relative}")
    if "knowledge-page__" in content or "topbar__" in content:
        checks.append(f"FAIL invented shell classes without stylesheet support: {relative}")

    title_match = re.search(r"<h1[^>]*>(.*?)</h1>", content, re.IGNORECASE | re.DOTALL)
    title = re.sub(r"<[^>]+>", "", title_match.group(1)).strip() if title_match else ""
    if title and slugify(title) != "untitled":
        checks.append(f"PASS semantic title: {relative}")
    else:
        checks.append(f"FAIL semantic title missing: {relative}")

    article_match = re.search(r'<article class="prose">\s*(.*?)\s*</article>', content, re.IGNORECASE | re.DOTALL)
    article_text = re.sub(r"<[^>]+>", " ", article_match.group(1)).strip() if article_match else ""
    if len(re.sub(r"\s+", " ", article_text)) >= 120:
        checks.append(f"PASS semantic body: {relative}")
    else:
        checks.append(f"FAIL semantic body too short: {relative}")

    if "Source</strong>" in content or "source_path" in content or "wiki__meta" in content:
        checks.append(f"PASS semantic source metadata: {relative}")
    else:
        checks.append(f"FAIL semantic source metadata missing: {relative}")
    return checks


def verify_managed_rail_contract(path: Path, content: str) -> list[str]:
    relative = format_repo_relative_or_absolute(path)
    if "<!-- HIVE:BEE_PAGE -->" not in content:
        return []
    markers = (
        "<!-- HIVE:LIBRARY:START -->",
        "<!-- HIVE:LIBRARY:END -->",
        "<!-- HIVE:TOC:START -->",
        "<!-- HIVE:TOC:END -->",
    )
    if any(content.count(marker) != 1 for marker in markers):
        return [f"FAIL managed rail markers must appear exactly once: {relative}"]
    for marker in markers:
        prefix = content[:content.index(marker)]
        tokens = re.findall(r"</?aside\b[^>]*>", prefix, re.IGNORECASE)
        depth = sum(-1 if token.lstrip().startswith("</") else 1 for token in tokens)
        if depth != 0:
            return [f"FAIL managed rail marker nested inside aside: {relative}"]
    return [f"PASS managed rail markers are top-level layout children: {relative}"]


def verify_page_shell_contract(path: Path, content: str) -> list[str]:
    relative = format_repo_relative_or_absolute(path)
    required_fragments = {
        "doctype": "<!doctype html",
        "viewport": 'name="viewport"',
        "reading progress": 'class="reading-progress"',
        "topbar": 'class="topbar"',
        "brand": 'class="brand"',
        "nav": 'class="nav"',
        "actions": 'class="actions"',
        "theme toggle": 'class="theme-toggle"',
        "wiki shell": 'class="wiki"',
        "left rail": 'class="wiki__left"',
        "main content": 'class="wiki__main"',
        "right rail": 'class="wiki__right"',
        "summary block": 'class="exec-summary"',
        "prose": 'class="prose"',
        "toc": 'class="toc"',
        "fab": 'class="fab"',
        "stylesheet": 'href="/styles.css"',
        "theme script": 'src="/theme.js"',
    }
    missing = [name for name, fragment in required_fragments.items() if fragment.lower() not in content.lower()]
    if missing:
        return [f"FAIL page shell missing required parts for {relative}: {', '.join(missing)}"]
    return [f"PASS page shell contract: {relative}"]


def verify_page_quality_contract(path: Path, content: str) -> list[str]:
    relative = format_repo_relative_or_absolute(path)
    checks: list[str] = []
    lower = content.lower()
    has_highlight = any(
        marker in lower
        for marker in (
            "exec-summary",
            "callout",
            "highlight",
            "key takeaway",
            "main takeaway",
            "risk",
            "warning",
        )
    )
    checks.append(
        f"PASS page highlight block: {relative}"
        if has_highlight
        else f"FAIL page needs a highlight/callout block: {relative}"
    )

    toc_match = re.search(r'class=["\'][^"\']*\btoc\b[^"\']*["\'](.*?)</(?:aside|div|nav)>', content, re.IGNORECASE | re.DOTALL)
    toc_links = re.findall(r'href=["\']#[^"\']+["\']', toc_match.group(1) if toc_match else "", re.IGNORECASE)
    checks.append(
        f"PASS usable toc links: {relative}"
        if len(toc_links) >= 2
        else f"FAIL toc needs at least two section links: {relative}"
    )

    plain_text = re.sub(r"<[^>]+>", " ", content).lower()
    table_signals = [
        "stage",
        "state",
        "parameter",
        "category",
        "type",
        "pros",
        "cons",
        "tradeoff",
        "comparison",
        "matrix",
        "dimension",
        "trigger",
        "condition",
    ]
    needs_table = sum(1 for signal in table_signals if signal in plain_text) >= 2
    has_table = "<table" in lower and "</table>" in lower
    if needs_table and not has_table:
        checks.append(f"FAIL page needs a table for structured comparative content: {relative}")
    elif has_table:
        checks.append(f"PASS table used for structured content: {relative}")
    else:
        checks.append(f"PASS table not required by content signals: {relative}")

    if 'class="hero' in lower or "hero-" in lower:
        checks.append(f"FAIL knowledge page uses marketing hero layout: {relative}")
    else:
        checks.append(f"PASS no marketing hero layout: {relative}")
    return checks


def verify_page_css_coverage(path: Path, content: str) -> list[str]:
    relative = format_repo_relative_or_absolute(path)
    css_sources: list[str] = []
    website_css = REPO_ROOT / "apps" / "website" / "styles.css"
    css_sources.append(read_file(website_css) or "")
    css_sources.extend(
        match.group(1)
        for match in re.finditer(r"<style[^>]*>(.*?)</style>", content, re.IGNORECASE | re.DOTALL)
    )
    css_text = "\n".join(css_sources)

    class_names: set[str] = set()
    for match in re.finditer(r'\bclass=(["\'])(.*?)\1', content, re.IGNORECASE | re.DOTALL):
        for class_name in re.split(r"\s+", match.group(2).strip()):
            if class_name:
                class_names.add(class_name)

    missing = []
    for class_name in sorted(class_names):
        selector = re.compile(rf"(?<![A-Za-z0-9_-])\.{re.escape(class_name)}(?![A-Za-z0-9_-])")
        if not selector.search(css_text):
            missing.append(class_name)

    if missing:
        preview = ", ".join(missing[:16])
        suffix = f" (+{len(missing) - 16} more)" if len(missing) > 16 else ""
        return [f"FAIL css coverage missing selectors for {relative}: {preview}{suffix}"]
    return [f"PASS css coverage: {relative}"]


def semantic_publish_problems(config: RunnerConfig, source_path: Path, source_content: str) -> list[str]:
    problems: list[str] = []
    data, body = parse_synthesis_frontmatter(source_content)
    normalized_body = derive_wiki_page_body(body)
    title = derive_wiki_page_title(
        str(data.get("title") or data.get("name") or ""),
        body,
        source_path.stem,
    )
    if not title.strip() or slugify(title) == "untitled":
        problems.append("missing semantic title")
    if len(normalized_body.strip()) < 120:
        problems.append("body is too short for a useful knowledge page")
    if not first_summary(normalized_body):
        problems.append("missing derivable summary")

    tags = data.get("tags")
    if "tags" in data and not isinstance(tags, list):
        problems.append("tags frontmatter must be an array")

    wiki_root = config.llm_wiki_project_root / "wiki"
    if is_relative_to(source_path, wiki_root):
        for field in ("related",):
            references = data.get(field)
            if references is None:
                continue
            if not isinstance(references, list):
                problems.append(f"{field} frontmatter must be an array")
                continue
            for reference in references:
                if find_llm_wiki_page_by_reference(config, str(reference)) is None:
                    problems.append(f"stale {field} reference: {reference}")

        for reference in extract_wiki_links(normalized_body):
            if find_llm_wiki_page_by_reference(config, reference) is None:
                problems.append(f"unresolved wikilink: {reference}")
    return problems


def render_coding_agent_report(
    synthesis_path: Path,
    *,
    changed_paths: list[Path],
    verification_checks: list[str],
    auto_published_page: Path | None,
    used_fallback: bool,
    diagnostics: list[str] | None = None,
) -> str:
    changed_lines = "\n".join(f"- {format_repo_relative_or_absolute(path)}" for path in changed_paths) or "- [No files changed]"
    verification_lines = "\n".join(f"- {check}" for check in verification_checks) or "- [No verification checks recorded]"
    diagnostic_lines = "\n".join(f"- {entry}" for entry in (diagnostics or [])) or "- [No diagnostics recorded]"
    if any("budget limit" in entry.lower() or "hard turn limit" in entry.lower() for entry in (diagnostics or [])):
        result = "PARTIAL_BUDGET_LIMIT"
    else:
        result = "COMPLETE" if verification_checks and all(not check.startswith("FAIL") for check in verification_checks) else "PARTIAL"
    publish_line = format_repo_relative_or_absolute(auto_published_page) if auto_published_page else "[none]"

    return (
        "# Coding Agent Execution Report\n\n"
        f"## Input\n\n"
        f"- Synthesis: {format_repo_relative_or_absolute(synthesis_path)}\n"
        f"- Used fallback publish path: {'yes' if used_fallback else 'no'}\n"
        f"- Bee-published page: {publish_line}\n\n"
        f"## Changed Files\n\n"
        f"{changed_lines}\n\n"
        f"## Verification\n\n"
        f"{verification_lines}\n\n"
        f"## Diagnostics\n\n"
        f"{diagnostic_lines}\n\n"
        f"## Result\n\n"
        f"- Status: {result}\n"
    )


def coding_agent_report_path(config: RunnerConfig, synthesis_path: Path) -> Path:
    return config.reports_dir / f"coding_report_{synthesis_path.name}"


def coding_agent_state_path(config: RunnerConfig, synthesis_path: Path) -> Path:
    return config.reports_dir / f"_coding_agent_state_{synthesis_path.stem}.json"


def find_published_knowledge_page(config: RunnerConfig, paths: list[Path]) -> Path | None:
    knowledge_root = config.website_dir / "knowledge"
    for path in paths:
        if is_relative_to(path, knowledge_root) and path.name == "index.html":
            return path
    return None


def expected_published_page_for_source(config: RunnerConfig, source_path: Path) -> Path | None:
    content = read_file(source_path)
    if not content:
        return None
    try:
        if is_relative_to(source_path, config.llm_wiki_project_root / "wiki"):
            page = load_llm_wiki_page(source_path)
            slug = str(page.get("slug") or "").strip()
        else:
            data, body = parse_synthesis_frontmatter(content)
            title = str(data.get("name") or data.get("title") or first_heading(body, source_path.stem))
            slug = slugify(title)
    except (FileNotFoundError, ValueError, OSError):
        return None
    if not slug:
        return None
    page_path = config.website_dir / "knowledge" / slug / "index.html"
    return page_path if page_path.exists() else None


def generated_page_is_reusable(config: RunnerConfig, node: dict[str, object]) -> bool:
    if str(node.get("id") or "") == "1":
        return False
    raw_path = resolve_coding_target_path(str(node.get("path") or ""))
    if raw_path is None or not raw_path.exists():
        return False
    slug = str(node.get("slug") or "").strip()
    if not slug:
        return False
    page_path = config.website_dir / "knowledge" / slug / "index.html"
    page_content = read_file(page_path)
    if not page_content:
        return False
    title = str(node.get("title") or "").strip()
    title_signal = re.escape(title) if title else ""
    has_signal = slug in page_content or (bool(title_signal) and re.search(title_signal, page_content, flags=re.IGNORECASE) is not None)
    if not has_signal:
        return False
    source_content = read_file(raw_path) or ""
    return not semantic_publish_problems(config, raw_path, source_content)


def write_coding_agent_state(state_path: Path, payload: dict[str, object]) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(
        json.dumps(payload, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )


def delete_coding_agent_state(state_path: Path) -> None:
    try:
        state_path.unlink()
    except FileNotFoundError:
        return


def parse_coding_agent_status(agent_output: str) -> str | None:
    match = re.search(r"(?mi)^\s*\**\s*STATUS:\s*(COMPLETE|CONTINUE)\s*\**\s*$", agent_output)
    if match:
        return match.group(1).upper()
    return None


def summarize_coding_turn(
    turn: int,
    *,
    tool_calls: list[dict[str, str]],
    written_paths: list[Path],
    verification_checks: list[str],
    auto_published_page: Path | None,
) -> str:
    tool_lines = "\n".join(
        (
            f"- write_file {call['path']} ({len(call.get('content', ''))} chars)"
            if call["tool"] == "write_file"
            else f"- {call['tool']} {call.get('path', '')}".rstrip()
        )
        for call in tool_calls
    ) or "- [No tool calls]"
    write_lines = "\n".join(f"- {format_repo_relative_or_absolute(path)}" for path in written_paths) or "- [No files written]"
    verification_lines = "\n".join(f"- {check}" for check in verification_checks) or "- [No verification checks]"
    publish_line = format_repo_relative_or_absolute(auto_published_page) if auto_published_page else "[none]"
    return (
        f"## Turn {turn} Observation\n"
        f"Tool calls:\n{tool_lines}\n"
        f"Applied writes:\n{write_lines}\n"
        f"Bee-published page: {publish_line}\n"
        f"Verification:\n{verification_lines}\n"
    )


def coding_agent_observation_paths(config: RunnerConfig, synthesis_path: Path) -> list[Path]:
    paths = [
        synthesis_path,
        config.website_dir / "index.html",
        config.website_dir / "styles.css",
        config.website_dir / "app.js",
        config.website_dir / "server.mjs",
        config.website_dir / "build-pages.mjs",
    ]
    llm_wiki_page = find_llm_wiki_page_for_synthesis(config, synthesis_path, read_file(synthesis_path) or "")
    if llm_wiki_page is not None:
        paths.append(llm_wiki_page)
    knowledge_root = config.website_dir / "knowledge"
    if knowledge_root.exists():
        for path in sorted(knowledge_root.rglob("index.html"))[:5]:
            paths.append(path)
    return paths


def parse_synthesis_frontmatter(text: str) -> tuple[dict[str, object], str]:
    raw, body = extract_frontmatter_block(text)
    if raw is None:
        return {}, text

    data: dict[str, object] = {}
    current_key = ""
    for line in raw.splitlines():
        if not line.strip():
            continue
        if line.startswith("  - ") and current_key:
            current_value = data.setdefault(current_key, [])
            if isinstance(current_value, list):
                current_value.append(line[4:].strip().strip('"').strip("'"))
            continue
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip()
        current_key = key
        if not value:
            data[key] = []
        elif value.startswith("[") and value.endswith("]"):
            data[key] = [item.strip().strip('"').strip("'") for item in value[1:-1].split(",") if item.strip()]
        else:
            data[key] = value.strip('"').strip("'")
    return data, body.strip()


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug or "untitled"


def second_top_heading(body: str) -> str:
    headings = [line[2:].strip() for line in body.splitlines() if line.startswith("# ")]
    return headings[1] if len(headings) > 1 else ""


def normalize_source_title(value: str) -> str:
    return re.sub(r"^Analysis:\s*", "", str(value or ""), flags=re.IGNORECASE).strip()


def derive_wiki_page_title(frontmatter_title: str | None, body: str, fallback: str) -> str:
    title = str(frontmatter_title or "").strip()
    if re.match(r"^Source:\s+\d{4}-\d{2}-\d{2}-.+\.md$", title, flags=re.IGNORECASE):
        next_heading = second_top_heading(body)
        if next_heading:
            return normalize_source_title(next_heading)
    return normalize_source_title(title or first_heading(body, fallback))


def derive_wiki_page_body(body: str) -> str:
    lines = body.splitlines()
    if lines and lines[0].startswith("# Source:"):
        for index, line in enumerate(lines[1:], start=1):
            if line.startswith("# "):
                return "\n".join(lines[index:]).strip()
    return body.strip()


def extract_wiki_links(markdown: str) -> list[str]:
    return sorted({match.strip() for match in re.findall(r"\[\[([^[\]]+)\]\]", str(markdown or "")) if match.strip()})


def json_array_value(value: object) -> str:
    if not isinstance(value, list):
        return "[]"
    return json.dumps([str(item) for item in value if str(item).strip()])


def env_int(name: str, default: int, *, minimum: int = 1, maximum: int | None = None) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError:
        value = default
    value = max(minimum, value)
    if maximum is not None:
        value = min(value, maximum)
    return value


def first_heading(body: str, fallback: str) -> str:
    match = re.search(r"(?m)^#\s+(.+?)\s*$", body)
    return match.group(1).strip() if match else fallback


def first_summary(body: str) -> str:
    in_code = False
    for line in body.splitlines():
        clean = line.strip()
        if clean.startswith("```"):
            in_code = not in_code
            continue
        if in_code or not clean or clean.startswith("#") or clean.startswith("-") or clean.startswith("<!--"):
            continue
        if clean.startswith("> [!"):
            continue
        if clean.startswith(">"):
            clean = clean.lstrip(">").strip()
        if len(clean) > 24:
            return re.sub(r"[*`]", "", clean)[:240]
    return ""


def ensure_knowledge_item_relation_columns(cursor: object) -> None:
    cursor.execute("show columns from knowledge_items")
    columns = {str(row[0]) for row in cursor.fetchall()}
    additions = [
        ("related_json", "alter table knowledge_items add column related_json json null after tags_json"),
        ("wikilinks_json", "alter table knowledge_items add column wikilinks_json json null after related_json"),
        ("sources_json", "alter table knowledge_items add column sources_json json null after wikilinks_json"),
    ]
    for name, sql in additions:
        if name not in columns:
            cursor.execute(sql)
            columns.add(name)


def sync_knowledge_item_to_db(item: dict[str, object]) -> str:
    title = str(item.get("title") or "untitled")
    slug = str(item.get("slug") or slugify(title))
    tags = item.get("tags") if isinstance(item.get("tags"), list) else []
    source_path = str(item.get("source_path") or "")
    body = str(item.get("body") or "")
    related_json = json_array_value(item.get("related"))
    wikilinks_json = json_array_value(item.get("links"))
    sources_json = json_array_value(item.get("sources"))
    updated_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]

    with connect_mysql() as connection:
        with connection.cursor() as cursor:
            ensure_knowledge_item_relation_columns(cursor)
            cursor.execute(
                """
                insert into knowledge_items
                  (slug, title, type, project, chip, status, tags_json, related_json, wikilinks_json, sources_json, summary, body, source_path, updated_at)
                values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                on duplicate key update
                  slug = values(slug),
                  title = values(title),
                  type = values(type),
                  project = values(project),
                  chip = values(chip),
                  status = values(status),
                  tags_json = values(tags_json),
                  related_json = values(related_json),
                  wikilinks_json = values(wikilinks_json),
                  sources_json = values(sources_json),
                  summary = values(summary),
                  body = values(body),
                  source_path = values(source_path),
                  updated_at = values(updated_at)
                """,
                (
                    slug,
                    title,
                    str(item.get("type") or "note"),
                    str(item.get("project") or ""),
                    str(item.get("chip") or ""),
                    str(item.get("status") or "draft"),
                    json.dumps(tags),
                    related_json,
                    wikilinks_json,
                    sources_json,
                    str(item.get("summary") or first_summary(body)),
                    body,
                    source_path,
                    updated_at,
                ),
            )
            cursor.execute(
                "update knowledge_items set source_path = %s where slug = %s",
                (source_path, slug),
            )
        connection.commit()
    return slug


def sync_synthesis_file_to_db(config: RunnerConfig, synthesis_path: Path, content: str) -> str:
    data, body = parse_synthesis_frontmatter(content)
    title = str(data.get("name") or first_heading(body, synthesis_path.stem))
    return sync_knowledge_item_to_db(
        {
            "slug": slugify(title),
            "title": title,
            "type": str(data.get("type") or "note"),
            "project": str(data.get("project") or ""),
            "chip": str(data.get("chip") or ""),
            "status": str(data.get("status") or "draft"),
            "tags": data.get("tags") if isinstance(data.get("tags"), list) else [],
            "related": data.get("related") if isinstance(data.get("related"), list) else [],
            "sources": data.get("sources") if isinstance(data.get("sources"), list) else [],
            "summary": first_summary(body),
            "body": body,
            "links": extract_wiki_links(body),
            "source_path": format_repo_relative_or_absolute(synthesis_path),
        }
    )


def llm_wiki_markdown_roots(config: RunnerConfig) -> list[Path]:
    wiki_root = config.llm_wiki_project_root / "wiki"
    return [wiki_root / "sources", wiki_root / "concepts", wiki_root / "entities", wiki_root]


def resolve_llm_wiki_result_path(config: RunnerConfig, raw_path: str) -> Path | None:
    candidate = Path(raw_path)
    if candidate.is_absolute():
        resolved = candidate.resolve()
    else:
        resolved = (config.llm_wiki_project_root / raw_path).resolve()
    if not is_relative_to(resolved, config.llm_wiki_project_root):
        return None
    return resolved if resolved.exists() and resolved.is_file() else None


def find_llm_wiki_page_for_synthesis(config: RunnerConfig, synthesis_path: Path, synthesis_content: str) -> Path | None:
    metadata, body = parse_synthesis_frontmatter(synthesis_content)
    terms = [synthesis_path.stem]
    for key in ("name", "project", "chip"):
        value = metadata.get(key)
        if isinstance(value, str) and value.strip():
            terms.append(value.strip())

    try:
        matches, _ = search_llm_wiki(terms, limit=8)
    except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError):
        matches = []

    for match in matches:
        resolved = resolve_llm_wiki_result_path(config, match)
        if resolved:
            return resolved

    for root in llm_wiki_markdown_roots(config):
        if not root.exists():
            continue
        for path in sorted(root.rglob(synthesis_path.name)):
            if path.is_file():
                return path

    title = str(metadata.get("name") or first_heading(body, synthesis_path.stem))
    title_slug = slugify(title)
    for root in llm_wiki_markdown_roots(config):
        if not root.exists():
            continue
        for path in root.rglob("*.md"):
            if slugify(path.stem) == title_slug:
                return path
    return None


def expected_llm_wiki_source_page(config: RunnerConfig, synthesis_path: Path) -> Path:
    return config.llm_wiki_project_root / "wiki" / "sources" / synthesis_path.name


def wait_for_llm_wiki_ingest(
    config: RunnerConfig,
    synthesis_path: Path,
    synthesis_content: str,
    *,
    timeout_seconds: float = 8.0,
    poll_interval: float = 0.5,
) -> Path | None:
    deadline = time.monotonic() + timeout_seconds
    expected_page = expected_llm_wiki_source_page(config, synthesis_path)
    staged_source = hive_stage_target_path(config, synthesis_path)
    while time.monotonic() < deadline:
        if llm_wiki_generation_confirmed(staged_source, expected_page):
            return expected_page
        confirmed_page = find_llm_wiki_page_for_synthesis(config, synthesis_path, synthesis_content)
        if confirmed_page is not None and llm_wiki_generation_confirmed(staged_source, confirmed_page):
            return confirmed_page
        time.sleep(poll_interval)
    if llm_wiki_generation_confirmed(staged_source, expected_page):
        return expected_page
    confirmed_page = find_llm_wiki_page_for_synthesis(config, synthesis_path, synthesis_content)
    return confirmed_page if confirmed_page and llm_wiki_generation_confirmed(staged_source, confirmed_page) else None


def load_llm_wiki_page(absolute_path: Path) -> dict[str, object]:
    content = read_file(absolute_path)
    if content is None:
        raise FileNotFoundError(f"llm_wiki page not found: {absolute_path}")
    data, body = parse_synthesis_frontmatter(content)
    normalized_body = derive_wiki_page_body(body)
    sources = data.get("sources") if isinstance(data.get("sources"), list) else []
    links = extract_wiki_links(normalized_body)
    title = derive_wiki_page_title(
        str(data.get("title") or data.get("name") or ""),
        body,
        absolute_path.stem,
    )
    return {
        "slug": slugify(title),
        "title": title,
        "type": str(data.get("type") or "note"),
        "project": str(data.get("project") or ""),
        "chip": str(data.get("chip") or ""),
        "status": str(data.get("status") or "review"),
        "tags": data.get("tags") if isinstance(data.get("tags"), list) else [],
        "related": data.get("related") if isinstance(data.get("related"), list) else [],
        "sources": sources,
        "summary": str(data.get("summary") or first_summary(normalized_body)),
        "body": normalized_body,
        "source_path": format_repo_relative_or_absolute(absolute_path),
        "links": links,
    }


def llm_wiki_reference_candidates(reference: str) -> list[str]:
    raw = str(reference or "").strip()
    if not raw:
        return []
    target = raw.split("|", 1)[0].strip()
    label = raw.split("|", 1)[1].strip() if "|" in raw else ""
    candidates: list[str] = []
    for candidate in (target, Path(target).stem, Path(target).name, label):
        clean = str(candidate or "").strip()
        if not clean or clean in candidates:
            continue
        candidates.append(clean)
    return candidates


def resolve_llm_wiki_direct_reference(config: RunnerConfig, reference: str) -> Path | None:
    target = str(reference or "").strip()
    if not target:
        return None
    wiki_root = config.llm_wiki_project_root / "wiki"
    direct_candidates = [target]
    if not target.endswith(".md"):
        direct_candidates.append(f"{target}.md")
    for candidate in direct_candidates:
        resolved = (wiki_root / candidate).resolve()
        if is_relative_to(resolved, wiki_root) and resolved.exists() and resolved.is_file():
            return resolved
    return None


def find_llm_wiki_page_by_reference(config: RunnerConfig, reference: str) -> Path | None:
    candidates = llm_wiki_reference_candidates(reference)
    for candidate in candidates:
        resolved = resolve_llm_wiki_direct_reference(config, candidate)
        if resolved is not None:
            return resolved

    candidate_slugs = {slugify(candidate) for candidate in candidates if candidate}
    for root in llm_wiki_markdown_roots(config):
        if not root.exists():
            continue
        for path in root.rglob("*.md"):
            if slugify(path.stem) in candidate_slugs:
                return path
            content = read_file(path)
            if content is None:
                continue
            data, body = parse_synthesis_frontmatter(content)
            title = derive_wiki_page_title(str(data.get("title") or data.get("name") or ""), body, path.stem)
            if slugify(title) in candidate_slugs:
                return path
    return None


def parse_coding_agent_progress(agent_output: str, valid_ids: set[str]) -> dict[str, str]:
    progress: dict[str, str] = {}
    for match in re.finditer(r"(?mi)^\s*(?:[-*]\s*)?\**\s*(\d+)\s*:\s*(COMPLETE|REUSED|BLOCKED_WITH_REASON)?\s*\**\s*$", agent_output):
        node_id = match.group(1)
        if node_id in valid_ids:
            progress[node_id] = match.group(2).upper() if match.group(2) else ""
    return progress


TERMINAL_GRAPH_STATES = {"COMPLETE", "REUSED", "BLOCKED_WITH_REASON"}


def graph_node_is_terminal(progress: dict[str, str], node_id: object) -> bool:
    return str(progress.get(str(node_id), "")).upper() in TERMINAL_GRAPH_STATES


def get_source_graph(
    config: RunnerConfig,
    synthesis_path: Path,
    synthesis_content: str,
) -> list[dict[str, object]]:
    """Return the primary source plus every directly related/wikilinked page."""
    resolved_synthesis = synthesis_path.resolve()
    primary_path = next(
        (
            resolved_synthesis
            for root in llm_wiki_markdown_roots(config)
            if is_relative_to(resolved_synthesis, root)
        ),
        None,
    )
    if primary_path is None:
        primary_path = find_llm_wiki_page_for_synthesis(config, synthesis_path, synthesis_content)
    if primary_path is None:
        primary_path = synthesis_path if synthesis_path.exists() else None
    if primary_path is None:
        return []

    reference_index: dict[str, Path] = {}
    wiki_root = config.llm_wiki_project_root / "wiki"
    resolved_wiki_root = wiki_root.resolve()
    for root in llm_wiki_markdown_roots(config):
        if not root.exists():
            continue
        for path in root.rglob("*.md"):
            resolved = path.resolve()
            keys = {slugify(path.stem), slugify(path.name)}
            try:
                relative = resolved.relative_to(resolved_wiki_root)
            except ValueError:
                relative = None
            if relative is not None:
                keys.add(slugify(str(relative.with_suffix(""))))
                keys.add(slugify(relative.as_posix()))
            content = read_file(resolved)
            if content:
                data, body = parse_synthesis_frontmatter(content)
                title = derive_wiki_page_title(str(data.get("title") or data.get("name") or ""), body, path.stem)
                keys.add(slugify(title))
                if isinstance(data.get("source_path"), str):
                    keys.add(slugify(str(data.get("source_path"))))
            for key in keys:
                if key:
                    reference_index.setdefault(key, resolved)

    def resolve_reference(reference: str) -> Path | None:
        direct = resolve_llm_wiki_direct_reference(config, reference)
        if direct is not None:
            return direct.resolve()
        for candidate in llm_wiki_reference_candidates(reference):
            match = reference_index.get(slugify(candidate))
            if match is not None:
                return match
        return None

    primary_path = primary_path.resolve()
    ordered_paths: list[Path] = [primary_path]
    edge_sources: dict[Path, set[str]] = {primary_path: set()}

    try:
        primary_page = load_llm_wiki_page(primary_path)
    except (FileNotFoundError, ValueError):
        primary_page = {}

    direct_references = [
        ("related", primary_page.get("related", [])),
        ("wikilink", primary_page.get("links", [])),
    ]
    for relation, references in direct_references:
        if not isinstance(references, list):
            continue
        for reference in references:
            related_path = resolve_reference(str(reference))
            if related_path is None:
                continue
            resolved = related_path.resolve()
            if resolved not in edge_sources:
                ordered_paths.append(resolved)
                edge_sources[resolved] = set()
            edge_sources[resolved].add(relation)

    emergency_limit = env_int("BEE_AGENT_DIRECT_GRAPH_SAFETY_LIMIT", 96, minimum=2, maximum=512)
    truncated = len(ordered_paths) > emergency_limit
    if truncated:
        ordered_paths = ordered_paths[:emergency_limit]

    ids = {path: str(index) for index, path in enumerate(ordered_paths, start=1)}
    graph: list[dict[str, object]] = []
    for path in ordered_paths:
        try:
            page = load_llm_wiki_page(path)
            slug = str(page.get("slug") or slugify(path.stem))
            title = str(page.get("title") or path.stem)
        except (FileNotFoundError, ValueError):
            slug = slugify(path.stem)
            title = path.stem
        source_set = edge_sources.get(path, set())
        edge_type = "primary"
        if source_set == {"related", "wikilink"}:
            edge_type = "both"
        elif "related" in source_set:
            edge_type = "related"
        elif "wikilink" in source_set:
            edge_type = "wikilink"
        graph.append(
            {
                "id": ids[path],
                "path": format_repo_relative_or_absolute(path),
                "slug": slug,
                "title": title,
                "edge_type": edge_type,
                "related_ids": [
                    ids[item]
                    for item, sources in edge_sources.items()
                    if path == primary_path and item in ids and item != path and "related" in sources
                ],
                "linked_ids": [
                    ids[item]
                    for item, sources in edge_sources.items()
                    if path == primary_path and item in ids and item != path and "wikilink" in sources
                ],
                "truncated_by_safety_limit": truncated,
            }
        )
    return graph


def refresh_source_graph_progress(
    config: RunnerConfig,
    graph: list[dict[str, object]],
    progress: dict[str, str] | None = None,
) -> dict[str, str]:
    allow_new_reuse = progress is None
    refreshed = dict(progress or {})
    for node in graph:
        node_id = str(node["id"])
        if graph_node_is_terminal(refreshed, node_id):
            continue
        if allow_new_reuse and generated_page_is_reusable(config, node):
            refreshed[node_id] = "REUSED"
        else:
            refreshed.setdefault(node_id, "")
    return refreshed


def merge_source_graph_progress(
    progress: dict[str, str],
    reported: dict[str, str],
    current_node_id: str | None,
) -> dict[str, str]:
    merged = dict(progress)
    if current_node_id and reported.get(current_node_id) == "COMPLETE":
        merged[current_node_id] = "COMPLETE"
    elif current_node_id and reported.get(current_node_id) in {"REUSED", "BLOCKED_WITH_REASON"}:
        merged[current_node_id] = reported[current_node_id]
    return merged


def publish_llm_wiki_page_set(config: RunnerConfig, synthesis_path: Path, synthesis_content: str) -> str | None:
    resolved_input = synthesis_path.resolve()
    wiki_root = (config.llm_wiki_project_root / "wiki").resolve()
    primary_path = (
        resolved_input
        if is_relative_to(resolved_input, wiki_root) and resolved_input.exists()
        else find_llm_wiki_page_for_synthesis(config, synthesis_path, synthesis_content)
    )
    if primary_path is None:
        return None

    primary_page = load_llm_wiki_page(primary_path)
    primary_slug = sync_knowledge_item_to_db(primary_page)
    return primary_slug


def build_knowledge_pages(config: RunnerConfig) -> bool:
    build_script = config.website_dir / "build-pages.mjs"
    if not build_script.exists():
        print(f"WARNING: Website build script not found: {build_script}")
        return False

    result = subprocess.run(
        ["node", str(build_script)],
        cwd=config.website_dir.parent,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )
    if result.stdout.strip():
        print(result.stdout.strip())
    if result.returncode != 0:
        print(f"WARNING: Website build failed: {result.stderr.strip()}")
        return False
    return True


def fallback_publish_synthesis_to_website(config: RunnerConfig, synthesis_path: Path, synthesis_content: str, write_output: bool) -> Path | None:
    is_synthesis = is_relative_to(synthesis_path, config.synthesis_dir)
    is_llm_wiki_page = is_relative_to(synthesis_path, config.llm_wiki_project_root / "wiki")
    if not is_synthesis and not is_llm_wiki_page:
        return None

    clean_content = (
        normalize_synthesis_frontmatter(remove_interview_evidence_section(synthesis_content))
        if is_synthesis
        else synthesis_content
    )
    if is_synthesis and clean_content != synthesis_content and write_output:
        save_text(synthesis_path, clean_content)

    slug = publish_llm_wiki_page_set(config, synthesis_path, clean_content)
    if not slug and is_synthesis:
        slug = sync_synthesis_file_to_db(config, synthesis_path, clean_content)
    if not slug:
        return None
    if write_output and not build_knowledge_pages(config):
        return None

    page_path = config.website_dir / "knowledge" / slug / "index.html"
    return page_path if page_path.exists() else None


def hive_stage_target_path(config: RunnerConfig, synthesis_path: Path) -> Path:
    return config.llm_wiki_project_root / "raw" / "sources" / synthesis_path.name


def render_llm_wiki_raw_source(synthesis_path: Path, synthesis_content: str) -> str:
    data, body = parse_synthesis_frontmatter(synthesis_content)
    title = str(data.get("name") or first_heading(body, synthesis_path.stem))
    source_path = format_repo_relative_or_absolute(synthesis_path)
    trimmed_body = body.strip()
    pr_summary_marker = "<!-- PR SUMMARY (FOR THE HIVE) -->"
    if pr_summary_marker in trimmed_body:
        trimmed_body = trimmed_body.split(pr_summary_marker, 1)[0].rstrip()
    first_line = trimmed_body.splitlines()[0].strip() if trimmed_body else ""
    if first_line.startswith("# "):
        normalized_first = normalize_source_title(first_line[2:].strip())
        normalized_title = normalize_source_title(title)
        if normalized_first == normalized_title or normalized_first.endswith(f": {normalized_title}"):
            trimmed_body = "\n".join(trimmed_body.splitlines()[1:]).lstrip()
    lines = [
        f"# {title}",
        "",
        f"> Imported from accepted Hive synthesis `{source_path}`.",
    ]
    tag_values = data.get("tags") if isinstance(data.get("tags"), list) else []
    meta_bits = [f"Type: {str(data.get('type') or 'note')}"]
    if data.get("project"):
        meta_bits.append(f"Project: {str(data.get('project'))}")
    if data.get("chip"):
        meta_bits.append(f"Chip: {str(data.get('chip'))}")
    if tag_values:
        meta_bits.append("Tags: " + ", ".join(str(tag) for tag in tag_values))
    lines.append("> " + " | ".join(meta_bits))
    if trimmed_body:
        lines.extend(["", trimmed_body])
    return "\n".join(lines).strip() + "\n"


def hive_report_path(config: RunnerConfig, synthesis_path: Path) -> Path:
    return config.reports_dir / f"hive_ingestion_{synthesis_path.name}"


def hive_handoff_path(config: RunnerConfig, synthesis_path: Path) -> Path:
    return config.reports_dir / f"hive_handoff_{synthesis_path.stem}.json"


def build_hive_handoff_payload(
    synthesis_path: Path,
    synthesis_content: str,
    *,
    llm_wiki_target: Path,
    mode: str,
    status: str,
    verification: str,
) -> dict[str, object]:
    data, body = parse_synthesis_frontmatter(synthesis_content)
    title = str(data.get("name") or first_heading(body, synthesis_path.stem))
    tags = data.get("tags") if isinstance(data.get("tags"), list) else []
    source_path = format_repo_relative_or_absolute(synthesis_path)
    return {
        "version": 1,
        "published_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "tracking_id": synthesis_path.stem,
        "source_path": source_path,
        "llm_wiki_target": format_repo_relative_or_absolute(llm_wiki_target),
        "llm_wiki_mode": mode,
        "hive_status": status,
        "verification": verification,
        "item": {
            "slug": slugify(title),
            "title": title,
            "type": str(data.get("type") or "note"),
            "project": str(data.get("project") or ""),
            "chip": str(data.get("chip") or ""),
            "status": str(data.get("status") or "draft"),
            "tags": tags,
            "summary": first_summary(body),
            "body": body,
            "source_path": source_path,
        },
    }


def render_hive_ingestion_record(
    synthesis_path: Path,
    synthesis_content: str,
    *,
    llm_wiki_target: Path,
    mode: str,
    status: str,
    handoff_path: Path,
    staged_confirmed: bool,
    rescan_called: str,
    registration_confirmed: str,
    diagnostics: list[str] | None = None,
) -> str:
    data, body = parse_synthesis_frontmatter(synthesis_content)
    title = str(data.get("name") or first_heading(body, synthesis_path.stem))
    tags = data.get("tags") if isinstance(data.get("tags"), list) else []
    diagnostic_lines = "\n".join(f"- {entry}" for entry in (diagnostics or [])) or "- [No diagnostics recorded]"
    return (
        f"# Hive Ingestion Record: {title}\n\n"
        f"- Source file: `{format_repo_relative_or_absolute(synthesis_path)}`\n"
        f"- Tracking ID: `{synthesis_path.stem}`\n"
        f"- Status: `{status}`\n"
        f"- Accepted note name: `{title}`\n"
        f"- Tags: [{', '.join(str(tag) for tag in tags)}]\n"
        f"- Project: `{str(data.get('project') or 'unknown')}`\n"
        f"- Chip: `{str(data.get('chip') or 'unknown')}`\n"
        f"- llm_wiki target: `{format_repo_relative_or_absolute(llm_wiki_target)}`\n"
        f"- Ingest mode: `{mode}`\n"
        f"- Bee_Agent handoff: `{format_repo_relative_or_absolute(handoff_path)}`\n\n"
        "## Verification\n\n"
        "- Source note path confirmed: `yes`\n"
        f"- llm_wiki staging path confirmed: `{'yes' if staged_confirmed else 'no'}`\n"
        "- Accepted metadata preserved: `yes`\n"
        f"- Rescan API called: `{rescan_called}`\n"
        f"- Generated page validation confirmed: `{registration_confirmed}`\n"
        "- Handoff artifact written: `yes`\n\n"
        "## Diagnostics\n\n"
        f"{diagnostic_lines}\n\n"
        "## Remaining Risk\n\n"
        + (
            "Hive_Agent triggered llm_wiki rescan, but downstream knowledge changes still depend on the local llm_wiki runtime completing ingest.\n"
            if mode == "API-assisted"
            else "File-only staging completed. llm_wiki still requires a later rescan or manual ingest pass.\n"
        )
    )


def build_hive_tool_outputs(config: RunnerConfig, synthesis_path: Path, synthesis_content: str) -> str:
    stage_target = hive_stage_target_path(config, synthesis_path)
    data, body = parse_synthesis_frontmatter(synthesis_content)
    return (
        f"{current_time_snapshot()}\n"
        f"- read_harness_config:\n"
        f"  accepted_root: {format_repo_relative_or_absolute(config.synthesis_dir)}\n"
        f"  llm_wiki_project_root: {format_repo_relative_or_absolute(config.llm_wiki_project_root)}\n"
        f"  llm_wiki_ingest_subdir: raw/sources\n"
        f"  ingestion_report_root: {format_repo_relative_or_absolute(config.reports_dir)}\n"
        f"  bee_agent_harness: {format_repo_relative_or_absolute(config.coding_agent_dir)}\n"
        f"- current_input:\n"
        f"  source_path: {format_repo_relative_or_absolute(synthesis_path)}\n"
        f"  tracking_id: {synthesis_path.stem}\n"
        f"  title: {str(data.get('name') or first_heading(body, synthesis_path.stem))}\n"
        f"  status: {str(data.get('status') or '')}\n"
        f"  project: {str(data.get('project') or '')}\n"
        f"  chip: {str(data.get('chip') or '')}\n"
        f"- planned_outputs:\n"
        f"  staged_source: {format_repo_relative_or_absolute(stage_target)}\n"
        f"  ingestion_report: {format_repo_relative_or_absolute(hive_report_path(config, synthesis_path))}\n"
        f"  bee_handoff: {format_repo_relative_or_absolute(hive_handoff_path(config, synthesis_path))}\n"
        f"- source_excerpt:\n{excerpt_text(synthesis_content, 900)}\n"
    )


def find_llm_wiki_project_entry(config: RunnerConfig) -> dict[str, object] | None:
    payload = call_llm_wiki_api("/projects", timeout=5.0)
    projects = payload.get("projects")
    if not isinstance(projects, list):
        return None
    expected = str(config.llm_wiki_project_root.resolve()).replace("\\", "/")
    for entry in projects:
        if not isinstance(entry, dict):
            continue
        path = entry.get("path")
        if isinstance(path, str) and str(Path(path).resolve()).replace("\\", "/") == expected:
            return entry
    return None


def request_llm_wiki_rescan(config: RunnerConfig) -> bool:
    project_entry = find_llm_wiki_project_entry(config)
    project_id = project_entry.get("id") if project_entry else None
    if not isinstance(project_id, str) or not project_id:
        return False
    call_llm_wiki_api(f"/projects/{quote(project_id, safe='')}/sources/rescan", method="POST", payload={}, timeout=20.0)
    return True


def clear_llm_wiki_snapshot_entry(config: RunnerConfig, staged_source: Path) -> bool:
    snapshot_path = config.llm_wiki_project_root / ".llm-wiki" / "file-snapshot.json"
    try:
        relative_source = staged_source.resolve().relative_to(config.llm_wiki_project_root.resolve()).as_posix()
    except ValueError:
        return False
    try:
        payload = json.loads(snapshot_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False
    files = payload.get("files")
    if not isinstance(files, dict) or relative_source not in files:
        return False
    del files[relative_source]
    payload["updatedAt"] = int(time.time() * 1000)
    snapshot_path.write_text(json.dumps(payload, ensure_ascii=True, indent=2) + "\n", encoding="utf-8")
    return True


def resolve_hive_tool_path(path_value: object, allowed_roots: list[Path]) -> Path | None:
    if not isinstance(path_value, str) or not path_value.strip():
        return None
    candidate = Path(path_value)
    resolved = candidate.resolve() if candidate.is_absolute() else (REPO_ROOT / candidate).resolve()
    if not is_relative_to(resolved, REPO_ROOT):
        return None
    if not any(is_relative_to(resolved, root) for root in allowed_roots):
        return None
    return resolved


def llm_wiki_generation_confirmed(stage_target: Path, confirmed_page: Path) -> bool:
    try:
        if not stage_target.exists() or not confirmed_page.exists():
            return False
        if confirmed_page.stat().st_mtime < stage_target.stat().st_mtime:
            return False
        content = read_file(confirmed_page)
        if not content:
            return False
        data, body = parse_synthesis_frontmatter(content)
        normalized_body = derive_wiki_page_body(body)
        title = derive_wiki_page_title(
            str(data.get("title") or data.get("name") or ""),
            body,
            confirmed_page.stem,
        )
        if not title.strip() or slugify(title) == "untitled":
            return False
        if len(normalized_body.strip()) < 80 or not first_summary(normalized_body):
            return False
        expected_source_name = stage_target.name
        sources = data.get("sources") if isinstance(data.get("sources"), list) else []
        source_names = {Path(str(source)).name for source in sources}
        expected_generated_path = "wiki/sources" in confirmed_page.as_posix()
        return expected_generated_path or expected_source_name in source_names
    except (OSError, ValueError):
        return False


def execute_hive_agent_tool_calls(
    tool_calls: list[dict[str, object]],
    *,
    config: RunnerConfig,
    synthesis_path: Path,
    synthesis_content: str,
    stage_content: str,
    stage_target: Path,
    write_output: bool,
) -> tuple[bool, bool, bool, bool, list[str]]:
    diagnostics: list[str] = []
    staged = False
    wrote_report = False
    wrote_handoff = False
    requested_rescan = False
    allowed_write_roots = [stage_target.parent.resolve(), config.reports_dir.resolve()]

    for call in tool_calls:
        tool = str(call.get("tool") or "")
        if tool == "copy_source_to_llm_wiki":
            source = resolve_hive_tool_path(call.get("source_path"), [config.synthesis_dir.resolve()])
            target = resolve_hive_tool_path(call.get("target_path"), [stage_target.parent.resolve()])
            if source != synthesis_path.resolve() or target != stage_target.resolve():
                message = "Refused copy_source_to_llm_wiki because source or target did not match the active Hive task."
                print(f"WARNING: {message}")
                diagnostics.append(message)
                continue
            if write_output:
                changed = save_text_if_changed(stage_target, stage_content)
                if changed:
                    print(f"-> Hive_Agent staged source: {stage_target}")
                else:
                    print(f"-> Hive_Agent skipped unchanged staged source: {stage_target}")
                    diagnostics.append("Skipped llm_wiki source staging because the target already has identical content.")
            staged = True
            continue

        if tool == "write_file":
            target = resolve_hive_tool_path(call.get("path"), allowed_write_roots)
            content = call.get("content")
            if target is None or not isinstance(content, str):
                message = "Refused write_file because path/content was unsafe or invalid."
                print(f"WARNING: {message}")
                diagnostics.append(message)
                continue
            if target == stage_target.resolve() and content != stage_content:
                message = "Refused write_file to staged source because content did not exactly match the accepted note."
                print(f"WARNING: {message}")
                diagnostics.append(message)
                continue
            if write_output:
                if target == stage_target.resolve():
                    changed = save_text_if_changed(target, content)
                    if changed:
                        print(f"-> Hive_Agent wrote: {target}")
                    else:
                        print(f"-> Hive_Agent skipped unchanged staged source: {target}")
                        diagnostics.append("Skipped llm_wiki source write because the target already has identical content.")
                else:
                    save_text(target, content)
                    print(f"-> Hive_Agent wrote: {target}")
            if target == hive_report_path(config, synthesis_path).resolve():
                wrote_report = True
            if target == hive_handoff_path(config, synthesis_path).resolve():
                wrote_handoff = True
            if target == stage_target.resolve():
                staged = True
            continue

        if tool == "call_local_api":
            requested_rescan = True
            continue

        if tool == "request_runtime_sync":
            diagnostics.append("Hive_Agent requested runtime sync.")
            continue

        message = f"Ignored unknown Hive Agent tool: {tool}"
        print(f"WARNING: {message}")
        diagnostics.append(message)

    return staged, wrote_report, wrote_handoff, requested_rescan, diagnostics


def run_hive_agent(
    synthesis_path: Path,
    *,
    client: BaseClient,
    config: RunnerConfig,
    write_output: bool = True,
) -> str | None:
    synthesis_path = synthesis_path.resolve()
    synthesis_content = read_file(synthesis_path)
    if not synthesis_content:
        print(f"ERROR: Synthesis file not found: {synthesis_path}")
        return None
    if not is_relative_to(synthesis_path, config.synthesis_dir):
        print(f"ERROR: Hive_Agent input must be under {config.synthesis_dir}")
        return None

    stage_target = hive_stage_target_path(config, synthesis_path).resolve()
    report_path = hive_report_path(config, synthesis_path).resolve()
    handoff_path = hive_handoff_path(config, synthesis_path).resolve()
    stage_content = render_llm_wiki_raw_source(synthesis_path, synthesis_content)
    stage_target_was_unchanged = read_file(stage_target) == stage_content
    print(f"--- Running Hive_Agent on accepted synthesis: {synthesis_path} ---")

    user_message = (
        "Hive_Agent loading accepted note, ingestion targets, and downstream handoff context.\n"
        "Plan and emit the required `hive_agent_tool` calls for this one accepted note. "
        "Use the host-provided planned output paths exactly.\n\n"
        f"{build_hive_tool_outputs(config, synthesis_path, synthesis_content)}"
    )
    agent_output = client.generate(
        model=hive_agent_model(config),
        system_prompt=build_hive_system_prompt(config, build_hive_tool_outputs(config, synthesis_path, synthesis_content)),
        user_message=user_message,
        temperature=0.0,
    )

    tool_calls, parse_diagnostics = extract_hive_agent_tool_calls(agent_output)
    staged, wrote_report, wrote_handoff, requested_rescan, tool_diagnostics = execute_hive_agent_tool_calls(
        tool_calls,
        config=config,
        synthesis_path=synthesis_path,
        synthesis_content=synthesis_content,
        stage_content=stage_content,
        stage_target=stage_target,
        write_output=write_output,
    )
    diagnostics = parse_diagnostics + tool_diagnostics

    if not staged:
        diagnostics.append("Host guardrail staged the accepted source because Hive_Agent did not emit a valid copy_source_to_llm_wiki call.")
        if write_output:
            changed = save_text_if_changed(stage_target, stage_content)
            if changed:
                print(f"-> Hive_Agent guardrail staged source: {stage_target}")
            else:
                print(f"-> Hive_Agent guardrail skipped unchanged staged source: {stage_target}")
                diagnostics.append("Host guardrail skipped llm_wiki source staging because the target already has identical content.")
        staged = True

    mode = "file-only"
    status = "pending-host-sync"
    rescan_called = "not-available"
    registration_confirmed = "pending"
    duplicate_stage_confirmed = False
    if stage_target_was_unchanged and read_file(stage_target) == stage_content:
        try:
            expected_page = expected_llm_wiki_source_page(config, synthesis_path)
            confirmed_page = (
                expected_page
                if llm_wiki_generation_confirmed(stage_target, expected_page)
                else find_llm_wiki_page_for_synthesis(config, synthesis_path, synthesis_content)
            )
        except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
            confirmed_page = None
        if confirmed_page is not None and llm_wiki_generation_confirmed(stage_target, confirmed_page):
            duplicate_stage_confirmed = True
            status = "registered"
            rescan_called = "skipped-duplicate"
            registration_confirmed = "yes"
            diagnostics.append(
                "Skipped llm_wiki rescan because the staged source was unchanged and an ingested page is already confirmed."
            )

    if not duplicate_stage_confirmed and (requested_rescan or staged):
        try:
            if stage_target_was_unchanged and read_file(stage_target) == stage_content:
                if clear_llm_wiki_snapshot_entry(config, stage_target):
                    diagnostics.append(
                        "Cleared stale llm_wiki file snapshot for unchanged staged source before rescan because no generated page was confirmed."
                    )
            if request_llm_wiki_rescan(config):
                mode = "API-assisted"
                rescan_called = "yes"
                try:
                    if wait_for_llm_wiki_ingest(config, synthesis_path, synthesis_content):
                        status = "registered"
                        registration_confirmed = "yes"
                except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError):
                    status = "pending-host-sync"
                    registration_confirmed = "pending"
        except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
            diagnostics.append(f"llm_wiki rescan unavailable: {exc}")

    # Accept a local filesystem hit as registration confirmation when the llm_wiki
    # runtime has already ingested the staged source but its API is unavailable.
    if status != "registered":
        try:
            confirmed_page = find_llm_wiki_page_for_synthesis(config, synthesis_path, synthesis_content)
        except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
            confirmed_page = None
        if confirmed_page is not None and llm_wiki_generation_confirmed(stage_target, confirmed_page):
            status = "registered"
            if mode != "API-assisted":
                mode = "file-only"
            if rescan_called == "not-available":
                rescan_called = "filesystem-confirmed"
            registration_confirmed = "yes"
            diagnostics.append(
                f"llm_wiki generated page validated on disk: {format_repo_relative_or_absolute(confirmed_page)}"
            )
        elif confirmed_page is not None and confirmed_page.exists():
            diagnostics.append(
                "llm_wiki page exists on disk but is older than the staged source, so ingestion is not confirmed for this run."
            )

    verification = (
        "approved note staged and llm_wiki ingestion confirmed"
        if status == "registered"
        else "approved note staged and llm_wiki rescan requested"
        if mode == "API-assisted"
        else "approved note staged into llm_wiki raw sources pending later rescan"
    )
    payload = build_hive_handoff_payload(
        synthesis_path,
        synthesis_content,
        llm_wiki_target=stage_target,
        mode=mode,
        status=status,
        verification=verification,
    )
    report_content = render_hive_ingestion_record(
        synthesis_path,
        synthesis_content,
        llm_wiki_target=stage_target,
        mode=mode,
        status=status,
        handoff_path=handoff_path,
        staged_confirmed=stage_target.exists(),
        rescan_called=rescan_called,
        registration_confirmed=registration_confirmed,
        diagnostics=diagnostics,
    )
    if write_output:
        save_text(report_path, report_content)
        print(f"-> Hive_Agent report saved to: {report_path}")
        save_text(handoff_path, json.dumps(payload, ensure_ascii=True, indent=2) + "\n")
        print(f"-> Hive_Agent handoff saved to: {handoff_path}")

    print(f"HIVE_REPORT: {format_repo_relative_or_absolute(report_path)}")
    print(f"HIVE_HANDOFF: {format_repo_relative_or_absolute(handoff_path)}")
    print(f"LLM_WIKI_TARGET: {format_repo_relative_or_absolute(stage_target)}")
    print(f"LLM_WIKI_MODE: {mode}")
    print(f"LLM_WIKI_GENERATED: {'yes' if status == 'registered' else 'no'}")
    print(f"HIVE_STATUS: {status}")
    print(f"Hive_Agent staged {synthesis_path.name} into llm_wiki. State: {status}. Handoff: {format_repo_relative_or_absolute(handoff_path)}.")
    return agent_output


def execute_pr_agent_tool_calls(
    tool_calls: list[dict[str, object]],
    *,
    draft_path: Path,
    config: RunnerConfig,
    draft_content: str,
    interview_content: str | None,
    write_output: bool,
) -> tuple[bool, str]:
    if not tool_calls:
        return False, draft_content

    updated_draft_content = draft_content
    for call in tool_calls:
        tool = call["tool"]

        if tool == "write_current_draft":
            content = call.get("content")
            if not isinstance(content, str):
                print("WARNING: Ignored write_current_draft because `content` is missing or not a string.")
                continue
            is_valid, reason = validate_candidate_draft(content, updated_draft_content, interview_content)
            if not is_valid:
                print(f"WARNING: Refused write_current_draft because {reason}.")
                continue
            if write_output:
                save_text(draft_path, content)
                print(f"-> Tool write_current_draft updated: {draft_path}")
            updated_draft_content = content
            continue

        if tool == "patch_current_draft":
            edited_draft, reason = apply_draft_line_edits(updated_draft_content, call.get("edits"))
            if edited_draft is None:
                print(f"WARNING: Refused patch_current_draft because {reason}.")
                continue
            is_valid, reason = validate_candidate_draft(edited_draft, updated_draft_content, interview_content)
            if not is_valid:
                print(f"WARNING: Refused patch_current_draft because {reason}.")
                continue
            if write_output:
                save_text(draft_path, edited_draft)
                print(f"-> Tool patch_current_draft updated: {draft_path}")
            updated_draft_content = edited_draft
            continue

        if tool == "write_question_file":
            content = call.get("content")
            if not isinstance(content, str):
                print("WARNING: Ignored write_question_file because `content` is missing or not a string.")
                continue
            if write_output:
                target_path = question_output_path(config, draft_path)
                existed = target_path.exists()
                save_text(target_path, content)
                action = "Overwrote" if existed else "Created"
                print(f"-> Tool write_question_file {action.lower()} question file at: {target_path}")
            continue

        if tool == "write_finalized_note":
            content = call.get("content")
            if not isinstance(content, str):
                print("WARNING: Ignored write_finalized_note because `content` is missing or not a string.")
                continue
            unresolved_placeholders = unresolved_placeholder_lines(content)
            if unresolved_placeholders:
                print(
                    f"WARNING: Refused write_finalized_note because content still has {len(unresolved_placeholders)} unresolved placeholder(s)."
                )
                continue
            is_valid, bad_author = validate_candidate_author(content, updated_draft_content, interview_content)
            if not is_valid:
                print(f"WARNING: Refused write_finalized_note because author '{bad_author}' is not supported by draft/question evidence.")
                continue
            if write_output:
                final_path = config.synthesis_dir / draft_path.name
                save_text(final_path, remove_interview_evidence_section(content))
                print(f"-> Tool write_finalized_note saved finalized content to: {final_path}")
            continue

        print(f"WARNING: Ignored unknown PR Agent tool: {tool}")

    return True, updated_draft_content


def run_doc_agent(
    raw_note_path: Path,
    *,
    client: BaseClient,
    config: RunnerConfig,
    today: str,
    write_output: bool = True,
) -> str | None:
    raw_note_path = raw_note_path.resolve()
    raw_content = read_file(raw_note_path)
    if not raw_content:
        print(f"ERROR: File not found: {raw_note_path}")
        return None

    print(f"--- Running Doc_Agent on: {raw_note_path} ---")
    tool_outputs = build_doc_tool_outputs(config, raw_note_path, raw_content, today)
    system_prompt = build_doc_system_prompt(config, today, tool_outputs)
    print(f"Doc_Agent: Processing... (Date: {today})")

    draft_output = client.generate(
        model=doc_agent_model(config),
        system_prompt=system_prompt,
        user_message=(
            "Please process the following raw note according to your workflow "
            "and output the final draft only. The response must start with `---` on line 1. "
            "Do not wrap frontmatter in ```yaml fences and do not include any narration before the draft:\n\n"
            f"{raw_content}"
        ),
        temperature=0.1,
    )
    clean_draft_output = extract_doc_draft_output(draft_output)
    clean_draft_output = normalize_general_concept_frontmatter(clean_draft_output, raw_content)

    if write_output:
        target_filename = build_draft_filename(raw_note_path, today)
        target_path = config.drafts_dir / target_filename
        save_text(target_path, clean_draft_output)
        print("Draft generation complete.")
        print(f"-> Saved to: {target_path}")

    return clean_draft_output


def run_pr_agent(
    draft_path: Path,
    *,
    client: BaseClient,
    config: RunnerConfig,
    write_output: bool = True,
) -> str | None:
    draft_path = draft_path.resolve()
    draft_content = read_file(draft_path)
    if not draft_content:
        print(f"ERROR: Draft file not found: {draft_path}")
        return None

    print(f"--- Running PR_Agent on: {draft_path} ---")
    q_path = find_question_file(config, draft_path)
    interview_content = read_file(q_path) if q_path else None
    if interview_content:
        print(f"Found existing interview answers at: {q_path}")
        synced_draft, changes = sync_question_answers_into_draft(draft_content, interview_content)
        if changes and write_output:
            save_text(draft_path, synced_draft)
            draft_content = synced_draft
            print(f"-> Synced draft from question answers: {', '.join(changes)}")
        elif changes:
            draft_content = synced_draft

    user_message = f"Please audit this draft submission:\n\n{draft_content}"
    if interview_content:
        user_message += (
            "\n\n--- PREVIOUS INTERVIEW ANSWERS ---\n"
            f"{interview_content}\n\n"
            "Note: If these answers satisfy your requirements, integrate them "
            "into the draft and upgrade the verdict to PASS."
        )

    print("PR_Agent: Auditing...")
    review_output = client.generate(
        model=pr_agent_model(config),
        system_prompt=build_pr_system_prompt(config),
        user_message=user_message,
        temperature=0.0,
    )

    report_filename = f"review_report_{draft_path.name}"
    report_path = config.reports_dir / report_filename
    if write_output:
        save_text(report_path, review_output)
        print(f"Audit complete. Report saved to: {report_path}")

    tool_calls = extract_pr_agent_tool_calls(review_output)
    _, draft_content = execute_pr_agent_tool_calls(
        tool_calls,
        draft_path=draft_path,
        config=config,
        draft_content=draft_content,
        interview_content=interview_content,
        write_output=write_output,
    )

    revised_draft = extract_revised_draft(review_output)
    revised_draft_applied = False
    if revised_draft and write_output:
        is_valid, reason = validate_candidate_draft(revised_draft, draft_content, interview_content)
        if is_valid:
            save_text(draft_path, revised_draft)
            draft_content = revised_draft
            revised_draft_applied = True
            print(f"-> Updated draft with integrated answers: {draft_path}")
        else:
            print(f"WARNING: Refused revised draft because {reason}.")

    if ("**Verdict:** CLARIFY" in review_output or "**Verdict:** FAIL" in review_output) and write_output:
        question_blocks = extract_question_blocks(review_output)
        question_blocks = filter_answered_question_blocks(question_blocks, interview_content)
        if question_blocks:
            new_q_path = question_output_path(config, draft_path)
            question_file = render_question_file(config, draft_path, question_blocks)
            existed = new_q_path.exists()
            save_text(new_q_path, question_file)
            action = "Overwrote" if existed else "Created"
            print(f"-> {action} question file at: {new_q_path}")
        else:
            print("WARNING: Verdict requires author follow-up but returned no question blocks; skipped question file update.")

    if extract_pr_verdict(review_output) == "PASS":
        print("PASS. PR Agent has finalized the draft.")
        if write_output:
            finalized_draft = None
            for call in reversed(tool_calls):
                if call.get("tool") == "write_finalized_note" and isinstance(call.get("content"), str):
                    finalized_draft = call["content"]
                    break
            if not finalized_draft:
                finalized_draft = extract_finalized_draft(review_output)
            if not finalized_draft:
                finalized_draft = read_file(draft_path) or draft_content
            else:
                is_valid, bad_author = validate_candidate_author(finalized_draft, draft_content, interview_content)
                if not is_valid:
                    print(f"WARNING: Refused finalized draft because author '{bad_author}' is not supported by draft/question evidence.")
                    finalized_draft = read_file(draft_path) or draft_content
            unresolved_placeholders = unresolved_placeholder_lines(finalized_draft)
            if unresolved_placeholders:
                print(
                    f"WARNING: Refused PASS output because finalized draft still has {len(unresolved_placeholders)} unresolved placeholder(s)."
                )
                return review_output
            draft_placeholders = unresolved_placeholder_lines(draft_content)
            if draft_content != finalized_draft or draft_placeholders:
                is_valid, reason = validate_candidate_draft(finalized_draft, draft_content, interview_content)
                if not is_valid:
                    print(f"WARNING: Refused draft sync from PASS content because {reason}.")
                    return review_output
                save_text(draft_path, finalized_draft)
                draft_content = finalized_draft
                print(f"-> Synced PASS content back into draft: {draft_path}")
            final_path = config.synthesis_dir / draft_path.name
            save_text(final_path, remove_interview_evidence_section(finalized_draft))
            print(f"-> Saved finalized content to: {final_path}")

    return review_output


def run_coding_agent(
    synthesis_path: Path,
    *,
    client: BaseClient,
    config: RunnerConfig,
    write_output: bool = True,
) -> str | None:
    synthesis_path = synthesis_path.resolve()
    synthesis_content = read_file(synthesis_path)
    if not synthesis_content:
        print(f"ERROR: Synthesis file not found: {synthesis_path}")
        return None
    normalized_synthesis_content = normalize_synthesis_frontmatter(synthesis_content)
    if write_output and normalized_synthesis_content != synthesis_content:
        synthesis_content = normalized_synthesis_content
        save_text(synthesis_path, synthesis_content)
    else:
        synthesis_content = normalized_synthesis_content

    print(f"--- Running Bee_Agent on accepted synthesis: {synthesis_path} ---")
    system_prompt = build_coding_system_prompt(config)
    initial_source_graph = get_source_graph(config, synthesis_path, synthesis_content)
    hard_max_turns = env_int("BEE_AGENT_MAX_TURNS", 20, minimum=3, maximum=128)
    max_turns = hard_max_turns
    all_written_paths: list[Path] = []
    auto_published_page: Path | None = None
    used_fallback = False
    agent_output = ""
    all_diagnostics: list[str] = []
    build_cache: dict[str, Path] = {}
    consecutive_observation_turns = 0
    state_path = coding_agent_state_path(config, synthesis_path)
    state_payload: dict[str, object] = {
        "task": "publish knowledge",
        "source_file": format_repo_relative_or_absolute(synthesis_path),
        "files_read": [
            format_repo_relative_or_absolute(path)
            for path in coding_agent_observation_paths(config, synthesis_path)
        ],
        "files_written": [],
        "commands_run": [],
        "turns": [],
        "verification": [],
        "diagnostics": [],
        "tool_observations": [],
        "published_page": None,
        "source_graph": initial_source_graph,
        "graph_progress": refresh_source_graph_progress(config, initial_source_graph),
        "status": "running",
    }
    if write_output:
        write_coding_agent_state(state_path, state_payload)

    turn = 1
    while turn <= max_turns and turn <= hard_max_turns:
        graph_progress = state_payload.get("graph_progress")
        if not isinstance(graph_progress, dict):
            graph_progress = {}
        graph_progress = refresh_source_graph_progress(
            config,
            get_source_graph(config, synthesis_path, synthesis_content),
            {str(key): str(value) for key, value in graph_progress.items()},
        )
        state_payload["graph_progress"] = graph_progress
        active_source_graph = get_source_graph(config, synthesis_path, synthesis_content)
        if active_source_graph and all(graph_node_is_terminal(graph_progress, node["id"]) for node in active_source_graph):
            break
        tool_observations = state_payload.get("tool_observations")
        if not isinstance(tool_observations, list):
            tool_observations = []
        user_message, source_graph, current_node_id = build_coding_agent_user_prompt(
            config,
            synthesis_path,
            synthesis_content,
            progress={str(key): str(value) for key, value in graph_progress.items()},
            tool_observations=[str(item) for item in tool_observations],
            turn=turn,
        )
        current_node_path = synthesis_path
        current_node = next((node for node in source_graph if str(node["id"]) == str(current_node_id)), None)
        if current_node is not None:
            resolved_current = resolve_coding_target_path(str(current_node.get("path") or ""))
            if resolved_current is not None:
                current_node_path = resolved_current
        state_payload["source_graph"] = source_graph

        try:
            agent_output = client.generate(
                model=runtime_model("deepseek-v4-flash"),
                system_prompt=system_prompt,
                user_message=user_message,
                temperature=0.1,
            )
        except AgentGenerationTimeout as exc:
            message = f"Bee_Agent generation timed out on turn {turn}: {exc}"
            print(f"WARNING: {message}")
            all_diagnostics.append(message)
            turn_written_paths = []
            tool_calls = []
            tool_diagnostics = [message]
            status = "STOP"
        else:
            tool_calls, tool_diagnostics = extract_coding_agent_tool_calls(agent_output)
            all_diagnostics.extend(tool_diagnostics)
            status = parse_coding_agent_status(agent_output)
            reported_progress = parse_coding_agent_progress(
                agent_output,
                {str(node["id"]) for node in source_graph},
            )
            graph_progress = merge_source_graph_progress(graph_progress, reported_progress, current_node_id)
            turn_written_paths = []
            if tool_diagnostics and not tool_calls:
                tool_observations = [
                    *tool_observations,
                    "tool_parser: invalid coding_agent_tool JSON was ignored. Retry once with strict JSON fields and no comments/trailing commas.",
                ][-24:]
                state_payload["tool_observations"] = tool_observations

        if not tool_calls and turn == 1:
            print("WARNING: Bee_Agent returned no coding_agent_tool calls; no publish/build action was taken.")
        elif tool_calls:
            turn_written_paths, new_observations = execute_coding_agent_tool_calls(
                tool_calls,
                write_output=write_output,
                config=config,
                synthesis_path=current_node_path,
                synthesis_content=synthesis_content,
                build_cache=build_cache,
            )
            tool_observations = [*tool_observations, *new_observations][-24:]
            state_payload["tool_observations"] = tool_observations
            if turn_written_paths and write_output:
                print(f"-> Bee_Agent turn {turn} produced paths: {len(turn_written_paths)}")
            elif turn_written_paths:
                print(f"-> Bee_Agent turn {turn} validated paths: {len(turn_written_paths)}")
            elif all(call["tool"] in {"get_source_graph", "read_file", "list_files", "search_repo", "llm_wiki_health", "llm_wiki_projects", "llm_wiki_list_files", "llm_wiki_read_file", "llm_wiki_search", "llm_wiki_graph", "llm_wiki_rescan", "verify_page"} for call in tool_calls):
                print(f"-> Bee_Agent turn {turn} produced observations only.")
            else:
                print(f"WARNING: Bee_Agent turn {turn} had tool calls but produced no paths.")
            publish_tools = {"sync_graph_node"}
            if any(call["tool"] in publish_tools for call in tool_calls):
                commands_run = state_payload.setdefault("commands_run", [])
                if isinstance(commands_run, list):
                    commands_run.extend(
                        call["tool"] for call in tool_calls if call["tool"] in publish_tools
                    )
            published_candidate = find_published_knowledge_page(config, turn_written_paths)
            if published_candidate and (auto_published_page is None or str(current_node_id) == "1"):
                auto_published_page = published_candidate

        for path in turn_written_paths:
            if path not in all_written_paths:
                all_written_paths.append(path)

        turn_verification_checks = verify_coding_agent_outputs(turn_written_paths)
        graph_progress = refresh_source_graph_progress(config, source_graph, graph_progress)
        state_payload["graph_progress"] = graph_progress
        state_turn = {
            "turn": turn,
            "tool_calls": [call["path"] for call in tool_calls],
            "files_written": [format_repo_relative_or_absolute(path) for path in turn_written_paths],
            "verification": turn_verification_checks,
            "diagnostics": tool_diagnostics,
            "observations": [str(item) for item in (state_payload.get("tool_observations") or [])][-6:],
            "status": status or "STOP",
        }
        turns = state_payload.setdefault("turns", [])
        if isinstance(turns, list):
            turns.append(state_turn)
        state_payload["files_written"] = [
            format_repo_relative_or_absolute(path) for path in all_written_paths
        ]
        state_payload["verification"] = turn_verification_checks
        state_payload["diagnostics"] = all_diagnostics
        state_payload["published_page"] = (
            format_repo_relative_or_absolute(auto_published_page)
            if auto_published_page
            else None
        )
        observation_tools = {
            "get_source_graph",
            "read_file",
            "list_files",
            "search_repo",
            "llm_wiki_health",
            "llm_wiki_projects",
            "llm_wiki_list_files",
            "llm_wiki_read_file",
            "llm_wiki_search",
            "llm_wiki_graph",
            "llm_wiki_rescan",
        }
        requested_observation = any(call["tool"] in observation_tools for call in tool_calls)
        mutating_tools = {"edit_file", "write_file", "sync_graph_node"}
        changed_or_synced = bool(turn_written_paths) or any(call["tool"] in mutating_tools for call in tool_calls)
        if requested_observation and not changed_or_synced:
            consecutive_observation_turns += 1
        else:
            consecutive_observation_turns = 0
        should_continue = status == "CONTINUE" or requested_observation or (bool(tool_calls) and status != "COMPLETE")
        if consecutive_observation_turns > 2:
            message = "Bee_Agent stopped after three consecutive observation-only turns."
            all_diagnostics.append(message)
            print(f"WARNING: {message}")
            should_continue = False
        state_payload["status"] = "running" if should_continue else "verifying"
        if write_output:
            write_coding_agent_state(state_path, state_payload)

        graph_complete = bool(source_graph) and all(
            graph_node_is_terminal(graph_progress, node["id"]) for node in source_graph
        )
        if status == "COMPLETE":
            if not graph_complete:
                message = "Bee_Agent returned STATUS: COMPLETE before every graph node was marked COMPLETE."
                all_diagnostics.append(message)
                print(f"WARNING: {message}")
            break
        if should_continue:
            if turn >= hard_max_turns:
                message = f"Bee_Agent stopped at budget limit: hard turn limit {hard_max_turns}"
                all_diagnostics.append(message)
                print(f"WARNING: {message}")
                break
            turn += 1
            continue
        break

    primary_published_page = expected_published_page_for_source(config, synthesis_path)
    published_page = primary_published_page or auto_published_page or find_published_knowledge_page(config, all_written_paths)
    verification_checks = verify_coding_agent_outputs(all_written_paths)
    report_content = render_coding_agent_report(
        synthesis_path,
        changed_paths=all_written_paths,
        verification_checks=verification_checks,
        auto_published_page=published_page,
        used_fallback=used_fallback,
        diagnostics=all_diagnostics,
    )
    if write_output:
        report_path = coding_agent_report_path(config, synthesis_path)
        save_text(report_path, report_content)
        state_payload["verification"] = verification_checks
        state_payload["diagnostics"] = all_diagnostics
        state_payload["published_page"] = (
            format_repo_relative_or_absolute(published_page)
            if published_page
            else None
        )
        state_payload["status"] = "complete" if all_written_paths else "no_changes"
        write_coding_agent_state(state_path, state_payload)
        print(f"-> Bee_Agent report saved to: {report_path}")
        print(f"BEE_REPORT: {format_repo_relative_or_absolute(report_path)}")
        if published_page:
            print(f"BEE_PAGE: {format_repo_relative_or_absolute(published_page)}")
        delete_coding_agent_state(state_path)

    if all_written_paths and verification_checks and all(not check.startswith("FAIL") for check in verification_checks):
        print(f"Bee_Agent complete. Verified outputs: {len(all_written_paths)}")
    elif all_written_paths:
        print("WARNING: Bee_Agent changed files but verification found unresolved issues.")
    else:
        print("WARNING: Bee_Agent finished without any verified file changes.")

    return agent_output


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="HIVE_WEB Agent Runtime")
    parser.add_argument("agent", nargs="?", choices=["doc", "pr", "hive", "hive_agent", "code", "coding_agent", "bee_agent"], help="Agent to run")
    parser.add_argument("file", nargs="?", help="Path to the file to process")
    parser.add_argument(
        "--mode",
        choices=["live", "fixture"],
        default="live",
        help="Use live DeepSeek calls or a local fixture response file",
    )
    parser.add_argument(
        "--response-file",
        help="Sample response file to use when --mode fixture is selected",
    )
    parser.add_argument(
        "--engine",
        choices=["classic", "langgraph"],
        default="classic",
        help="Execution engine for Bee/Coding runs",
    )
    parser.add_argument(
        "--max-turns",
        type=int,
        default=3,
        help="Maximum loop turns when --engine langgraph is used",
    )
    parser.add_argument(
        "--date",
        default=dt.date.today().strftime("%Y-%m-%d"),
        help="Override the simulated current date for deterministic doc runs",
    )
    parser.add_argument(
        "--output-dir",
        help="Override the draft output directory used by Doc_Agent",
    )
    parser.add_argument(
        "--report-dir",
        help="Override the report output directory used by PR_Agent",
    )
    parser.add_argument(
        "--no-write",
        action="store_true",
        help="Run the agent without writing any output files",
    )
    return parser.parse_args()


def build_client(args: argparse.Namespace) -> BaseClient:
    if args.mode == "fixture":
        if not args.response_file:
            raise ValueError("--response-file is required when --mode fixture is used")
        return FixtureClient(Path(args.response_file))

    load_dotenv(ROOT_ENV_PATH)
    load_dotenv(LOCAL_ENV_PATH, override=False)
    provider = normalize_provider(os.getenv("RUNTIME_AGENT_PROVIDER") or os.getenv("AI_PROVIDER") or "deepseek")
    timeout_ms = int(os.getenv("CLI_TIMEOUT_MS", "300000"))
    if provider == "codex_cli":
        return CliClient(
            provider,
            command=os.getenv("CODEX_CLI_COMMAND", "codex"),
            model_override=os.getenv("CODEX_CLI_MODEL", ""),
            codex_reasoning_effort=os.getenv("CODEX_CLI_REASONING_EFFORT", "medium"),
            timeout_ms=timeout_ms,
        )
    if provider == "claude_cli":
        return CliClient(
            provider,
            command=os.getenv("CLAUDE_CLI_COMMAND", "claude"),
            model_override=os.getenv("CLAUDE_CLI_MODEL", ""),
            timeout_ms=timeout_ms,
        )

    api_key = os.getenv("DEEPSEEK_API_KEY")
    if not api_key:
        raise ValueError("DEEPSEEK_API_KEY is not set in HIVE_WEB/.env or agents/runtime/.env")
    if api_key.strip() in {"your_deepseek_api_key", "your_key_here"}:
        raise ValueError(
            "DEEPSEEK_API_KEY is still set to a placeholder value. "
            f"Update {ROOT_ENV_PATH} or {LOCAL_ENV_PATH} with a valid API key."
        )
    return DeepSeekClient(api_key=api_key)


def choose_client_interactively(args: argparse.Namespace) -> BaseClient | None:
    print("\nChon che do chay")
    print("1. Live")
    print("2. Fixture")
    print("0. Exit")

    while True:
        choice = input("Chon so: ").strip()
        if choice == "0":
            return None
        if choice == "1":
            temp_args = argparse.Namespace(**vars(args))
            temp_args.mode = "live"
            temp_args.response_file = None
            return build_client(temp_args)
        if choice == "2":
            samples = list_markdown_files(SCRIPT_DIR / "samples")
            sample_file = choose_from_menu("Danh sach sample response", samples, SCRIPT_DIR / "samples")
            if sample_file is None:
                return None
            temp_args = argparse.Namespace(**vars(args))
            temp_args.mode = "fixture"
            temp_args.response_file = str(sample_file)
            return build_client(temp_args)
        print("Lua chon khong hop le. Thu lai.")


def run_interactive_menu(args: argparse.Namespace, config: RunnerConfig) -> int:
    try:
        client = choose_client_interactively(args)
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1

    if client is None:
        return 0

    print("HIVE_WEB Agent Runtime")
    print("1. Run Doc_Agent")
    print("2. Run PR_Agent")
    print("3. Run Hive_Agent")
    print("4. Run Bee_Agent")
    print("0. Exit")

    while True:
        choice = input("Chon chuc nang: ").strip()
        if choice == "0":
            return 0
        if choice == "1":
            raw_file = choose_from_menu("Danh sach raw note", list_markdown_files(config.raw_dir), config.raw_dir)
            if raw_file is None:
                return 0
            run_doc_agent(
                raw_file,
                client=client,
                config=config,
                today=args.date,
                write_output=not args.no_write,
            )
            return 0
        if choice == "2":
            draft_file = choose_from_menu("Danh sach draft", list_markdown_files(config.drafts_dir), config.drafts_dir)
            if draft_file is None:
                return 0
            question_file = find_question_file(config, draft_file)
            if question_file:
                print(f"Linked question file: {question_file}")
            else:
                print("Khong tim thay question file cho draft nay.")
            run_pr_agent(
                draft_file,
                client=client,
                config=config,
                write_output=not args.no_write,
            )
            return 0
        if choice == "3":
            synthesis_file = choose_from_menu("Danh sach accepted synthesis", list_markdown_files(config.synthesis_dir), config.synthesis_dir)
            if synthesis_file is None:
                return 0
            run_hive_agent(
                synthesis_file,
                client=client,
                config=config,
                write_output=not args.no_write,
            )
            return 0
        if choice == "4":
            synthesis_file = choose_from_menu("Danh sach accepted synthesis", list_markdown_files(config.synthesis_dir), config.synthesis_dir)
            if synthesis_file is None:
                return 0
            if args.engine == "langgraph":
                from langgraph_engine import run_coding_agent_langgraph  # type: ignore[import-not-found]

                run_coding_agent_langgraph(
                    synthesis_file,
                    client=client,
                    config=config,
                    write_output=not args.no_write,
                    max_turns=args.max_turns,
                )
            else:
                run_coding_agent(
                    synthesis_file,
                    client=client,
                    config=config,
                    write_output=not args.no_write,
                )
            return 0
        print("Lua chon khong hop le. Thu lai.")


def main() -> int:
    args = parse_args()
    config = build_default_config(
        output_dir=Path(args.output_dir) if args.output_dir else None,
        report_dir=Path(args.report_dir) if args.report_dir else None,
    )

    if not args.agent:
        return run_interactive_menu(args, config)

    if not args.file:
        print("ERROR: file is required when using CLI mode")
        return 1

    try:
        client = build_client(args)
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1

    target_file = Path(args.file)
    if not target_file.is_absolute():
        target_file = (Path.cwd() / target_file).resolve()

    try:
        if args.agent == "doc":
            run_doc_agent(
                target_file,
                client=client,
                config=config,
                today=args.date,
                write_output=not args.no_write,
            )
        elif args.agent == "pr":
            run_pr_agent(
                target_file,
                client=client,
                config=config,
                write_output=not args.no_write,
            )
        elif args.agent in {"hive", "hive_agent"}:
            run_hive_agent(
                target_file,
                client=client,
                config=config,
                write_output=not args.no_write,
            )
        elif args.agent in {"code", "coding_agent", "bee_agent"}:
            if args.engine == "langgraph":
                from langgraph_engine import run_coding_agent_langgraph  # type: ignore[import-not-found]

                run_coding_agent_langgraph(
                    target_file,
                    client=client,
                    config=config,
                    write_output=not args.no_write,
                    max_turns=args.max_turns,
                )
            else:
                run_coding_agent(
                    target_file,
                    client=client,
                    config=config,
                    write_output=not args.no_write,
                )
        else:
            print(f"ERROR: unsupported agent: {args.agent}")
            return 1
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
