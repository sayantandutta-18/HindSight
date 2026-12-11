"""Localhost-only web dashboard for HintLoop."""

from hintloop.web.server import create_app, validate_bind_host

__all__ = ["create_app", "validate_bind_host"]
