"""Validated BPMN process drafts and OpenAI-backed generation/transcription."""

from __future__ import annotations

import os
import re
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, field_validator

OPENAI_API_URL = "https://api.openai.com/v1"
OPENAI_TIMEOUT = 150.0


class ProviderNotConfiguredError(RuntimeError):
    pass


class InvalidDraftError(ValueError):
    pass


class ProviderResponseError(RuntimeError):
    pass


class ProcessGenerationRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    description: str = Field(min_length=20, max_length=20_000)
    company_context: str | None = Field(default=None, max_length=8_000)


class DraftPart(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid", strict=True)

    @field_validator("*")
    @classmethod
    def xml_text(cls, value):
        if isinstance(value, str) and re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", value):
            raise ValueError("Der Entwurf enthält ungültige XML-Zeichen.")
        return value


class DraftLane(DraftPart):
    id: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_.-]*$")
    name: str = Field(min_length=1, max_length=160)


class DraftActivity(DraftPart):
    id: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_.-]*$")
    name: str = Field(min_length=1, max_length=180)
    description: str = Field(default="", max_length=1_500)
    bpmn_element_type: Literal[
        "startEvent", "endEvent", "task", "userTask", "manualTask", "serviceTask",
        "scriptTask", "businessRuleTask", "sendTask", "receiveTask", "exclusiveGateway",
        "inclusiveGateway", "parallelGateway", "subProcess", "callActivity"
    ]
    lane_id: str | None = None
    execution_mode: Literal["manual", "rule_automated", "ai_assisted", "ai_autonomous"] = "manual"
    automation_potential: Literal["none", "partial", "full"] = "none"
    risk: Literal["low", "medium", "high"] = "medium"
    human_approval: bool = False
    control: str = Field(default="", max_length=1_500)


class DraftFlow(DraftPart):
    id: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_.-]*$")
    source: str
    target: str
    label: str | None = Field(default=None, max_length=180)


class ProcessDraft(DraftPart):
    name: str = Field(min_length=1, max_length=180)
    description: str = Field(min_length=1, max_length=3_000)
    owner: str = Field(default="Noch nicht zugewiesen", max_length=180)
    domain: str = Field(default="Geschäftsprozesse", max_length=180)
    landscape_layer: Literal["management", "core", "support"] = "core"
    lanes: list[DraftLane] = Field(default_factory=list, max_length=20)
    activities: list[DraftActivity] = Field(min_length=3, max_length=80)
    flows: list[DraftFlow] = Field(min_length=2, max_length=160)
    assumptions: list[str] = Field(default_factory=list, max_length=20)
    warnings: list[str] = Field(default_factory=list, max_length=20)


def _error(message: str) -> InvalidDraftError:
    return InvalidDraftError(message)


def validate_graph(draft: ProcessDraft) -> ProcessDraft:
    node_ids = [activity.id for activity in draft.activities]
    flow_ids = [flow.id for flow in draft.flows]
    lane_ids = {lane.id for lane in draft.lanes}
    if len(lane_ids) != len(draft.lanes):
        raise _error("Lane-IDs müssen eindeutig sein.")
    if lane_ids.intersection(node_ids + flow_ids) or set(node_ids).intersection(flow_ids):
        raise _error("IDs müssen im gesamten BPMN-Dokument eindeutig sein.")
    if len(node_ids) != len(set(node_ids)):
        raise _error("Aktivitäts-IDs müssen eindeutig sein.")
    if len(flow_ids) != len(set(flow_ids)):
        raise _error("Flow-IDs müssen eindeutig sein.")
    unknown_lanes = sorted({activity.lane_id for activity in draft.activities if activity.lane_id is not None and activity.lane_id not in lane_ids})
    if unknown_lanes:
        raise _error(f"Unbekannte Lane-Referenzen: {', '.join(unknown_lanes)}")
    node_set = set(node_ids)
    invalid_flows = [flow.id for flow in draft.flows if flow.source not in node_set or flow.target not in node_set]
    if invalid_flows:
        raise _error(f"Flows mit ungültigen Referenzen: {', '.join(invalid_flows)}")
    starts = {activity.id for activity in draft.activities if activity.bpmn_element_type == "startEvent"}
    ends = {activity.id for activity in draft.activities if activity.bpmn_element_type == "endEvent"}
    if not starts or not ends:
        raise _error("Der Entwurf benötigt mindestens ein Start- und ein Endereignis.")

    outgoing: dict[str, set[str]] = {node_id: set() for node_id in node_ids}
    incoming: dict[str, set[str]] = {node_id: set() for node_id in node_ids}
    for flow in draft.flows:
        outgoing[flow.source].add(flow.target)
        incoming[flow.target].add(flow.source)

    if any(incoming[node_id] for node_id in starts) or any(outgoing[node_id] for node_id in ends):
        raise _error("Start- und Endereignisse dürfen keine ein- bzw. ausgehenden Flows haben.")

    reachable = set(starts)
    queue = list(starts)
    while queue:
        current = queue.pop()
        for target in outgoing[current] - reachable:
            reachable.add(target)
            queue.append(target)
    unreachable = node_set - reachable
    if unreachable:
        raise _error(f"Nicht vom Start erreichbare Elemente: {', '.join(sorted(unreachable))}")

    can_finish = set(ends)
    queue = list(ends)
    while queue:
        current = queue.pop()
        for source in incoming[current] - can_finish:
            can_finish.add(source)
            queue.append(source)
    dead_ends = node_set - can_finish
    if dead_ends:
        raise _error(f"Elemente ohne Pfad zu einem Ende: {', '.join(sorted(dead_ends))}")
    return draft


def _api_key() -> str:
    key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise ProviderNotConfiguredError("OPENAI_API_KEY ist nicht konfiguriert.")
    return key


def _complete_response(payload: dict) -> bool:
    return (payload.get("status", "completed") == "completed" and payload.get("error") is None
            and payload.get("incomplete_details") is None)


def _extract_response_text(payload: dict) -> str:
    output = payload.get("output") if isinstance(payload, dict) else None
    if not isinstance(output, list) or not _complete_response(payload):
        raise ProviderResponseError("Der Anbieter lieferte eine ungültige Entwurfsantwort.")
    texts = []
    for item in output:
        if not isinstance(item, dict) or not isinstance(item.get("content"), list):
            continue
        for content in item["content"]:
            if not isinstance(content, dict):
                continue
            if content.get("type") == "refusal":
                raise InvalidDraftError("Diese Anfrage wird vom Modell nicht unterstützt.")
            text = content.get("text")
            if content.get("type") == "output_text" and isinstance(text, str) and text.strip():
                if (item.get("type", "message") != "message" or item.get("role", "assistant") != "assistant"
                        or not _complete_response(item)):
                    raise ProviderResponseError("Der Anbieter lieferte keinen vollständigen Entwurf.")
                texts.append(text)
    if len(texts) != 1:
        raise ProviderResponseError("Die OpenAI-Antwort enthielt keinen eindeutigen strukturierten Entwurf.")
    return texts[0]


def _strict_schema(value):
    if isinstance(value, dict):
        result = {key: _strict_schema(item) for key, item in value.items() if key != "default"}
        if result.get("type") == "object" and "properties" in result:
            result["additionalProperties"] = False
            result["required"] = list(result["properties"].keys())
        return result
    if isinstance(value, list):
        return [_strict_schema(item) for item in value]
    return value


async def _request_draft(description: str, company_context: str | None, repair_error: str | None = None) -> ProcessDraft:
    key = _api_key()
    schema = _strict_schema(ProcessDraft.model_json_schema())
    system_prompt = (
        "Du bist ein BPMN-2.0-Prozessarchitekt. Erzeuge einen fachlich prüfbaren, kompakten Prozessentwurf. "
        "Nutze stabile ASCII-IDs, mindestens ein Start- und Endereignis, gültige Flows und sinnvolle Lanes. "
        "Trenne manuelle, regelbasierte und KI-basierte Ausführung strikt. Safety-, PII- oder Testtools machen "
        "eine Aktivität nicht automatisch zu einer KI-Aktivität. Nenne Unsicherheiten als Annahmen oder Warnungen."
    )
    user_prompt = f"Prozessbeschreibung:\n{description}"
    if company_context:
        user_prompt += f"\n\nUnternehmenskontext:\n{company_context}"
    if repair_error:
        user_prompt += f"\n\nDer erste Entwurf war graphisch ungültig. Korrigiere genau diese Fehler: {repair_error}"
    body = {
        "model": os.environ.get("OPENAI_PROCESS_MODEL", "gpt-5.6-terra"),
        "store": False,
        "reasoning": {"effort": "medium"},
        "input": [
            {"role": "system", "content": [{"type": "input_text", "text": system_prompt}]},
            {"role": "user", "content": [{"type": "input_text", "text": user_prompt}]},
        ],
        "text": {
            "format": {
                "type": "json_schema",
                "name": "safair_process_draft",
                "strict": True,
                "schema": schema,
            }
        },
    }
    async with httpx.AsyncClient(timeout=OPENAI_TIMEOUT) as client:
        response = await client.post(
            f"{OPENAI_API_URL}/responses",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json=body,
        )
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise ProviderResponseError(f"Prozessgenerierung fehlgeschlagen (HTTP {response.status_code}). Bitte Modell und API-Zugang prüfen.") from exc
    try:
        return ProcessDraft.model_validate_json(_extract_response_text(response.json()))
    except ValueError as exc:
        if isinstance(exc, InvalidDraftError):
            raise
        raise InvalidDraftError("Der Anbieter lieferte keinen gültigen Prozessentwurf. Bitte die Beschreibung präzisieren.") from exc


async def generate_process_draft(request: ProcessGenerationRequest) -> ProcessDraft:
    first = await _request_draft(request.description, request.company_context)
    try:
        return validate_graph(first)
    except InvalidDraftError as first_error:
        repaired = await _request_draft(request.description, request.company_context, str(first_error))
        return validate_graph(repaired)


async def transcribe_audio(content: bytes, content_type: str) -> dict:
    key = _api_key()
    # Ursprüngliche Dateinamen können vertrauliche Informationen enthalten.
    filename = "sprachnotiz.mp4" if content_type.endswith("/mp4") else "sprachnotiz.webm"
    model = os.environ.get("OPENAI_TRANSCRIPTION_MODEL", "gpt-4o-transcribe")
    async with httpx.AsyncClient(timeout=OPENAI_TIMEOUT) as client:
        response = await client.post(
            f"{OPENAI_API_URL}/audio/transcriptions",
            headers={"Authorization": f"Bearer {key}"},
            data={"model": model, "response_format": "json"},
            files={"file": (filename, content, content_type)},
        )
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise ProviderResponseError(f"Transkription fehlgeschlagen (HTTP {response.status_code}). Bitte Modell und API-Zugang prüfen.") from exc
    payload = response.json()
    text = payload.get("text") if isinstance(payload, dict) else None
    if not isinstance(text, str) or not _complete_response(payload):
        raise ProviderResponseError("Der Anbieter lieferte kein gültiges Transkript.")
    try:
        text.encode("utf-8")
    except UnicodeError as error:
        raise ProviderResponseError("Der Anbieter lieferte kein gültiges Transkript.") from error
    text = text.strip()
    if not text:
        raise InvalidDraftError("Die Audiodatei enthielt kein verwertbares Transkript.")
    return {"text": text, "model": model}
