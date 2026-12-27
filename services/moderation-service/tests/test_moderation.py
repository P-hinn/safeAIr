import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app


def classify(monkeypatch, content):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setattr(httpx, "post", lambda url, **_: httpx.Response(
        200, request=httpx.Request("POST", url), json={"message": {"content": content}},
    ))
    return TestClient(app).post("/v1/moderate", json={"text": "Test"})


def test_categories_and_verdict(monkeypatch):
    assert classify(monkeypatch, " Safe\n").json()["safe"] is True
    result = classify(monkeypatch, "unsafe\nS7, S9\nS7").json()
    assert result["safe"] is False
    assert [category["code"] for category in result["categories"]] == ["S7", "S9"]


@pytest.mark.parametrize("content", [None, "", "Unknown", "safe\nS7", "safe\nunsafe"])
def test_malformed_verdict_is_an_error(monkeypatch, content):
    result = classify(monkeypatch, content)
    assert result.status_code == 502
    assert result.json()["detail"]["error"]["code"] == "invalid_verdict"


def test_unconfigured_moderation(monkeypatch):
    monkeypatch.delenv("OLLAMA_URL", raising=False)
    assert TestClient(app).post("/v1/moderate", json={"text": "Test"}).status_code == 409



def test_blank_and_oversized_input_is_rejected_before_processing():
    client = TestClient(app)
    for text in ("  \n ", "a" * 100_001):
        assert client.post("/v1/moderate", json={"text": text}).status_code == 422
