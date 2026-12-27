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
        assert client.post("/v1/scan/prompt", json={"text": text}).status_code == 422
