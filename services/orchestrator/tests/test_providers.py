import asyncio
from unittest.mock import patch

import httpx
import pytest

from app import providers


def test_provider_catalog_handles_partial_failures_in_parallel(monkeypatch):
    monkeypatch.setenv("OLLAMA_URL", "  http://ollama.test/ ")
    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "example")

    async def run():
        started = set()
        ready = asyncio.Event()

        async def handler(request):
            started.add(request.url.host)
            if len(started) == 3:
                ready.set()
            await asyncio.wait_for(ready.wait(), timeout=2)
            if request.url.host == "ollama.test":
                return httpx.Response(200, json={"models": [{"name": "lokal"}]})
            if request.url.host == "api.openai.com":
                return httpx.Response(200, json={"data": [{"id": "gpt-test"}, {"id": "gpt-test-transcribe"}]})
            return httpx.Response(403, text="Interne Daten")

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch.object(providers.httpx, "AsyncClient", return_value=client):
            return await providers.provider_infos()

    ollama, openai, anthropic = asyncio.run(run())
    assert ollama["models"] == ["lokal"]
    assert openai["models"] == ["gpt-test"]
    assert anthropic["status"] == "manual"
    assert "Interne Daten" not in anthropic["detail"]


@pytest.mark.parametrize(("code", "payload", "status"), [
    (401, {}, "error"), (200, {"data": [{}]}, "manual"), (200, {"data": []}, "manual"),
])
def test_provider_status_and_absent_configuration(monkeypatch, code, payload, status):
    monkeypatch.delenv("OLLAMA_URL", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "example")

    def handler(request):
        assert request.url.host == "api.openai.com"
        return httpx.Response(code, json=payload)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(providers.httpx, "AsyncClient", return_value=client):
        result = asyncio.run(providers.provider_infos())
    assert [info["status"] for info in result] == ["not_configured", status, "not_configured"]


@pytest.mark.parametrize(("provider", "payload"), [
    ("openai", {"choices": [{"message": {"content": "Antwort"}}]}),
    ("anthropic", {"content": [{"type": "text", "text": "Ant"}, {"type": "text", "text": "wort"}]}),
    ("ollama", {"message": {"content": "Antwort"}}),
])
def test_provider_chat_adapters(monkeypatch, provider, payload):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "example")
    reply = httpx.Response(200, request=httpx.Request("POST", "https://provider.test/"), json=payload)
    messages = [{"role": "user", "content": "Frage"}]
    with patch.object(providers.httpx, "post", return_value=reply) as post:
        assert providers.chat(provider, "testmodel", messages) == "Antwort"
    body = post.call_args.kwargs["json"]
    assert body["model"] == "testmodel"
    assert body["messages"] == messages
    if provider == "openai":
        assert body["store"] is False
