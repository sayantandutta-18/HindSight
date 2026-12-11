"""AST Repo-Map context compression for Python, TypeScript, and JavaScript files."""

from __future__ import annotations

import ast
import os
import re
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from hintloop.tools import IGNORED_DIRS, is_blocked_secret_path, normalize_relative_path

_SKIP_DIRS = IGNORED_DIRS | {".hintloop", "dist", "build"}

_TS_IMPORT_RE = re.compile(r"""^\s*import\s+.*?\s+from\s+['"]([^'"]+)['"]""")
_TS_SYMBOL_RE = re.compile(
    r"^\s*export\s+(?:default\s+)?(?:async\s+)?"
    r"(function\s+\w+\s*\([^)]*\)(?:\s*:\s*[^\{;]+)?|"
    r"class\s+\w+(?:\s+extends\s+\w+)?|"
    r"interface\s+\w+|"
    r"type\s+\w+)"
)


class RepoMapFileSummary(BaseModel):
    """Compressed structural summary of a single source file."""

    path: str
    language: Literal["python", "typescript", "javascript"]
    docstring: str | None = None
    imports: list[str] = Field(default_factory=list)
    symbols: list[str] = Field(default_factory=list)


def _format_py_arg(arg: ast.arg) -> str:
    if arg.annotation is not None:
        return f"{arg.arg}: {ast.unparse(arg.annotation)}"
    return arg.arg


def _format_py_signature(node: ast.FunctionDef | ast.AsyncFunctionDef) -> str:
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    args = [_format_py_arg(a) for a in node.args.posonlyargs + node.args.args]
    if node.args.vararg is not None:
        args.append(f"*{_format_py_arg(node.args.vararg)}")
    for kw in node.args.kwonlyargs:
        args.append(_format_py_arg(kw))
    if node.args.kwarg is not None:
        args.append(f"**{_format_py_arg(node.args.kwarg)}")
    ret = f" -> {ast.unparse(node.returns)}" if node.returns is not None else ""
    end_line = node.end_lineno or node.lineno
    return f"{prefix} {node.name}({', '.join(args)}){ret} [L{node.lineno}-{end_line}]"


def _extract_python_summary(path: Path, rel_posix: str) -> RepoMapFileSummary:
    text = path.read_text(encoding="utf-8", errors="replace")
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return RepoMapFileSummary(
            path=rel_posix,
            language="python",
            docstring="(syntax error)",
        )

    raw_doc = ast.get_docstring(tree)
    doc_first_line = raw_doc.splitlines()[0].strip() if raw_doc else None

    imports: list[str] = []
    symbols: list[str] = []

    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.append(alias.name)
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if mod:
                imports.append(mod)
        elif isinstance(node, ast.ClassDef):
            bases = [ast.unparse(b) for b in node.bases]
            base_part = f"({', '.join(bases)})" if bases else ""
            end_line = node.end_lineno or node.lineno
            symbols.append(f"class {node.name}{base_part} [L{node.lineno}-{end_line}]")
            for child in node.body:
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    symbols.append(f"  {_format_py_signature(child)}")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            symbols.append(_format_py_signature(node))

    return RepoMapFileSummary(
        path=rel_posix,
        language="python",
        docstring=doc_first_line,
        imports=sorted(set(imports)),
        symbols=symbols,
    )


def _extract_ts_js_summary(
    path: Path,
    rel_posix: str,
    language: Literal["typescript", "javascript"],
) -> RepoMapFileSummary:
    text = path.read_text(encoding="utf-8", errors="replace")
    imports: list[str] = []
    symbols: list[str] = []

    for idx, line in enumerate(text.splitlines(), start=1):
        imp_match = _TS_IMPORT_RE.match(line)
        if imp_match:
            imports.append(imp_match.group(1))
            continue
        sym_match = _TS_SYMBOL_RE.match(line)
        if sym_match:
            symbols.append(f"{sym_match.group(1).strip()} [L{idx}]")

    return RepoMapFileSummary(
        path=rel_posix,
        language=language,
        imports=sorted(set(imports)),
        symbols=symbols,
    )


class RepoMapper:
    """Extracts a compact, budget-capped structural map of a workspace."""

    def __init__(self, workspace_root: Path) -> None:
        self.workspace_root = workspace_root.resolve()

    def _iter_source_files(self) -> list[tuple[Path, str, Literal["python", "typescript", "javascript"]]]:
        found: list[tuple[Path, str, Literal["python", "typescript", "javascript"]]] = []
        for root, dirnames, filenames in os.walk(self.workspace_root, followlinks=False):
            dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS)
            root_path = Path(root)
            for fname in sorted(filenames):
                fpath = root_path / fname
                try:
                    resolved = fpath.resolve()
                    rel = normalize_relative_path(
                        resolved.relative_to(self.workspace_root).as_posix()
                    )
                except ValueError:
                    continue

                if is_blocked_secret_path(rel):
                    continue

                lower = fname.lower()
                if lower.endswith(".py"):
                    found.append((resolved, rel, "python"))
                elif lower.endswith((".ts", ".tsx")):
                    found.append((resolved, rel, "typescript"))
                elif lower.endswith((".js", ".jsx")):
                    found.append((resolved, rel, "javascript"))
        return found

    def summarize_files(
        self,
        priority_files: list[str] | None = None,
        task_hint: str = "",
    ) -> list[RepoMapFileSummary]:
        """Extract summaries, ordering priority/task-mentioned files first."""
        priority_set = {normalize_relative_path(p) for p in (priority_files or []) if p.strip()}
        hint_lower = task_hint.lower()

        def _rank(item: tuple[Path, str, str]) -> tuple[int, str]:
            _, rel, _ = item
            if rel in priority_set:
                return (0, rel)
            if hint_lower and (rel.lower() in hint_lower or Path(rel).name.lower() in hint_lower):
                return (1, rel)
            return (2, rel)

        ordered = sorted(self._iter_source_files(), key=_rank)
        summaries: list[RepoMapFileSummary] = []
        for fpath, rel, lang in ordered:
            if lang == "python":
                summaries.append(_extract_python_summary(fpath, rel))
            else:
                summaries.append(_extract_ts_js_summary(fpath, rel, lang))
        return summaries

    def build_map(
        self,
        max_chars: int = 6000,
        priority_files: list[str] | None = None,
        task_hint: str = "",
    ) -> str:
        """Render a compressed structural map capped at `max_chars` characters."""
        summaries = self.summarize_files(priority_files=priority_files, task_hint=task_hint)
        if not summaries:
            return "(no source files indexed)"

        blocks: list[str] = []
        used = 0
        truncated = False

        for summary in summaries:
            lines = [f"## {summary.path}"]
            if summary.docstring:
                lines.append(f"  doc: {summary.docstring}")
            if summary.imports:
                lines.append(f"  imports: {', '.join(summary.imports[:10])}")
            for sym in summary.symbols:
                lines.append(f"  {sym}")
            block = "\n".join(lines) + "\n"

            if used + len(block) > max_chars:
                truncated = True
                break
            blocks.append(block)
            used += len(block)

        rendered = "\n".join(blocks).strip()
        if truncated:
            suffix = f"\n... (repo map truncated at {max_chars} chars)"
            if len(rendered) + len(suffix) <= max_chars:
                rendered += suffix
            else:
                rendered = rendered[: max(0, max_chars - len(suffix))] + suffix
        return rendered
