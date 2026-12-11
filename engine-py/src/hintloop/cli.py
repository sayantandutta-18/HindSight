"""HintLoop CLI entry point and environment diagnostics."""

from __future__ import annotations

import json
import os
import platform
import secrets
import shutil
import subprocess
import webbrowser
from dataclasses import dataclass
from pathlib import Path

import httpx
import psutil
import typer
import uvicorn
from rich.console import Console
from rich.panel import Panel
from rich.progress import BarColumn, DownloadColumn, Progress, TextColumn, TransferSpeedColumn
from rich.syntax import Syntax
from rich.table import Table

from hintloop import __version__
from hintloop.agent import AgentRunner
from hintloop.assumptions import AssumptionGate
from hintloop.catalog import (
    check_ram_fit,
    get_available_ram_gb,
    get_model_by_id,
    load_catalog,
)
from hintloop.config import HintLoopConfig, ModelSpec, ModelTier, load_config
from hintloop.memory import FailureMemory
from hintloop.providers import OpenAICompatibleProvider, ProviderError
from hintloop.replay import SAFETY_NOTICE, ReplayBenchmarker
from hintloop.repomap import RepoMapper
from hintloop.router import RoutingInput, classify_task, select_model_for_tier
from hintloop.safety import CommandGate, classify_command_policy
from hintloop.tools import WorkspaceTools
from hintloop.verify import run_verified_task
from hintloop.web.server import create_app, validate_bind_host

app = typer.Typer(
    name="hintloop",
    help="HintLoop: local-first AI coding harness.",
    no_args_is_help=True,
)
models_app = typer.Typer(
    name="models",
    help="Inspect and manage catalog models.",
    no_args_is_help=True,
)
safety_app = typer.Typer(
    name="safety",
    help="Inspect command safety policies.",
    no_args_is_help=True,
)
memory_app = typer.Typer(
    name="memory",
    help="Inspect and manage cross-run failure memory.",
    no_args_is_help=True,
)
app.add_typer(models_app, name="models")
app.add_typer(safety_app, name="safety")
app.add_typer(memory_app, name="memory")
console = Console()

OLLAMA_TAGS_URL = "http://localhost:11434/api/tags"


@dataclass(frozen=True)
class DiagnosticCheck:
    """Single environment check result for `hintloop doctor`."""

    name: str
    ok: bool
    detail: str


def _version_callback(value: bool) -> None:
    if value:
        typer.echo(f"HintLoop v{__version__}")
        raise typer.Exit()


@app.callback()
def main(
    version: bool = typer.Option(
        False,
        "--version",
        help="Show HintLoop version and exit.",
        callback=_version_callback,
        is_eager=True,
    ),
) -> None:
    """HintLoop CLI root callback."""


def _check_tool(binary: str, args: list[str] | None = None) -> DiagnosticCheck:
    """Check whether a CLI binary is on PATH and optionally read its version."""
    path = shutil.which(binary)
    if not path:
        return DiagnosticCheck(name=binary, ok=False, detail="Not found on PATH")

    if args:
        try:
            proc = subprocess.run(
                [path, *args],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            output = (proc.stdout or proc.stderr).strip().splitlines()
            version_line = output[0] if output else "available"
            return DiagnosticCheck(name=binary, ok=proc.returncode == 0, detail=version_line)
        except (OSError, subprocess.SubprocessError) as exc:
            return DiagnosticCheck(name=binary, ok=False, detail=str(exc))

    return DiagnosticCheck(name=binary, ok=True, detail=path)


def _check_ram() -> DiagnosticCheck:
    """Inspect available and total system RAM via psutil."""
    mem = psutil.virtual_memory()
    avail_gb = mem.available / (1024**3)
    total_gb = mem.total / (1024**3)
    return DiagnosticCheck(
        name="System RAM",
        ok=avail_gb > 0,
        detail=f"{avail_gb:.1f} GB free / {total_gb:.1f} GB total",
    )


def _check_ollama(url: str = OLLAMA_TAGS_URL) -> DiagnosticCheck:
    """Check whether local Ollama API responds without crashing when offline."""
    try:
        response = httpx.get(url, timeout=2.0)
        if response.status_code == 200:
            payload = response.json()
            models = payload.get("models", [])
            return DiagnosticCheck(
                name="Ollama",
                ok=True,
                detail=f"Online ({len(models)} local model(s))",
            )
        return DiagnosticCheck(
            name="Ollama",
            ok=False,
            detail=f"HTTP {response.status_code} from {url}",
        )
    except httpx.HTTPError as exc:
        return DiagnosticCheck(
            name="Ollama",
            ok=False,
            detail=f"Offline ({type(exc).__name__})",
        )
    except ValueError:
        return DiagnosticCheck(
            name="Ollama",
            ok=False,
            detail="Invalid JSON response",
        )


def collect_diagnostics() -> list[DiagnosticCheck]:
    """Run all environment checks for `hintloop doctor`."""
    return [
        DiagnosticCheck(
            name="Python",
            ok=True,
            detail=platform.python_version(),
        ),
        _check_tool("git", ["--version"]),
        _check_tool("node", ["--version"]),
        _check_tool("npm", ["--version"]),
        _check_ram(),
        _check_ollama(),
    ]


@app.command()
def doctor() -> None:
    """Check Python, Git, Node/npm, system RAM, and Ollama connectivity."""
    checks = collect_diagnostics()
    table = Table(title=f"HintLoop v{__version__} — Environment Doctor")
    table.add_column("Component", style="bold")
    table.add_column("Status")
    table.add_column("Details")

    for check in checks:
        status = "[green]OK[/green]" if check.ok else "[yellow]OFFLINE / MISSING[/yellow]"
        table.add_row(check.name, status, check.detail)

    console.print(table)


def _ollama_root(base_url: str) -> str:
    stripped = base_url.rstrip("/")
    if stripped.endswith("/v1"):
        return stripped[:-3]
    return stripped


def _fetch_ollama_installed_models(ollama_base_url: str) -> set[str]:
    tags_url = f"{_ollama_root(ollama_base_url)}/api/tags"
    try:
        response = httpx.get(tags_url, timeout=2.0)
        if response.status_code != 200:
            return set()
        payload = response.json()
        return {
            str(item["name"])
            for item in payload.get("models", [])
            if isinstance(item, dict) and item.get("name")
        }
    except (httpx.HTTPError, ValueError):
        return set()


def _model_ready_status(model: ModelSpec, installed_ollama: set[str]) -> tuple[bool, str]:
    if model.provider == "ollama":
        if model.id in installed_ollama:
            return True, "[green]Ready[/green]"
        return False, "[yellow]Not Pulled[/yellow]"

    if model.api_key_env:
        if os.environ.get(model.api_key_env, "").strip():
            return True, "[green]Ready[/green]"
        return False, f"[yellow]Missing {model.api_key_env}[/yellow]"

    return True, "[green]Ready[/green]"


def _select_default_model(
    models: list[ModelSpec],
    config: HintLoopConfig,
    installed_ollama: set[str],
    avail_ram_gb: float,
) -> ModelSpec:
    if config.default_model:
        found = get_model_by_id(models, config.default_model)
        if found is not None:
            return found

    for model in models:
        ready, _ = _model_ready_status(model, installed_ollama)
        if ready and check_ram_fit(avail_ram_gb, model.ram_gb):
            return model

    return models[0]


@models_app.command("list")
def models_list() -> None:
    """List all catalog models with RAM fit, tool support, and readiness."""
    config = load_config()
    models = load_catalog(config=config)
    avail_ram_gb = get_available_ram_gb()
    installed_ollama = _fetch_ollama_installed_models(config.ollama_base_url)

    table = Table(title=f"HintLoop Model Catalog ({avail_ram_gb:.1f} GB RAM free)")
    table.add_column("ID", style="bold", no_wrap=True)
    table.add_column("Tier", no_wrap=True)
    table.add_column("Provider", no_wrap=True)
    table.add_column("RAM Fit")
    table.add_column("Tools", no_wrap=True)
    table.add_column("Ready", no_wrap=True)

    for model in models:
        if model.ram_gb is None:
            ram_fit = "[cyan]Cloud[/cyan]"
        elif check_ram_fit(avail_ram_gb, model.ram_gb):
            ram_fit = f"[green]Fits[/green] ({model.ram_gb:.1f} GB)"
        else:
            ram_fit = f"[red]Too Large[/red] ({model.ram_gb:.1f} GB)"

        tools_label = "[green]Yes[/green]" if model.supports_tools else "[dim]No[/dim]"
        _, ready_label = _model_ready_status(model, installed_ollama)
        table.add_row(model.id, model.tier, model.provider, ram_fit, tools_label, ready_label)

    console.print(table)


@models_app.command("pull")
def models_pull(
    model_id: str = typer.Argument(..., help="Catalog model ID to pull or configure."),
) -> None:
    """Pull a local Ollama model or print setup instructions for a cloud model."""
    config = load_config()
    models = load_catalog(config=config)
    model = get_model_by_id(models, model_id)
    if model is None:
        console.print(f"[red]Unknown model ID:[/red] {model_id}")
        raise typer.Exit(code=1)

    if model.provider != "ollama":
        env_var = model.api_key_env or "API_KEY"
        console.print(
            f"[cyan]{model.id}[/cyan] is a hosted {model.provider} model ({model.base_url}).\n"
            f"Set your free-tier API key in your shell before running:\n"
            f'  PowerShell: [bold]$env:{env_var} = "your-api-key"[/bold]\n'
            f'  bash/zsh:   [bold]export {env_var}="your-api-key"[/bold]'
        )
        return

    pull_url = f"{_ollama_root(model.base_url)}/api/pull"
    try:
        with Progress(
            TextColumn("[bold blue]{task.description}"),
            BarColumn(),
            DownloadColumn(),
            TransferSpeedColumn(),
            console=console,
        ) as progress:
            task_id = progress.add_task(f"Pulling {model.id}", total=None)
            with httpx.stream(
                "POST",
                pull_url,
                json={"name": model.id, "stream": True},
                timeout=None,
            ) as response:
                if response.status_code >= 400:
                    console.print(
                        f"[red]Ollama pull failed with HTTP {response.status_code}.[/red]"
                    )
                    raise typer.Exit(code=1)

                for line in response.iter_lines():
                    if not line:
                        continue
                    event = json.loads(line)
                    if event.get("error"):
                        console.print(f"[red]Ollama error:[/red] {event['error']}")
                        raise typer.Exit(code=1)
                    status = str(event.get("status", "pulling"))
                    total = event.get("total")
                    completed = event.get("completed")
                    if isinstance(total, int) and total > 0:
                        progress.update(
                            task_id,
                            description=f"{model.id}: {status}",
                            total=total,
                            completed=int(completed or 0),
                        )
                    else:
                        progress.update(task_id, description=f"{model.id}: {status}")
    except httpx.HTTPError as exc:
        console.print(f"[red]Failed to reach Ollama at {pull_url}:[/red] {exc}")
        raise typer.Exit(code=1) from exc

    console.print(f"[green]Successfully pulled {model.id}.[/green]")


@app.command()
def ask(
    question: str = typer.Argument(..., help="Prompt to send to the model."),
    model: str | None = typer.Option(
        None,
        "--model",
        "-m",
        help="Optional catalog model ID to query.",
    ),
) -> None:
    """Send a single prompt to the selected or default ready model."""
    config = load_config()
    models = load_catalog(config=config)

    if model is not None:
        selected = get_model_by_id(models, model)
        if selected is None:
            console.print(f"[red]Unknown model ID:[/red] {model}")
            raise typer.Exit(code=1)
    else:
        installed = _fetch_ollama_installed_models(config.ollama_base_url)
        selected = _select_default_model(models, config, installed, get_available_ram_gb())

    client = OpenAICompatibleProvider(selected, timeout=config.timeout_seconds)
    try:
        reply = client.chat([{"role": "user", "content": question}])
    except ProviderError as exc:
        console.print(f"[red]Provider error:[/red] {exc}")
        raise typer.Exit(code=1) from exc

    console.print(reply.content)


def _collect_ready_model_ids(
    models: list[ModelSpec],
    installed_ollama: set[str],
) -> set[str]:
    ready_ids: set[str] = set()
    for model in models:
        is_ready, _ = _model_ready_status(model, installed_ollama)
        if is_ready:
            ready_ids.add(model.id)
    return ready_ids


@app.command()
def route(
    task: str = typer.Option(..., "--task", "-t", help="Task prompt to classify."),
    files: str = typer.Option(
        "",
        "--files",
        "-f",
        help="Comma-separated list of target file paths.",
    ),
    attempt: int = typer.Option(1, "--attempt", help="Current attempt number."),
    failed: bool = typer.Option(
        False,
        "--failed",
        help="Whether the previous attempt failed verification.",
    ),
    as_json: bool = typer.Option(False, "--json", help="Output raw JSON."),
) -> None:
    """Dry-run the deterministic task router and explain tier signals."""
    file_list = [item.strip() for item in files.split(",") if item.strip()]
    routing_input = RoutingInput(
        task=task,
        files=file_list,
        attempt=attempt,
        previous_failed=failed,
    )
    decision = classify_task(routing_input)

    config = load_config()
    models = load_catalog(config=config)
    avail_ram_gb = get_available_ram_gb()
    installed_ollama = _fetch_ollama_installed_models(config.ollama_base_url)
    ready_ids = _collect_ready_model_ids(models, installed_ollama)
    selected_model = select_model_for_tier(
        tier=decision.tier,
        catalog=models,
        available_ram_gb=avail_ram_gb,
        ready_model_ids=ready_ids,
        requires_tools=routing_input.requires_tools,
    )

    if as_json:
        payload = {
            **decision.model_dump(),
            "selected_model": selected_model.id if selected_model else None,
        }
        typer.echo(json.dumps(payload, indent=2))
        return

    lines = [
        f"[bold]Tier:[/bold] {decision.tier} (score={decision.score})",
        f"[bold]Selected Model:[/bold] {selected_model.id if selected_model else 'None ready'}",
        f"[bold]Reason:[/bold] {decision.reason}",
        "",
        "[bold]Signals:[/bold]",
    ]
    for sig in decision.signals:
        sign = "+" if sig.weight >= 0 else ""
        lines.append(f"  • {sig.name} ({sign}{sig.weight}): {sig.detail}")

    console.print(Panel("\n".join(lines), title="HintLoop Task Router"))


@safety_app.command(
    "check",
    context_settings={"allow_extra_args": True, "ignore_unknown_options": True},
)
def safety_check(ctx: typer.Context) -> None:
    """Classify a command argument list as blocked, requires_approval, or invalid."""
    result = classify_command_policy(list(ctx.args))
    console.print(f"[bold]Status:[/bold] {result.status}")
    console.print(f"[bold]Reason:[/bold] {result.reason}")


def _interactive_assumption_callback(
    assumptions: list[str],
) -> tuple[bool, list[str] | None]:
    body = "\n".join(f"  {idx}. {item}" for idx, item in enumerate(assumptions, start=1))
    if not body:
        body = "  (No assumptions declared)"
    console.print(Panel(body, title="Pre-Edit Assumptions"))

    choice = typer.prompt("Action ([a]pprove / [c]orrect / [q]uit)", default="a").strip().lower()
    if choice in {"q", "quit", "n", "no"}:
        return False, None
    if choice in {"c", "correct"}:
        raw = typer.prompt("Enter corrected assumptions (semicolon-separated)")
        corrected = [item.strip() for item in raw.split(";") if item.strip()]
        return True, corrected
    return True, None


def _interactive_diff_callback(path: str, diff: str) -> bool:
    console.print(Panel(Syntax(diff or "(empty diff)", "diff"), title=f"Proposed Diff: {path}"))
    return typer.confirm(f"Apply changes to {path}?", default=False)


def _interactive_command_callback(args: list[str]) -> bool:
    console.print(Panel(f"Command args: {args}", title="Command Approval Required"))
    return typer.confirm("Execute this command?", default=False)


@app.command()
def run(
    task: str = typer.Argument(..., help="Coding task to execute."),
    workspace: str = typer.Option(
        ".",
        "--workspace",
        "-w",
        help="Target workspace directory.",
    ),
    model: str | None = typer.Option(
        None,
        "--model",
        "-m",
        help="Optional catalog model ID override.",
    ),
    yes_assumptions: bool = typer.Option(
        False,
        "--yes-assumptions",
        help="Auto-accept assumptions as unreviewed (still requires diff/command approval).",
    ),
    verify: str | None = typer.Option(
        None,
        "--verify",
        help="Verification mode ('auto' or explicit command like 'pytest -q').",
    ),
    no_worktree: bool = typer.Option(
        False,
        "--no-worktree",
        help="Disable Git shadow worktree isolation when running with --verify.",
    ),
) -> None:
    """Run the gated multi-step coding agent on a workspace."""
    ws_root = Path(workspace).resolve()
    if not ws_root.is_dir():
        console.print(f"[red]Workspace directory not found:[/red] {ws_root}")
        raise typer.Exit(code=1)

    config = load_config()
    models = load_catalog(config=config)
    avail_ram_gb = get_available_ram_gb()
    installed_ollama = _fetch_ollama_installed_models(config.ollama_base_url)
    ready_ids = _collect_ready_model_ids(models, installed_ollama)

    routing_decision = classify_task(RoutingInput(task=task))
    if model is not None:
        selected_model = get_model_by_id(models, model)
        if selected_model is None:
            console.print(f"[red]Unknown model ID:[/red] {model}")
            raise typer.Exit(code=1)
    else:
        selected_model = select_model_for_tier(
            tier=routing_decision.tier,
            catalog=models,
            available_ram_gb=avail_ram_gb,
            ready_model_ids=ready_ids,
            requires_tools=True,
        )
        if selected_model is None:
            selected_model = _select_default_model(models, config, installed_ollama, avail_ram_gb)

    console.print(
        Panel(
            f"[bold]Tier:[/bold] {routing_decision.tier} (score={routing_decision.score})\n"
            f"[bold]Model:[/bold] {selected_model.id}\n"
            f"[bold]Workspace:[/bold] {ws_root}\n"
            f"[bold]Reason:[/bold] {routing_decision.reason}",
            title="HintLoop Run",
        )
    )

    if verify is not None:
        def _provider_for_tier(tier: ModelTier) -> tuple[OpenAICompatibleProvider, str]:
            if model is not None and tier == routing_decision.tier:
                chosen = selected_model
            else:
                chosen = select_model_for_tier(
                    tier=tier,
                    catalog=models,
                    available_ram_gb=avail_ram_gb,
                    ready_model_ids=ready_ids,
                    requires_tools=True,
                ) or selected_model
            return OpenAICompatibleProvider(chosen, timeout=config.timeout_seconds), chosen.id

        def _apply_worktree_patch(diff_text: str) -> bool:
            if not diff_text.strip():
                return True
            console.print(
                Panel(Syntax(diff_text, "diff"), title="Shadow Worktree Final Diff")
            )
            return typer.confirm("Apply verified patch to main workspace?", default=False)

        verified = run_verified_task(
            workspace_root=ws_root,
            task=task,
            verify_spec=verify,
            provider_factory=_provider_for_tier,
            diff_approval_callback=_interactive_diff_callback,
            command_approval_callback=_interactive_command_callback,
            assumption_callback=_interactive_assumption_callback,
            yes_assumptions=yes_assumptions,
            use_worktree=not no_worktree,
            initial_routing=routing_decision,
            apply_callback=_apply_worktree_patch,
        )
        if verified.worktree_warning:
            console.print(f"[yellow]Worktree notice:[/yellow] {verified.worktree_warning}")

        for rep in verified.reports:
            badge_color = {
                "passed": "green",
                "failed": "red",
                "could_not_run": "yellow",
            }[rep.status]
            console.print(
                f"Attempt {rep.attempt} ({rep.tier_used}/{rep.model_used}): "
                f"[{badge_color}]{rep.status.upper()}[/{badge_color}]"
            )
            for warn in rep.tampering_warnings:
                console.print(f"[bold red]{warn}[/bold red]")

        if verified.verification.status == "passed":
            if verified.worktree_isolated and not verified.applied_to_main:
                console.print("[dim]Patch not applied; main workspace remains unchanged.[/dim]")
        else:
            console.print(
                "[dim]Verification did not pass. Main workspace was not modified by shadow "
                "worktree; run `git status` to inspect.[/dim]"
            )
        return

    provider = OpenAICompatibleProvider(selected_model, timeout=config.timeout_seconds)
    tools = WorkspaceTools(ws_root, approval_callback=_interactive_diff_callback)
    command_gate = CommandGate(ws_root, approval_callback=_interactive_command_callback)
    assumption_gate = AssumptionGate(
        assumption_callback=_interactive_assumption_callback,
        yes_assumptions=yes_assumptions,
    )

    runner = AgentRunner(
        workspace_root=ws_root,
        provider=provider,
        tools=tools,
        command_gate=command_gate,
        assumption_gate=assumption_gate,
        routing_decision=routing_decision,
    )
    result = runner.run(task)

    console.print(f"\n[bold]Status:[/bold] {result.status}")
    console.print(f"[bold]Response:[/bold] {result.final_response}")
    if result.trace_path is not None:
        console.print(f"[dim]Trace saved to {result.trace_path}[/dim]")


@memory_app.command("list")
def memory_list(
    workspace: str = typer.Option(".", "--workspace", "-w", help="Target workspace directory."),
) -> None:
    """List recorded failure lessons in `.hintloop/memory.jsonl`."""
    mem = FailureMemory(Path(workspace).resolve())
    entries = mem.load_entries()
    if not entries:
        console.print("[dim]No failure lessons recorded.[/dim]")
        return

    table = Table(title="HintLoop Failure Memory")
    table.add_column("ID", style="bold", no_wrap=True)
    table.add_column("Timestamp", no_wrap=True)
    table.add_column("Model")
    table.add_column("Files")
    table.add_column("Task")
    for entry in entries:
        files_str = ", ".join(entry.files_touched) or "-"
        table.add_row(entry.id, entry.timestamp, entry.model_used, files_str, entry.task[:60])
    console.print(table)


@memory_app.command("show")
def memory_show(
    lesson_id: str = typer.Argument(..., help="Lesson ID to inspect."),
    workspace: str = typer.Option(".", "--workspace", "-w", help="Target workspace directory."),
) -> None:
    """Show full details for a single failure lesson."""
    mem = FailureMemory(Path(workspace).resolve())
    entry = mem.get_entry(lesson_id)
    if entry is None:
        console.print(f"[red]Lesson not found:[/red] {lesson_id}")
        raise typer.Exit(code=1)

    body = (
        f"[bold]ID:[/bold] {entry.id}\n"
        f"[bold]Timestamp:[/bold] {entry.timestamp}\n"
        f"[bold]Model:[/bold] {entry.model_used}\n"
        f"[bold]Task:[/bold] {entry.task}\n"
        f"[bold]Files:[/bold] {', '.join(entry.files_touched) or '-'}\n"
        f"[bold]Error:[/bold]\n{entry.error_summary}\n"
        f"[bold]Fix Pattern:[/bold] {entry.fix_pattern or '(none)'}"
    )
    console.print(Panel(body, title=f"Memory Lesson {entry.id}"))


@memory_app.command("forget")
def memory_forget(
    lesson_id: str | None = typer.Argument(None, help="Lesson ID to remove."),
    workspace: str = typer.Option(".", "--workspace", "-w", help="Target workspace directory."),
    all_lessons: bool = typer.Option(False, "--all", help="Remove all recorded lessons."),
    yes: bool = typer.Option(False, "--yes", "-y", help="Skip confirmation prompt for --all."),
) -> None:
    """Delete one or all recorded failure lessons."""
    mem = FailureMemory(Path(workspace).resolve())
    if all_lessons:
        if not yes and not typer.confirm("Forget ALL recorded failure lessons?", default=False):
            console.print("[dim]Aborted.[/dim]")
            return
        removed = mem.forget_all()
        console.print(f"[green]Removed {removed} lesson(s).[/green]")
        return

    if not lesson_id:
        console.print("[red]Provide a lesson_id or pass --all.[/red]")
        raise typer.Exit(code=1)

    if mem.forget_entry(lesson_id):
        console.print(f"[green]Forgot lesson {lesson_id}.[/green]")
    else:
        console.print(f"[red]Lesson not found:[/red] {lesson_id}")
        raise typer.Exit(code=1)


@app.command("map")
def repo_map_cmd(
    workspace: str = typer.Option(".", "--workspace", "-w", help="Target workspace directory."),
    max_chars: int = typer.Option(6000, "--max-chars", help="Maximum character budget."),
) -> None:
    """Preview the compressed AST repo map for a workspace."""
    mapper = RepoMapper(Path(workspace).resolve())
    typer.echo(mapper.build_map(max_chars=max_chars))


@app.command()
def web(
    workspace: str = typer.Option(".", "--workspace", "-w", help="Locked workspace directory."),
    port: int = typer.Option(8765, "--port", "-p", help="Localhost port to bind."),
    no_browser: bool = typer.Option(
        False,
        "--no-browser",
        help="Do not automatically open the browser.",
    ),
) -> None:
    """Launch the token-secured localhost web dashboard on 127.0.0.1."""
    ws_root = Path(workspace).resolve()
    if not ws_root.is_dir():
        console.print(f"[red]Workspace directory not found:[/red] {ws_root}")
        raise typer.Exit(code=1)

    bind_host = validate_bind_host("127.0.0.1")
    token = secrets.token_urlsafe(32)
    fastapi_app = create_app(workspace_root=ws_root, token=token)
    url = f"http://{bind_host}:{port}/"

    console.print(
        Panel(
            f"[bold]URL:[/bold] {url}\n"
            f"[bold]Workspace:[/bold] {ws_root}\n"
            f"[bold]Bearer Token:[/bold] {token}",
            title="HintLoop Local Web Dashboard",
        )
    )
    if not no_browser:
        webbrowser.open(url)

    uvicorn.run(fastapi_app, host=bind_host, port=port, log_level="warning")


@app.command()
def replay(
    verify: str = typer.Option(..., "--verify", help="Verification test command."),
    workspace: str = typer.Option(".", "--workspace", "-w", help="Target Git repository."),
    limit: int = typer.Option(10, "--limit", help="Maximum candidate commits to replay."),
    models: str | None = typer.Option(
        None,
        "--models",
        help="Comma-separated catalog model IDs to benchmark.",
    ),
) -> None:
    """Benchmark models against historical Git bug-fix commits."""
    ws_root = Path(workspace).resolve()
    if not ws_root.is_dir():
        console.print(f"[red]Workspace directory not found:[/red] {ws_root}")
        raise typer.Exit(code=1)

    console.print(Panel(SAFETY_NOTICE, title="Safety Notice", border_style="yellow"))

    config = load_config()
    catalog = load_catalog(config=config)
    if models:
        model_ids = [m.strip() for m in models.split(",") if m.strip()]
    else:
        installed = _fetch_ollama_installed_models(config.ollama_base_url)
        ready_ids = _collect_ready_model_ids(catalog, installed)
        model_ids = [m.id for m in catalog if m.id in ready_ids]

    if not model_ids:
        console.print("[red]No ready models found. Pass --models or set API keys.[/red]")
        raise typer.Exit(code=1)

    def _factory(model_id: str) -> OpenAICompatibleProvider:
        spec = get_model_by_id(catalog, model_id)
        if spec is None:
            raise typer.BadParameter(f"Unknown model ID: {model_id}")
        return OpenAICompatibleProvider(spec, timeout=config.timeout_seconds)

    benchmarker = ReplayBenchmarker(ws_root, provider_factory=_factory)
    report = benchmarker.run(verify_command=verify, model_ids=model_ids, limit=limit)

    table = Table(title="HintLoop Git Replay Benchmark")
    table.add_column("Model", style="bold", no_wrap=True)
    table.add_column("Passed")
    table.add_column("Tried")
    table.add_column("Pass Rate")
    table.add_column("Avg Time (s)")

    for stat in report.models:
        table.add_row(
            stat.model_id,
            str(stat.passed),
            str(stat.tried),
            f"{stat.pass_rate * 100:.1f}%",
            f"{stat.avg_time_s:.2f}",
        )
    console.print(table)

    if report.skipped_commits:
        console.print(f"\n[bold]Skipped commits ({len(report.skipped_commits)}):[/bold]")
        for skip in report.skipped_commits:
            console.print(f"  • {skip.commit} ({skip.subject}): {skip.reason}")

    if report.small_sample_warning:
        console.print(f"\n[yellow]{report.small_sample_warning}[/yellow]")

    if report.report_path:
        console.print(f"\n[dim]Report saved to {report.report_path}[/dim]")
