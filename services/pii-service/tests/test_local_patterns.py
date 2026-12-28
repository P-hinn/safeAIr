"""Presidio darf nach einem Abbruch keine Teilprüfung als vollständig melden."""

import re
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest
from presidio_analyzer import Pattern, PatternRecognizer, pattern_recognizer
from presidio_analyzer.predefined_recognizers import UrlRecognizer

from app.local_patterns import prepare_patterns


def test_timeout_stops_the_entire_check(api, monkeypatch):
    pattern = Pattern("Beispiel", "Beispiel", 1)
    recognizer = PatternRecognizer("NAME", patterns=[pattern])
    prepare_patterns([recognizer])
    monkeypatch.setattr(pattern_recognizer, "REGEX_TIMEOUT_SECONDS", 0)
    analyzer = MagicMock()
    analyzer.analyze.side_effect = lambda text, language: recognizer.analyze(text, entities=["NAME"])
    monkeypatch.setattr("app.engines.presidio_engine.get_analyzer", lambda: analyzer)
    response = api.post("/v1/anonymize", json={"text": "Beispiel Vorname"})
    assert response.status_code == 502
    assert response.json()["detail"]["error"]["code"] == "engine_error"
    assert "Vorname" not in response.text
    analyzer.analyze.assert_called_once_with(text="Beispiel Vorname", language="en")
    # Andere Instanzen und ein späterer Auftrag sind vom Abbruch unabhängig.
    assert recognizer.patterns[0] is not pattern
    assert pattern.compiled_regex is None
    monkeypatch.setattr(pattern_recognizer, "REGEX_TIMEOUT_SECONDS", 60)
    assert api.post("/v1/anonymize", json={"text": "Beispiel Vorname"}).json()["anonymized_text"] == "<NAME> Vorname"


def test_timeout_while_iterating_does_not_return_only_the_first_match(monkeypatch):
    def incomplete(text, timeout):
        yield re.search("Name", text)
        raise TimeoutError

    recognizer = PatternRecognizer("NAME", patterns=[Pattern("Beispiel", "Name", 1)])
    partial = SimpleNamespace(finditer=incomplete)
    monkeypatch.setattr("app.local_patterns.regex", SimpleNamespace(compile=Mock(return_value=partial)))
    prepare_patterns([recognizer])
    with pytest.raises(RuntimeError, match="vollständig"):
        recognizer.analyze("Name und Name", entities=["NAME"])


def test_all_presidio_url_suffixes_keep_the_same_matches():
    baseline = UrlRecognizer()
    optimized = UrlRecognizer()
    prepare_patterns([optimized])
    # Auch ein Paketwechsel mit neuen Domainendungen wird hier mitgeprüft.
    suffixes = UrlRecognizer.BASE_URL_REGEX.split("{1,253}[.](?:")[1].split(")(?:/")[0].split("|")
    assert len(suffixes) > 500

    def matches(recognizer, text):
        return [(item.start, item.end, item.score) for item in recognizer.analyze(text, entities=["URL"])]

    domains = []
    for suffix in suffixes:
        assert re.fullmatch(r"\(\?:[a-z][a-z0-9-]*\)", suffix)
        domains.append("example." + suffix[3:-1])
    for start in range(0, len(domains), 40):
        text = " ".join(domains[start:start + 40])
        assert matches(optimized, text) == matches(baseline, text)
    for text in (
        "https://Example.DE / example.org/beratung 14.12.2026",
        '... "www2.example.org" und mein@example.com. ...',
        "Köln | 'https://a.b.c.net/Test' | www.example.eu/Seite",
    ):
        assert matches(optimized, text) == matches(baseline, text)


def test_url_after_long_table_of_contents_leaders_is_found(monkeypatch):
    recognizer = UrlRecognizer()
    prepare_patterns([recognizer])
    text = ("Kapitel" + "." * 200 + " 42\n") * 300 + "Webseite example.org/beratung"
    monkeypatch.setattr(pattern_recognizer, "REGEX_TIMEOUT_SECONDS", 4)
    results = recognizer.analyze(text, entities=["URL"])
    assert [text[item.start:item.end] for item in results] == ["example.org/beratung"]
