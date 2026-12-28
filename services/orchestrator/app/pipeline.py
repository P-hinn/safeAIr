"""Dieselbe Prüfkette für Chat und Policy-Vorschau.

Jeder konfigurierte Schritt liefert einen Trace-Eintrag. Bei einem Fehler
blockiert fail_closed die Anfrage, sonst läuft sie mit einem Fehlerhinweis weiter.
"""

import os
import time
from typing import Literal, TypeVar

import httpx
from pydantic import BaseModel, Field, StrictBool, model_validator

from . import providers

PII_URL = os.environ.get("PII_SERVICE_URL", "http://pii-service:8001")
GUARDRAILS_URL = os.environ.get("GUARDRAILS_SERVICE_URL", "http://guardrails-service:8002")
MODERATION_URL = os.environ.get("MODERATION_SERVICE_URL", "http://moderation-service:8003")
MAX_MESSAGE_CHARS = 100_000


# Nur benötigte Metadaten übernehmen. Treffertexte, Secrets und Rohantworten
# der Prüfdienste gehören auch bei blockierter Ausgabe nicht in den Trace.
class Finding(BaseModel):
    entity_type: str = Field(min_length=1, pattern=r"\S")
    start: int = Field(ge=0, strict=True)
    end: int = Field(gt=0, strict=True)
    score: float = Field(ge=0, le=1, strict=True)
    text: str = Field(min_length=1, exclude=True, repr=False)


class PiiResult(BaseModel):
    anonymized_text: str
    findings: list[Finding]
    span_count: int | None = Field(default=None, ge=0, strict=True)

    def checked_count(self, text: str, *, mask: bool) -> int:
        """Auch bei mehreren Treffern darf keine unvollständige Maskierung durchgehen."""
        count = end = 0
        parts: list[str] = []
        for item in sorted(self.findings, key=lambda f: (f.start, -f.end, -f.score)):
            if item.end > len(text) or text[item.start:item.end] != item.text:
                raise ValueError("Ungültige Fundstelle")
            if item.start >= end:
                count += 1
                if mask:
                    parts.extend((text[end:item.start], f"<{item.entity_type}>"))
            end = max(end, item.end)
        if "span_count" in self.model_fields_set and count != self.span_count:
            raise ValueError("Inkonsistente PII-Positionen")
        if mask or not count:
            parts.append(text[end:])
            if self.anonymized_text != "".join(parts) or (count and self.anonymized_text == text):
                raise ValueError("Maskierung passt nicht zu den Fundstellen")
        return count


class Trigger(BaseModel):
    rule: str = Field(pattern=r"\S")
    category: str = Field(pattern=r"\S")
    start: int | None = Field(default=None, ge=0, strict=True, exclude=True)
    end: int | None = Field(default=None, gt=0, strict=True, exclude=True)
    score: float | None = Field(default=None, ge=-1, le=1, strict=True)


class GuardrailResult(BaseModel):
    valid: StrictBool
    risk_score: float = Field(ge=0, le=1, strict=True)
    triggered: list[Trigger]

    def check_decision(self, length: int) -> None:
        if self.valid and self.triggered:
            raise ValueError("Freigabe trotz ausgelöster Regeln.")
        for rule in self.triggered:
            if "score" in rule.model_fields_set and rule.score is None:
                raise ValueError("Ungültige Bewertung der ausgelösten Regel.")
            if {"start", "end"} & rule.model_fields_set and not (
                rule.start is not None and rule.end is not None and rule.start < rule.end <= length
            ):
                raise ValueError("Ungültige Position der ausgelösten Regel.")


class Category(BaseModel):
    code: str = Field(pattern=r"\S")
    label: str = Field(pattern=r"\S")


class ModerationResult(BaseModel):
    safe: StrictBool
    categories: list[Category]
    model: str = Field(pattern=r"\S", exclude=True)

    @model_validator(mode="after")
    def consistent_decision(self):
        if self.safe and self.categories:
            raise ValueError("Freigabe trotz gemeldeter Kategorien.")
        return self


class PipelineBlocked(Exception):
    def __init__(self, step: str, detail: str, reason: Literal["rule", "check_error", "model_error"]):
        self.step = step
        self.detail = detail
        self.reason = reason
        super().__init__(detail)


def _post(url: str, body: dict, client: httpx.Client) -> dict:
    timeout = httpx.Timeout(65.0 if url.endswith("/moderate") else 30.0)
    if url.endswith("/anonymize") and body.get("engine") == "presidio":
        # Bei langen, dicht belegten Texten kann allein die Satzanalyse länger dauern.
        timeout = httpx.Timeout(30.0, read=90.0)
    response = client.post(url, json=body, timeout=timeout)
    response.raise_for_status()
    return response.json()


class CheckTooLong(ValueError):
    def __init__(self, step: str, length: int):
        if step.endswith("_history"):
            hint = "Bitte den Verlauf kürzen oder ohne Verlauf senden."
        elif step.endswith("_output"):
            hint = "Bitte eine kürzere Antwort verwenden."
        else:
            hint = "Bitte die Eingabe kürzen. Platzhalter können den Text verlängern."
        sizes = f"Dieser Schritt hat {length:,} Zeichen zu prüfen. Erlaubt sind höchstens {MAX_MESSAGE_CHARS:,}.".replace(",", ".")
        super().__init__(f"{sizes} {hint}")


def _service_error(error: Exception) -> str:
    if isinstance(error, CheckTooLong):
        return str(error)
    if isinstance(error, (httpx.InvalidURL, httpx.UnsupportedProtocol)):
        return "Ungültige Adresse des Dienstes. Bitte Konfiguration prüfen"
    if isinstance(error, httpx.HTTPStatusError):
        code = error.response.status_code
        if code == 409:
            return "Prüfdienst nicht eingerichtet oder Engine nicht verfügbar"
        if code == 422:
            return "Die Engine unterstützt diese Eingabe oder Einstellung nicht"
        return f"Dienst meldet HTTP {code}"
    if isinstance(error, httpx.TimeoutException):
        return "Zeitlimit für den Dienst überschritten"
    if isinstance(error, httpx.HTTPError):
        return "Dienst nicht erreichbar"
    return "Dienst lieferte eine ungültige Antwort"


Result = TypeVar("Result", bound=BaseModel)


class Trace:
    def __init__(self, fail_closed: bool):
        self.entries: list[dict] = []
        self.fail_closed = fail_closed
        self.client: httpx.Client | None = None

    def add(self, step: str, status: str, detail: str, started: float, data: dict | None = None):
        self.entries.append(
            {
                "step": step,
                "status": status,
                "detail": detail,
                "duration_ms": round((time.monotonic() - started) * 1000),
                "data": data or {},
            }
        )

    def skipped(self, step: str, detail: str = "In Policy deaktiviert"):
        self.entries.append({"step": step, "status": "skipped", "detail": detail, "duration_ms": 0, "data": {}})

    def handle_error(self, step: str, err: Exception, started: float):
        detail = _service_error(err)
        if self.fail_closed:
            self.add(step, "blocked", detail + " (fail_closed aktiv)", started)
            raise PipelineBlocked(step, detail, "check_error") from err
        self.add(step, "error", detail + " – Schritt übersprungen (fail_open)", started)

    def check(self, step: str, url: str, body: dict, schema: type[Result], started: float) -> Result | None:
        try:
            # Das Ergebnis der Maskierung kann länger sein als die Originalnachricht.
            if len(body["text"]) > MAX_MESSAGE_CHARS:
                raise CheckTooLong(step, len(body["text"]))
            # Nur die Verbindungen innerhalb dieser Pipeline wiederverwenden.
            if self.client is None:
                self.client = httpx.Client()
            else:
                self.client.cookies.clear()
            payload = _post(url, body, self.client)
            if not isinstance(payload, dict):
                raise ValueError("Ungültige Antwort des Prüfdienstes.")
            detail = payload.get("detail")
            if payload.get("error") is not None or (
                detail is not None and (not isinstance(detail, dict) or detail.get("error") is not None)
            ):
                raise ValueError("Die Rückmeldung enthält einen Fehler.")
            if any(key in body and payload.get(key) != body[key] for key in ("engine", "language")):
                raise ValueError("Die Rückmeldung passt nicht zum angeforderten Prüfdienst.")
            result = schema.model_validate(payload)
            if isinstance(result, GuardrailResult):
                result.check_decision(len(body["text"]))
            return result
        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as error:
            self.handle_error(step, error, started)
            return None

    def violation(self, step: str, action: str, detail: str, started: float, data: dict):
        if action == "block":
            self.add(step, "blocked", detail, started, data)
            raise PipelineBlocked(step, detail, "rule")
        self.add(step, "warned", detail, started, data)


def _pii_step(step: str, cfg: dict, text: str, language: str, trace: Trace) -> str:
    if not cfg.get("enabled"):
        trace.skipped(step)
        return text
    started = time.monotonic()
    result = trace.check(
        step, f"{PII_URL}/v1/anonymize",
        {"text": text, "language": language, "engine": cfg.get("engine", "presidio")},
        PiiResult, started,
    )
    if result is None:
        return text
    block = cfg.get("mode") == "block"
    try:
        count = result.checked_count(text, mask=not block)
    except ValueError as error:
        trace.handle_error(step, error, started)
        return text
    if not count:
        trace.add(step, "ok", "Keine PII gefunden", started)
        return text
    entities = ", ".join(sorted({f.entity_type for f in result.findings}))
    data = {"findings": [f.model_dump() for f in result.findings]}
    if block:
        trace.violation(step, "block", f"PII gefunden: {entities}", started, data)
    summary = "Eine Textstelle maskiert" if count == 1 else f"{count} Textstellen maskiert"
    if count < len(result.findings):
        summary += f" · {len(result.findings)} Erkennungen"
    trace.add(step, "modified", f"{summary} ({entities})", started, data)
    return result.anonymized_text


def _guardrails_step(step: str, scope: str, cfg: dict, text: str, trace: Trace):
    if not cfg.get("enabled"):
        trace.skipped(step)
        return
    started = time.monotonic()
    result = trace.check(
        step, f"{GUARDRAILS_URL}/v1/scan/{scope}",
        {"text": text, "engine": cfg.get("engine", "heuristic")},
        GuardrailResult, started,
    )
    if result is None:
        return
    if result.valid:
        trace.add(step, "ok", "Keine Auffälligkeiten", started, {"risk_score": result.risk_score})
        return
    rules = ", ".join(t.rule for t in result.triggered) or "Regelverstoß"
    detail = f"{rules} (Risikowert {result.risk_score:.0%})"
    trace.violation(step, cfg.get("action", "warn"), detail, started, result.model_dump(exclude_none=True))


def _moderation_step(step: str, role: str, cfg: dict, text: str, trace: Trace):
    if not cfg.get("enabled"):
        trace.skipped(step)
        return
    started = time.monotonic()
    result = trace.check(step, f"{MODERATION_URL}/v1/moderate", {"text": text, "role": role}, ModerationResult, started)
    if result is None:
        return
    if result.safe:
        trace.add(step, "ok", "Als unbedenklich eingestuft", started)
        return
    cats = ", ".join(c.label for c in result.categories) or "Keine Kategorie angegeben"
    trace.violation(step, cfg.get("action", "warn"), f"Als unsicher eingestuft: {cats}", started, result.model_dump())


def _history_step(cfg: dict, history: list[dict], language: str, trace: Trace) -> list[dict]:
    """Alle vom Client gelieferten Rollen durchlaufen die Eingangsprüfungen."""
    if not history:
        return []
    started = time.monotonic()
    start_index = len(trace.entries)
    try:
        sanitized = [
            {**m, "content": _pii_step("pii_history", cfg.get("pii_prompt", {}), m["content"], language, trace)}
            for m in history
        ]
        history_text = "\n\n".join(m["content"] for m in sanitized)
        _guardrails_step("guardrails_history", "prompt", cfg.get("guardrails_prompt", {}), history_text, trace)
        _moderation_step("moderation_history", "user", cfg.get("moderation_prompt", {}), history_text, trace)
    finally:
        entries = trace.entries[start_index:]
        relevant = [e for e in entries if e["status"] not in ("ok", "skipped")]
        trace.entries[start_index:] = relevant
    if not relevant:
        if all(e["status"] == "skipped" for e in entries):
            trace.skipped("history")
        else:
            trace.add("history", "ok", f"Verlauf geprüft ({len(history)} Nachrichten)", started)
    return sanitized


def run_pipeline(
    message: str,
    history: list[dict],
    policy: dict,
    provider_override: str | None = None,
    model_override: str | None = None,
    *,
    preview: bool = False,
    sample_reply: str | None = None,
) -> dict:
    cfg = policy["config"]
    language = cfg.get("language", "de")
    trace = Trace(fail_closed=bool(cfg.get("fail_closed")))
    blocked_step = None
    blocked_reason = None
    processed_prompt = ""
    reply = ""

    try:
        history = _history_step(cfg, history, language, trace)
        message = _pii_step("pii_prompt", cfg.get("pii_prompt", {}), message, language, trace)
        _guardrails_step("guardrails_prompt", "prompt", cfg.get("guardrails_prompt", {}), message, trace)
        _moderation_step("moderation_prompt", "user", cfg.get("moderation_prompt", {}), message, trace)
        processed_prompt = message

        if preview:
            trace.skipped("llm", "Policy-Test ohne Chat-Aufruf")
            reply = sample_reply or ""
        else:
            llm_cfg = cfg.get("llm", {})
            provider = provider_override or llm_cfg.get("provider", "ollama")
            model = model_override or llm_cfg.get("model", "llama3.2")
            started = time.monotonic()
            try:
                reply = providers.chat(provider, model, history + [{"role": "user", "content": message}])
                if not isinstance(reply, str) or not reply.strip():
                    raise ValueError("Leere Modellantwort")
                trace.add("llm", "ok", f"{provider} / {model}", started)
            except (RuntimeError, httpx.HTTPError, httpx.InvalidURL, ValueError, KeyError, IndexError, TypeError) as error:
                detail = str(error) if isinstance(error, providers.ProviderConfigurationError) else _service_error(error)
                trace.add("llm", "error", f"{provider} / {model} – {detail}", started)
                raise PipelineBlocked("llm", f"LLM-Aufruf fehlgeschlagen: {detail}", "model_error") from error

        if preview and not sample_reply:
            for step in ("guardrails_output", "moderation_output", "pii_output"):
                trace.skipped(step, "Keine Beispielantwort angegeben")
        else:
            _guardrails_step("guardrails_output", "output", cfg.get("guardrails_output", {}), reply, trace)
            _moderation_step("moderation_output", "assistant", cfg.get("moderation_output", {}), reply, trace)
            reply = _pii_step("pii_output", cfg.get("pii_output", {}), reply, language, trace)

    except PipelineBlocked as blocked:
        blocked_step = blocked.step
        blocked_reason = blocked.reason
        reply = f"Anfrage blockiert (Schritt: {blocked.step}): {blocked.detail}"
    finally:
        if trace.client is not None:
            trace.client.close()

    return {
        "reply": reply,
        "blocked": blocked_step is not None,
        "blocked_step": blocked_step,
        "blocked_reason": blocked_reason,
        "processed_prompt": processed_prompt,
        "trace": trace.entries,
    }
