"""LLM-Provider-Adapter und optionale lokale Inferenz in der Desktop-App."""

import asyncio
import os
from typing import Protocol

import httpx
from pydantic import AnyHttpUrl, TypeAdapter

from .policies import ModelName

TIMEOUT = 120.0
_model_id = TypeAdapter(ModelName)


class LocalModel(Protocol):
    name: str

    def chat(self, messages: list[dict]) -> str: ...


# Only the standalone desktop process installs this adapter. In the web
# deployment an imported local policy must never fall back to a cloud model.
local_model: LocalModel | None = None


class ProviderConfigurationError(RuntimeError):
    """Hinweis ohne Zugangsdaten, der im Prüfverlauf angezeigt werden darf."""


def _ollama_url() -> str:
    value = os.environ.get("OLLAMA_URL", "").strip()
    if not value:
        raise ProviderConfigurationError("Ollama nicht konfiguriert (OLLAMA_URL).")
    try:
        url = AnyHttpUrl(value)
        if "://" in value and url.port != 0 and url.query is None and url.fragment is None:
            return str(url).rstrip("/")
    except ValueError:
        pass
    raise ProviderConfigurationError("OLLAMA_URL muss eine gültige HTTP- oder HTTPS-Basisadresse sein.")


async def provider_infos() -> list[dict]:
    # Ein langsamer Anbieter darf die anderen Prüfungen nicht aufhalten.
    async with httpx.AsyncClient(timeout=6.0) as client:
        inventory = list(await asyncio.gather(
            _provider_info(client, "ollama", "Ollama (lokal)", "OLLAMA_URL"),
            _provider_info(client, "openai", "OpenAI", "OPENAI_API_KEY"),
            _provider_info(client, "anthropic", "Anthropic", "ANTHROPIC_API_KEY"),
        ))
    if local_model is not None:
        inventory.insert(0, {
            "name": "local", "title": "Auf diesem Gerät", "models": [local_model.name],
            "status": "ready", "detail": "Mitgeliefertes Chatmodell für kurze Fragen. Läuft offline.",
        })
    return inventory


async def _provider_info(client: httpx.AsyncClient, name: str, title: str, variable: str) -> dict:
    key = os.environ.get(variable, "").strip()
    info = {"name": name, "title": title, "models": []}
    if not key:
        return {**info, "status": "not_configured", "detail": f"{variable} in .env setzen."}
    try:
        if name == "ollama":
            response = await client.get(f"{_ollama_url()}/api/tags")
        elif name == "openai":
            response = await client.get("https://api.openai.com/v1/models", headers={"Authorization": f"Bearer {key}"})
        else:
            response = await client.get(
                "https://api.anthropic.com/v1/models",
                headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            )
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict) or data.get("error") is not None:
            raise ValueError("Keine gültige Modellliste")
        entries, field = (data["models"], "name") if name == "ollama" else (data["data"], "id")
        if not isinstance(entries, list):
            raise ValueError("Keine gültige Modellliste")
        # Nur IDs anbieten, die sich unverändert als Chat-Modell verwenden lassen.
        # Das erste Modell ist die Vorauswahl im Editor.
        models = list(dict.fromkeys(_model_id.validate_python(entry[field]) for entry in entries))
        if name == "openai":
            models = sorted(model for model in models if model.startswith(("gpt-", "o")) and not any(
                word in model for word in ("transcribe", "realtime", "tts", "image", "audio")
            ))
    except ProviderConfigurationError as error:
        return {**info, "status": "error", "detail": str(error)}
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError, KeyError) as error:
        if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 401:
            return {**info, "status": "error", "detail": f"Zugriff abgelehnt. Bitte {variable} prüfen."}
        # Manche API-Schlüssel erlauben Chat, aber keinen Abruf der Modellliste.
        if name != "ollama":
            return {**info, "status": "manual", "detail": "Modellliste nicht abrufbar. Modell manuell eintragen."}
        return {**info, "status": "error", "detail": "Ollama nicht erreichbar. Bitte Verbindung und OLLAMA_URL prüfen."}
    if not models:
        detail = "In Ollama ist kein Modell installiert." if name == "ollama" else "Kein Chatmodell gefunden. Modell manuell eintragen."
        return {**info, "status": "error" if name == "ollama" else "manual", "detail": detail}
    return {**info, "status": "ready", "models": models, "detail": f"{len(models)} Modelle verfügbar"}


def _answer_text(content: object) -> str:
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Keine lesbare Modellantwort")
    # JSON kann einzelne UTF-16-Surrogate enthalten. Solche Antworten lassen
    # sich weder im Verlauf noch in einer nachfolgenden Prüfung übertragen.
    content.encode("utf-8")
    return content


def _assistant_message(message: object) -> str:
    if (not isinstance(message, dict) or message.get("role", "assistant") != "assistant"
            or message.get("tool_calls") or message.get("function_call")):
        raise ValueError("Keine abgeschlossene Assistentenantwort")
    return _answer_text(message.get("content"))


def chat(provider: str, model: str, messages: list[dict]) -> str:
    """Führt einen Chat-Call aus. messages: [{role: user|assistant|system, content: str}]"""
    if provider == "local":
        if local_model is None or local_model.name != model:
            raise ProviderConfigurationError("Dieses lokale Modell ist nur in der passenden Desktop-App verfügbar.")
        return _answer_text(local_model.chat(messages))

    if provider == "ollama":
        r = httpx.post(
            f"{_ollama_url()}/api/chat",
            json={"model": model, "messages": messages, "stream": False},
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        data = r.json()
        if (not isinstance(data, dict) or data.get("error") is not None or data.get("done", True) is not True
                or data.get("done_reason") not in (None, "stop")):
            raise ValueError("Keine vollständige Modellantwort")
        actual = data.get("model", model)
        if not isinstance(actual, str) or actual.strip().removesuffix(":latest") != model.removesuffix(":latest"):
            raise ValueError("Antwort eines anderen Modells")
        return _assistant_message(data.get("message"))

    if provider == "openai":
        key = os.environ.get("OPENAI_API_KEY", "").strip()
        if not key:
            raise ProviderConfigurationError("OPENAI_API_KEY nicht gesetzt.")
        r = httpx.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json={"model": model, "messages": messages, "store": False},
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        data = r.json()
        if not isinstance(data, dict) or data.get("error") is not None:
            raise ValueError("Keine gültige Modellantwort")
        choice = data["choices"][0]
        if not isinstance(choice, dict) or choice.get("finish_reason", "stop") != "stop":
            raise ValueError("Keine vollständige Modellantwort")
        return _assistant_message(choice.get("message"))

    if provider == "anthropic":
        key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
        if not key:
            raise ProviderConfigurationError("ANTHROPIC_API_KEY nicht gesetzt.")
        system = "\n".join(m["content"] for m in messages if m["role"] == "system")
        chat_messages = [m for m in messages if m["role"] != "system"]
        payload: dict = {"model": model, "max_tokens": 2048, "messages": chat_messages}
        if system:
            payload["system"] = system
        r = httpx.post(
            "https://api.anthropic.com/v1/messages",
            headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            json=payload,
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        data = r.json()
        if (not isinstance(data, dict) or data.get("error") is not None or data.get("type", "message") != "message"
                or data.get("role", "assistant") != "assistant"
                or data.get("stop_reason", "end_turn") not in ("end_turn", "stop_sequence")):
            raise ValueError("Keine vollständige Modellantwort")
        blocks = data.get("content")
        if not isinstance(blocks, list) or not all(
            isinstance(block, dict) and block.get("type") in ("text", "thinking", "redacted_thinking")
            for block in blocks
        ):
            raise ValueError("Keine abgeschlossene Textantwort")
        return _answer_text("".join(block["text"] for block in blocks if block["type"] == "text"))

    raise ProviderConfigurationError(f"Unbekannter Provider '{provider}'.")
