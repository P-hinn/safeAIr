"""safAIr PII-Service: PII-Erkennung & Anonymisierung mit austauschbaren Engines.

Engines: presidio (Default), scrubadub, gcp-dlp, aws-comprehend.
GET /v1/engines zeigt Verfügbarkeit und Aktivierungshinweise.
"""

from asyncio import Lock, Semaphore
from contextlib import asynccontextmanager, nullcontext
from dataclasses import asdict

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from .engine import get_analyzer
from .engines import DEFAULT_ENGINE, get_engine, list_engines
from .local_nlp import WINDOW

SERVICE_NAME = "pii-service"


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Presidio-Modelle beim Start laden statt beim ersten Request
    get_analyzer()
    app.state.long_analysis = {"presidio": Lock(), "scrubadub": Lock()}
    app.state.medium_presidio = Semaphore(2)
    app.state.short_presidio = Semaphore(2)
    yield


app = FastAPI(title="safAIr PII Service", version="0.2.0", lifespan=lifespan)


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, exc: RequestValidationError):
    # FastAPI liefert sonst auch Eingaben und ggf. den gesamten Request im Fehler zurück.
    issues = [{key: issue[key] for key in ("type", "loc", "msg")} for issue in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": issues})


class AnalyzeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=100_000, pattern=r"\S")
    language: str = Field(default="en", min_length=1, pattern=r"\S")
    engine: str = DEFAULT_ENGINE


class Finding(BaseModel):
    entity_type: str = Field(min_length=1, pattern=r"\S")
    start: int = Field(strict=True, ge=0)
    end: int = Field(strict=True, gt=0)
    score: float = Field(strict=True, ge=0, le=1)
    text: str = Field(min_length=1)


class AnalyzeResponse(BaseModel):
    engine: str
    language: str
    findings: list[Finding]
    span_count: int


class AnonymizeResponse(AnalyzeResponse):
    anonymized_text: str


def _resolve_engine(req: AnalyzeRequest):
    try:
        engine = get_engine(req.engine)
    except KeyError as e:
        raise HTTPException(
            status_code=422, detail={"error": {"code": "unknown_engine", "message": "Unbekannter Prüfdienst."}},
        ) from e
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


def _review(text: str, findings: list[Finding], *, mask: bool) -> tuple[int, str | None]:
    """Eine Textstelle und ein Platzhalter je Gruppe überlappender Fundstellen."""
    parts: list[str] = []
    count = end = 0
    # Bei gleichem Anfang erhält der längste, dann der sicherste Treffer Vorrang.
    for item in sorted(findings, key=lambda f: (f.start, -f.end, -f.score)):
        if item.end > len(text) or text[item.start:item.end] != item.text:
            raise ValueError("Text und Position der Fundstelle stimmen nicht überein.")
        if item.start >= end:
            count += 1
            if mask:
                parts.extend((text[end:item.start], f"<{item.entity_type}>"))
        end = max(end, item.end)
    if not mask:
        return count, None
    parts.append(text[end:])
    masked = "".join(parts)
    if findings and masked == text:
        raise ValueError("Die Maskierung hat den Text nicht verändert.")
    return count, masked


def _run(req: AnalyzeRequest, *, mask: bool):
    engine = _resolve_engine(req)
    try:
        raw = engine.analyze(req.text, req.language)
        if not isinstance(raw, list):
            raise ValueError("Die Trefferliste fehlt.")
        findings = [Finding.model_validate(item, from_attributes=True) for item in raw]
        count, masked = _review(req.text, findings, mask=mask)
        if masked is not None:
            return AnonymizeResponse(
                engine=req.engine, language=req.language, findings=findings, span_count=count, anonymized_text=masked,
            )
        return AnalyzeResponse(engine=req.engine, language=req.language, findings=findings, span_count=count)
    except Exception as error:
        raise HTTPException(
            status_code=502,
            detail={"error": {"code": "engine_error", "message": "Die PII-Engine konnte den Text nicht vollständig prüfen."}},
        ) from error


async def _dispatch(req: AnalyzeRequest, request: Request, *, mask: bool):
    # Vor dem Threadpool warten. Eine Liste mit vielen kurzen Wörtern kann
    # schon bei 4.096 Zeichen viel Speicher für Tokenvektoren beanspruchen.
    state = request.app.state
    if len(req.text) > WINDOW and req.engine in state.long_analysis:
        capacity = state.long_analysis[req.engine]
    elif req.engine == "presidio":
        capacity = state.short_presidio if len(req.text) < 512 else state.medium_presidio
    else:
        capacity = nullcontext()
    async with capacity:
        return await run_in_threadpool(_run, req, mask=mask)


@app.get("/health")
async def health():
    return {"status": "ok", "service": SERVICE_NAME, "default_engine": DEFAULT_ENGINE}


@app.get("/v1/engines")
def engines():
    return {"default": DEFAULT_ENGINE, "engines": [asdict(e) for e in list_engines()]}


@app.post("/v1/analyze", response_model=AnalyzeResponse)
async def analyze(req: AnalyzeRequest, request: Request):
    return await _dispatch(req, request, mask=False)


@app.post("/v1/anonymize", response_model=AnonymizeResponse)
async def anonymize(req: AnalyzeRequest, request: Request):
    return await _dispatch(req, request, mask=True)
