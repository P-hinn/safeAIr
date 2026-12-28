from unittest.mock import patch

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
        response = client.post("/v1/moderate", json={"text": text})
        assert response.status_code == 422
        assert set(response.json()["detail"][0]) == {"type", "loc", "msg"}


def test_no_partial_or_misdirected_verdict(monkeypatch):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    client = TestClient(app)
    with patch.object(httpx, "post") as post:
        assert client.post("/v1/moderate", json={"text": "Test", "rolle": "assistant"}).status_code == 422
        post.assert_not_called()
        for metadata in ({"done": False}, {"error": "Intern"}, {"done_reason": "length"}):
            post.return_value = httpx.Response(
                200, request=httpx.Request("POST", "http://ollama.test"),
                json={**metadata, "message": {"content": "safe"}},
            )
            response = client.post("/v1/moderate", json={"text": "Test", "role": "assistant"})
            assert response.status_code == 502
            assert "Intern" not in response.text
            assert post.call_args.kwargs["json"]["messages"][0]["role"] == "assistant"
        post.side_effect = httpx.ConnectError("Intern")
        response = client.post("/v1/moderate", json={"text": "Test"})
        assert response.status_code == 502
        assert "Intern" not in response.text


@pytest.mark.parametrize("address", [
    "http://ollama.test:falsch", "ollama.test:11434", "file:///Ordner", "http://ollama.test:65536", "http://ollama.test/#falsch",
])
def test_bad_address_is_not_advertised_as_ready(monkeypatch, address):
    monkeypatch.setenv("OLLAMA_URL", address)
    client = TestClient(app)
    with patch.object(httpx, "post") as send, patch.object(httpx, "get") as lookup:
        inventory = client.get("/v1/engines").json()["engines"][0]
        lookup.assert_not_called()
        assert inventory["status"] == "error"
        assert "OLLAMA_URL" in inventory["detail"] and address not in str(inventory)
        result = client.post("/v1/moderate", json={"text": "Test"})
        assert result.status_code == 409
        assert "OLLAMA_URL" in result.text and address not in result.text
        send.assert_not_called()


def test_model_name_and_base_path_are_normalized(monkeypatch):
    monkeypatch.setenv("OLLAMA_URL", "  http://[::1]:11434/llm/  ")
    monkeypatch.setenv("MODERATION_MODEL", "  ")
    client = TestClient(app)
    with patch.object(httpx, "post") as send:
        send.return_value = httpx.Response(200, request=httpx.Request("POST", "http://[::1]"), json={"message": {"content": "safe"}})
        assert client.get("/health").json()["model"] == "llama-guard3"
        assert client.post("/v1/moderate", json={"text": "Test"}).json()["safe"]
        assert send.call_args.args[0] == "http://[::1]:11434/llm/api/chat"
        assert send.call_args.kwargs["json"]["model"] == "llama-guard3"


@pytest.mark.parametrize(("models", "expected"), [
    (["llama-guard3"], "ready"), (["llama-guard3:latest"], "ready"),
    ([], "error"), (["llama3.2"], "error"), (["llama-guard3:1b"], "error"), ([None], "error"),
])
def test_engine_catalog_verifies_configured_model_without_a_prompt(monkeypatch, models, expected):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test/api-prefix/")
    monkeypatch.setenv("MODERATION_MODEL", " llama-guard3 ")
    client = TestClient(app)
    url = "http://ollama.test/api-prefix/api/tags"
    with patch.object(httpx, "get") as get, patch.object(httpx, "post") as send:
        get.return_value = httpx.Response(200, request=httpx.Request("GET", url), json={"models": [{"name": name} for name in models]})
        assert client.get("/health").status_code == 200
        get.assert_not_called()
        engine = client.get("/v1/engines").json()["engines"][0]
        get.assert_called_once()
        assert get.call_args.args[0] == url
        assert 0 < get.call_args.kwargs["timeout"] <= 5
        assert engine["status"] == expected
        send.assert_not_called()


def test_engine_catalog_handles_ollama_outage_and_recovery(monkeypatch):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setenv("MODERATION_MODEL", "llama-guard3:8b")
    client = TestClient(app)
    request = httpx.Request("GET", "http://ollama.test/api/tags")
    with patch.object(httpx, "get") as get:
        get.side_effect = [
            httpx.ReadTimeout("Intern"), httpx.Response(503, request=request, text="Intern"),
            httpx.Response(200, request=request, json={"models": {"falsch": "Intern"}}),
            httpx.Response(200, request=request, json={"models": [{"name": "llama-guard3:8b"}]}),
        ]
        for status in ("error", "error", "error", "ready"):
            result = client.get("/v1/engines")
            assert result.status_code == 200
            assert result.json()["engines"][0]["status"] == status
            assert "Intern" not in result.text


@pytest.mark.parametrize("payload", [
    {"model": "falsches-modell", "message": {"role": "assistant", "content": "safe"}},
    {"model": None, "message": {"role": "assistant", "content": "safe"}},
    {"message": {"role": "user", "content": "safe"}},
    {"message": {"role": "assistant", "content": "safe", "tool_calls": [{}]}},
])
def test_unexpected_answer_cannot_count_as_successful_classification(monkeypatch, payload):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setenv("MODERATION_MODEL", "llama-guard3")
    result = httpx.Response(200, request=httpx.Request("POST", "http://ollama.test/api/chat"), json=payload)
    with patch.object(httpx, "post", return_value=result):
        response = TestClient(app).post("/v1/moderate", json={"text": "Test"})
    assert response.status_code == 502
    assert response.json()["detail"]["error"]["code"] == "invalid_verdict"
    assert "falsches-modell" not in response.text


def test_default_model_tag_is_equivalent_for_classification(monkeypatch):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setenv("MODERATION_MODEL", "llama-guard3")
    result = httpx.Response(200, request=httpx.Request("POST", "http://ollama.test/api/chat"),
                            json={"model": "llama-guard3:latest", "message": {"role": "assistant", "content": "safe"}})
    with patch.object(httpx, "post", return_value=result):
        assert TestClient(app).post("/v1/moderate", json={"text": "Test"}).json()["safe"]


def test_engine_queries_share_only_the_pending_status_check():
    import asyncio
    import threading

    async def run():
        started = threading.Event()
        release = threading.Event()

        def fetch():
            started.set()
            assert release.wait(5)
            return "ready", "Bereit"

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as client:
            with patch("app.main._model_status", side_effect=fetch) as load:
                first = asyncio.create_task(client.get("/v1/engines"))
                assert await asyncio.to_thread(started.wait, 2)
                others = [asyncio.create_task(client.get("/v1/engines")) for _ in range(24)]
                await asyncio.sleep(0)
                first.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await first
                release.set()
                results = await asyncio.gather(*others)
                assert all(response.json()["engines"][0]["status"] == "ready" for response in results)
                assert load.call_count == 1
                load.side_effect = [("error", "Ausfall"), ("ready", "Bereit")]
                assert (await client.get("/v1/engines")).json()["engines"][0]["status"] == "error"
                assert (await client.get("/v1/engines")).json()["engines"][0]["status"] == "ready"
                assert load.call_count == 3

    asyncio.run(run())
