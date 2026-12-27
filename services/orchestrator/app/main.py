"""safAIr Orchestrator: Policies, LLM-Provider und die Safety-Pipeline (/v1/chat)."""

from contextlib import asynccontextmanager
from typing import Annotated, Literal

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, field_validator, model_validator

from . import db, providers
from .pipeline import run_pipeline
from .policies import ModelName, PolicyConfig, PolicyRequest, Provider
from .process_generation import (
    InvalidDraftError,
    ProcessGenerationRequest,
    ProviderNotConfiguredError,
    ProviderResponseError,
    generate_process_draft,
    transcribe_audio,
)

SERVICE_NAME = "orchestrator"


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    yield


app = FastAPI(title="safAIr Orchestrator", version="0.1.0", lifespan=lifespan)
MAX_AUDIO_BYTES = 20 * 1024 * 1024
SUPPORTED_AUDIO_TYPES = {"audio/webm", "audio/mp4", "video/webm", "video/mp4"}


# Leerzeichen im Text erhalten (PII-Positionen), rein leere Nachrichten ablehnen.
MessageText = Annotated[str, StringConstraints(min_length=1, max_length=100_000, pattern=r"\S")]
PolicyRevision = Annotated[int, Field(strict=True, ge=1, le=2**53 - 1)]
RevisionQuery = Annotated[int | None, Query(ge=1, le=2**53 - 1)]


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: MessageText


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: MessageText
    policy_id: str = Field(default="standard", min_length=1)
    policy_revision: PolicyRevision | None = None
    config: PolicyConfig | None = None
    sample_reply: MessageText | None = None

    @model_validator(mode="after")
    def check_policy_source(self):
        if "config" in self.model_fields_set and self.config is None:
            raise ValueError("Die Konfiguration des Entwurfs fehlt.")
        if self.config is not None and ("policy_id" in self.model_fields_set or self.policy_revision is not None):
            raise ValueError("Bitte entweder eine gespeicherte Policy oder einen Entwurf auswählen.")
        return self


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: MessageText
    history: list[ChatMessage] = Field(default_factory=list, max_length=50)
    policy_id: str = "standard"
    policy_revision: PolicyRevision | None = None
    provider: Provider | None = None
    model: ModelName | None = None

    @field_validator("history")
    @classmethod
    def validate_history_length(cls, messages: list[ChatMessage]) -> list[ChatMessage]:
        if sum(len(message.content) for message in messages) + 2 * (len(messages) - 1) > 100_000:
            raise ValueError("Der Chatverlauf darf zusammen höchstens 100.000 Zeichen enthalten.")
        return messages


def _revision_conflict() -> HTTPException:
    return HTTPException(status_code=409, detail={"error": {
        "code": "policy_conflict",
        "message": "Diese Policy wurde inzwischen geändert. Bitte lade die aktuelle Version und prüfe die Änderungen.",
    }})


def _load_policy(policy_id: str, revision: int | None = None) -> dict:
    policy = db.get_policy(policy_id)
    if policy is None:
        raise HTTPException(status_code=404, detail={"error": {"code": "not_found", "message": "Policy nicht gefunden."}})
    if revision is not None and revision != policy["revision"]:
        raise _revision_conflict()
    try:
        # Auch vor dem Update gespeicherte Policies müssen ausführbar sein.
        policy["config"] = PolicyConfig.model_validate(policy["config"]).model_dump()
    except ValidationError as error:
        raise HTTPException(
            status_code=409,
            detail={"error": {"code": "invalid_policy", "message": "Die gespeicherte Policy ist ungültig. Bitte die Einstellungen prüfen und erneut speichern."}},
        ) from error
    return policy


@app.get("/health")
def health():
    return {"status": "ok", "service": SERVICE_NAME}


@app.get("/v1/providers")
async def get_providers():
    return {"providers": await providers.provider_infos()}


@app.get("/v1/policies")
def get_policies():
    return {"policies": db.list_policies()}


@app.post("/v1/policies", status_code=201)
def create_policy(req: PolicyRequest):
    return db.save_policy(req.name, req.config.model_dump())


@app.put("/v1/policies/{policy_id}")
def update_policy(policy_id: str, req: PolicyRequest, revision: RevisionQuery = None):
    updated = db.update_policy(policy_id, req.name, req.config.model_dump(), revision)
    if updated is not None:
        return updated
    current = db.get_policy(policy_id)
    if current is None:
        raise HTTPException(status_code=404, detail={"error": {"code": "not_found", "message": "Policy nicht gefunden."}})
    if not current["builtin"]:
        raise _revision_conflict()
    raise HTTPException(
        status_code=409,
        detail={"error": {"code": "builtin_policy", "message": "Eingebaute Policies sind schreibgeschützt. Bitte als neue Policy speichern."}},
    )


@app.delete("/v1/policies/{policy_id}")
def remove_policy(policy_id: str, revision: RevisionQuery = None):
    if not db.delete_policy(policy_id, revision):
        current = db.get_policy(policy_id)
        if current and not current["builtin"]:
            raise _revision_conflict()
        raise HTTPException(
            status_code=409,
            detail={"error": {"code": "not_deletable", "message": "Policy existiert nicht oder ist eine eingebaute Policy."}},
        )
    return {"deleted": policy_id}


@app.post("/v1/policies/preview")
def preview_policy(req: PreviewRequest):
    """Führt die konfigurierten Prüfdienste ohne Chat-Aufruf oder Speicherung aus."""
    policy = {"config": req.config.model_dump()} if req.config is not None else _load_policy(req.policy_id, req.policy_revision)
    return run_pipeline(
        message=req.message,
        history=[],
        policy=policy,
        preview=True,
        sample_reply=req.sample_reply,
    )


@app.post("/v1/chat")
def chat(req: ChatRequest):
    policy = _load_policy(req.policy_id, req.policy_revision)
    if req.provider and req.provider != policy["config"]["llm"]["provider"] and not req.model:
        raise HTTPException(status_code=422, detail={"error": {"code": "missing_model", "message": "Bei einem Providerwechsel bitte ein Modell auswählen."}})
    return run_pipeline(
        message=req.message,
        history=[m.model_dump() for m in req.history],
        policy=policy,
        provider_override=req.provider,
        model_override=req.model,
    )


def _process_error(error: Exception):
    if isinstance(error, ProviderNotConfiguredError):
        raise HTTPException(
            status_code=503,
            detail={"error": {"code": "provider_not_configured", "message": str(error)}},
        ) from error
    if isinstance(error, InvalidDraftError):
        raise HTTPException(
            status_code=422,
            detail={"error": {"code": "invalid_process_draft", "message": str(error)}},
        ) from error
    message = str(error) if isinstance(error, ProviderResponseError) else "Der Anbieter konnte die Anfrage nicht verarbeiten."
    raise HTTPException(
        status_code=502,
        detail={"error": {"code": "provider_error", "message": message}},
    ) from error


@app.post("/v1/processes/generate")
async def generate_process(request: ProcessGenerationRequest):
    try:
        return await generate_process_draft(request)
    except Exception as error:
        _process_error(error)


@app.post("/v1/audio/transcriptions")
async def create_transcription(audio: UploadFile = File(...)):
    content_type = (audio.content_type or "").split(";", 1)[0].lower()
    if content_type not in SUPPORTED_AUDIO_TYPES:
        raise HTTPException(
            status_code=422,
            detail={"error": {"code": "invalid_audio_type", "message": "Unterstützt werden WebM- und MP4-Audiodateien."}},
        )
    content = await audio.read(MAX_AUDIO_BYTES + 1)
    await audio.close()
    if not content or len(content) > MAX_AUDIO_BYTES:
        raise HTTPException(
            status_code=422,
            detail={"error": {"code": "invalid_audio_size", "message": "Die Audiodatei darf höchstens 20 MB groß sein."}},
        )
    try:
        return await transcribe_audio(audio.filename or "sprachnotiz.webm", content, content_type)
    except Exception as error:
        _process_error(error)
