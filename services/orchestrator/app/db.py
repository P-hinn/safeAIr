"""Policy-Store: SQLite (persistent via Docker-Volume unter /data)."""

import json
import os
import sqlite3
import uuid
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))

DEFAULT_POLICIES = [
    {
        "id": "standard",
        "name": "Standard",
        "builtin": True,
        "config": {
            "fail_closed": False,
            "language": "de",
            "pii_prompt": {"enabled": True, "engine": "presidio", "mode": "anonymize"},
            "guardrails_prompt": {"enabled": True, "engine": "heuristic", "action": "block"},
            "moderation_prompt": {"enabled": True, "action": "block"},
            "llm": {"provider": "ollama", "model": "llama3.2"},
            "guardrails_output": {"enabled": True, "engine": "heuristic", "action": "warn"},
            "moderation_output": {"enabled": False, "action": "warn"},
            "pii_output": {"enabled": False, "engine": "presidio", "mode": "anonymize"},
        },
    },
    {
        "id": "strikt",
        "name": "Strikt",
        "builtin": True,
        "config": {
            "fail_closed": True,
            "language": "de",
            "pii_prompt": {"enabled": True, "engine": "presidio", "mode": "anonymize"},
            "guardrails_prompt": {"enabled": True, "engine": "heuristic", "action": "block"},
            "moderation_prompt": {"enabled": True, "action": "block"},
            "llm": {"provider": "ollama", "model": "llama3.2"},
            "guardrails_output": {"enabled": True, "engine": "heuristic", "action": "block"},
            "moderation_output": {"enabled": True, "action": "block"},
            "pii_output": {"enabled": True, "engine": "presidio", "mode": "anonymize"},
        },
    },
    {
        "id": "nur-pii",
        "name": "Nur PII-Anonymisierung",
        "builtin": True,
        "config": {
            "fail_closed": False,
            "language": "de",
            "pii_prompt": {"enabled": True, "engine": "presidio", "mode": "anonymize"},
            "guardrails_prompt": {"enabled": False, "engine": "heuristic", "action": "warn"},
            "moderation_prompt": {"enabled": False, "action": "warn"},
            "llm": {"provider": "ollama", "model": "llama3.2"},
            "guardrails_output": {"enabled": False, "engine": "heuristic", "action": "warn"},
            "moderation_output": {"enabled": False, "action": "warn"},
            "pii_output": {"enabled": False, "engine": "presidio", "mode": "anonymize"},
        },
    },
    {
        "id": "passthrough",
        "name": "Passthrough (keine Checks)",
        "builtin": True,
        "config": {
            "fail_closed": False,
            "language": "de",
            "pii_prompt": {"enabled": False, "engine": "presidio", "mode": "anonymize"},
            "guardrails_prompt": {"enabled": False, "engine": "heuristic", "action": "warn"},
            "moderation_prompt": {"enabled": False, "action": "warn"},
            "llm": {"provider": "ollama", "model": "llama3.2"},
            "guardrails_output": {"enabled": False, "engine": "heuristic", "action": "warn"},
            "moderation_output": {"enabled": False, "action": "warn"},
            "pii_output": {"enabled": False, "engine": "presidio", "mode": "anonymize"},
        },
    },
]


@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DATA_DIR / "safair.db")) as conn, conn:
        conn.row_factory = sqlite3.Row
        yield conn


def init_db() -> None:
    with _connect() as conn:
        # Auch bei gleichzeitig startenden Prozessen nur einmal migrieren.
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            """CREATE TABLE IF NOT EXISTS policies (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                builtin INTEGER NOT NULL DEFAULT 0,
                config TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1
            )"""
        )
        if not any(row["name"] == "revision" for row in conn.execute("PRAGMA table_info(policies)")):
            conn.execute("ALTER TABLE policies ADD COLUMN revision INTEGER NOT NULL DEFAULT 1")
        conn.executemany(
            "INSERT INTO policies (id, name, builtin, config) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
            [(p["id"], p["name"], int(p["builtin"]), json.dumps(p["config"])) for p in DEFAULT_POLICIES],
        )


def _row_to_policy(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "builtin": bool(row["builtin"]),
        "revision": row["revision"],
        "config": json.loads(row["config"]),
    }


def list_policies() -> list[dict]:
    with _connect() as conn:
        return [_row_to_policy(r) for r in conn.execute("SELECT * FROM policies ORDER BY builtin DESC, name")]


def get_policy(policy_id: str) -> dict | None:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM policies WHERE id = ?", (policy_id,)).fetchone()
        return _row_to_policy(row) if row else None


def save_policy(name: str, config: dict) -> dict:
    policy_id = uuid.uuid4().hex
    with _connect() as conn:
        conn.execute(
            "INSERT INTO policies (id, name, builtin, config) VALUES (?, ?, 0, ?)",
            (policy_id, name, json.dumps(config)),
        )
    return {"id": policy_id, "name": name, "builtin": False, "revision": 1, "config": config}


def update_policy(policy_id: str, name: str, config: dict, revision: int | None = None) -> dict | None:
    # Versionsprüfung und Änderung erfolgen in derselben Schreiboperation.
    with _connect() as conn:
        changed = conn.execute(
            """UPDATE policies SET name = ?, config = ?, revision = revision + 1
               WHERE id = ? AND builtin = 0 AND (? IS NULL OR revision = ?)""",
            (name, json.dumps(config), policy_id, revision, revision),
        ).rowcount
        if not changed:
            return None
        return _row_to_policy(conn.execute("SELECT * FROM policies WHERE id = ?", (policy_id,)).fetchone())


def delete_policy(policy_id: str, revision: int | None = None) -> bool:
    with _connect() as conn:
        return conn.execute(
            "DELETE FROM policies WHERE id = ? AND builtin = 0 AND (? IS NULL OR revision = ?)",
            (policy_id, revision, revision),
        ).rowcount == 1
