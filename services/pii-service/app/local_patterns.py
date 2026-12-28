"""Die lokalen Presidio-Regeln müssen einen Text vollständig prüfen."""

from copy import copy
from dataclasses import dataclass

import regex
from presidio_analyzer import PatternRecognizer
from presidio_analyzer.predefined_recognizers import UrlRecognizer


@dataclass(frozen=True)
class _CompleteMatches:
    compiled: regex.Pattern

    def finditer(self, text: str, *, timeout: float):
        # Presidio fängt TimeoutError ab und liefert dann die bisherigen Treffer.
        # Ein Abbruch kann auch erst während der Iteration auftreten.
        try:
            yield from self.compiled.finditer(text, timeout=timeout)
        except TimeoutError as error:
            raise RuntimeError("PII-Muster konnte nicht vollständig geprüft werden.") from error


def prepare_patterns(recognizers) -> None:
    for recognizer in recognizers:
        if not isinstance(recognizer, PatternRecognizer):
            continue
        flags = recognizer.global_regex_flags
        # Sprachvarianten teilen sich ursprünglich dieselben Pattern-Objekte.
        recognizer.patterns = [copy(pattern) for pattern in recognizer.patterns]
        for pattern in recognizer.patterns:
            expression = pattern.regex
            if isinstance(recognizer, UrlRecognizer):
                # Sämtliche Domainendungen der mitgelieferten Liste beginnen mit
                # einem Buchstaben. Bei Füllpunkten z. B. in Inhaltsverzeichnissen
                # erspart diese Vorprüfung die ganze Liste für jeden einzelnen Punkt.
                expression = expression.replace("{1,253}[.]", "{1,253}[.](?=[a-z])", 1)
            pattern.compiled_regex = _CompleteMatches(regex.compile(expression, flags=flags))
            pattern.compiled_with_flags = flags
