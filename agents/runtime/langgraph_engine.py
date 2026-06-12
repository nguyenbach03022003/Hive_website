from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Any, TypedDict

from dotenv import load_dotenv

SCRIPT_DIR = Path(__file__).resolve().parent
AGENTS_DIR = SCRIPT_DIR.parent
REPO_ROOT = AGENTS_DIR.parent
RUNTIME_DIR = AGENTS_DIR / "runtime"
ROOT_ENV_PATH = REPO_ROOT / ".env"
LOCAL_ENV_PATH = SCRIPT_DIR / ".env"

if str(RUNTIME_DIR) not in sys.path:
    sys.path.insert(0, str(RUNTIME_DIR))

try:
    from langgraph.graph import END, START, StateGraph
except ImportError as exc:  # pragma: no cover - handled by runtime check
    END = START = StateGraph = None
    LANGGRAPH_IMPORT_ERROR = exc
else:
    LANGGRAPH_IMPORT_ERROR = None

from runner import (  # type: ignore[import-not-found]
    BaseClient,
    DeepSeekClient,
    FixtureClient,
    RunnerConfig,
    build_coding_system_prompt,
    build_coding_agent_user_prompt,
    build_default_config,
    coding_agent_observation_paths,
    coding_agent_report_path,
    coding_agent_state_path,
    delete_coding_agent_state,
    execute_coding_agent_tool_calls,
    extract_coding_agent_tool_calls,
    format_repo_relative_or_absolute,
    get_source_graph,
    graph_node_is_terminal,
    is_relative_to,
    merge_source_graph_progress,
    normalize_synthesis_frontmatter,
    parse_coding_agent_status,
    parse_coding_agent_progress,
    read_file,
    render_coding_agent_report,
    resolve_coding_target_path,
    refresh_source_graph_progress,
    save_text,
    summarize_coding_turn,
    verify_coding_agent_outputs,
    write_coding_agent_state,
)


class GraphState(TypedDict):
    synthesis_path: str
    synthesis_content: str
    system_prompt: str
    initial_user_message: str
    write_output: bool
    max_turns: int
    turn: int
    user_message: str
    latest_output: str
    latest_tool_calls: list[dict[str, str]]
    latest_diagnostics: list[str]
    latest_status: str | None
    turn_observations: list[str]
    all_written_paths: list[str]
    all_diagnostics: list[str]
    auto_published_page: str | None
    used_fallback: bool
    verification_checks: list[str]
    finished: bool
    state_payload: dict[str, object]


def require_langgraph() -> None:
    if LANGGRAPH_IMPORT_ERROR is not None:
        raise RuntimeError(
            "LangGraph is not installed for agents/runtime. "
            "Run `python -m pip install -r agents/runtime/requirements.txt`."
        ) from LANGGRAPH_IMPORT_ERROR


def unique_paths(paths: list[Path]) -> list[Path]:
    seen: set[Path] = set()
    ordered: list[Path] = []
    for path in paths:
        resolved = path.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        ordered.append(resolved)
    return ordered


def build_initial_graph_state(
    config: RunnerConfig,
    synthesis_path: Path,
    synthesis_content: str,
    *,
    write_output: bool,
    max_turns: int,
) -> GraphState:
    initial_user_message = ""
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
        "source_graph": [],
        "graph_progress": {},
        "status": "running",
        "runtime": "langgraph",
    }
    return {
        "synthesis_path": str(synthesis_path),
        "synthesis_content": synthesis_content,
        "system_prompt": build_coding_system_prompt(config),
        "initial_user_message": initial_user_message,
        "write_output": write_output,
        "max_turns": max_turns,
        "turn": 0,
        "user_message": "",
        "latest_output": "",
        "latest_tool_calls": [],
        "latest_diagnostics": [],
        "latest_status": None,
        "turn_observations": [],
        "all_written_paths": [],
        "all_diagnostics": [],
        "auto_published_page": None,
        "used_fallback": False,
        "verification_checks": [],
        "finished": False,
        "state_payload": state_payload,
    }


def build_user_message(state: GraphState, config: RunnerConfig) -> str:
    synthesis_path = Path(state["synthesis_path"]).resolve()
    progress = state["state_payload"].get("graph_progress", {})
    if not isinstance(progress, dict):
        progress = {}
    tool_observations = state["state_payload"].get("tool_observations", [])
    if not isinstance(tool_observations, list):
        tool_observations = []
    user_message, _, _ = build_coding_agent_user_prompt(
        config,
        synthesis_path,
        state["synthesis_content"],
        progress={str(key): str(value) for key, value in progress.items()},
        tool_observations=[str(item) for item in tool_observations],
        turn=state["turn"],
    )
    return user_message


def create_coding_graph(client: BaseClient, config: RunnerConfig):
    require_langgraph()

    def prepare_turn(state: GraphState) -> dict[str, object]:
        next_turn = state["turn"] + 1
        prepared_state = dict(state)
        prepared_state["turn"] = next_turn
        return {
            "turn": next_turn,
            "user_message": build_user_message(prepared_state, config),
        }

    def call_model(state: GraphState) -> dict[str, object]:
        output = client.generate(
            model="deepseek-v4-flash",
            system_prompt=state["system_prompt"],
            user_message=state["user_message"],
            temperature=0.1,
        )
        return {"latest_output": output}

    def apply_turn(state: GraphState) -> dict[str, object]:
        synthesis_path = Path(state["synthesis_path"]).resolve()
        synthesis_content = state["synthesis_content"]
        write_output = state["write_output"]
        state_payload = dict(state["state_payload"])
        auto_published_page = (
            Path(state["auto_published_page"]).resolve() if state["auto_published_page"] else None
        )

        tool_calls, diagnostics = extract_coding_agent_tool_calls(state["latest_output"])
        all_diagnostics = [*state["all_diagnostics"], *diagnostics]
        status = parse_coding_agent_status(state["latest_output"])
        source_graph = get_source_graph(config, synthesis_path, synthesis_content)
        graph_progress = state_payload.get("graph_progress", {})
        if not isinstance(graph_progress, dict):
            graph_progress = {}
        graph_progress = {str(key): str(value) for key, value in graph_progress.items()}
        graph_progress = refresh_source_graph_progress(config, source_graph, graph_progress)
        current_node = next(
            (node for node in source_graph if not graph_node_is_terminal(graph_progress, node["id"])),
            None,
        )
        current_node_path = synthesis_path
        if current_node is not None:
            resolved_current = resolve_coding_target_path(str(current_node.get("path") or ""))
            if resolved_current is not None:
                current_node_path = resolved_current
        reported_progress = parse_coding_agent_progress(
            state["latest_output"],
            {str(node["id"]) for node in source_graph},
        )
        graph_progress = merge_source_graph_progress(
            graph_progress,
            reported_progress,
            str(current_node["id"]) if current_node else None,
        )
        turn_written_paths: list[Path] = []
        used_fallback = state["used_fallback"]

        if tool_calls:
            turn_written_paths, new_observations = execute_coding_agent_tool_calls(
                tool_calls,
                write_output=write_output,
                config=config,
                synthesis_path=current_node_path,
                synthesis_content=synthesis_content,
            )
            tool_observations = state_payload.get("tool_observations", [])
            if not isinstance(tool_observations, list):
                tool_observations = []
            state_payload["tool_observations"] = [*tool_observations, *new_observations][-24:]
            publish_tools = {"sync_graph_node", "publish_graph_node", "run_build_or_sync"}
            if any(call["tool"] in publish_tools for call in tool_calls):
                commands_run = state_payload.setdefault("commands_run", [])
                if isinstance(commands_run, list):
                    commands_run.extend(
                        call["tool"] for call in tool_calls if call["tool"] in publish_tools
                    )
            published_candidate = next(
                (
                    path for path in turn_written_paths
                    if is_relative_to(path, config.website_dir / "knowledge") and path.name == "index.html"
                ),
                None,
            )
            if published_candidate:
                auto_published_page = published_candidate
        elif diagnostics:
            tool_observations = state_payload.get("tool_observations", [])
            if not isinstance(tool_observations, list):
                tool_observations = []
            state_payload["tool_observations"] = [
                *tool_observations,
                "tool_parser: invalid coding_agent_tool JSON was ignored. Retry once with strict JSON fields and no comments/trailing commas.",
            ][-24:]

        all_written_paths = unique_paths([Path(path) for path in state["all_written_paths"]] + turn_written_paths)
        turn_checks = verify_coding_agent_outputs(turn_written_paths)
        turn_observation = summarize_coding_turn(
            state["turn"],
            tool_calls=tool_calls,
            written_paths=turn_written_paths,
            verification_checks=turn_checks,
            auto_published_page=auto_published_page,
        )
        observations = [*state["turn_observations"], turn_observation]
        graph_progress = refresh_source_graph_progress(config, source_graph, graph_progress)

        state_turn = {
            "turn": state["turn"],
            "tool_calls": [call["path"] for call in tool_calls],
            "files_written": [format_repo_relative_or_absolute(path) for path in turn_written_paths],
            "verification": turn_checks,
            "diagnostics": diagnostics,
            "observations": [str(item) for item in (state_payload.get("tool_observations") or [])][-6:],
            "status": status or "STOP",
        }
        turns = state_payload.setdefault("turns", [])
        if isinstance(turns, list):
            turns.append(state_turn)
        state_payload["files_written"] = [format_repo_relative_or_absolute(path) for path in all_written_paths]
        state_payload["verification"] = turn_checks
        state_payload["diagnostics"] = all_diagnostics
        state_payload["published_page"] = (
            format_repo_relative_or_absolute(auto_published_page) if auto_published_page else None
        )
        state_payload["source_graph"] = source_graph
        state_payload["graph_progress"] = graph_progress
        observation_tools = {"get_source_graph", "read_file", "list_files", "search_repo"}
        requested_observation = any(call["tool"] in observation_tools for call in tool_calls)
        should_continue = status == "CONTINUE" or requested_observation or (bool(tool_calls) and status != "COMPLETE")
        state_payload["status"] = "running" if should_continue and state["turn"] < state["max_turns"] else "verifying"

        if write_output:
            write_coding_agent_state(coding_agent_state_path(config, synthesis_path), state_payload)

        graph_complete = bool(source_graph) and all(
            graph_node_is_terminal(graph_progress, node["id"]) for node in source_graph
        )
        if status == "COMPLETE" and not graph_complete:
            all_diagnostics.append("Bee_Agent returned STATUS: COMPLETE before every graph node was marked COMPLETE.")
        finished = status == "COMPLETE" or (
            not should_continue
        ) or state["turn"] >= state["max_turns"]
        return {
            "latest_tool_calls": tool_calls,
            "latest_diagnostics": diagnostics,
            "latest_status": status,
            "turn_observations": observations,
            "all_written_paths": [str(path) for path in all_written_paths],
            "all_diagnostics": all_diagnostics,
            "auto_published_page": str(auto_published_page) if auto_published_page else None,
            "used_fallback": used_fallback,
            "verification_checks": turn_checks,
            "finished": finished,
            "state_payload": state_payload,
        }

    def route_after_apply(state: GraphState) -> str:
        return END if state["finished"] else "prepare_turn"

    graph = StateGraph(GraphState)
    graph.add_node("prepare_turn", prepare_turn)
    graph.add_node("call_model", call_model)
    graph.add_node("apply_turn", apply_turn)
    graph.add_edge(START, "prepare_turn")
    graph.add_edge("prepare_turn", "call_model")
    graph.add_edge("call_model", "apply_turn")
    graph.add_conditional_edges("apply_turn", route_after_apply, {END: END, "prepare_turn": "prepare_turn"})
    return graph.compile()


def build_client(args: argparse.Namespace) -> BaseClient:
    if args.mode == "fixture":
        if not args.response_file:
            raise ValueError("--response-file is required when --mode fixture is used")
        return FixtureClient(Path(args.response_file))

    load_dotenv(ROOT_ENV_PATH)
    load_dotenv(LOCAL_ENV_PATH, override=False)
    api_key = os.getenv("DEEPSEEK_API_KEY")
    if not api_key:
        raise ValueError("DEEPSEEK_API_KEY is not set in HIVE_WEB/.env or agents/runtime/.env")
    return DeepSeekClient(api_key=api_key)


def run_coding_agent_langgraph(
    synthesis_path: Path,
    *,
    client: BaseClient,
    config: RunnerConfig,
    write_output: bool = True,
    max_turns: int = 3,
) -> str | None:
    require_langgraph()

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

    print(f"--- Running Bee_Agent via LangGraph on accepted synthesis: {synthesis_path} ---")
    source_graph = get_source_graph(config, synthesis_path, synthesis_content)
    max_turns = max(max_turns, len(source_graph))
    initial_state = build_initial_graph_state(
        config,
        synthesis_path,
        synthesis_content,
        write_output=write_output,
        max_turns=max_turns,
    )
    initial_state["state_payload"]["source_graph"] = source_graph
    initial_state["state_payload"]["graph_progress"] = refresh_source_graph_progress(config, source_graph)
    state_path = coding_agent_state_path(config, synthesis_path)
    if write_output:
        write_coding_agent_state(state_path, initial_state["state_payload"])

    app = create_coding_graph(client, config)
    final_state = app.invoke(initial_state)

    all_written_paths = [Path(path).resolve() for path in final_state["all_written_paths"]]
    verification_checks = verify_coding_agent_outputs(all_written_paths)
    auto_published_page = (
        Path(final_state["auto_published_page"]).resolve()
        if final_state.get("auto_published_page")
        else None
    )
    report_content = render_coding_agent_report(
        synthesis_path,
        changed_paths=all_written_paths,
        verification_checks=verification_checks,
        auto_published_page=auto_published_page,
        used_fallback=final_state["used_fallback"],
        diagnostics=final_state["all_diagnostics"],
    )

    if write_output:
        report_path = coding_agent_report_path(config, synthesis_path)
        save_text(report_path, report_content)
        state_payload = dict(final_state["state_payload"])
        state_payload["verification"] = verification_checks
        state_payload["diagnostics"] = final_state["all_diagnostics"]
        state_payload["published_page"] = (
            format_repo_relative_or_absolute(auto_published_page)
            if auto_published_page
            else None
        )
        state_payload["status"] = "complete" if all_written_paths else "no_changes"
        write_coding_agent_state(state_path, state_payload)
        print(f"-> Bee_Agent report saved to: {report_path}")
        delete_coding_agent_state(state_path)

    if all_written_paths and verification_checks and all(not check.startswith("FAIL") for check in verification_checks):
        print(f"Bee_Agent complete via LangGraph. Verified outputs: {len(all_written_paths)}")
    elif all_written_paths:
        print("WARNING: Bee_Agent changed files but verification found unresolved issues.")
    else:
        print("WARNING: Bee_Agent finished without any verified file changes.")

    return final_state["latest_output"]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="HIVE_WEB LangGraph Bee Agent Runtime")
    parser.add_argument("file", help="Path to the accepted synthesis file")
    parser.add_argument(
        "--mode",
        choices=["live", "fixture"],
        default="live",
        help="Use live DeepSeek calls or a local fixture response file",
    )
    parser.add_argument(
        "--response-file",
        help="Fixture response file to use when --mode fixture is selected",
    )
    parser.add_argument(
        "--report-dir",
        help="Override the report output directory",
    )
    parser.add_argument(
        "--no-write",
        action="store_true",
        help="Run the agent without writing any output files",
    )
    parser.add_argument(
        "--max-turns",
        type=int,
        default=3,
        help="Maximum LangGraph loop turns",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        client = build_client(args)
    except ValueError as exc:
        print(f"ERROR: {exc}")
        return 1

    config = build_default_config(
        report_dir=Path(args.report_dir) if args.report_dir else None,
    )
    target_file = Path(args.file)
    if not target_file.is_absolute():
        target_file = (Path.cwd() / target_file).resolve()

    try:
        result = run_coding_agent_langgraph(
            target_file,
            client=client,
            config=config,
            write_output=not args.no_write,
            max_turns=args.max_turns,
        )
    except RuntimeError as exc:
        print(f"ERROR: {exc}")
        return 1

    return 0 if result is not None else 1


if __name__ == "__main__":
    raise SystemExit(main())
