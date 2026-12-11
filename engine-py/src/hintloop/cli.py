"""HintLoop CLI entry point and environment diagnostics."""

from __future__ import annotations

import platform
import shutil
import subprocess
from dataclasses import dataclass

import httpx
import psutil
import typer
from rich.console import Console
from rich.table import Table

from hintloop import __version__

app = typer.Typer(
    name="hintloop",
    help="HintLoop: local-first AI coding harness.",
    no_args_is_help=True,
)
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
