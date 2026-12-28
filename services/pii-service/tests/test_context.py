"""Vergleich mit der Kontextsuche der installierten Presidio-Version."""

from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from presidio_analyzer import AnalysisExplanation, RecognizerResult
from presidio_analyzer.context_aware_enhancers import LemmaContextAwareEnhancer

from app import engine


def test_token_positions_match_presidio_including_whitespace_and_unicode():
    tokens = ["📞", "Mai", "aus", "Köln", "🙂", "!", "andere"]
    starts = [0, 3, 7, 11, 15, 16, 20]
    old = LemmaContextAwareEnhancer()
    new = engine.IndexedLemmaContext()
    end = starts[-1] + len(tokens[-1])
    for start in range(end):
        assert new._find_index_of_match_token("x", start, tokens, starts) == old._find_index_of_match_token(
            "x", start, tokens, starts
        )
    for pos in (end, end + 1):
        with pytest.raises(ValueError):
            new._find_index_of_match_token("x", pos, tokens, starts)


def test_lookup_near_the_end_does_not_visit_all_preceding_tokens():
    class Tokens:
        reads = 0

        def __getitem__(self, pos):
            self.reads += 1
            if pos >= 20_000:
                raise IndexError
            return "ABC"

    tokens = Tokens()
    starts = list(range(0, 80_000, 4))
    assert engine.IndexedLemmaContext()._find_index_of_match_token("B", 79_997, tokens, starts) == 19_999
    assert tokens.reads <= 2


def test_scores_and_artifacts_unchanged_across_requests():
    context = engine.IndexedLemmaContext()
    original = LemmaContextAwareEnhancer()
    recognizer = SimpleNamespace(id="example", context=["kontakt"])
    example = RecognizerResult(
        "EMAIL_ADDRESS", 8, 24, .45, analysis_explanation=AnalysisExplanation("example", .45),
        recognition_metadata={RecognizerResult.RECOGNIZER_IDENTIFIER_KEY: "example"},
    )
    for first in ("Kontakt", "Anfrage", "Kontakt"):
        tokens = [first, "demo@example.org"]
        words = [token.lower() for token in tokens]
        artifacts = SimpleNamespace(tokens=tokens, tokens_indices=[0, 8], lemmas=tokens, keywords=words)
        args = (" ".join(tokens), [example], artifacts, [recognizer])
        expected = original.enhance_using_context(*args)
        actual = context.enhance_using_context(*args)
        assert actual[0].score == expected[0].score == (.8 if first == "Kontakt" else .45)
        assert artifacts.keywords is words
        assert artifacts.keywords == [first.lower(), "demo@example.org"]
        assert example.score == .45


def test_installed_analyzer_uses_the_index_for_local_models(monkeypatch):
    create = Mock()
    create.return_value.registry.recognizers = []
    monkeypatch.setenv("PII_LANGUAGES", "en,de")
    with patch.object(engine, "NlpEngineProvider"), patch.object(engine, "AnalyzerEngine", create):
        engine.get_analyzer.__wrapped__()
    assert isinstance(create.call_args.kwargs["context_aware_enhancer"], engine.IndexedLemmaContext)
