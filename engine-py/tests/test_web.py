"""Offline unit tests for the localhost web dashboard and security controls."""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from hintloop.providers import FakeProvider, ProviderResponse, ToolCall
from hintloop.web.server import create_app, validate_bind_host


def _tc(call_id: str, name: str, arguments: dict) -> ToolCall:
    return ToolCall(id=call_id, name=name, arguments=arguments)


def _wait_for_pending_or_done(
    client: TestClient,
    headers: dict[str, str],
    run_id: str,
    timeout_s: float = 5.0,
) -> dict:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        snap = client.get(f"/api/runs/{run_id}", headers=headers).json()
        if snap["pending"] is not None or snap["status"] != "running":
            return snap
        time.sleep(0.02)
    raise AssertionError("Timed out waiting for web run state")


def test_validate_bind_host() -> None:
    assert validate_bind_host("127.0.0.1") == "127.0.0.1"
    with pytest.raises(ValueError, match="127.0.0.1"):
        validate_bind_host("0.0.0.0")
    with pytest.raises(ValueError, match="127.0.0.1"):
        validate_bind_host("192.168.1.10")


def test_auth_and_host_origin_security(tmp_path: Path) -> None:
    app = create_app(workspace_root=tmp_path, token="test-secret-token")
    client = TestClient(app)

    # Missing token -> 401
    assert client.get("/api/status").status_code == 401
    assert client.post("/api/route", json={"task": "Fix typo"}).status_code == 401

    # Invalid token -> 403
    bad_headers = {"Authorization": "Bearer wrong-token"}
    assert client.get("/api/status", headers=bad_headers).status_code == 403
    assert client.post("/api/route", json={"task": "Fix typo"}, headers=bad_headers).status_code == 403

    # Valid token -> 200
    good_headers = {"Authorization": "Bearer test-secret-token"}
    status_res = client.get("/api/status", headers=good_headers)
    assert status_res.status_code == 200
    assert status_res.json()["workspace_root"] == str(tmp_path.resolve())

    route_res = client.post("/api/route", json={"task": "Fix typo in README"}, headers=good_headers)
    assert route_res.status_code == 200
    assert route_res.json()["decision"]["tier"] == "local"

    # Invalid Host -> 403
    assert client.get("/api/status", headers={**good_headers, "Host": "evil.com"}).status_code == 403

    # Untrusted Origin on POST -> 403
    assert (
        client.post(
            "/api/route",
            json={"task": "Fix typo"},
            headers={**good_headers, "Origin": "https://evil.com"},
        ).status_code
        == 403
    )

    # Index HTML serves safely without innerHTML
    index_res = client.get("/")
    assert index_res.status_code == 200
    assert "test-secret-token" in index_res.text
    assert "innerHTML" not in index_res.text


def test_web_run_diff_reject_blocks_write_and_approve_writes_file(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("VALUE = 1\n", encoding="utf-8")

    def make_provider(_spec) -> FakeProvider:
        return FakeProvider(
            [
                ProviderResponse(
                    content="",
                    tool_calls=[
                        _tc("c1", "declare_assumptions", {"assumptions": ["VALUE is int"]})
                    ],
                    model="fake",
                ),
                ProviderResponse(
                    content="",
                    tool_calls=[
                        _tc(
                            "c2",
                            "edit_file",
                            {"path": "app.py", "old_text": "VALUE = 1", "new_text": "VALUE = 2"},
                        )
                    ],
                    model="fake",
                ),
                ProviderResponse(content="Finished.", model="fake"),
            ]
        )

    app = create_app(
        workspace_root=tmp_path,
        token="test-run-token",
        provider_factory=make_provider,
    )
    client = TestClient(app)
    headers = {"X-HintLoop-Token": "test-run-token"}

    # Run 1: approve assumption, REJECT diff -> file must remain unchanged
    run1_id = client.post("/api/run", json={"task": "Update VALUE"}, headers=headers).json()[
        "run_id"
    ]
    snap = _wait_for_pending_or_done(client, headers, run1_id)
    assert snap["pending"]["kind"] == "assumption"
    client.post(
        f"/api/runs/{run1_id}/approve",
        json={"approval_id": snap["pending"]["approval_id"], "approved": True},
        headers=headers,
    )

    snap = _wait_for_pending_or_done(client, headers, run1_id)
    assert snap["pending"]["kind"] == "diff"
    client.post(
        f"/api/runs/{run1_id}/approve",
        json={"approval_id": snap["pending"]["approval_id"], "approved": False},
        headers=headers,
    )

    snap = _wait_for_pending_or_done(client, headers, run1_id)
    assert snap["status"] == "completed"
    assert (tmp_path / "app.py").read_text(encoding="utf-8") == "VALUE = 1\n"

    # Run 2: approve assumption and APPROVE diff -> file updated
    run2_id = client.post("/api/run", json={"task": "Update VALUE"}, headers=headers).json()[
        "run_id"
    ]
    snap = _wait_for_pending_or_done(client, headers, run2_id)
    assert snap["pending"]["kind"] == "assumption"
    client.post(
        f"/api/runs/{run2_id}/approve",
        json={"approval_id": snap["pending"]["approval_id"], "approved": True},
        headers=headers,
    )

    snap = _wait_for_pending_or_done(client, headers, run2_id)
    assert snap["pending"]["kind"] == "diff"
    client.post(
        f"/api/runs/{run2_id}/approve",
        json={"approval_id": snap["pending"]["approval_id"], "approved": True},
        headers=headers,
    )

    snap = _wait_for_pending_or_done(client, headers, run2_id)
    assert snap["status"] == "completed"
    assert (tmp_path / "app.py").read_text(encoding="utf-8") == "VALUE = 2\n"
