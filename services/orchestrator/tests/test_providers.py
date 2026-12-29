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
                return httpx.Response(200, json={"models": [{"name": "lokal"}, {"name": "lokal"}, {"name": " lokal "}]})
            if request.url.host == "api.openai.com":
                return httpx.Response(200, json={"data": [{"id": "gpt-test"}, {"id": "gpt-test"}, {"id": "gpt-test-transcribe"}]})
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


@pytest.mark.parametrize("models", [
    [], {}, [{"name": " "}], [{"name": "a" * 201}], [{"name": 1}],
    [{"name": "a\nb"}], [{"name": "a\rb"}], [{"name": "a\0b"}],
])
def test_local_catalog_does_not_offer_unusable_model_ids(monkeypatch, models):
    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    def handler(request):
        assert request.url.host == "ollama.test"
        return httpx.Response(200, json={"models": models})

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(providers.httpx, "AsyncClient", return_value=client):
        result, *_ = asyncio.run(providers.provider_infos())
    assert result["status"] == "error"
    assert result["models"] == []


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


@pytest.mark.parametrize(("provider", "payload"), [
    ("openai", {"choices": [{"finish_reason": "length", "message": {"content": "Teilantwort"}}]}),
    ("anthropic", {"stop_reason": "max_tokens", "content": [{"type": "text", "text": "Teilantwort"}]}),
    ("ollama", {"done": False, "message": {"content": "Teilantwort"}}),
    ("ollama", {"done": True, "error": "Intern", "message": {"content": "Teilantwort"}}),
])
def test_unfinished_replies_are_not_used_as_final_answers(monkeypatch, provider, payload):
    from app.pipeline import run_pipeline

    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "example")
    response = httpx.Response(200, request=httpx.Request("POST", "https://provider.test/"), json=payload)
    with patch.object(providers.httpx, "post", return_value=response):
        result = run_pipeline("Frage", [], {"config": {"llm": {"provider": provider}}})
    assert result["blocked_reason"] == "model_error"
    assert "Teilantwort" not in str(result)
    assert "Intern" not in str(result)


@pytest.mark.parametrize('address', ['http://ollama.test:Falsch', 'ollama.test:11434', 'file:///Ordner', 'https://ollama.test:65536', 'http://ollama.test/?parameter=Falsch'])
def test_invalid_ollama_setting_isolated_from_other_providers(monkeypatch, address):
    monkeypatch.setenv("OLLAMA_URL", address)
    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    def serve(request):
        assert request.url.host == "api.openai.com"
        return httpx.Response(200, json={"data": [{"id": "gpt-lokal"}]})

    client = httpx.AsyncClient(transport=httpx.MockTransport(serve))
    with patch.object(providers.httpx, "AsyncClient", return_value=client):
        ollama, openai, anthropic = asyncio.run(providers.provider_infos())
    assert ollama["status"] == "error"
    assert "OLLAMA_URL" in ollama["detail"] and address not in ollama["detail"]
    assert openai["models"] == ["gpt-lokal"]
    assert anthropic["status"] == "not_configured"
    with patch.object(providers.httpx, "post") as send, pytest.raises(providers.ProviderConfigurationError, match="OLLAMA_URL"):
        providers.chat("ollama", "Modell", [])
    send.assert_not_called()


@pytest.mark.parametrize(("provider", "payload"), [
    ("openai", {"choices": [{"message": {"role": "user", "content": "Intern"}}]}),
    ("openai", {"error": {"message": "Intern"}, "choices": [{"message": {"content": "Intern"}}]}),
    ("openai", {"choices": [{"message": {"tool_calls": [{}], "content": "Intern"}}]}),
    ("anthropic", {"role": "user", "content": [{"type": "text", "text": "Intern"}]}),
    ("anthropic", {"type": "error", "content": [{"type": "text", "text": "Intern"}]}),
    ("anthropic", {"content": [{"type": "text", "text": "Intern"}, {"type": "tool_use"}]}),
    ("ollama", {"model": "anderes-modell", "message": {"role": "assistant", "content": "Intern"}}),
    ("ollama", {"message": {"role": "user", "content": "Intern"}}),
    ("ollama", {"message": {"content": "Intern", "tool_calls": [{"function": {}}]}}),
])
def test_invalid_replies_are_not_reported_as_model_answers(monkeypatch, provider, payload):
    from app.pipeline import run_pipeline

    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "example")
    response = httpx.Response(200, request=httpx.Request("POST", "https://provider.test/"), json=payload)
    with patch.object(providers.httpx, "post", return_value=response):
        result = run_pipeline("Frage", [], {"config": {"llm": {"provider": provider}}})
    assert result["blocked_reason"] == "model_error"
    assert result["trace"][-1]["status"] == "error"
    assert "Intern" not in str(result)


def test_ollama_accepts_default_tag_and_handles_invalid_unicode(monkeypatch):
    from app.pipeline import run_pipeline

    monkeypatch.setenv("OLLAMA_URL", "http://ollama.test")
    request = httpx.Request("POST", "http://ollama.test/api/chat")
    ok = {"model": "llama3.2:latest", "message": {"role": "assistant", "content": "Antwort"}, "done": True}
    invalid = httpx.Response(200, request=request, content=b'{"message":{"content":"Intern\\ud800"}}')
    with patch.object(providers.httpx, "post", side_effect=[httpx.Response(200, request=request, json=ok), invalid]):
        assert providers.chat("ollama", "llama3.2", []) == "Antwort"
        result = run_pipeline("Frage", [], {"config": {"llm": {"provider": "ollama"}}})
    assert result["blocked_reason"] == "model_error"
    assert "Intern" not in str(result)


def test_concurrent_provider_lists_share_only_the_pending_request():
    from app.main import app

    async def run():
        started = asyncio.Event()
        release = asyncio.Event()

        async def fetch():
            started.set()
            await release.wait()
            return [{"name": "ollama", "status": "ready"}]

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local") as client:
            with patch.object(providers, "provider_infos", side_effect=fetch) as load:
                first = asyncio.create_task(client.get("/v1/providers"))
                await asyncio.wait_for(started.wait(), 2)
                others = [asyncio.create_task(client.get("/v1/providers")) for _ in range(24)]
                await asyncio.sleep(0)
                first.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await first
                release.set()
                results = await asyncio.gather(*others)
                assert all(response.json()["providers"][0]["status"] == "ready" for response in results)
                assert load.await_count == 1
                load.side_effect = [[{"name": "ollama", "status": "error"}], [{"name": "ollama", "status": "ready"}]]
                assert (await client.get("/v1/providers")).json()["providers"][0]["status"] == "error"
                assert (await client.get("/v1/providers")).json()["providers"][0]["status"] == "ready"
                assert load.await_count == 3

    asyncio.run(run())


def test_desktop_provider_is_opt_in_and_never_uses_cloud(monkeypatch):
    for variable in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_URL"):
        monkeypatch.delenv(variable, raising=False)

    class Model:
        name = "offline"

        def chat(self, messages):
            assert messages == [{"role": "user", "content": "Frage"}]
            return "Antwort"

    messages = [{"role": "user", "content": "Frage"}]
    with patch.object(providers.httpx, "post") as post:
        assert all(item["name"] != "local" for item in asyncio.run(providers.provider_infos()))
        with pytest.raises(providers.ProviderConfigurationError, match="Desktop"):
            providers.chat("local", "offline", messages)

        monkeypatch.setattr(providers, "local_model", Model())
        first = asyncio.run(providers.provider_infos())[0]
        assert first["name"] == "local"
        assert first["models"] == ["offline"]
        assert first["status"] == "ready"
        assert providers.chat("local", "offline", messages) == "Antwort"
        with pytest.raises(providers.ProviderConfigurationError, match="Desktop"):
            providers.chat("local", "unknown", messages)
        post.assert_not_called()
