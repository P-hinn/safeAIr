import json
import sqlite3
from contextlib import closing
from unittest.mock import Mock, patch

import httpx
import pytest

from app import db, pipeline, providers


def fake_post(url, body, _client=None):
    if url.endswith("/anonymize"):
        original = body["text"]
        anonymized = original.replace("mail@example.com", "<EMAIL_ADDRESS>")
        index = original.find("mail@example.com")
        findings = [{
            "entity_type": "EMAIL_ADDRESS", "text": "mail@example.com",
            "start": index, "end": index + 16, "score": 1,
        }] if index >= 0 else []
        return {
            "engine": body["engine"], "language": body["language"], "span_count": len(findings),
            "anonymized_text": anonymized, "findings": findings,
        }
    if "/scan/" in url:
        flagged = "sensitive_value" in body["text"]
        return {
            "engine": body["engine"], "valid": not flagged, "risk_score": .85 if flagged else 0,
            "triggered": [{"rule": "api_key", "category": "secrets", "match": "sensitive_value"}] if flagged else [],
        }
    return {"safe": True, "model": "Test", "categories": [], "raw": body["text"]}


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
    assert response.json()["blocked_reason"] == "rule"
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
    monkeypatch.setattr(pipeline, "_post", lambda *_: {
        "engine": "presidio", "language": "de",
        "anonymized_text": "<EMAIL_ADDRESS>", "span_count": 1,
        "findings": [
            {"entity_type": "EMAIL_ADDRESS", "start": 0, "end": 16, "text": "mail@example.com", "score": 1},
            {"entity_type": "URL", "start": 5, "end": 16, "text": "example.com", "score": .9},
        ],
    })
    result = client.post("/v1/policies/preview", json={"message": "mail@example.com", "policy_id": "nur-pii"}).json()
    assert result["trace"][0]["detail"].startswith("Eine Textstelle maskiert · 2 Erkennungen")


@pytest.mark.parametrize("masked", [
    "🙂 <NAME> \nMia", "🙂 Mia \n<NAME>", "🙂 <NAME>", "🙂 <NAME> <NAME>",
    "🙂 <NAME> \n<ANDERE>", "Zusatz 🙂 <NAME> \n<NAME>",
])
@pytest.mark.parametrize("step", ["pii_prompt", "pii_history", "pii_output"])
def test_incomplete_or_unrelated_masks_are_never_reported_as_success(monkeypatch, masked, step):
    original = "🙂 Mia \nMia"
    monkeypatch.setattr(pipeline, "_post", lambda *_: {
        "engine": "presidio", "language": "de",
        "anonymized_text": masked, "span_count": 2, "findings": [
            {"entity_type": "NAME", "start": index, "end": index + 3, "score": .9, "text": "Mia"}
            for index in (7, 2)
        ],
    })
    chat = Mock(return_value=original)
    monkeypatch.setattr(providers, "chat", chat)
    config = {"fail_closed": True, "pii_output" if step == "pii_output" else "pii_prompt": {"enabled": True}}
    history = [{"role": "assistant", "content": original}] if step == "pii_history" else []
    result = pipeline.run_pipeline(original if step == "pii_prompt" else "Frage", history, {"config": config})
    assert result["blocked_step"] == step
    assert result["blocked_reason"] == "check_error"
    assert "Mia" not in json.dumps(result)
    assert chat.call_count == int(step == "pii_output")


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
    def post(url, body, _client):
        if url.endswith("/moderate"):
            if failure == "missing":
                httpx.Response(409, request=httpx.Request("POST", url)).raise_for_status()
            if failure == "bad_json":
                raise ValueError("private diagnostic")
            return {"safe": "yes", "categories": [], "model": "Test"}
        return fake_post(url, body)

    monkeypatch.setattr(pipeline, "_post", post)
    with patch.object(providers, "chat", return_value="OK") as chat:
        response = client.post("/v1/chat", json={"message": "Frage", "policy_id": policy_id})
        assert response.status_code == 200
        assert response.json()["blocked"] is blocked
        assert response.json()["blocked_reason"] == ("check_error" if blocked else None)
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


@pytest.mark.parametrize("value", ["vor\nnach", "vor\rnach", "vor\0nach", "vor\ud800nach", "vor\udc00nach"])
def test_policy_names_and_model_and_engine_ids_must_fit_the_editor(client, value):
    before = db.list_policies()
    for data in [
        {"name": value, "config": {"fail_closed": True}},
        {"name": "Test", "config": {"llm": {"model": value}}},
        {"name": "Test", "config": {"pii_prompt": {"enabled": True, "engine": value}}},
    ]:
        response = client.post("/v1/policies", content=json.dumps(data), headers={"Content-Type": "application/json"})
        assert response.status_code == 422
        assert "vor" not in response.text
    assert db.list_policies() == before


def test_policy_titles_and_ids_use_unicode_character_limits(client):
    body = {"name": "🙂" * 120, "config": {
        "llm": {"model": "🙂" * 200}, "pii_prompt": {"enabled": True, "engine": "🙂" * 80},
    }}
    response = client.post("/v1/policies", json=body)
    assert response.status_code == 201
    assert response.json()["name"] == body["name"]
    assert response.json()["config"]["llm"]["model"] == body["config"]["llm"]["model"]
    assert response.json()["config"]["pii_prompt"]["engine"] == body["config"]["pii_prompt"]["engine"]


def test_policy_summary_returns_only_ids_labels_and_versions(client):
    custom = db.save_policy("Kundenservice", {"llm": {"provider": "ollama", "model": "Privates-Modell"}})
    full = client.get("/v1/policies")
    assert full.status_code == 200
    assert client.get("/v1/policies?view=full").json() == full.json()
    assert "Privates-Modell" in full.text
    summary = client.get("/v1/policies?view=summary")
    assert summary.status_code == 200
    assert "Privates-Modell" not in summary.text
    assert summary.json() == {
        "policies": [{k: v for k, v in policy.items() if k != "config"} for policy in full.json()["policies"]],
        "invalid_policies": [],
    }
    assert custom["id"] in summary.text
    assert len(summary.content) < len(full.content) / 2
    assert client.get("/v1/policies?view=unknown").status_code == 422


def test_policy_summary_updates_on_changes_without_copying_invalid_settings(client):
    policy = db.save_policy("Früherer Name", {"language": "ungültige Sprache"})

    def read():
        return client.get("/v1/policies?view=summary").json()

    base = read()
    assert base["invalid_policies"] == [
        {"id": policy["id"], "name": policy["name"], "revision": 1, "builtin": False}
    ]
    db.update_policy(policy["id"], "Neuer Name", db.DEFAULT_POLICIES[1]["config"], revision=1)
    result = read()
    assert result["invalid_policies"] == []
    assert next(item for item in result["policies"] if item["id"] == policy["id"]) == {
        "id": policy["id"], "name": "Neuer Name", "revision": 2, "builtin": False
    }
    db.delete_policy(policy["id"], revision=2)
    assert read() == {**base, "invalid_policies": []}


def test_invalid_stored_policy_is_repairable(client):
    policy = db.save_policy("Altbestand", {"pii_prompt": None})
    assert client.post("/v1/chat", json={"message": "Test", "policy_id": policy["id"]}).status_code == 409
    response = client.put(f"/v1/policies/{policy['id']}", json={"name": "Repariert", "config": db.DEFAULT_POLICIES[0]["config"]})
    assert response.status_code == 200
    assert client.post("/v1/policies/preview", json={"message": "   "}).status_code == 422


@pytest.mark.parametrize("damaged", ['{"pii_prompt":{"enabled":"unlesbar"}}', '{"private":"Testwert"', 'null', r'{"llm":{"model":"a\nb"}}'])
def test_invalid_record_does_not_hide_or_weaken_other_policies(client, damaged):
    damaged_id = db.save_policy("Altbestand", {})["id"]
    with closing(sqlite3.connect(db.DATA_DIR / "safair.db")) as connection, connection:
        connection.execute("UPDATE policies SET config = ? WHERE id = ?", (damaged, damaged_id))
    listing = client.get("/v1/policies")
    assert listing.status_code == 200
    assert "Testwert" not in listing.text
    assert {p["id"] for p in listing.json()["policies"]} == {p["id"] for p in db.DEFAULT_POLICIES}
    assert listing.json()["invalid_policies"] == [
        {"id": damaged_id, "name": "Altbestand", "builtin": False, "revision": 1}
    ]
    compact = client.get("/v1/policies?view=summary")
    assert compact.json()["invalid_policies"] == listing.json()["invalid_policies"]
    assert all("config" not in item for item in compact.json()["policies"])
    assert "Testwert" not in compact.text
    with patch.object(providers, "chat") as chat, patch.object(pipeline, "_post") as check:
        for endpoint in ["/v1/policies/preview", "/v1/chat"]:
            rejected = client.post(endpoint, json={"message": "Test", "policy_id": damaged_id})
            assert rejected.status_code == 409
            assert rejected.json()["detail"]["error"]["code"] == "invalid_policy"
        chat.assert_not_called()
        check.assert_not_called()
    body = {"name": "Repariert", "config": db.DEFAULT_POLICIES[0]["config"]}
    url = f"/v1/policies/{damaged_id}"
    assert client.put(url + "?revision=2", json=body).status_code == 409
    assert client.put(url + "?revision=1", json=body).json()["revision"] == 2
    assert client.get("/v1/policies").json()["invalid_policies"] == []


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
    assert result.json()["blocked_reason"] == "model_error"
    assert "nicht-weitergeben" not in result.text


@pytest.mark.parametrize(("findings", "count"), [
    ([], 1),
    ([{"entity_type": "X", "start": 0, "end": 5, "score": 1, "text": "Frage"}], 0),
    ([{"entity_type": "X", "start": 0, "end": 5, "score": 1, "text": "Frage"}], 2),
])
def test_inconsistent_pii_counts_are_not_a_success(findings, count, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", lambda *_: {
        "engine": "presidio", "language": "de",
        "anonymized_text": "<X>" if findings else "Frage", "findings": findings, "span_count": count,
    })
    config = {"fail_closed": True, "pii_prompt": {"enabled": True}}
    result = pipeline.run_pipeline("Frage", [], {"config": config}, preview=True)
    assert result["blocked_step"] == "pii_prompt"
    assert result["trace"][0]["status"] == "blocked"


def test_reuses_check_connections_within_one_pipeline_and_closes_on_early_exit(monkeypatch):
    clients = []
    calls = []

    def respond(request):
        calls.append(request)
        assert not request.headers.get("cookie")
        return httpx.Response(200, json=fake_post(str(request.url), json.loads(request.content)),
                              headers={"Set-Cookie": "service=local; Path=/"})

    client_class = httpx.Client

    def new_client(**kwargs):
        client = client_class(transport=httpx.MockTransport(respond), **kwargs)
        clients.append(client)
        return client

    monkeypatch.setattr(httpx, "Client", new_client)
    result = pipeline.run_pipeline("Test", [], db.DEFAULT_POLICIES[3], preview=True)
    assert not result["blocked"] and not clients
    history = [{"role": "user", "content": "Test"} for _ in range(10)]
    result = pipeline.run_pipeline("Test", history, db.DEFAULT_POLICIES[2], preview=True)
    assert not result["blocked"]
    assert len(clients) == 1 and clients[0].is_closed
    assert len(calls) == 11
    config = {"pii_prompt": {"enabled": True, "mode": "block"}}
    blocked = pipeline.run_pipeline("mail@example.com", [], {"config": config}, preview=True)
    assert blocked["blocked"] and len(clients) == 2 and clients[1].is_closed


@pytest.mark.parametrize(("endpoint", "body"), [
    ("/v1/policies/preview", {"message": "Testinhalt", "config": {"fail_closed": True}, "policy_id": "standard"}),
    ("/v1/policies/preview", {"message": "hi", "config": {"pii_prompt": {"enabled": "Testinhalt"}}}),
    ("/v1/chat", {"message": "Testinhalt", "history": [{"role": "user", "content": "hallo", "unexpected": True}]}),
    ("/v1/chat", {"message": "Testinhalt", "history": [{"role": "user", "content": "Testinhalt" * 10_001}]}),
])
def test_validation_error_omits_raw_payload(client, endpoint, body):
    response = client.post(endpoint, json=body)
    assert response.status_code == 422
    assert "Testinhalt" not in response.text
    for issue in response.json()["detail"]:
        assert set(issue) == {"type", "loc", "msg"}


@pytest.mark.parametrize(("check", "answer"), [
    ("pii_prompt", {"engine": "falsch", "language": "de", "findings": [], "anonymized_text": "Test"}),
    ("pii_prompt", {"engine": "presidio", "language": "en", "findings": [], "anonymized_text": "Test"}),
    ("pii_prompt", {"findings": [
        {"entity_type": "X", "start": 0, "end": 1, "text": "T", "score": .95},
        {"entity_type": "Y", "start": 2, "end": 3, "text": "s", "score": .95},
    ], "span_count": 1, "anonymized_text": "<X>e<Y>t"}),
    ("guardrails_prompt", {"engine": "unbekannt", "valid": True, "triggered": []}),
    ("guardrails_prompt", {"valid": True, "risk_score": True}),
    ("guardrails_prompt", {"valid": False, "triggered": [{"rule": "X", "category": "Test", "score": float("nan")}]}),
    ("pii_prompt", {"findings": [], "anonymized_text": "Ausgetauscht"}),
    ("pii_prompt", {"findings": [
        {"entity_type": "X", "start": 0, "end": 1, "text": "T", "score": .95},
        {"entity_type": "Y", "start": 2, "end": 3, "text": "s", "score": .95},
    ], "span_count": 2, "anonymized_text": "<X>est"}),
    ("pii_prompt", {"findings": [
        {"entity_type": "X", "start": 0, "end": 1, "text": "Q", "score": .95},
    ], "span_count": 1, "anonymized_text": "<X>est"}),
    ("pii_prompt", {"findings": [{"entity_type": "X"}], "anonymized_text": "<X>"}),
    ("pii_prompt", {"findings": [{"entity_type": "X"}], "anonymized_text": " "}),
    ("pii_prompt", {"findings": [{"entity_type": "X", "start": 2, "end": 1}], "anonymized_text": "<X>"}),
    ("pii_prompt", {"findings": [{"entity_type": "X", "start": 0, "end": 100}], "anonymized_text": "<X>"}),
    ("guardrails_prompt", {"valid": True, "triggered": [{"rule": "X", "category": "Test"}]}),
    ("moderation_prompt", {"safe": True, "categories": [{"code": "S1", "label": "Test"}]}),
])
@pytest.mark.parametrize("fail_closed", [True, False])
def test_contradictory_service_results_follow_error_policy(check, answer, fail_closed, monkeypatch):
    envelope = {
        "pii_prompt": {"engine": "presidio", "language": "de"},
        "guardrails_prompt": {"engine": "heuristic", "risk_score": 0.9, "triggered": []},
        "moderation_prompt": {"model": "Test"},
    }
    monkeypatch.setattr(pipeline, "_post", lambda *_: {**envelope[check], **answer})
    config = {"fail_closed": fail_closed, check: {"enabled": True}}
    result = pipeline.run_pipeline("Test", [], {"config": config}, preview=True)
    assert result["blocked"] is fail_closed
    assert result["blocked_reason"] == ("check_error" if fail_closed else None)
    if not fail_closed:
        assert result["processed_prompt"] == "Test"
    entry = next(item for item in result["trace"] if item["step"] == check)
    assert entry["status"] == ("blocked" if fail_closed else "error")


def test_concurrent_updates_keep_exactly_one_revision(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    monkeypatch.setattr(db, "DATA_DIR", tmp_path)
    db.init_db()
    policy = db.save_policy("Vorher", {"language": "de"})
    ready = Barrier(6)

    def update(number):
        ready.wait(timeout=10)
        return db.update_policy(policy["id"], f"Stand {number}", {"language": "en"}, revision=1)

    with ThreadPoolExecutor(max_workers=ready.parties) as writers:
        saved = [policy for policy in writers.map(update, range(ready.parties)) if policy]
    assert len(saved) == 1
    assert saved[0]["revision"] == 2
    assert db.get_policy(policy["id"]) == saved[0]
    assert not db.delete_policy(policy["id"], revision=1)


def guard_answer(**rule):
    return {
        "engine": "heuristic", "valid": False, "risk_score": .6,
        "triggered": [{"rule": "example", "category": "Test", **rule}],
    }


@pytest.mark.parametrize(("check", "answer"), [
    ("pii_prompt", {"anonymized_text": "🙂 Mia", "findings": [], "language": "de"}),
    ("pii_prompt", {"anonymized_text": "🙂 Mia", "findings": [], "engine": "presidio"}),
    ("pii_prompt", {"anonymized_text": "🙂 Mia", "findings": [], "language": "de", "engine": "presidio",
                    "error": "interne Diagnose"}),
    ("pii_prompt", {"anonymized_text": "🙂 Mia", "findings": [], "language": "de", "engine": "presidio",
                    "span_count": None}),
    ("guardrails_prompt", {"valid": True}),
    ("guardrails_prompt", {"valid": True, "risk_score": 0, "triggered": []}),
    ("guardrails_prompt", {"valid": True, "risk_score": 0, "engine": "heuristic"}),
    ("guardrails_prompt", {"valid": True, "engine": "heuristic", "triggered": []}),
    ("guardrails_prompt", {"valid": True, "risk_score": 0, "triggered": [], "engine": "heuristic",
                           "detail": {"error": "interne Diagnose"}}),
    ("guardrails_prompt", guard_answer(start=0)),
    ("guardrails_prompt", guard_answer(end=2)),
    ("guardrails_prompt", guard_answer(start=2, end=2)),
    ("guardrails_prompt", guard_answer(start=2, end=6)),
    ("guardrails_prompt", guard_answer(start=False, end=2)),
    ("guardrails_prompt", guard_answer(score=None)),
    ("guardrails_prompt", guard_answer(rule=" ")),
    ("guardrails_prompt", guard_answer(category="")),
    ("guardrails_prompt", guard_answer(category=None)),
    ("moderation_prompt", {"safe": True}),
    ("moderation_prompt", {"safe": True, "categories": []}),
    ("moderation_prompt", {"safe": True, "model": "Test"}),
    ("moderation_prompt", {"safe": True, "model": " ", "categories": []}),
    ("moderation_prompt", {"safe": True, "model": "Test", "categories": [], "error": "interne Diagnose"}),
    ("moderation_prompt", {"safe": True, "model": "Test", "categories": [], "detail": ["interne Diagnose"]}),
    ("moderation_prompt", {"safe": False, "model": "Test", "categories": [{"code": "S1"}]}),
    ("moderation_prompt", {"safe": False, "model": "Test", "categories": [{"code": "", "label": "Test"}]}),
    ("moderation_prompt", {"safe": False, "model": "Test", "categories": [{"code": "S1", "label": " "}]}),
])
def test_incomplete_check_never_grants_clearance_or_counts_as_a_rule(check, answer, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", lambda *_: answer)
    for strict in (True, False):
        config = {"fail_closed": strict, check: {"enabled": True}}
        result = pipeline.run_pipeline("🙂 Mia", [], {"config": config}, preview=True)
        assert result["blocked"] is strict
        assert result["blocked_reason"] == ("check_error" if strict else None)
        entry = next(item for item in result["trace"] if item["step"] == check)
        assert entry["status"] == ("blocked" if strict else "error")
        assert entry["data"] == {}
        assert "interne Diagnose" not in str(result)


@pytest.mark.parametrize(("check", "answer"), [
    ("guardrails_prompt", guard_answer(start=2, end=5)),
    ("guardrails_prompt", guard_answer(score=-.5)),
    ("guardrails_prompt", {"valid": False, "engine": "heuristic", "risk_score": 1, "triggered": []}),
    ("moderation_prompt", {"safe": False, "model": "internes Modell", "categories": []}),
    ("moderation_prompt", {"safe": False, "model": "internes Modell", "categories": [{"code": "S1", "label": "Test"}]}),
])
def test_rule_decision_with_or_without_details_still_blocks(check, answer, monkeypatch):
    monkeypatch.setattr(pipeline, "_post", lambda *_: answer)
    config = {"fail_closed": True, check: {"enabled": True, "action": "block"}}
    result = pipeline.run_pipeline("🙂 Mia", [], {"config": config}, preview=True)
    assert result["blocked_step"] == check
    assert result["blocked_reason"] == "rule"
    assert "internes Modell" not in str(result)
