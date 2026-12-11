"""Pre-edit assumption gate requiring model declarations before mutating tools."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any, Literal

from pydantic import BaseModel

AssumptionStatus = Literal["approved", "corrected", "unreviewed", "rejected"]

MUTATING_TOOLS = frozenset({"edit_file", "create_file", "run_command"})

DECLARE_ASSUMPTIONS_SCHEMA: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "declare_assumptions",
        "description": (
            "Declare technical assumptions (data formats, schemas, edge cases, file paths) "
            "before calling any file-editing or command-execution tool. Pass [] if nothing "
            "is ambiguous."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "assumptions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of concise technical assumptions for human review.",
                }
            },
            "required": ["assumptions"],
        },
    },
}


class AssumptionRecord(BaseModel):
    """Recorded assumption declaration and human review outcome."""

    declared: list[str]
    status: AssumptionStatus
    corrected: list[str] | None = None


class AssumptionGate:
    """Blocks mutating tools until `declare_assumptions` is completed and approved."""

    def __init__(
        self,
        assumption_callback: Callable[[list[str]], tuple[bool, list[str] | None]] | None = None,
        yes_assumptions: bool = False,
    ) -> None:
        self.assumption_callback = assumption_callback
        self.yes_assumptions = yes_assumptions
        self.unlocked = False
        self.aborted = False
        self.records: list[AssumptionRecord] = []

    def can_execute_tool(self, tool_name: str) -> bool:
        """Return True if `tool_name` is allowed under the current assumption state."""
        if tool_name not in MUTATING_TOOLS:
            return True
        return self.unlocked

    @staticmethod
    def refusal_message(tool_name: str) -> str:
        """Instruction returned to the model when a mutating tool is called too early."""
        return (
            f"Refused '{tool_name}': you must call declare_assumptions(assumptions=[...]) "
            "first before making any file edits or running commands."
        )

    def handle_declaration(self, assumptions: list[str]) -> tuple[bool, str, AssumptionRecord]:
        """Process a `declare_assumptions` tool call and return `(ok, message, record)`."""
        cleaned = [str(item) for item in assumptions]

        if self.yes_assumptions:
            self.unlocked = True
            record = AssumptionRecord(declared=cleaned, status="unreviewed")
            self.records.append(record)
            return (
                True,
                "Assumptions logged as unreviewed (--yes-assumptions). You may proceed.",
                record,
            )

        if self.assumption_callback is None:
            self.aborted = True
            record = AssumptionRecord(declared=cleaned, status="rejected")
            self.records.append(record)
            return (
                False,
                "Assumption gate aborted: no approval callback provided.",
                record,
            )

        approved, corrected = self.assumption_callback(cleaned)
        if not approved:
            self.aborted = True
            record = AssumptionRecord(declared=cleaned, status="rejected")
            self.records.append(record)
            return (
                False,
                "User aborted the run at the assumption gate.",
                record,
            )

        self.unlocked = True
        if corrected is not None:
            normalized_corrected = [str(item) for item in corrected]
            record = AssumptionRecord(
                declared=cleaned,
                status="corrected",
                corrected=normalized_corrected,
            )
            self.records.append(record)
            return (
                True,
                (
                    "Assumptions approved with human corrections. Follow these corrected "
                    f"assumptions strictly: {json.dumps(normalized_corrected)}"
                ),
                record,
            )

        record = AssumptionRecord(declared=cleaned, status="approved")
        self.records.append(record)
        return (
            True,
            "Assumptions approved. You may now proceed with edits.",
            record,
        )
