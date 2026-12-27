"""LLM-Provider-Adapter: Ollama (lokal), OpenAI, Anthropic."""

import asyncio
import os

import httpx

TIMEOUT = 120.0


class ProviderConfigurationError(RuntimeError):
    """Hinweis ohne Zugangsdaten, der im Prüfverlauf angezeigt werden darf."""


def _ollama_url() -> str:
    return os.environ.get("OLLAMA_URL", "").strip().rstrip("/")


async def provider_infos() -> list[dict]:
    # Ein langsamer Anbieter darf die anderen Prüfungen nicht aufhalten.
    async with httpx.AsyncClient(timeout=6.0) as client:
        return list(await asyncio.gather(
            _provider_info(client, "ollama", "Ollama (lokal)", "OLLAMA_URL"),
            _provider_info(client, "openai", "OpenAI", "OPENAI_API_KEY"),
            _provider_info(client, "anthropic", "Anthropic", "ANTHROPIC_API_KEY"),
        ))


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
        models = [m["name"] for m in data["models"]] if name == "ollama" else [m["id"] for m in data["data"]]
        if not all(isinstance(model, str) and model for model in models):
            raise ValueError("Keine gültige Modellliste")
        if name == "openai":
            models = sorted(model for model in models if model.startswith(("gpt-", "o")) and not any(
                word in model for word in ("transcribe", "realtime", "tts", "image", "audio")
            ))
    except (httpx.HTTPError, ValueError, TypeError, KeyError) as error:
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


def chat(provider: str, model: str, messages: list[dict]) -> str:
    """Führt einen Chat-Call aus. messages: [{role: user|assistant|system, content: str}]"""
    if provider == "ollama":
        if not _ollama_url():
            raise ProviderConfigurationError("Ollama nicht konfiguriert (OLLAMA_URL).")
        r = httpx.post(
            f"{_ollama_url()}/api/chat",
            json={"model": model, "messages": messages, "stream": False},
            timeout=TIMEOUT,
        )
        r.raise_for_status()
        return r.json()["message"]["content"]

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
        return r.json()["choices"][0]["message"]["content"]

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
        return "".join(b["text"] for b in r.json()["content"] if b["type"] == "text")

    raise ProviderConfigurationError(f"Unbekannter Provider '{provider}'.")
