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

    def anonymize(self, text: str, language: str) -> tuple[str, list[PiiFinding]]: ...


def mask_by_findings(text: str, findings: list[PiiFinding]) -> str:
    """Ersetzt die Vereinigung überlappender Fundstellen im Originaltext."""
    parts: list[str] = []
    cursor = 0
    for finding in sorted(findings, key=lambda item: (item.start, -item.end)):
        if not 0 <= finding.start < finding.end <= len(text):
            raise ValueError("Ungültige Fundstelle der PII-Engine.")
        if finding.start >= cursor:
            parts.extend((text[cursor:finding.start], f"<{finding.entity_type}>"))
        cursor = max(cursor, finding.end)
    parts.append(text[cursor:])
    return "".join(parts)
