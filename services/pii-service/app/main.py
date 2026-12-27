"""safAIr PII-Service: PII-Erkennung & Anonymisierung mit austauschbaren Engines.

Engines: presidio (Default), scrubadub, gcp-dlp, aws-comprehend.
GET /v1/engines zeigt Verfügbarkeit und Aktivierungshinweise.
"""

from contextlib import asynccontextmanager
from dataclasses import asdict

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, computed_field

from .engine import get_analyzer, get_anonymizer
from .engines import DEFAULT_ENGINE, get_engine, list_engines

SERVICE_NAME = "pii-service"


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Presidio-Modelle beim Start laden statt beim ersten Request
    get_analyzer()
    get_anonymizer()
    yield


app = FastAPI(title="safAIr PII Service", version="0.2.0", lifespan=lifespan)


class AnalyzeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=100_000, pattern=r"\S")
    language: str = "en"
    engine: str = DEFAULT_ENGINE


class Finding(BaseModel):
    entity_type: str
    start: int
    end: int
    score: float
    text: str


class AnalyzeResponse(BaseModel):
    engine: str
    language: str
    findings: list[Finding]

    @computed_field
    @property
    def span_count(self) -> int:
        """Überlappende Treffer mehrerer Erkenner betreffen dieselbe Textstelle."""
        count, end = 0, 0
        for finding in sorted(self.findings, key=lambda item: item.start):
            if finding.start >= end:
                count += 1
            end = max(end, finding.end)
        return count


class AnonymizeResponse(AnalyzeResponse):
    anonymized_text: str


def _resolve_engine(req: AnalyzeRequest):
    try:
        engine = get_engine(req.engine)
    except KeyError as e:
        raise HTTPException(status_code=422, detail={"error": {"code": "unknown_engine", "message": str(e)}})
    info = engine.info()
    if info.status != "ready":
        raise HTTPException(
            status_code=409,
            detail={"error": {"code": f"engine_{info.status}", "message": f"{info.title}: {info.detail}"}},
        )
    if "*" not in info.languages and req.language not in info.languages:
        raise HTTPException(
            status_code=422,
            detail={"error": {"code": "unsupported_language", "message": f"{info.title} unterstützt folgende Sprachen: {', '.join(info.languages)}."}},
        )
    return engine


def _run(operation, req: AnalyzeRequest):
    try:
        return operation(req.text, req.language)
    except Exception as error:
        raise HTTPException(
            status_code=502,
            detail={"error": {"code": "engine_error", "message": "Die PII-Engine konnte den Text nicht vollständig prüfen."}},
        ) from error


@app.get("/health")
def health():
    return {"status": "ok", "service": SERVICE_NAME, "default_engine": DEFAULT_ENGINE}


@app.get("/v1/engines")
def engines():
    return {"default": DEFAULT_ENGINE, "engines": [asdict(e) for e in list_engines()]}


@app.post("/v1/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest):
    engine = _resolve_engine(req)
    findings = _run(engine.analyze, req)
    return AnalyzeResponse(
        engine=req.engine,
        language=req.language,
        findings=[Finding(**asdict(f)) for f in findings],
    )


@app.post("/v1/anonymize", response_model=AnonymizeResponse)
def anonymize(req: AnalyzeRequest):
    engine = _resolve_engine(req)
    anonymized_text, findings = _run(engine.anonymize, req)
    return AnonymizeResponse(
        engine=req.engine,
        language=req.language,
        anonymized_text=anonymized_text,
        findings=[Finding(**asdict(f)) for f in findings],
    )
