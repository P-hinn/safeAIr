"""safAIr Moderation-Service: Content-Moderation mit Llama Guard (via Ollama).

Setup:
  1. Ollama installieren (https://ollama.com) und `ollama pull llama-guard3` ausführen.
  2. OLLAMA_URL in .env setzen (lokal meist http://host.docker.internal:11434).

Llama Guard antwortet mit "safe" oder "unsafe" plus den verletzten Kategorien
(S1–S14, MLCommons-Taxonomie: Gewalt, Hass, Sexualisierung Minderjähriger, …).
"""

import asyncio
import os
import re

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field

SERVICE_NAME = "moderation-service"

app = FastAPI(title="safAIr Moderation Service", version="0.1.0")

CATEGORY_LABELS = {
    "S1": "Violent Crimes",
    "S2": "Non-Violent Crimes",
    "S3": "Sex-Related Crimes",
    "S4": "Child Sexual Exploitation",
    "S5": "Defamation",
    "S6": "Specialized Advice",
    "S7": "Privacy",
    "S8": "Intellectual Property",
    "S9": "Indiscriminate Weapons",
    "S10": "Hate",
    "S11": "Suicide & Self-Harm",
    "S12": "Sexual Content",
    "S13": "Elections",
    "S14": "Code Interpreter Abuse",
}


def _ollama_url() -> str | None:
    """Unterscheide eine fehlende Einstellung von einer fehlerhaften Adresse."""
    value = os.environ.get("OLLAMA_URL", "").strip()
    if not value:
        return None
    try:
        url = AnyHttpUrl(value)
        if "://" in value and url.port != 0 and url.query is None and url.fragment is None:
            return str(url).rstrip("/")
    except ValueError:
        pass
    return ""


def _configuration_hint(url: str | None) -> str:
    if url is None:
        return "OLLAMA_URL in .env setzen und `ollama pull llama-guard3` ausführen."
    return "OLLAMA_URL muss eine gültige HTTP- oder HTTPS-Basisadresse sein."


def _model() -> str:
    return os.environ.get("MODERATION_MODEL", "").strip() or "llama-guard3"


def _model_status() -> tuple[str, str]:
    url = _ollama_url()
    if not url:
        return ("not_configured" if url is None else "error"), _configuration_hint(url)
    model = _model()
    # Der Katalog prüft die Installation ohne Testnachricht. Der Health-Check
    # und die eigentliche Moderation benötigen keinen zusätzlichen Abruf.
    try:
        response = httpx.get(f"{url}/api/tags", timeout=3.0)
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict) or payload.get("error") is not None:
            raise ValueError
        entries = payload["models"]
        if not isinstance(entries, list):
            raise ValueError
        names = [entry["name"] for entry in entries]
        if not all(isinstance(name, str) and name.strip() for name in names):
            raise ValueError
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, KeyError, TypeError):
        return "error", "Ollama-Modellliste nicht abrufbar. Bitte Verbindung und OLLAMA_URL prüfen."
    if not any(name.strip().removesuffix(":latest") == model.removesuffix(":latest") for name in names):
        return "error", f"Modell „{model}“ fehlt in Ollama. Bitte installieren oder MODERATION_MODEL prüfen."
    return "ready", f"Modell „{model}“ ist in Ollama installiert."


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, exc: RequestValidationError):
    # FastAPI liefert sonst auch Eingaben und ggf. den gesamten Request im Fehler zurück.
    issues = [{key: issue[key] for key in ("type", "loc", "msg")} for issue in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": issues})


class ModerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=100_000, pattern=r"\S")
    role: str = Field(default="user", pattern="^(user|assistant)$")


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": SERVICE_NAME,
        "backend": "ollama" if _ollama_url() else "unconfigured",
        "model": _model(),
    }


@app.get("/v1/engines")
async def engines(request: Request):
    # Bei parallelen Katalogaufrufen nur einen Worker für Ollama belegen.
    # Der Abbruch eines Clients darf die anderen Prüfungen nicht abbrechen.
    state = request.app.state
    pending = getattr(state, "status_request", None)
    if pending is None or pending.done() or pending.get_loop() is not asyncio.get_running_loop():
        state.status_request = pending = asyncio.create_task(asyncio.to_thread(_model_status))

        def clear(task):
            if state.status_request is task:
                state.status_request = None

        pending.add_done_callback(clear)
    status, detail = await asyncio.shield(pending)
    return {
        "default": "llama-guard",
        "engines": [
            {
                "name": "llama-guard",
                "title": "Llama Guard 3 (Meta, via Ollama)",
                "status": status,
                "detail": detail,
                "docs_url": "https://github.com/meta-llama/PurpleLlama",
            }
        ],
    }


@app.post("/v1/moderate")
def moderate(req: ModerateRequest):
    url = _ollama_url()
    if not url:
        raise HTTPException(
            status_code=409,
            detail={"error": {"code": "engine_not_configured", "message": _configuration_hint(url)}},
        )
    model = _model()
    try:
        response = httpx.post(
            f"{url}/api/chat",
            json={
                "model": model,
                "messages": [{"role": req.role, "content": req.text}],
                "stream": False,
            },
            timeout=60.0,
        )
        response.raise_for_status()
        payload = response.json()
        if (not isinstance(payload, dict) or payload.get("error") is not None or payload.get("done", True) is not True
                or payload.get("done_reason") not in (None, "stop")):
            raise ValueError("Keine abgeschlossene Klassifikation")
        actual = payload.get("model", model)
        message = payload.get("message")
        if (not isinstance(actual, str) or actual.strip().removesuffix(":latest") != model.removesuffix(":latest")
                or not isinstance(message, dict) or message.get("role", "assistant") != "assistant"
                or message.get("tool_calls") or message.get("function_call")):
            raise ValueError("Unerwartete Antwort auf die Klassifikation")
        raw = message.get("content")
        if not isinstance(raw, str):
            raise ValueError("Ungültige Modellantwort")
        raw = raw.strip()
        verdict = re.fullmatch(r"(safe|unsafe)(?:[\s,:]+(S\d+(?:[\s,]+S\d+)*))?", raw, re.IGNORECASE)
        if not verdict or (verdict[1].lower() == "safe" and verdict[2]):
            raise ValueError("Keine eindeutige Klassifikation")
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        raise HTTPException(
            status_code=502,
            detail={"error": {"code": "ollama_error", "message": "Ollama konnte die Anfrage nicht bearbeiten. Bitte Verbindung und Modell prüfen."}},
        ) from error
    except (ValueError, KeyError, TypeError) as error:
        raise HTTPException(
            status_code=502,
            detail={"error": {"code": "invalid_verdict", "message": "Llama Guard hat keine eindeutige Klassifikation geliefert."}},
        ) from error

    codes = dict.fromkeys(re.findall(r"S\d+", (verdict[2] or "").upper()))
    return {
        "safe": verdict[1].lower() == "safe",
        "categories": [{"code": code, "label": CATEGORY_LABELS.get(code, "Unknown")} for code in codes],
        "model": model,
        "raw": raw[:500],
    }
