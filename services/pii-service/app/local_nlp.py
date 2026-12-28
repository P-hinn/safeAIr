"""Speicherbedarf der lokalen spaCy-Modelle bei langen Texten begrenzen."""

import re
from contextlib import ExitStack, contextmanager
from itertools import accumulate
from threading import Condition

from presidio_analyzer.nlp_engine import SpacyNlpEngine
from spacy.lang.char_classes import ICONS
from spacy.tokens import Doc
from thinc.api import Model

WINDOW = 4096
_SYMBOL_THRESHOLD = 512
_LONG_TOKEN = re.compile(rf"(?<!\S)\S{{{_SYMBOL_THRESHOLD},}}")
_SYMBOL_BLOCK = re.compile(rf"[{ICONS}!?_*#]+")


class AnalysisMemory:
    """Gleichzeitige Prüfungen derselben Sprache teilen eine spaCy-Speicherzone."""

    def __init__(self, nlp, limit: int = 200_000):
        self.nlp = nlp
        self.limit = limit
        self._zone = ExitStack()
        self._condition = Condition()
        self._active = self._characters = 0

    @contextmanager
    def use(self, length: int):
        # Speicherzonen dürfen sich nicht verschachteln. Auch bei anhaltender
        # Last die Gruppe schließen, bevor weitere Texte hinzukommen.
        with self._condition:
            self._condition.wait_for(lambda: not self._active or self._characters + length <= self.limit)
            if not self._active:
                self._zone.enter_context(self.nlp.memory_zone())
            self._active += 1
            self._characters += length
        try:
            yield
        finally:
            # Erst freigeben, wenn kein Erkenner mehr auf Tokens zugreift.
            with self._condition:
                self._active -= 1
                if not self._active:
                    try:
                        self._zone.close()
                        # Der englische Lemmatizer hält einen eigenen Python-Cache.
                        if self.nlp.has_pipe("lemmatizer"):
                            cache = getattr(self.nlp.get_pipe("lemmatizer"), "cache", None)
                            if cache is not None:
                                cache.clear()
                    finally:
                        self._characters = 0
                        self._condition.notify_all()


def _symbol_interiors(nlp, text: str):
    """Nur die eindeutig einzeln abgetrennten Zeichen am Wortrand auslagern."""
    for token in _LONG_TOKEN.finditer(text):
        word = token.group()
        start, end = token.span()
        prefix = _SYMBOL_BLOCK.match(word)
        left = prefix.end() if prefix else 0
        if left == len(word):
            yield start + 1, end - 1
            continue
        suffix = _SYMBOL_BLOCK.match(word[::-1])
        right = suffix.end() if suffix else 0
        if max(left, right) < _SYMBOL_THRESHOLD:
            continue

        # spaCy löst Präfix und Suffix paarweise ab. Am Wort belassen wir
        # jede mögliche Ausnahme (z. B. °C.) und für jedes Zeichen der
        # Gegenseite ein Symbol. Gleich lange Ränder lassen sich paarweise kürzen.
        margin = 1 + max(map(len, nlp.tokenizer.rules), default=1)
        paired = max(0, min(left, right) - margin)
        for_left = max(paired, left - (len(word) - left - paired) - margin)
        for_right = max(paired, right - (len(word) - right - paired) - margin)
        if for_left:
            yield start + 1, start + 1 + for_left
        if for_right:
            yield end - 1 - for_right, end - 1


def _make_doc(nlp, text: str) -> Doc:
    # Die Randzeichen bleiben beim Tokenizer, damit Leerzeichen, Ausnahmen
    # und Zeilenumbrüche genauso behandelt werden wie im ganzen Text.
    parts = []
    start = 0
    for left, right in _symbol_interiors(nlp, text):
        parts.append(nlp.make_doc(text[start:left]))
        symbols = text[left:right]
        parts.append(Doc(nlp.vocab, words=list(symbols), spaces=[False] * len(symbols)))
        start = right
    if not parts:
        return nlp.make_doc(text)
    parts.append(nlp.make_doc(text[start:]))
    doc = Doc.from_docs(parts, ensure_whitespace=False)
    doc[0].is_sent_start = parts[0][0].is_sent_start
    for boundary in accumulate(map(len, parts[:-1])):
        doc[boundary].is_sent_start = None
    return doc


def _encode(model, inputs, is_train):
    encode = model.layers[0]
    if is_train or len(inputs) != 1 or len(inputs[0]) <= WINDOW:
        return encode(inputs, is_train=is_train)

    # Nur die Vektoren in Teilstücken berechnen. Die Überlappung entspricht dem
    # gesamten Kontext aller Faltungsschichten, auch mitten in einem Namen.
    tokens = inputs[0]
    context = encode.attrs["pad"]
    encoded = model.ops.alloc2f(len(tokens), encode.get_dim("nO"))
    for start in range(0, len(tokens), WINDOW):
        left = max(0, start - context)
        end = min(start + WINDOW, len(tokens))
        window = encode.predict([tokens[left:end + context]])[0]
        encoded[start:end] = window[start - left:end - left]
    return [encoded], None


def _limit_vectors(nlp):
    for name in ("tok2vec", "ner"):
        spec = nlp.config["components"].get(name, {}).get("model", {})
        if name == "ner":
            spec = spec.get("tok2vec", {})
        if spec.get("encode", {}).get("@architectures") != "spacy.MaxoutWindowEncoder.v2":
            continue
        component = nlp.get_pipe(name).model
        encoders = [node.get_ref("encode") for node in component.walk() if node.has_ref("encode")]
        if len(encoders) != 1 or "pad" not in encoders[0].attrs:
            continue
        encode = encoders[0]
        wrapped = Model("bounded_encoding", _encode, layers=[encode], dims={"nO": encode.get_dim("nO")})
        component.replace_node(encode, wrapped)


class LocalSpacyEngine(SpacyNlpEngine):
    def load(self) -> None:
        super().load()
        self.analysis_memory = {}
        for language in self.get_supported_languages():
            nlp = self.get_nlp(language)
            _limit_vectors(nlp)
            self.analysis_memory[language] = AnalysisMemory(nlp)

    def process_text(self, text: str, language: str):
        if len(text) < _SYMBOL_THRESHOLD:
            return super().process_text(text, language)
        nlp = self.get_nlp(language)
        doc = _make_doc(nlp, text)
        german = (
            language == "de" and len(doc) > WINDOW
            and nlp.meta["name"] == "core_news_sm" and nlp.meta["version"] == "3.8.0"
        )
        for name, pipe in nlp.pipeline:
            if german and name == "parser" and pipe.cfg.get("learn_tokens") is False and pipe.cfg.get("beam_width") == 1:
                # Die Satzgrenzen werden für die Entitäten benötigt. Der deutsche
                # PII-Adapter verwendet die nachträglich korrigierten syntaktischen
                # Beziehungen nicht. Diese können bei Listen quadratisch teuer sein.
                states = pipe.predict([doc])
                pipe.moves.set_annotations(states[0], doc)
                del states
            elif german and name == "lemmatizer":
                # Der EditTreeLemmatizer wertet die fertigen Tokenvektoren
                # unabhängig aus. Er braucht nur die Scores des aktuellen Teils.
                for start in range(0, len(doc), WINDOW):
                    span = doc[start:start + WINDOW]
                    pipe.set_annotations([span], pipe.predict([span]))
            else:
                doc = pipe(doc)
        return self._doc_to_nlp_artifact(doc, language)
