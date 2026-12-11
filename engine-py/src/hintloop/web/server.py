"""Token-secured localhost FastAPI server reusing the HintLoop engine."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from hintloop.agent import AgentRunner
from hintloop.assumptions import AssumptionGate
from hintloop.catalog import (
    check_ram_fit,
    get_available_ram_gb,
    get_model_by_id,
    load_catalog,
)
from hintloop.config import ModelSpec, ModelTier, load_config
from hintloop.memory import FailureMemory
from hintloop.providers import ChatProvider, OpenAICompatibleProvider
from hintloop.router import RoutingInput, classify_task, select_model_for_tier
from hintloop.safety import CommandGate
from hintloop.tools import WorkspaceTools
from hintloop.verify import run_verified_task

ALLOWED_HOSTS = frozenset({"127.0.0.1", "localhost", "testserver"})


def validate_bind_host(host: str) -> str:
    """Enforce binding strictly to 127.0.0.1."""
    if host != "127.0.0.1":
        raise ValueError(
            f"Refusing to bind web server to '{host}': only '127.0.0.1' is permitted."
        )
    return host


class WebRouteRequest(BaseModel):
    """Request body for `POST /api/route`."""

    task: str
    files: list[str] = Field(default_factory=list)


class WebRunRequest(BaseModel):
    """Request body for `POST /api/run`."""

    task: str
    verify: str | None = None
    model: str | None = None
    yes_assumptions: bool = False


class WebPendingApproval(BaseModel):
    """Pending human approval gate surfaced to the web UI."""

    approval_id: str
    kind: Literal["assumption", "diff", "command", "worktree_apply"]
    payload: dict[str, Any] = Field(default_factory=dict)


class WebApprovalRequest(BaseModel):
    """Human decision submitted to `POST /api/runs/{run_id}/approve`."""

    approval_id: str
    approved: bool
    corrected_assumptions: list[str] | None = None


class WebRunEvent(BaseModel):
    """Single event emitted during a web-managed agent run."""

    event_type: Literal["routing", "step", "pending_approval", "verification", "completed", "error"]
    data: dict[str, Any] = Field(default_factory=dict)


class _RunSession:
    """Thread-safe state and approval coordination for a background run."""

    def __init__(self, run_id: str) -> None:
        self.run_id = run_id
        self.status: Literal["running", "completed", "failed", "aborted"] = "running"
        self.events: list[WebRunEvent] = []
        self.pending: WebPendingApproval | None = None
        self.result: dict[str, Any] | None = None
        self._lock = threading.Lock()
        self._wait_event = threading.Event()
        self._decision: WebApprovalRequest | None = None

    def emit(self, event_type: str, data: dict[str, Any]) -> None:
        with self._lock:
            self.events.append(WebRunEvent(event_type=event_type, data=data))  # type: ignore[arg-type]

    def request_approval(
        self,
        kind: Literal["assumption", "diff", "command", "worktree_apply"],
        payload: dict[str, Any],
        timeout: float = 300.0,
    ) -> WebApprovalRequest | None:
        approval_id = uuid.uuid4().hex[:8]
        pending = WebPendingApproval(approval_id=approval_id, kind=kind, payload=payload)
        with self._lock:
            self.pending = pending
            self._decision = None
            self._wait_event.clear()
        self.emit("pending_approval", pending.model_dump())

        resolved = self._wait_event.wait(timeout=timeout)
        with self._lock:
            self.pending = None
            return self._decision if resolved else None

    def submit_decision(self, decision: WebApprovalRequest) -> bool:
        with self._lock:
            if self.pending is None or self.pending.approval_id != decision.approval_id:
                return False
            self._decision = decision
            self._wait_event.set()
            return True

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "run_id": self.run_id,
                "status": self.status,
                "pending": self.pending.model_dump() if self.pending else None,
                "events": [e.model_dump() for e in self.events],
                "result": self.result,
            }


def _extract_hostname(header_value: str) -> str:
    raw = header_value.strip()
    if "://" in raw:
        return (urlparse(raw).hostname or "").lower()
    return raw.split(":", 1)[0].lower()


def create_app(
    workspace_root: Path,
    token: str | None = None,
    provider_factory: Callable[[ModelSpec], ChatProvider] | None = None,
) -> FastAPI:
    """Create the localhost-only HintLoop FastAPI application."""
    locked_workspace = workspace_root.resolve()
    auth_token = token or secrets.token_urlsafe(32)
    index_path = Path(__file__).resolve().parent / "index.html"

    app = FastAPI(title="HintLoop Local Dashboard", version="0.1.0")
    app.state.workspace_root = locked_workspace
    app.state.token = auth_token
    app.state.runs: dict[str, _RunSession] = {}

    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next: Any) -> Any:
        host_header = request.headers.get("host", "")
        if not host_header or _extract_hostname(host_header) not in ALLOWED_HOSTS:
            return JSONResponse({"detail": "Invalid Host header"}, status_code=403)

        if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            origin = request.headers.get("origin")
            if origin is not None and _extract_hostname(origin) not in {"127.0.0.1", "localhost"}:
                return JSONResponse({"detail": "Untrusted Origin header"}, status_code=403)

        return await call_next(request)

    def require_token(
        authorization: str | None = Header(default=None),
        x_hintloop_token: str | None = Header(default=None),
    ) -> None:
        candidate: str | None = None
        if authorization and authorization.lower().startswith("bearer "):
            candidate = authorization[7:].strip()
        elif x_hintloop_token:
            candidate = x_hintloop_token.strip()

        if not candidate:
            raise HTTPException(status_code=401, detail="Missing authentication token")
        if not secrets.compare_digest(candidate, auth_token):
            raise HTTPException(status_code=403, detail="Invalid authentication token")

    def _ready_model_ids(models: list[ModelSpec]) -> set[str]:
        ready: set[str] = set()
        for m in models:
            if m.provider == "ollama" or (
                m.api_key_env and os.environ.get(m.api_key_env, "").strip()
            ):
                ready.add(m.id)
        return ready

    @app.get("/", response_class=HTMLResponse)
    def serve_index() -> HTMLResponse:
        html = index_path.read_text(encoding="utf-8")
        rendered = html.replace("__HINTLOOP_TOKEN__", auth_token)
        return HTMLResponse(content=rendered)

    @app.get("/api/status", dependencies=[Depends(require_token)])
    def api_status() -> dict[str, Any]:
        config = load_config()
        models = load_catalog(config=config)
        avail_ram = get_available_ram_gb()
        ready_ids = _ready_model_ids(models)
        memory = FailureMemory(locked_workspace).load_entries()

        return {
            "workspace_root": str(locked_workspace),
            "available_ram_gb": round(avail_ram, 2),
            "models": [
                {
                    "id": m.id,
                    "tier": m.tier,
                    "provider": m.provider,
                    "ram_fit": check_ram_fit(avail_ram, m.ram_gb),
                    "supports_tools": m.supports_tools,
                    "ready": m.id in ready_ids,
                }
                for m in models
            ],
            "memory": [entry.model_dump() for entry in memory],
        }

    @app.post("/api/route", dependencies=[Depends(require_token)])
    def api_route(req: WebRouteRequest) -> dict[str, Any]:
        config = load_config()
        models = load_catalog(config=config)
        avail_ram = get_available_ram_gb()
        ready_ids = _ready_model_ids(models)
        decision = classify_task(RoutingInput(task=req.task, files=req.files))
        selected = select_model_for_tier(
            tier=decision.tier,
            catalog=models,
            available_ram_gb=avail_ram,
            ready_model_ids=ready_ids,
            requires_tools=True,
        )
        return {
            "decision": decision.model_dump(),
            "selected_model": selected.id if selected else None,
        }

    @app.post("/api/run", dependencies=[Depends(require_token)])
    def api_run(req: WebRunRequest) -> dict[str, Any]:
        run_id = uuid.uuid4().hex[:8]
        session = _RunSession(run_id)
        app.state.runs[run_id] = session

        config = load_config()
        models = load_catalog(config=config)
        avail_ram = get_available_ram_gb()
        ready_ids = _ready_model_ids(models)
        routing = classify_task(RoutingInput(task=req.task))

        def _pick_model(tier: ModelTier) -> ModelSpec:
            if req.model:
                found = get_model_by_id(models, req.model)
                if found is not None:
                    return found
            chosen = select_model_for_tier(
                tier=tier,
                catalog=models,
                available_ram_gb=avail_ram,
                ready_model_ids=ready_ids,
                requires_tools=True,
            )
            return chosen if chosen is not None else models[0]

        def _make_provider(spec: ModelSpec) -> ChatProvider:
            if provider_factory is not None:
                return provider_factory(spec)
            return OpenAICompatibleProvider(spec, timeout=config.timeout_seconds)

        def _assumption_cb(assumptions: list[str]) -> tuple[bool, list[str] | None]:
            dec = session.request_approval("assumption", {"assumptions": assumptions})
            if dec is None or not dec.approved:
                return False, None
            return True, dec.corrected_assumptions

        def _diff_cb(path: str, diff: str) -> bool:
            dec = session.request_approval("diff", {"path": path, "diff": diff})
            return bool(dec and dec.approved)

        def _cmd_cb(args: list[str]) -> bool:
            dec = session.request_approval("command", {"args": args})
            return bool(dec and dec.approved)

        def _apply_cb(diff: str) -> bool:
            if not diff.strip():
                return True
            dec = session.request_approval("worktree_apply", {"diff": diff})
            return bool(dec and dec.approved)

        def _worker() -> None:
            try:
                session.emit("routing", routing.model_dump())
                if req.verify:
                    verified = run_verified_task(
                        workspace_root=locked_workspace,
                        task=req.task,
                        verify_spec=req.verify,
                        provider_factory=lambda tier: (
                            _make_provider(_pick_model(tier)),
                            _pick_model(tier).id,
                        ),
                        diff_approval_callback=_diff_cb,
                        command_approval_callback=_cmd_cb,
                        assumption_callback=_assumption_cb,
                        yes_assumptions=req.yes_assumptions,
                        use_worktree=True,
                        initial_routing=routing,
                        apply_callback=_apply_cb,
                    )
                    for step in verified.agent_result.steps:
                        session.emit("step", step.model_dump())
                    session.emit("verification", verified.verification.model_dump())
                    session.result = {
                        "status": verified.agent_result.status,
                        "final_response": verified.agent_result.final_response,
                        "verification": verified.verification.model_dump(),
                    }
                    session.status = (
                        "completed" if verified.verification.status == "passed" else "failed"
                    )
                    session.emit("completed", session.result)
                else:
                    spec = _pick_model(routing.tier)
                    runner = AgentRunner(
                        workspace_root=locked_workspace,
                        provider=_make_provider(spec),
                        tools=WorkspaceTools(locked_workspace, approval_callback=_diff_cb),
                        command_gate=CommandGate(locked_workspace, approval_callback=_cmd_cb),
                        assumption_gate=AssumptionGate(
                            assumption_callback=_assumption_cb,
                            yes_assumptions=req.yes_assumptions,
                        ),
                        routing_decision=routing,
                    )
                    res = runner.run(req.task)
                    for step in res.steps:
                        session.emit("step", step.model_dump())
                    session.result = {
                        "status": res.status,
                        "final_response": res.final_response,
                    }
                    session.status = "aborted" if res.status == "aborted" else "completed"
                    session.emit("completed", session.result)
            except (RuntimeError, ValueError, OSError) as exc:  # pragma: no cover - defensive guard
                session.status = "failed"
                session.emit("error", {"message": str(exc)})

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()
        return {"run_id": run_id, "status": "running"}

    @app.get("/api/runs/{run_id}", dependencies=[Depends(require_token)])
    def api_get_run(run_id: str) -> dict[str, Any]:
        session = app.state.runs.get(run_id)
        if session is None:
            raise HTTPException(status_code=404, detail="Run not found")
        return session.snapshot()

    @app.get("/api/runs/{run_id}/events", dependencies=[Depends(require_token)])
    async def api_run_events(run_id: str) -> StreamingResponse:
        session = app.state.runs.get(run_id)
        if session is None:
            raise HTTPException(status_code=404, detail="Run not found")

        async def _stream() -> Any:
            sent = 0
            while True:
                snap = session.snapshot()
                events = snap["events"]
                while sent < len(events):
                    payload = json.dumps(events[sent])
                    yield f"event: {events[sent]['event_type']}\ndata: {payload}\n\n"
                    sent += 1
                if snap["status"] != "running" and sent >= len(events):
                    break
                await asyncio.sleep(0.1)

        return StreamingResponse(_stream(), media_type="text/event-stream")

    @app.post("/api/runs/{run_id}/approve", dependencies=[Depends(require_token)])
    def api_approve(run_id: str, decision: WebApprovalRequest) -> dict[str, Any]:
        session = app.state.runs.get(run_id)
        if session is None:
            raise HTTPException(status_code=404, detail="Run not found")
        if not session.submit_decision(decision):
            raise HTTPException(
                status_code=409,
                detail="No matching pending approval for this run.",
            )
        return {"ok": True}

    return app
