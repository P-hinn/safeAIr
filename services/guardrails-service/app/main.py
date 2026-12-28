"""safAIr Guardrails-Service: Prompt-/Output-Scans mit austauschbaren Engines."""

from dataclasses import asdict

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .engines import DEFAULT_ENGINE, get_engine, list_engines

SERVICE_NAME = "guardrails-service"

app = FastAPI(title="safAIr Guardrails Service", version="0.2.0")


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, exc: RequestValidationError):
    # FastAPI liefert sonst auch Eingaben und ggf. den gesamten Request im Fehler zurück.
    issues = [{key: issue[key] for key in ("type", "loc", "msg")} for issue in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": issues})


class ScanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=100_000, pattern=r"\S")
    engine: str = DEFAULT_ENGINE
    all_matches: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def check_all_matches(self):
        if self.all_matches and self.engine != "heuristic":
            raise ValueError("Alle Fundstellen sind nur mit der lokalen Heuristik verfügbar.")
        return self


class Trigger(BaseModel):
    category: str = Field(pattern=r"\S")
    rule: str = Field(pattern=r"\S")
    start: int | None = Field(default=None, ge=0, strict=True)
    end: int | None = Field(default=None, gt=0, strict=True)
    score: float | None = Field(default=None, ge=-1, le=1, strict=True)


class ScanResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, strict=True)

    engine: str
    valid: bool
    risk_score: float = Field(ge=0, le=1)
    triggered: list[Trigger]


def _resolve_engine(name: str, scope: str):
    try:
        engine = get_engine(name)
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
    if scope not in info.scopes:
        raise HTTPException(
            status_code=422,
            detail={"error": {"code": "scope_unsupported", "message": f"{info.title} unterstützt Scope '{scope}' nicht."}},
        )
    return engine


def _run(fn, req: ScanRequest) -> ScanResponse:
    try:
        # Nur die vereinbarten Metadaten ausgeben, auch wenn ein Adapter Fundtexte liefert.
        scan = fn(req.text, all_matches=True) if req.all_matches else fn(req.text)
        result = ScanResponse.model_validate(scan)
        if result.engine != req.engine or (result.valid and result.triggered):
            raise ValueError("Widersprüchliches Prüfergebnis.")
        for rule in result.triggered:
            if (rule.start is not None or rule.end is not None) and not (
                rule.start is not None and rule.end is not None and rule.start < rule.end <= len(req.text)
            ):
                raise ValueError("Ungültige Position der ausgelösten Regel.")
        return result
    except NotImplementedError as e:
        raise HTTPException(status_code=501, detail={
            "error": {"code": "engine_unavailable", "message": "Diese Prüfung ist noch nicht verfügbar."},
        }) from e
    except Exception as e:  # Upstream-/API-Fehler sauber melden
        raise HTTPException(status_code=502, detail={"error": {"code": "engine_error", "message": "Die Guardrail-Engine konnte den Text nicht prüfen."}}) from e


@app.get("/health")
def health():
    return {"status": "ok", "service": SERVICE_NAME, "default_engine": DEFAULT_ENGINE}


@app.get("/v1/engines")
def engines():
    return {"default": DEFAULT_ENGINE, "engines": [asdict(e) for e in list_engines()]}


@app.post("/v1/scan/prompt", response_model=ScanResponse, response_model_exclude_none=True)
def scan_prompt(req: ScanRequest):
    engine = _resolve_engine(req.engine, "prompt")
    return _run(engine.scan_prompt, req)


@app.post("/v1/scan/output", response_model=ScanResponse, response_model_exclude_none=True)
def scan_output(req: ScanRequest):
    engine = _resolve_engine(req.engine, "output")
    return _run(engine.scan_output, req)
