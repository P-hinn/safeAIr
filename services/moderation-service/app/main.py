"""safAIr Moderation-Service: Content-Moderation mit Llama Guard (via Ollama).

Setup:
  1. Ollama installieren (https://ollama.com) und `ollama pull llama-guard3` ausführen.
  2. OLLAMA_URL in .env setzen (lokal meist http://host.docker.internal:11434).

Llama Guard antwortet mit "safe" oder "unsafe" plus den verletzten Kategorien
(S1–S14, MLCommons-Taxonomie: Gewalt, Hass, Sexualisierung Minderjähriger, …).
"""

import os
import re

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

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


def _ollama_url() -> str:
    return os.environ.get("OLLAMA_URL", "").strip().rstrip("/")


def _model() -> str:
    return os.environ.get("MODERATION_MODEL", "llama-guard3")


class ModerateRequest(BaseModel):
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
def engines():
    configured = bool(_ollama_url())
    return {
        "default": "llama-guard",
        "engines": [
            {
                "name": "llama-guard",
                "title": "Llama Guard 3 (Meta, via Ollama)",
                "status": "ready" if configured else "not_configured",
                "detail": f"Ollama konfiguriert, Modell {_model()}."
                if configured
                else "OLLAMA_URL in .env setzen und `ollama pull llama-guard3` ausführen.",
                "docs_url": "https://github.com/meta-llama/PurpleLlama",
            }
        ],
    }


@app.post("/v1/moderate")
def moderate(req: ModerateRequest):
    if not _ollama_url():
        raise HTTPException(
            status_code=409,
            detail={"error": {"code": "engine_not_configured", "message": "OLLAMA_URL in .env setzen und `ollama pull llama-guard3` ausführen."}},
        )
    try:
        response = httpx.post(
            f"{_ollama_url()}/api/chat",
            json={
                "model": _model(),
                "messages": [{"role": req.role, "content": req.text}],
                "stream": False,
            },
            timeout=60.0,
        )
        response.raise_for_status()
        raw = response.json()["message"]["content"]
        if not isinstance(raw, str):
            raise ValueError("Ungültige Modellantwort")
        raw = raw.strip()
        verdict = re.fullmatch(r"(safe|unsafe)(?:[\s,:]+(S\d+(?:[\s,]+S\d+)*))?", raw, re.IGNORECASE)
        if not verdict or (verdict[1].lower() == "safe" and verdict[2]):
            raise ValueError("Keine eindeutige Klassifikation")
    except httpx.HTTPError as error:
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
        "model": _model(),
        "raw": raw[:500],
    }
