from fastapi.testclient import TestClient

from app.main import app


def test_secret_is_not_echoed_by_either_scanner():
    client = TestClient(app)
    for scope in ("output", "prompt"):
        response = client.post(f"/v1/scan/{scope}", json={"text": "token = example_value"})
        assert response.status_code == 200
        assert response.json()["valid"] is False
        assert response.json()["triggered"][0]["rule"] == "password_assignment"
        assert "example_value" not in response.text


def test_all_matches_returns_each_position_without_text_or_inflated_risk():
    client = TestClient(app)
    lines = [f"🙂 {index} · Token = BEISPIEL_{index}" for index in range(61)]
    text = "\n".join(lines)
    payload = {"engine": "heuristic", "text": text}
    for scope in ("prompt", "output"):
        path = f"/v1/scan/{scope}"
        first = client.post(path, json=payload).json()
        response = client.post(path, json={**payload, "all_matches": True})
        assert response.status_code == 200
        details = response.json()
        assert "BEISPIEL_" not in response.text
        assert first["valid"] is details["valid"] is False
        assert first["risk_score"] == details["risk_score"] == 0.5
        assert first["triggered"] == details["triggered"][:1]
        assert len(details["triggered"]) == len(lines)
        assert [text[item["start"]:item["end"]] for item in details["triggered"]] == [
            f"Token = BEISPIEL_{index}" for index in range(len(lines))
        ]


def test_all_matches_sorts_positions_and_preserves_distinct_decisions():
    client = TestClient(app)
    payload = {"engine": "heuristic", "text": "Token = BEISPIEL_A\n-----BEGIN EXAMPLE PRIVATE KEY-----\nToken = BEISPIEL_B"}
    result = client.post("/v1/scan/output", json={**payload, "all_matches": True}).json()
    assert [item["rule"] for item in result["triggered"]] == [
        "password_assignment", "private_key_block", "password_assignment"
    ]
    assert result["risk_score"] == 1
    clean = client.post("/v1/scan/output", json={"engine": "heuristic", "text": "Guten Tag", "all_matches": True}).json()
    assert clean == {"engine": "heuristic", "valid": True, "risk_score": 0.0, "triggered": []}


def test_all_matches_requires_heuristic_and_a_strict_switch():
    client = TestClient(app)
    for engine, value in [("heuristic", "false"), ("heuristic", 1), ("heuristic", None), ("lakera", True)]:
        response = client.post("/v1/scan/prompt", json={"engine": engine, "text": "Beispiel", "all_matches": value})
        assert response.status_code == 422
        assert "Beispiel" not in response.text


def test_safe_message_and_engine_error():
    client = TestClient(app)
    assert client.post("/v1/scan/prompt", json={"text": "Guten Tag"}).json()["valid"]
    assert client.post("/v1/scan/prompt", json={"text": "Test", "engine": "missing"}).status_code == 422


def test_guard_ratings_are_complete_and_finite():
    import pytest
    from app.engines import _llm_guard_result

    for valid, scores in [({}, {}), ({"Test": True}, {}), ({"Test": "false"}, {"Test": 0.1}), ({"Test": False}, {"Test": float("nan")})]:
        with pytest.raises(ValueError):
            _llm_guard_result(valid, scores)
    assert _llm_guard_result({"Test": True}, {"Test": -1}).risk_score == 0
    assert _llm_guard_result({"Test": False}, {"Test": 0.9}).triggered[0]["rule"] == "Test"


def test_blank_and_oversized_input_is_rejected_before_processing():
    client = TestClient(app)
    for text in ("  \n ", "a" * 100_001):
        response = client.post("/v1/scan/prompt", json={"text": text})
        assert response.status_code == 422
        assert set(response.json()["detail"][0]) == {"type", "loc", "msg"}


def test_inventory_and_unavailable_engines(monkeypatch):
    from app import engines

    monkeypatch.setattr(engines, "_installed", lambda _: False)
    monkeypatch.setenv("LAKERA_GUARD_API_KEY", "  ")
    client = TestClient(app)
    assert client.get("/health").json()["status"] == "ok"
    items = {item["name"]: item for item in client.get("/v1/engines").json()["engines"]}
    assert items["heuristic"]["status"] == "ready"
    assert items["lakera"]["status"] == "not_configured"
    assert items["nemo-guardrails"]["scopes"] == ["prompt"]
    for engine in ("openai-guardrails", "guardrails-ai", "llm-guard", "nemo-guardrails"):
        result = client.post("/v1/scan/prompt", json={"engine": engine, "text": "Test"})
        assert result.status_code == 409


def test_invalid_ratings_are_not_treated_as_probabilities():
    import pytest
    from app.engines import _llm_guard_result

    for scores in (None, {"Test": "1"}, {"Test": True}, {"Test": float("inf")}, {"Test": -2}):
        with pytest.raises(ValueError):
            _llm_guard_result({"Test": False}, scores)
    for valid in ([], {"": True}, {None: True}):
        with pytest.raises(ValueError):
            _llm_guard_result(valid, {key: 1 for key in valid})


def test_lakera_handles_both_scopes_and_invalid_results_without_echo(monkeypatch):
    from unittest.mock import patch
    import httpx

    monkeypatch.setenv("LAKERA_GUARD_API_KEY", "example")
    request = httpx.Request("POST", "https://provider.test/")
    for scope, role in (("prompt", "user"), ("output", "assistant")):
        for value in (True, False, None, "false"):
            response = httpx.Response(200, request=request, json={"flagged": value, "extra": "Intern"})
            with patch.object(httpx, "post", return_value=response) as post:
                result = TestClient(app).post(f"/v1/scan/{scope}", json={"engine": "lakera", "text": "Beispiel"})
            assert post.call_args.kwargs["json"]["messages"] == [{"role": role, "content": "Beispiel"}]
            assert "Intern" not in result.text
            if type(value) is bool:
                assert result.status_code == 200
                assert result.json()["valid"] is not value
            else:
                assert result.status_code == 502


def test_nemo_no_result_is_an_error_and_output_is_not_supported(monkeypatch, tmp_path):
    import sys
    from types import SimpleNamespace
    from unittest.mock import Mock
    from app import engines

    monkeypatch.setenv("NEMO_CONFIG_PATH", str(tmp_path))
    monkeypatch.setattr(engines, "_installed", lambda name: name == "nemoguardrails")
    rails = Mock()
    monkeypatch.setitem(sys.modules, "nemoguardrails", SimpleNamespace(LLMRails=rails, RailsConfig=Mock()))
    client = TestClient(app)
    body = {"engine": "nemo-guardrails", "text": "Guten Tag"}
    assert client.post("/v1/scan/prompt", json=body).status_code == 409
    (tmp_path / "config.yml").write_text("models: []")
    assert client.post("/v1/scan/output", json=body).status_code == 422
    rails.assert_not_called()
    for payload in (None, {}, {"content": "  "}, {"content": []}):
        rails.return_value.generate.return_value = payload
        assert client.post("/v1/scan/prompt", json=body).status_code == 502
    rails.return_value.generate.return_value = {"content": "Hallo"}
    assert client.post("/v1/scan/prompt", json=body).json()["valid"] is True


def test_typo_does_not_run_the_default_engine():
    response = TestClient(app).post("/v1/scan/prompt", json={"text": "Test", "engnie": "Beispiel"})
    assert response.status_code == 422
    assert "Beispiel" not in response.text


def test_scan_result_exposes_only_documented_metadata(monkeypatch):
    from app.engines import get_engine
    from app.scanners import ScanResult

    engine = get_engine("heuristic")
    trigger = {"category": "example", "rule": "name", "start": 2, "end": 5, "match": "Mia"}
    monkeypatch.setattr(engine, "scan_output", lambda text: ScanResult(False, 0.9, [trigger]))
    response = TestClient(app).post("/v1/scan/output", json={"text": "🙂 Mia", "engine": "heuristic"})
    assert response.status_code == 200
    assert response.json()["triggered"] == [{"category": "example", "rule": "name", "start": 2, "end": 5}]
    assert "Mia" not in response.text


def test_invalid_scan_results_fail_without_exposing_input(monkeypatch):
    from unittest.mock import Mock
    from app.engines import get_engine
    from app.scanners import ScanResult

    engine = get_engine("heuristic")
    scan = Mock()
    monkeypatch.setattr(engine, "scan_prompt", scan)
    trigger = {"category": "example", "rule": "name"}
    client = TestClient(app)
    for result in (
        ScanResult(True, 0.1, [trigger]), ScanResult(True, 1.1), ScanResult(True, True),
        ScanResult("false", 0.0), ScanResult(False, 1, engine="another"),
        ScanResult(False, 0.2, [{**trigger, "score": float("inf")}]),
        ScanResult(False, 0.2, [{**trigger, "start": 1}]),
        ScanResult(False, 0.2, [{**trigger, "start": 4, "end": 3}]),
        ScanResult(False, 0.2, [{**trigger, "start": 2, "end": 6}]),
        ScanResult(False, 0.2, [{**trigger, "end": 2}]),
        ScanResult(False, 0.2, [{**trigger, "rule": " "}]),
    ):
        scan.return_value = result
        response = client.post("/v1/scan/prompt", json={"text": "🙂 Mia", "engine": "heuristic"})
        assert response.status_code == 502
        assert "Mia" not in response.text
    scan.side_effect = NotImplementedError("Mia")
    response = client.post("/v1/scan/prompt", json={"text": "Mia", "engine": "heuristic"})
    assert response.status_code == 501
    assert "Mia" not in response.text
