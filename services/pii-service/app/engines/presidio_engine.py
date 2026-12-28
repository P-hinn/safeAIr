"""Microsoft Presidio – lokale PII-Erkennung (Default-Engine)."""

from ..engine import get_analyzer, get_languages
from .base import EngineInfo, PiiFinding


class PresidioEngine:
    name = "presidio"

    def info(self) -> EngineInfo:
        return EngineInfo(
            name=self.name,
            title="Microsoft Presidio",
            status="ready",
            languages=get_languages(),
            detail="Lokal, spaCy-basiert. Default-Engine.",
            docs_url="https://microsoft.github.io/presidio/",
        )

    def analyze(self, text: str, language: str) -> list[PiiFinding]:
        analyzer = get_analyzer()
        memory = analyzer.nlp_engine.analysis_memory[language]
        with memory.use(len(text)):
            return [
                PiiFinding(
                    entity_type=r.entity_type,
                    start=r.start,
                    end=r.end,
                    score=round(r.score, 3),
                    text=text[r.start : r.end],
                )
                for r in analyzer.analyze(text=text, language=language)
            ]
