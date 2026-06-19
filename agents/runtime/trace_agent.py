from __future__ import annotations

import argparse
import datetime as dt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import time
import uuid
import webbrowser
from pathlib import Path

from runner import (
    BaseClient,
    build_client,
    build_default_config,
    format_repo_relative_or_absolute,
    run_coding_agent,
    run_doc_agent,
    run_hive_agent,
    run_pr_agent,
    save_text,
)


SCRIPT_DIR = Path(__file__).resolve().parent
AGENTS_DIR = SCRIPT_DIR.parent
REPO_ROOT = AGENTS_DIR.parent


def safe_read_json(path: Path) -> dict[str, object] | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def compact_text(value: object) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def tokenize_query(value: str) -> list[str]:
    return [token for token in re.split(r"\s+", value.lower().strip()) if token]


def clip_text(value: object, limit: int = 280) -> str:
    text = compact_text(value)
    if len(text) <= limit:
        return text
    return text[: max(limit - 3, 0)].rstrip() + "..."


def estimate_tokens(value: object) -> int:
    text = str(value or "")
    if not text:
        return 0
    # Lightweight heuristic for watcher visibility without an external tokenizer dependency.
    return max(1, int(round(len(text) / 4)))


def request_token_estimate(payload: dict[str, object]) -> int:
    stored = payload.get("token_estimate")
    if isinstance(stored, int):
        return stored
    return estimate_tokens(payload.get("system_prompt")) + estimate_tokens(payload.get("user_message"))


def response_token_estimate(payload: dict[str, object]) -> int:
    stored = payload.get("token_estimate")
    if isinstance(stored, int):
        return stored
    return estimate_tokens(payload.get("response_text"))


def format_model_label(payload: dict[str, object]) -> str:
    provider = str(payload.get("provider") or "").strip()
    model = str(payload.get("model") or "").strip()
    if provider and model:
        return f"{provider}/{model}"
    return model or provider


def parse_iso_timestamp(value: object) -> dt.datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    normalized = text.replace("Z", "+00:00")
    try:
        parsed = dt.datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=dt.timezone.utc)
    return parsed


def format_timestamp(value: object) -> str:
    parsed = parse_iso_timestamp(value)
    if not parsed:
        return ""
    return parsed.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def build_call_search_text(call: dict[str, object]) -> str:
    request_payload = call.get("request") or {}
    response_payload = call.get("response") or {}
    fields = [
        request_payload.get("provider"),
        request_payload.get("model"),
        request_payload.get("requested_model"),
        request_payload.get("user_message"),
        request_payload.get("system_prompt"),
        response_payload.get("provider"),
        response_payload.get("response_text"),
        response_payload.get("model"),
        response_payload.get("requested_model"),
    ]
    return "\n".join(str(field or "") for field in fields).lower()


def summarize_call_preview(call: dict[str, object]) -> str:
    request_payload = call.get("request") or {}
    response_payload = call.get("response") or {}
    prompt_excerpt = clip_text(request_payload.get("user_message"), 130)
    response_excerpt = clip_text(response_payload.get("response_text"), 130)
    parts = []
    if prompt_excerpt:
        parts.append(f"Prompt ({request_token_estimate(request_payload)} tok): {prompt_excerpt}")
    if response_excerpt:
        parts.append(f"Response ({response_token_estimate(response_payload)} tok): {response_excerpt}")
    return "\n".join(parts)


def build_run_search_text(run: dict[str, object]) -> str:
    manifest = run.get("manifest") or {}
    fields = [
        manifest.get("run_id"),
        manifest.get("agent"),
        manifest.get("target_file"),
        manifest.get("mode"),
        manifest.get("engine"),
    ]
    call_text = [build_call_search_text(call) for call in run.get("calls") or []]
    return "\n".join(str(field or "") for field in fields + call_text).lower()


def run_started_at(run: dict[str, object]) -> str:
    manifest = run.get("manifest") or {}
    started_at = str(manifest.get("started_at_utc") or "").strip()
    if started_at:
        return started_at
    for call in run.get("calls") or []:
        request_payload = call.get("request") or {}
        response_payload = call.get("response") or {}
        for candidate in [request_payload.get("timestamp_utc"), response_payload.get("timestamp_utc")]:
            if candidate:
                return str(candidate)
    return ""


def run_total_duration_ms(run: dict[str, object]) -> int:
    total = 0
    for call in run.get("calls") or []:
        response_payload = call.get("response") or {}
        duration_ms = response_payload.get("duration_ms")
        if isinstance(duration_ms, (int, float)):
            total += int(duration_ms)
    return total


def run_completion_ratio(run: dict[str, object]) -> str:
    calls = run.get("calls") or []
    completed = sum(1 for call in calls if call.get("response"))
    return f"{completed}/{len(calls)}"


def matches_query(haystack: str, query: str) -> bool:
    tokens = tokenize_query(query)
    if not tokens:
        return True
    return all(token in haystack for token in tokens)


def build_preview_text(selected_call: dict[str, object] | None) -> str:
    if not selected_call:
        return ""
    request_payload = selected_call.get("request") or {}
    response_payload = selected_call.get("response") or {}
    sections = [
        f"CALL {selected_call.get('call_index')}",
        f"REQUEST TOKENS (est): {request_token_estimate(request_payload)}",
        f"RESPONSE TOKENS (est): {response_token_estimate(response_payload)}",
        "",
        "REQUEST USER MESSAGE",
        "--------------------",
        str(request_payload.get("user_message") or "[empty]"),
        "",
        "RESPONSE TEXT",
        "-------------",
        str(response_payload.get("response_text") or "[response not written yet]"),
    ]
    return "\n".join(sections).strip()


class TracingClient(BaseClient):
    def __init__(
        self,
        inner: BaseClient,
        *,
        trace_dir: Path,
        agent: str,
        target_file: Path,
        mode: str,
        engine: str,
        run_id: str,
    ) -> None:
        self._inner = inner
        self._trace_dir = trace_dir.resolve()
        self._agent = agent
        self._target_file = target_file.resolve()
        self._mode = mode
        self._engine = engine
        self._run_id = run_id
        self._call_index = 0

    def generate(self, *, model: str, system_prompt: str, user_message: str, temperature: float) -> str:
        self._call_index += 1
        started_at = dt.datetime.now(dt.timezone.utc)
        trace_stub = self._trace_dir / f"{self._run_id}_{self._call_index:03d}"
        provider = self._inner.provider_name()
        effective_model = self._inner.effective_model(model)

        request_payload = {
            "run_id": self._run_id,
            "call_index": self._call_index,
            "phase": "request",
            "timestamp_utc": started_at.isoformat(),
            "agent": self._agent,
            "target_file": format_repo_relative_or_absolute(self._target_file),
            "mode": self._mode,
            "engine": self._engine,
            "provider": provider,
            "model": effective_model,
            "requested_model": model,
            "temperature": temperature,
            "token_estimate": estimate_tokens(system_prompt) + estimate_tokens(user_message),
            "system_prompt": system_prompt,
            "user_message": user_message,
        }
        save_text(trace_stub.with_name(trace_stub.name + "_request.json"), json.dumps(request_payload, ensure_ascii=False, indent=2))

        try:
            response_text = self._inner.generate(
                model=model,
                system_prompt=system_prompt,
                user_message=user_message,
                temperature=temperature,
            )
        except Exception as exc:
            finished_at = dt.datetime.now(dt.timezone.utc)
            response_payload = {
                "run_id": self._run_id,
                "call_index": self._call_index,
                "phase": "response",
                "timestamp_utc": finished_at.isoformat(),
                "agent": self._agent,
                "target_file": format_repo_relative_or_absolute(self._target_file),
                "mode": self._mode,
                "engine": self._engine,
                "provider": provider,
                "model": effective_model,
                "requested_model": model,
                "temperature": temperature,
                "duration_ms": int((finished_at - started_at).total_seconds() * 1000),
                "token_estimate": 0,
                "response_text": "",
                "error": f"{exc.__class__.__name__}: {exc}",
            }
            save_text(trace_stub.with_name(trace_stub.name + "_response.json"), json.dumps(response_payload, ensure_ascii=False, indent=2))
            raise

        finished_at = dt.datetime.now(dt.timezone.utc)
        response_payload = {
            "run_id": self._run_id,
            "call_index": self._call_index,
            "phase": "response",
            "timestamp_utc": finished_at.isoformat(),
            "agent": self._agent,
            "target_file": format_repo_relative_or_absolute(self._target_file),
            "mode": self._mode,
            "engine": self._engine,
            "provider": provider,
            "model": effective_model,
            "requested_model": model,
            "temperature": temperature,
            "duration_ms": int((finished_at - started_at).total_seconds() * 1000),
            "token_estimate": estimate_tokens(response_text),
            "response_text": response_text,
        }
        save_text(trace_stub.with_name(trace_stub.name + "_response.json"), json.dumps(response_payload, ensure_ascii=False, indent=2))
        return response_text


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Trace HIVE_WEB agent request/response payloads")
    parser.add_argument("agent", nargs="?", choices=["doc", "pr", "hive", "hive_agent", "code", "coding_agent", "bee_agent"], help="Agent to run")
    parser.add_argument("file", nargs="?", help="Path to the file to process")
    parser.add_argument("--mode", choices=["live", "fixture"], default="live", help="Execution mode")
    parser.add_argument("--response-file", help="Fixture response file when --mode fixture is selected")
    parser.add_argument("--engine", choices=["classic", "langgraph"], default="classic", help="Execution engine for Bee/Coding runs")
    parser.add_argument("--max-turns", type=int, default=3, help="Maximum turns for langgraph runs")
    parser.add_argument("--date", default=dt.date.today().strftime("%Y-%m-%d"), help="Override date for Doc_Agent")
    parser.add_argument("--output-dir", help="Override Doc_Agent draft output directory")
    parser.add_argument("--report-dir", help="Override report output directory")
    parser.add_argument("--trace-dir", help="Directory to write request/response traces")
    parser.add_argument("--watch", action="store_true", help="Watch the trace directory and print new request/response payloads to the terminal")
    parser.add_argument("--gui", action="store_true", help="Open the browser trace viewer for watched traces")
    parser.add_argument("--poll-interval", type=float, default=0.75, help="Polling interval in seconds for watch/viewer refresh")
    parser.add_argument("--no-write", action="store_true", help="Run without writing normal agent outputs")
    args = parser.parse_args()
    if not (args.watch or args.gui) and (not args.agent or not args.file):
        parser.error("the following arguments are required: agent, file")
    return args


def print_trace_payload(payload: dict[str, object]) -> None:
    phase = str(payload.get("phase") or "").upper()
    call_index = payload.get("call_index") or "?"
    agent = payload.get("agent") or ""
    target_file = payload.get("target_file") or ""
    timestamp = payload.get("timestamp_utc") or ""
    print("")
    print(f"===== {phase} | agent={agent} | call={call_index} | time={timestamp} =====", flush=True)
    print(f"target_file: {target_file}", flush=True)
    if phase == "REQUEST":
        print(f"model: {format_model_label(payload)}", flush=True)
        if payload.get("requested_model") and payload.get("requested_model") != payload.get("model"):
            print(f"requested_model: {payload.get('requested_model')}", flush=True)
        print(f"temperature: {payload.get('temperature') or ''}", flush=True)
        print(f"token_estimate: {request_token_estimate(payload)}", flush=True)
        print("", flush=True)
        print("--- SYSTEM PROMPT ---", flush=True)
        print(str(payload.get("system_prompt") or ""), flush=True)
        print("", flush=True)
        print("--- USER MESSAGE ---", flush=True)
        print(str(payload.get("user_message") or ""), flush=True)
    elif phase == "RESPONSE":
        print(f"model: {format_model_label(payload)}", flush=True)
        if payload.get("requested_model") and payload.get("requested_model") != payload.get("model"):
            print(f"requested_model: {payload.get('requested_model')}", flush=True)
        print(f"duration_ms: {payload.get('duration_ms') or ''}", flush=True)
        print(f"token_estimate: {response_token_estimate(payload)}", flush=True)
        print("", flush=True)
        print("--- RESPONSE TEXT ---", flush=True)
        print(str(payload.get("response_text") or ""), flush=True)


def load_trace_runs(trace_dir: Path) -> list[dict[str, object]]:
    trace_dir = trace_dir.resolve()
    if not trace_dir.exists():
        return []

    runs: dict[str, dict[str, object]] = {}
    for path in sorted(trace_dir.glob("*_manifest.json")):
        manifest = safe_read_json(path)
        if not manifest:
            continue
        run_id = str(manifest.get("run_id") or "").strip()
        if not run_id:
            continue
        runs[run_id] = {
            "run_id": run_id,
            "manifest": manifest,
            "calls": {},
        }

    for path in sorted(trace_dir.glob("*.json")):
        if path.name.endswith("_manifest.json"):
            continue
        if not (path.name.endswith("_request.json") or path.name.endswith("_response.json")):
            continue
        payload = safe_read_json(path)
        if not payload:
            continue
        run_id = str(payload.get("run_id") or "").strip()
        if not run_id:
            continue
        run = runs.setdefault(run_id, {"run_id": run_id, "manifest": {}, "calls": {}})
        call_index = int(payload.get("call_index") or 0)
        if call_index <= 0:
            continue
        call = run["calls"].setdefault(call_index, {"call_index": call_index, "request": None, "response": None})
        phase = str(payload.get("phase") or "").lower()
        if phase == "request":
            call["request"] = payload
        elif phase == "response":
            call["response"] = payload

    items = []
    for run in runs.values():
        call_items = [run["calls"][index] for index in sorted(run["calls"])]
        manifest = dict(run.get("manifest") or {})
        if not manifest:
            first_request = next((call.get("request") for call in call_items if call.get("request")), None) or {}
            manifest = {
                "run_id": run["run_id"],
                "agent": first_request.get("agent") or "",
                "target_file": first_request.get("target_file") or "",
                "mode": first_request.get("mode") or "",
                "engine": first_request.get("engine") or "",
                "started_at_utc": first_request.get("timestamp_utc") or "",
            }
        started_at = run_started_at({"manifest": manifest, "calls": call_items})
        items.append({
            "run_id": run["run_id"],
            "manifest": manifest,
            "calls": call_items,
            "started_at_utc": started_at,
            "search_text": "",
        })
    for item in items:
        item["search_text"] = build_run_search_text(item)
    items.sort(key=lambda item: parse_iso_timestamp(item.get("started_at_utc")) or dt.datetime.min.replace(tzinfo=dt.timezone.utc), reverse=True)
    return items


def watch_trace_directory(trace_dir: Path, poll_interval: float) -> int:
    trace_dir = trace_dir.resolve()
    trace_dir.mkdir(parents=True, exist_ok=True)
    seen = {path.name for path in trace_dir.glob("*.json")}
    print(f"Watching trace directory: {trace_dir}", flush=True)
    print("Waiting for new request/response payloads from the website...", flush=True)
    try:
        while True:
            current_files = sorted(trace_dir.glob("*.json"), key=lambda path: path.stat().st_mtime)
            for path in current_files:
                if path.name in seen:
                    continue
                seen.add(path.name)
                if not (path.name.endswith("_request.json") or path.name.endswith("_response.json")):
                    continue
                payload = safe_read_json(path)
                if not payload:
                    print(f"WARNING: Skipped unreadable trace file {path.name}", flush=True)
                    continue
                print_trace_payload(payload)
            time.sleep(max(poll_interval, 0.1))
    except KeyboardInterrupt:
        print("\nStopped watching trace directory.", flush=True)
        return 0


def _launch_legacy_trace_gui(trace_dir: Path, poll_interval: float) -> int:
    try:
        import tkinter as tk
        from tkinter import ttk
    except ImportError as exc:
        print(f"ERROR: Tkinter is not available in this Python environment: {exc}")
        return 1

    trace_dir = trace_dir.resolve()
    trace_dir.mkdir(parents=True, exist_ok=True)

    root = tk.Tk()
    root.title("HIVE_WEB Trace Viewer")
    root.geometry("1680x980")
    root.minsize(1240, 760)

    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except tk.TclError:
        pass
    palette = {
        "bg": "#f4efe6",
        "panel": "#fbf8f2",
        "panel_alt": "#f1e7d8",
        "border": "#cdbda6",
        "text": "#1d2430",
        "muted": "#665f57",
        "accent": "#c15c2d",
        "accent_soft": "#e7b08a",
        "selection": "#264653",
        "selection_text": "#f6f4ef",
        "match": "#f8e16c",
        "detail_match": "#ff8a5b",
    }
    root.configure(bg=palette["bg"])
    style.configure(".", background=palette["bg"], foreground=palette["text"])
    style.configure("TFrame", background=palette["bg"])
    style.configure("TLabel", background=palette["bg"], foreground=palette["text"])
    style.configure("TCheckbutton", background=palette["bg"], foreground=palette["text"])
    style.configure("TButton", background=palette["panel_alt"], foreground=palette["text"], bordercolor=palette["border"])
    style.map("TButton", background=[("active", palette["accent_soft"])])
    style.configure("TEntry", fieldbackground="#fffdf9", foreground=palette["text"])
    style.configure("TCombobox", fieldbackground="#fffdf9", foreground=palette["text"])
    style.configure("TNotebook", background=palette["bg"], borderwidth=0)
    style.configure("TNotebook.Tab", background=palette["panel_alt"], foreground=palette["text"], padding=(12, 6))
    style.map("TNotebook.Tab", background=[("selected", palette["panel"])], foreground=[("selected", palette["accent"])])
    style.configure("Trace.TLabelframe", padding=8)
    style.configure("Trace.TLabelframe.Label", background=palette["bg"], foreground=palette["accent"], font=("Segoe UI Semibold", 11))
    style.configure("TraceTitle.TLabel", font=("Segoe UI Semibold", 10))

    search_var = tk.StringVar()
    detail_search_var = tk.StringVar()
    agent_var = tk.StringVar(value="All")
    scope_var = tk.StringVar(value="All")
    auto_refresh_var = tk.BooleanVar(value=True)
    status_var = tk.StringVar(value=f"Watching {trace_dir}")
    summary_var = tk.StringVar(value="No run selected")
    result_var = tk.StringVar(value="0 runs")
    detail_meta_var = tk.StringVar(value="")
    detail_search_status_var = tk.StringVar(value="No detail search")
    last_refresh_var = tk.StringVar(value="Not refreshed yet")
    run_ids: list[str] = []
    runs_by_id: dict[str, dict[str, object]] = {}
    current_run_id: str | None = None
    current_call_index: int | None = None
    current_panel = "request"

    root.columnconfigure(0, weight=1)
    root.rowconfigure(1, weight=1)

    toolbar = ttk.Frame(root, padding=10)
    toolbar.grid(row=0, column=0, sticky="ew")
    toolbar.columnconfigure(9, weight=1)

    ttk.Label(toolbar, text="Search").grid(row=0, column=0, sticky="w")
    search_entry = ttk.Entry(toolbar, textvariable=search_var, width=42)
    search_entry.grid(row=0, column=1, padx=(6, 12), sticky="ew")

    ttk.Label(toolbar, text="Agent").grid(row=0, column=2, sticky="w")
    agent_combo = ttk.Combobox(toolbar, textvariable=agent_var, values=("All", "doc", "pr", "hive", "hive_agent", "code", "coding_agent", "bee_agent", "ask_agent"), state="readonly", width=16)
    agent_combo.grid(row=0, column=3, padx=(6, 12), sticky="w")

    ttk.Label(toolbar, text="Scope").grid(row=0, column=4, sticky="w")
    scope_combo = ttk.Combobox(toolbar, textvariable=scope_var, values=("All", "Manifest", "Prompt", "Response"), state="readonly", width=14)
    scope_combo.grid(row=0, column=5, padx=(6, 12), sticky="w")

    ttk.Checkbutton(toolbar, text="Auto refresh", variable=auto_refresh_var).grid(row=0, column=6, padx=(0, 12), sticky="w")
    ttk.Button(toolbar, text="Refresh", command=lambda: refresh_runs(True)).grid(row=0, column=7, padx=(0, 8), sticky="w")
    ttk.Button(toolbar, text="Copy Panel", command=lambda: copy_active_panel()).grid(row=0, column=8, padx=(0, 12), sticky="w")
    ttk.Label(toolbar, textvariable=status_var).grid(row=0, column=9, sticky="e")

    paned = ttk.Panedwindow(root, orient="horizontal")
    paned.grid(row=1, column=0, sticky="nsew", padx=10, pady=(0, 10))

    run_frame = ttk.LabelFrame(paned, text="Trace Runs", style="Trace.TLabelframe")
    run_frame.columnconfigure(0, weight=1)
    run_frame.rowconfigure(1, weight=1)
    run_header = ttk.Frame(run_frame)
    run_header.grid(row=0, column=0, columnspan=2, sticky="ew", pady=(0, 8))
    run_header.columnconfigure(1, weight=1)
    ttk.Label(run_header, textvariable=result_var, style="TraceTitle.TLabel").grid(row=0, column=0, sticky="w")
    ttk.Label(run_header, textvariable=last_refresh_var).grid(row=0, column=1, sticky="e")
    run_list = tk.Listbox(run_frame, width=56, exportselection=False, activestyle="none")
    run_list.grid(row=1, column=0, sticky="nsew")
    run_scroll = ttk.Scrollbar(run_frame, orient="vertical", command=run_list.yview)
    run_scroll.grid(row=1, column=1, sticky="ns")
    run_list.configure(yscrollcommand=run_scroll.set)

    call_frame = ttk.LabelFrame(paned, text="Calls", style="Trace.TLabelframe")
    call_frame.rowconfigure(1, weight=1)
    call_frame.columnconfigure(0, weight=1)
    ttk.Label(call_frame, textvariable=detail_meta_var, wraplength=320, justify="left").grid(row=0, column=0, columnspan=2, sticky="ew", pady=(0, 8))
    call_list = tk.Listbox(call_frame, width=36, exportselection=False, activestyle="none")
    call_list.grid(row=1, column=0, sticky="nsew")
    call_scroll = ttk.Scrollbar(call_frame, orient="vertical", command=call_list.yview)
    call_scroll.grid(row=1, column=1, sticky="ns")
    call_list.configure(yscrollcommand=call_scroll.set)

    detail_frame = ttk.LabelFrame(paned, text="Trace Detail", style="Trace.TLabelframe")
    detail_frame.rowconfigure(3, weight=1)
    detail_frame.columnconfigure(0, weight=1)

    ttk.Label(detail_frame, textvariable=summary_var).grid(row=0, column=0, sticky="ew", pady=(0, 8))
    ttk.Label(detail_frame, text="Search matches are highlighted in the active panel. Use Scope to focus prompt/response content.", foreground=palette["muted"], wraplength=840, justify="left").grid(row=1, column=0, sticky="ew", pady=(0, 8))
    detail_toolbar = ttk.Frame(detail_frame)
    detail_toolbar.grid(row=2, column=0, sticky="ew", pady=(0, 8))
    detail_toolbar.columnconfigure(5, weight=1)
    ttk.Label(detail_toolbar, text="Find in panel").grid(row=0, column=0, sticky="w")
    detail_search_entry = ttk.Entry(detail_toolbar, textvariable=detail_search_var, width=28)
    detail_search_entry.grid(row=0, column=1, padx=(6, 8), sticky="w")
    ttk.Button(detail_toolbar, text="Prev", command=lambda: goto_detail_match(-1)).grid(row=0, column=2, padx=(0, 6), sticky="w")
    ttk.Button(detail_toolbar, text="Next", command=lambda: goto_detail_match(1)).grid(row=0, column=3, padx=(0, 10), sticky="w")
    ttk.Button(detail_toolbar, text="Copy Visible", command=lambda: copy_active_panel()).grid(row=0, column=4, padx=(0, 10), sticky="w")
    ttk.Label(detail_toolbar, textvariable=detail_search_status_var).grid(row=0, column=5, sticky="e")
    notebook = ttk.Notebook(detail_frame)
    notebook.grid(row=3, column=0, sticky="nsew")

    paned.add(run_frame, weight=2)
    paned.add(call_frame, weight=1)
    paned.add(detail_frame, weight=4)

    panel_widgets: dict[str, tk.Text] = {}
    active_search_tokens: list[str] = []
    panel_cache: dict[str, str] = {}
    detail_match_ranges: list[tuple[str, str]] = []
    detail_match_index = -1
    last_render_signature: tuple[object, ...] | None = None

    def add_text_tab(key: str, title: str) -> None:
        frame = ttk.Frame(notebook, padding=4)
        frame.rowconfigure(0, weight=1)
        frame.columnconfigure(0, weight=1)
        text = tk.Text(
            frame,
            wrap="word",
            font=("Cascadia Code", 10),
            bg="#fffdf9",
            fg=palette["text"],
            insertbackground=palette["text"],
            selectbackground=palette["selection"],
            selectforeground=palette["selection_text"],
            relief="flat",
            borderwidth=0,
            padx=12,
            pady=12,
        )
        text.grid(row=0, column=0, sticky="nsew")
        scroll = ttk.Scrollbar(frame, orient="vertical", command=text.yview)
        scroll.grid(row=0, column=1, sticky="ns")
        text.configure(yscrollcommand=scroll.set)
        notebook.add(frame, text=title)
        panel_widgets[key] = text

    add_text_tab("manifest", "Manifest")
    add_text_tab("request", "Request")
    add_text_tab("response", "Response")
    add_text_tab("preview", "Preview")

    run_list.configure(
        bg=palette["panel"],
        fg=palette["text"],
        selectbackground=palette["selection"],
        selectforeground=palette["selection_text"],
        highlightthickness=1,
        highlightbackground=palette["border"],
        highlightcolor=palette["accent"],
        relief="flat",
        font=("Segoe UI", 10),
    )
    call_list.configure(
        bg=palette["panel"],
        fg=palette["text"],
        selectbackground=palette["selection"],
        selectforeground=palette["selection_text"],
        highlightthickness=1,
        highlightbackground=palette["border"],
        highlightcolor=palette["accent"],
        relief="flat",
        font=("Segoe UI", 10),
    )

    def set_panel_text(key: str, content: str) -> None:
        widget = panel_widgets[key]
        previous_content = panel_cache.get(key)
        previous_yview = widget.yview()
        if previous_content == (content or ""):
            apply_highlights(key)
            return
        widget.config(state="normal")
        widget.delete("1.0", "end")
        widget.insert("1.0", content or "")
        panel_cache[key] = content or ""
        apply_highlights(key)
        widget.config(state="disabled")
        if previous_content is not None and previous_yview:
            widget.yview_moveto(previous_yview[0])

    def apply_highlights(key: str) -> None:
        widget = panel_widgets[key]
        content = panel_cache.get(key, widget.get("1.0", "end-1c"))
        widget.tag_remove("match", "1.0", "end")
        widget.tag_remove("detail_match", "1.0", "end")
        widget.tag_remove("detail_match_active", "1.0", "end")
        widget.tag_configure("match", background=palette["match"], foreground="#111111")
        widget.tag_configure("detail_match", background=palette["accent_soft"], foreground="#111111")
        widget.tag_configure("detail_match_active", background=palette["detail_match"], foreground="#111111")
        if active_search_tokens:
            lowered = content.lower()
            for token in active_search_tokens:
                start_at = 0
                while token:
                    index = lowered.find(token, start_at)
                    if index < 0:
                        break
                    widget.tag_add("match", f"1.0+{index}c", f"1.0+{index + len(token)}c")
                    start_at = index + len(token)
        if key == current_panel:
            refresh_detail_search_results(scroll_to_active=False)

    def refresh_detail_search_results(scroll_to_active: bool = False) -> None:
        nonlocal detail_match_ranges, detail_match_index
        widget = panel_widgets.get(current_panel)
        if not widget:
            detail_match_ranges = []
            detail_match_index = -1
            detail_search_status_var.set("No active panel")
            return
        content = panel_cache.get(current_panel, widget.get("1.0", "end-1c"))
        query = detail_search_var.get().strip().lower()
        widget.tag_remove("detail_match", "1.0", "end")
        widget.tag_remove("detail_match_active", "1.0", "end")
        if not query:
            detail_match_ranges = []
            detail_match_index = -1
            detail_search_status_var.set("No detail search")
            return
        detail_match_ranges = []
        lowered = content.lower()
        start_at = 0
        while True:
            index = lowered.find(query, start_at)
            if index < 0:
                break
            start = f"1.0+{index}c"
            end = f"1.0+{index + len(query)}c"
            detail_match_ranges.append((start, end))
            widget.tag_add("detail_match", start, end)
            start_at = index + max(len(query), 1)
        if not detail_match_ranges:
            detail_match_index = -1
            detail_search_status_var.set("0 matches")
            return
        if detail_match_index < 0 or detail_match_index >= len(detail_match_ranges):
            detail_match_index = 0
        highlight_active_detail_match(scroll_to_active=scroll_to_active)

    def highlight_active_detail_match(scroll_to_active: bool = True) -> None:
        widget = panel_widgets.get(current_panel)
        if not widget or not detail_match_ranges:
            return
        widget.tag_remove("detail_match_active", "1.0", "end")
        start, end = detail_match_ranges[detail_match_index]
        widget.tag_add("detail_match_active", start, end)
        detail_search_status_var.set(f"{detail_match_index + 1} / {len(detail_match_ranges)} matches")
        if scroll_to_active:
            widget.see(start)

    def goto_detail_match(direction: int) -> None:
        nonlocal detail_match_index
        refresh_detail_search_results(scroll_to_active=False)
        if not detail_match_ranges:
            return
        detail_match_index = (detail_match_index + direction) % len(detail_match_ranges)
        highlight_active_detail_match(scroll_to_active=True)

    def build_run_label(run: dict[str, object]) -> str:
        manifest = run.get("manifest") or {}
        agent = str(manifest.get("agent") or "?")
        target = Path(str(manifest.get("target_file") or ""))
        started_at = format_timestamp(run.get("started_at_utc")) or "Unknown start"
        call_count = len(run.get("calls") or [])
        completed = run_completion_ratio(run)
        duration = run_total_duration_ms(run)
        request_tokens = sum(request_token_estimate(call.get("request") or {}) for call in run.get("calls") or [])
        response_tokens = sum(response_token_estimate(call.get("response") or {}) for call in run.get("calls") or [])
        preview = clip_text(summarize_call_preview((run.get("calls") or [None])[0]), 72)
        parts = [
            started_at,
            f"{agent:<11}",
            target.name or "[unknown target]",
            f"calls={call_count}",
            f"done={completed}",
            f"tok={request_tokens}/{response_tokens}",
        ]
        if duration:
            parts.append(f"{duration} ms")
        label = " | ".join(parts)
        return label if not preview else f"{label}\n{preview}"

    def render_run_detail() -> None:
        nonlocal last_render_signature
        run = runs_by_id.get(current_run_id or "")
        if not run:
            summary_var.set("No run selected")
            detail_meta_var.set("")
            detail_search_status_var.set("No detail search")
            panel_cache.clear()
            last_render_signature = None
            for key in panel_widgets:
                set_panel_text(key, "")
            return

        manifest = run.get("manifest") or {}
        calls = run.get("calls") or []
        selected_call = None
        if current_call_index is not None:
            selected_call = next((call for call in calls if int(call.get("call_index") or 0) == current_call_index), None)
        if selected_call is None and calls:
            selected_call = calls[0]

        request_payload = selected_call.get("request") if selected_call else {}
        response_payload = selected_call.get("response") if selected_call else {}
        render_signature = (
            run.get("run_id"),
            int(selected_call.get("call_index") or 0) if selected_call else 0,
            str((request_payload or {}).get("timestamp_utc") or ""),
            str((response_payload or {}).get("timestamp_utc") or ""),
            str((response_payload or {}).get("duration_ms") or ""),
        )

        summary_var.set(
            f"{manifest.get('agent') or ''} | {Path(str(manifest.get('target_file') or '')).name or '[unknown target]'} | "
            f"run_id={run.get('run_id') or ''}"
        )
        detail_meta_var.set(
            "Started: "
            + (format_timestamp(run.get("started_at_utc")) or "Unknown")
            + f"    Calls: {len(calls)}"
            + f"    Completed: {run_completion_ratio(run)}"
            + f"    Total response time: {run_total_duration_ms(run)} ms"
            + f"    Request tokens: {sum(request_token_estimate(call.get('request') or {}) for call in calls)}"
            + f"    Response tokens: {sum(response_token_estimate(call.get('response') or {}) for call in calls)}"
        )
        if render_signature == last_render_signature:
            refresh_detail_search_results(scroll_to_active=False)
            return
        last_render_signature = render_signature
        set_panel_text("manifest", json.dumps(manifest, ensure_ascii=False, indent=2))
        if selected_call:
            request_meta = dict(request_payload or {})
            response_meta = dict(response_payload or {})
            request_meta.setdefault("token_estimate", request_token_estimate(request_meta))
            response_meta.setdefault("token_estimate", response_token_estimate(response_meta))
            set_panel_text("request", json.dumps(request_meta, ensure_ascii=False, indent=2))
            set_panel_text("response", json.dumps(response_meta, ensure_ascii=False, indent=2))
            set_panel_text("preview", build_preview_text(selected_call))
        else:
            set_panel_text("request", "")
            set_panel_text("response", "")
            set_panel_text("preview", "")

    def refresh_call_list() -> None:
        nonlocal current_call_index
        call_list.delete(0, "end")
        run = runs_by_id.get(current_run_id or "")
        calls = (run or {}).get("calls") or []
        selected_position = 0
        for index, call in enumerate(calls):
            request_payload = call.get("request") or {}
            response_payload = call.get("response") or {}
            model = format_model_label(request_payload) or format_model_label(response_payload) or "?"
            duration_ms = response_payload.get("duration_ms")
            request_tokens = request_token_estimate(request_payload)
            response_tokens = response_token_estimate(response_payload)
            phase_flags = []
            if request_payload:
                phase_flags.append("REQ")
            if response_payload:
                phase_flags.append("RESP")
            label = f"Call {call.get('call_index')} | {'/'.join(phase_flags) or 'PENDING'} | {model}"
            label += f" | tok {request_tokens}/{response_tokens}"
            if duration_ms is not None:
                label += f" | {duration_ms} ms"
            preview = summarize_call_preview(call)
            if preview:
                label += f"\n{clip_text(preview, 88)}"
            call_list.insert("end", label)
            if int(call.get("call_index") or 0) == current_call_index:
                selected_position = index
        if calls:
            call_list.selection_clear(0, "end")
            call_list.selection_set(selected_position)
            call_list.activate(selected_position)
            call_list.see(selected_position)
            if current_call_index is None:
                selected_call = calls[selected_position]
                if isinstance(selected_call, dict):
                    current_call_index = int(selected_call.get("call_index") or 0)
        else:
            current_call_index = None
        render_run_detail()

    def refresh_runs(force: bool = False) -> None:
        nonlocal current_run_id, current_call_index
        if not force and not auto_refresh_var.get():
            return

        trace_runs = load_trace_runs(trace_dir)
        search_text = search_var.get().strip().lower()
        active_search_tokens[:] = tokenize_query(search_text)
        agent_filter = agent_var.get()
        scope_filter = scope_var.get()
        filtered_runs = []
        for run in trace_runs:
            manifest = run.get("manifest") or {}
            agent = str(manifest.get("agent") or "")
            if agent_filter != "All" and agent != agent_filter:
                continue
            if scope_filter == "Manifest":
                haystack = json.dumps(manifest, ensure_ascii=False).lower()
            elif scope_filter == "Prompt":
                haystack = "\n".join(
                    str((call.get("request") or {}).get("user_message") or "")
                    + "\n"
                    + str((call.get("request") or {}).get("system_prompt") or "")
                    for call in run.get("calls") or []
                ).lower()
            elif scope_filter == "Response":
                haystack = "\n".join(
                    str((call.get("response") or {}).get("response_text") or "")
                    for call in run.get("calls") or []
                ).lower()
            else:
                haystack = str(run.get("search_text") or "").lower()
            if search_text and not matches_query(haystack, search_text):
                continue
            filtered_runs.append(run)

        previous_run_id = current_run_id
        runs_by_id.clear()
        run_ids.clear()
        run_list.delete(0, "end")
        for run in filtered_runs:
            run_id = str(run.get("run_id") or "")
            runs_by_id[run_id] = run
            run_ids.append(run_id)
            run_list.insert("end", build_run_label(run))

        current_run_id = previous_run_id if previous_run_id in runs_by_id else (run_ids[0] if run_ids else None)
        if current_run_id in run_ids:
            selected_index = run_ids.index(current_run_id)
            run_list.selection_clear(0, "end")
            run_list.selection_set(selected_index)
            run_list.activate(selected_index)
            run_list.see(selected_index)
        else:
            current_call_index = None
        result_var.set(f"{len(filtered_runs)} runs shown")
        last_refresh_var.set(f"Refreshed {dt.datetime.now().strftime('%H:%M:%S')}")
        status_var.set(f"{len(filtered_runs)} runs | scope={scope_filter.lower()} | watching {trace_dir}")
        refresh_call_list()

    def copy_active_panel() -> None:
        widget = panel_widgets.get(current_panel)
        if not widget:
            return
        content = widget.get("1.0", "end-1c")
        root.clipboard_clear()
        root.clipboard_append(content)
        status_var.set(f"Copied {current_panel} panel")

    def on_run_select(_event = None) -> None:
        selection = run_list.curselection()
        if not selection:
            return
        nonlocal current_run_id, current_call_index
        current_run_id = run_ids[selection[0]]
        current_call_index = None
        refresh_call_list()

    def on_call_select(_event = None) -> None:
        selection = call_list.curselection()
        run = runs_by_id.get(current_run_id or "")
        calls = (run or {}).get("calls") or []
        if not selection or not calls:
            return
        nonlocal current_call_index
        selected_call = calls[selection[0]]
        current_call_index = int(selected_call.get("call_index") or 0)
        render_run_detail()

    def on_tab_change(_event = None) -> None:
        nonlocal current_panel
        tab_id = notebook.select()
        titles = dict(zip(notebook.tabs(), ["manifest", "request", "response", "preview"]))
        current_panel = titles.get(tab_id, "request")
        render_run_detail()

    def schedule_refresh() -> None:
        refresh_runs(False)
        root.after(int(max(poll_interval, 0.25) * 1000), schedule_refresh)

    run_list.bind("<<ListboxSelect>>", on_run_select)
    call_list.bind("<<ListboxSelect>>", on_call_select)
    notebook.bind("<<NotebookTabChanged>>", on_tab_change)
    search_entry.bind("<KeyRelease>", lambda _event: refresh_runs(True))
    agent_combo.bind("<<ComboboxSelected>>", lambda _event: refresh_runs(True))
    scope_combo.bind("<<ComboboxSelected>>", lambda _event: refresh_runs(True))
    detail_search_entry.bind("<KeyRelease>", lambda _event: refresh_detail_search_results(scroll_to_active=False))
    detail_search_entry.bind("<Return>", lambda _event: goto_detail_match(1))

    refresh_runs(True)
    search_entry.focus_set()
    schedule_refresh()
    root.mainloop()
    return 0


def launch_trace_gui(trace_dir: Path, poll_interval: float) -> int:
    trace_dir = trace_dir.resolve()
    trace_dir.mkdir(parents=True, exist_ok=True)
    viewer_path = SCRIPT_DIR / "trace_viewer.html"
    if not viewer_path.exists():
        print(f"ERROR: Trace viewer template not found: {viewer_path}")
        return 1

    class TraceViewerHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path in {"/", "/trace_viewer.html"}:
                self._send_file(viewer_path, "text/html; charset=utf-8")
            elif path == "/api/traces":
                self._send_json({
                    "generated_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
                    "poll_interval": poll_interval,
                    "trace_dir": str(trace_dir),
                    "runs": load_trace_runs(trace_dir),
                })
            else:
                self.send_error(404, "Not found")

        def log_message(self, _format: str, *_args: object) -> None:
            return

        def _send_file(self, path: Path, content_type: str) -> None:
            try:
                body = path.read_bytes()
            except OSError:
                self.send_error(500, "Unable to read viewer")
                return
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self._write_body(body)

        def _send_json(self, payload: dict[str, object]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self._write_body(body)

        def _write_body(self, body: bytes) -> None:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                return

    try:
        server = ThreadingHTTPServer(("127.0.0.1", 0), TraceViewerHandler)
    except OSError as exc:
        print(f"ERROR: Could not start trace viewer server: {exc}")
        return 1

    url = f"http://127.0.0.1:{server.server_port}/trace_viewer.html"
    print(f"Trace viewer: {url}")
    print(f"Trace directory: {trace_dir}")
    print("Press Ctrl+C to stop the viewer server.")
    webbrowser.open(url)
    try:
        server.serve_forever(poll_interval=max(min(poll_interval, 1.0), 0.1))
    except KeyboardInterrupt:
        print("\nStopped trace viewer server.")
    finally:
        server.server_close()
    return 0


def main() -> int:
    args = parse_args()
    config = build_default_config(
        output_dir=Path(args.output_dir) if args.output_dir else None,
        report_dir=Path(args.report_dir) if args.report_dir else None,
    )
    trace_dir = Path(args.trace_dir) if args.trace_dir else (config.reports_dir / "agent_traces")

    if args.gui:
        return launch_trace_gui(trace_dir, args.poll_interval)
    if args.watch:
        return watch_trace_directory(trace_dir, args.poll_interval)

    try:
        base_client = build_client(args)
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1

    target_file = Path(args.file)
    if not target_file.is_absolute():
        target_file = (Path.cwd() / target_file).resolve()

    run_id = f"{dt.datetime.now().strftime('%Y%m%dT%H%M%S')}_{args.agent}_{uuid.uuid4().hex[:8]}"
    trace_client = TracingClient(
        base_client,
        trace_dir=trace_dir,
        agent=args.agent,
        target_file=target_file,
        mode=args.mode,
        engine=args.engine,
        run_id=run_id,
    )

    manifest = {
        "run_id": run_id,
        "started_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "agent": args.agent,
        "target_file": format_repo_relative_or_absolute(target_file),
        "mode": args.mode,
        "engine": args.engine,
        "trace_dir": format_repo_relative_or_absolute(trace_dir.resolve()),
    }
    save_text(trace_dir / f"{run_id}_manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))

    try:
        if args.agent == "doc":
            run_doc_agent(
                target_file,
                client=trace_client,
                config=config,
                today=args.date,
                write_output=not args.no_write,
            )
        elif args.agent == "pr":
            run_pr_agent(
                target_file,
                client=trace_client,
                config=config,
                write_output=not args.no_write,
            )
        elif args.agent in {"hive", "hive_agent"}:
            run_hive_agent(
                target_file,
                client=trace_client,
                config=config,
                write_output=not args.no_write,
            )
        else:
            if args.engine == "langgraph":
                from langgraph_engine import run_coding_agent_langgraph

                run_coding_agent_langgraph(
                    target_file,
                    client=trace_client,
                    config=config,
                    write_output=not args.no_write,
                    max_turns=args.max_turns,
                )
            else:
                run_coding_agent(
                    target_file,
                    client=trace_client,
                    config=config,
                    write_output=not args.no_write,
                )
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1

    print(f"Trace saved under: {trace_dir.resolve()}")
    print(f"Run ID: {run_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
