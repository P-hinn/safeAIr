from dataclasses import dataclass, field
from typing import Protocol


@dataclass
class PiiFinding:
    entity_type: str
    start: int
    end: int
    score: float
    text: str


@dataclass
class EngineInfo:
    name: str
    title: str
    status: str  # "ready" | "not_installed" | "not_configured"
    languages: list[str] = field(default_factory=list)
    detail: str = ""
    docs_url: str = ""


class PiiEngine(Protocol):
    name: str

    def info(self) -> EngineInfo: ...

    def analyze(self, text: str, language: str) -> list[PiiFinding]: ...


def cloud_finding(text: str, entity_type: str, start: int, end: int, score: float) -> PiiFinding:
    """Vor dem Ausschneiden prüfen, damit z. B. negative Indizes nicht stillschweigend zählen."""
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(text):
        raise ValueError("Ungültige Position der PII-Fundstelle.")
    if type(score) not in (float, int) or not 0 <= score <= 1:
        raise ValueError("Ungültige Bewertung der PII-Fundstelle.")
    return PiiFinding(entity_type, start, end, round(score, 3), text[start:end])
