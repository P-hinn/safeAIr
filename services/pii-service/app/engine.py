"""Presidio-Analyzer mit Mehrsprachigkeit (en/de)."""

import os
from bisect import bisect_right
from copy import copy
from functools import lru_cache

from presidio_analyzer import AnalyzerEngine
from presidio_analyzer.context_aware_enhancers import LemmaContextAwareEnhancer
from presidio_analyzer.nlp_engine import NlpEngineProvider

from .local_nlp import LocalSpacyEngine
from .local_patterns import prepare_patterns

SPACY_MODELS = {
    "en": "en_core_web_sm",
    "de": "de_core_news_sm",
}


class IndexedLemmaContext(LemmaContextAwareEnhancer):
    """Presidios Kontextbewertung mit schneller Suche in langen Texten."""

    @staticmethod
    def _find_index_of_match_token(word: str, start: int, tokens, tokens_indices: list[int]) -> int:
        # spaCy liefert die Wortanfänge sortiert. Bei Lücken oder fehlenden
        # Treffern bleibt Presidios Verhalten einschließlich Fehlern erhalten.
        index = bisect_right(tokens_indices, start) - 1
        if index >= 0 and start < tokens_indices[index] + len(tokens[index]):
            return index
        return LemmaContextAwareEnhancer._find_index_of_match_token(word, start, tokens, tokens_indices)

    def enhance_using_context(self, text, raw_results, nlp_artifacts, recognizers, context=None):
        if raw_results and nlp_artifacts is not None:
            # Die Basisklasse prüft für jedes Nachbarwort die Mitgliedschaft.
            # Nur die lokale Kopie erhält den Index, der Analyzer ist geteilt.
            nlp_artifacts = copy(nlp_artifacts)
            nlp_artifacts.keywords = frozenset(nlp_artifacts.keywords)
        return super().enhance_using_context(text, raw_results, nlp_artifacts, recognizers, context)


def get_languages() -> list[str]:
    raw = os.environ.get("PII_LANGUAGES", "en,de")
    langs = list(dict.fromkeys(lang.strip() for lang in raw.split(",") if lang.strip()))
    if not langs:
        raise ValueError("PII_LANGUAGES muss mindestens eine Sprache enthalten.")
    unknown = [lang for lang in langs if lang not in SPACY_MODELS]
    if unknown:
        raise ValueError(f"Nicht unterstützte Sprachen: {unknown}. Unterstützt: {list(SPACY_MODELS)}")
    return langs


@lru_cache(maxsize=1)
def get_analyzer() -> AnalyzerEngine:
    languages = get_languages()
    provider = NlpEngineProvider(
        nlp_engines=(LocalSpacyEngine,),
        nlp_configuration={
            "nlp_engine_name": "spacy",
            "models": [
                {"lang_code": lang, "model_name": SPACY_MODELS[lang]} for lang in languages
            ],
        }
    )
    analyzer = AnalyzerEngine(
        nlp_engine=provider.create_engine(),
        supported_languages=languages,
        context_aware_enhancer=IndexedLemmaContext(),
    )
    prepare_patterns(analyzer.registry.recognizers)
    return analyzer
