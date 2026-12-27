import json
import sqlite3
from contextlib import closing
from unittest.mock import Mock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

from app import db, pipeline, providers
from app.main import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DATA_DIR", tmp_path)
    with TestClient(app) as client:
        yield client


def fake_post(url, body):
    if url.endswith("/anonymize"):
        original = body["text"]
        anonymized = original.replace("mail@example.com", "<EMAIL_ADDRESS>")
        findings = [{"entity_type": "EMAIL_ADDRESS", "text": "mail@example.com"}] if original != anonymized else []
        return {"anonymized_text": anonymized, "findings": findings}
    if "/scan/" in url:
        flagged = "sensitive_value" in body["text"]
        return {"valid": not flagged, "triggered": [{"rule": "api_key", "match": "sensitive_value"}] if flagged else []}
    return {"safe": True, "raw": body["text"]}


def test_preview_never_calls_chat_and_protects_both_directions(client, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", fake_post)
    chat = Mock(side_effect=AssertionError("Chat-Aufruf in der Vorschau"))
    monkeypatch.setattr(providers, "chat", chat)
    before = db.list_policies()
    response = client.post("/v1/policies/preview", json={
        "message": "An mail@example.com", "sample_reply": "Von mail@example.com", "policy_id": "strikt",
    })
    assert response.status_code == 200
    assert "mail@example.com" not in response.text
    result = response.json()
    assert result["processed_prompt"] == "An <EMAIL_ADDRESS>"
    assert result["reply"] == "Von <EMAIL_ADDRESS>"
    assert [entry["status"] for entry in result["trace"]] == ["modified", "ok", "ok", "skipped", "ok", "ok", "modified"]
    assert db.list_policies() == before
    chat.assert_not_called()


def test_preview_without_reply_skips_output_and_llm(client, monkeypatch):
    post = Mock(side_effect=fake_post)
    monkeypatch.setattr(pipeline, "_post", post)
    result = client.post("/v1/policies/preview", json={"message": "Bitte prüfen"}).json()
    assert not result["blocked"]
    assert result["reply"] == ""
    assert all(t["status"] == "skipped" for t in result["trace"][3:])
    assert post.call_count == 3


def test_draft_preview_checks_unsaved_rules_without_touching_shared_policies(client, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", fake_post)
    before = db.list_policies()
    draft = {"pii_prompt": {"enabled": True, "mode": "block"}}
    with patch.object(providers, "chat") as chat:
        response = client.post("/v1/policies/preview", json={"message": "mail@example.com", "config": draft})
    assert response.status_code == 200
    assert response.json()["blocked_step"] == "pii_prompt"
    assert "mail@example.com" not in response.text
    chat.assert_not_called()
    assert db.list_policies() == before


@pytest.mark.parametrize("settings", [
    {"policy_id": "nur-pii", "config": {"fail_closed": True}},
    {"policy_revision": 1, "config": {"fail_closed": True}},
    {"config": {"pii_prompt": {"enabled": "true"}}},
    {"config": None}, {"config": {}}, {"policy_revision": 0}, {"polciy_id": "strikt"},
])
def test_invalid_preview_source_never_silently_uses_default_policy(client, settings):
    with patch.object(pipeline, "_post") as check:
        response = client.post("/v1/policies/preview", json={"message": "Test", **settings})
    assert response.status_code == 422
    check.assert_not_called()


def test_preview_distinguishes_overlapping_detections_from_masked_spans(client, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", lambda url, body: {
        "anonymized_text": "<EMAIL_ADDRESS>", "span_count": 1,
        "findings": [{"entity_type": "EMAIL_ADDRESS"}, {"entity_type": "URL"}],
    })
    result = client.post("/v1/policies/preview", json={"message": "mail@example.com", "policy_id": "nur-pii"}).json()
    assert result["trace"][0]["detail"].startswith("Eine Textstelle maskiert · 2 Erkennungen")


@pytest.mark.parametrize("role", ["user", "assistant"])
def test_history_is_checked_even_for_assistant_only(role, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", fake_post)
    with patch.object(providers, "chat", return_value="OK") as chat:
        result = pipeline.run_pipeline("Frage", [{"role": role, "content": "mail@example.com"}], db.DEFAULT_POLICIES[0])
        assert chat.call_args.args[2][0]["content"] == "<EMAIL_ADDRESS>"
        assert "mail@example.com" not in json.dumps(result)
        result = pipeline.run_pipeline("Frage", [{"role": role, "content": "sensitive_value"}], db.DEFAULT_POLICIES[0])
        assert result["blocked_step"] == "guardrails_history"
        assert not result["processed_prompt"]
        assert "sensitive_value" not in json.dumps(result)
        chat.assert_called_once()


@pytest.mark.parametrize(("policy_id", "blocked", "status"), [("strikt", True, "blocked"), ("standard", False, "error")])
@pytest.mark.parametrize("failure", ["missing", "bad_json", "invalid_shape"])
def test_unavailable_moderation_and_malformed_results_follow_policy(client, monkeypatch, policy_id, blocked, status, failure):
    def post(url, body):
        if url.endswith("/moderate"):
            if failure == "missing":
                httpx.Response(409, request=httpx.Request("POST", url)).raise_for_status()
            if failure == "bad_json":
                raise ValueError("private diagnostic")
            return {"safe": "yes"}
        return fake_post(url, body)

    monkeypatch.setattr(pipeline, "_post", post)
    with patch.object(providers, "chat", return_value="OK") as chat:
        response = client.post("/v1/chat", json={"message": "Frage", "policy_id": policy_id})
        assert response.status_code == 200
        assert response.json()["blocked"] is blocked
        assert response.json()["trace"][2]["status"] == status
        assert chat.call_count == int(not blocked)
        assert "private diagnostic" not in response.text


@pytest.mark.parametrize("step", ["pii_prompt", "guardrails_prompt"])
def test_missing_decision_is_not_success(step, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", lambda *_: {})
    result = pipeline.run_pipeline("Frage", [], {"config": {"fail_closed": True, step: {"enabled": True}}}, preview=True)
    assert result["blocked_step"] == step


def test_blocked_output_is_not_exposed_in_trace(client, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", fake_post)
    with patch.object(providers, "chat", return_value="sensitive_value"):
        result = client.post("/v1/chat", json={"message": "Frage", "policy_id": "strikt"}).json()
    assert result["blocked_step"] == "guardrails_output"
    assert "sensitive_value" not in json.dumps(result)


def test_policy_create_update_delete_and_builtin_protection(client):
    body = {"name": "  Test  ", "config": {"pii_prompt": {"enabled": True}}}
    response = client.post("/v1/policies", json=body)
    assert response.status_code == 201
    saved = response.json()
    assert saved["config"]["pii_prompt"]["mode"] == "anonymize"
    assert saved["name"] == "Test"
    assert client.put("/v1/policies/standard", json=body).status_code == 409
    assert client.delete("/v1/policies/standard").status_code == 409
    url = f"/v1/policies/{saved['id']}"
    assert client.put(url, json={**body, "name": "Geändert"}).json()["name"] == "Geändert"
    assert client.delete(url).status_code == 200
    assert client.post("/v1/policies/preview", json={"message": "Test", "policy_id": saved["id"]}).status_code == 404


def test_concurrent_change_guards_preview_chat_edit_and_delete(client):
    body = {"name": "Entwurf", "config": {"fail_closed": True}}
    policy = client.post("/v1/policies", json=body).json()
    assert policy["revision"] == 1
    url = f"/v1/policies/{policy['id']}"
    saved = client.put(url, params={"revision": 1}, json={**body, "name": "Aktuell"}).json()
    assert saved["revision"] == 2
    before = {"message": "Test", "policy_id": policy["id"], "policy_revision": 1}
    with patch.object(providers, "chat") as chat, patch.object(pipeline, "_post") as check:
        for result in [
            client.put(url, params={"revision": 1}, json=body),
            client.delete(url, params={"revision": 1}),
            client.post("/v1/policies/preview", json=before),
            client.post("/v1/chat", json=before),
        ]:
            assert result.status_code == 409
            assert result.json()["detail"]["error"]["code"] == "policy_conflict"
        chat.assert_not_called()
        check.assert_not_called()
    assert db.get_policy(policy["id"]) == saved
    assert client.post("/v1/policies/preview", json={**before, "policy_revision": 2}).status_code == 200
    assert client.delete(url, params={"revision": 2}).status_code == 200


def test_upgrade_preserves_existing_policy_ids_config_and_revisions(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DATA_DIR", tmp_path)
    with closing(sqlite3.connect(tmp_path / "safair.db")) as connection, connection:
        connection.execute("CREATE TABLE policies (id TEXT PRIMARY KEY, name TEXT, builtin INTEGER, config TEXT)")
        connection.execute("INSERT INTO policies VALUES (?, ?, ?, ?)", ("vorhanden", "Alt", 0, '{"fail_closed": true}'))
    db.init_db()
    old = db.get_policy("vorhanden")
    assert old == {"id": "vorhanden", "name": "Alt", "revision": 1, "builtin": False, "config": {"fail_closed": True}}
    current = db.update_policy(old["id"], "Umbenannt", old["config"], 1)
    db.init_db()
    assert db.get_policy(old["id"]) == current
    assert current["revision"] == 2


@pytest.mark.parametrize("config", [
    {}, {"fail_closed": "false"}, {"guardrail_prompt": {"enabled": True}},
    {"pii_prompt": {"enabled": True, "mode": "bad"}},
    {"guardrails_output": {"enabled": True, "engine": "nemo-guardrails"}},
    {"pii_output": {"enabled": True, "engine": "scrubadub"}, "language": "de"},
])
def test_invalid_policies_return_422(client, config):
    assert client.post("/v1/policies", json={"name": "Test", "config": config}).status_code == 422


def test_invalid_stored_policy_is_repairable(client):
    policy = db.save_policy("Altbestand", {"pii_prompt": None})
    assert client.post("/v1/chat", json={"message": "Test", "policy_id": policy["id"]}).status_code == 409
    response = client.put(f"/v1/policies/{policy['id']}", json={"name": "Repariert", "config": db.DEFAULT_POLICIES[0]["config"]})
    assert response.status_code == 200
    assert client.post("/v1/policies/preview", json={"message": "   "}).status_code == 422


def test_database_update_cannot_recreate_deleted_or_overwrite_builtin_policy(client):
    original = db.get_policy("standard")
    assert db.update_policy("standard", "Geändert", {}) is None
    assert db.get_policy("standard") == original
    custom = db.save_policy("Test", original["config"])
    assert db.delete_policy(custom["id"])
    assert db.update_policy(custom["id"], "Geändert", {}) is None
    assert db.get_policy(custom["id"]) is None
    assert client.put(f"/v1/policies/{custom['id']}", json={"name": "Neu", "config": original["config"]}).status_code == 404
    db.init_db()
    assert len(db.list_policies()) == len(db.DEFAULT_POLICIES)


def test_combined_history_limit_and_provider_override(client, monkeypatch):
    chat = Mock(return_value="OK")
    monkeypatch.setattr(providers, "chat", chat)
    message = {"role": "user", "content": "a" * 50_000}
    body = {"policy_id": "passthrough", "message": "Test"}
    assert client.post("/v1/chat", json={**body, "history": [message, message]}).status_code == 422
    assert client.post("/v1/chat", json={**body, "provider": "openai"}).status_code == 422
    chat.assert_not_called()
    accepted = {**body, "history": [message, {"role": "assistant", "content": "b" * 49_998}], "provider": "openai", "model": " Test "}
    assert client.post("/v1/chat", json=accepted).json()["reply"] == "OK"
    assert chat.call_args.args[:2] == ("openai", "Test")


def test_unexpected_provider_error_is_not_included_in_the_trace(client, monkeypatch):
    monkeypatch.setattr(providers, "chat", Mock(side_effect=RuntimeError("nicht-weitergeben")))
    result = client.post("/v1/chat", json={"policy_id": "passthrough", "message": "Test"})
    assert result.json()["blocked_step"] == "llm"
    assert "nicht-weitergeben" not in result.text
