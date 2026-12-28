"""Das spaCy-Vokabular ist pro Sprache geteilt und überlebt einzelne Anfragen."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import patch

import pytest
import spacy

from app import local_nlp


def test_new_words_and_lemmas_leave_the_model_after_success_and_error():
    nlp = spacy.blank("en")
    lemmatizer = nlp.add_pipe("lemmatizer")
    nlp.make_doc("permanentword")
    memory = local_nlp.AnalysisMemory(nlp)
    for name in ("kennwortsuccess", "kennworterror"):
        assert name not in nlp.vocab.strings
        failed = name.endswith("error")
        try:
            with memory.use(len(name)):
                nlp.make_doc(name)
                lemmatizer.cache[(1, 2, 3)] = [name]
                assert name in nlp.vocab.strings and name in nlp.vocab
                if failed:
                    raise RuntimeError("Fehler in der Erkennung")
        except RuntimeError as error:
            assert failed and str(error) == "Fehler in der Erkennung"
        assert not nlp.vocab.in_memory_zone
        assert name not in nlp.vocab.strings and name not in nlp.vocab
        assert "permanentword" in nlp.vocab.strings
        assert not lemmatizer.cache


def test_parallel_checks_release_shared_memory_only_after_the_last_reader():
    nlp = spacy.blank("de")
    memory = local_nlp.AnalysisMemory(nlp)
    second_inside = Event()
    release = Event()

    def second():
        with memory.use(10):
            doc = nlp.make_doc("testzweiter")
            second_inside.set()
            assert release.wait(5)
            assert nlp.vocab.in_memory_zone and doc[0].text == "testzweiter"
            assert "testerster" in nlp.vocab.strings

    with patch.object(nlp, "memory_zone", wraps=nlp.memory_zone) as zone, ThreadPoolExecutor(1) as pool:
        try:
            with memory.use(10):
                nlp.make_doc("testerster")
                job = pool.submit(second)
                assert second_inside.wait(5)
            assert nlp.vocab.in_memory_zone
        finally:
            release.set()
        job.result(timeout=5)
        zone.assert_called_once()
    assert not nlp.vocab.in_memory_zone
    assert "testerster" not in nlp.vocab.strings
    assert "testzweiter" not in nlp.vocab.strings


def test_a_continuous_stream_starts_a_fresh_zone_when_the_batch_is_full():
    nlp = spacy.blank("en")
    memory = local_nlp.AnalysisMemory(nlp, limit=20)
    waiting = Event()

    def next_request():
        waiting.set()
        with memory.use(10):
            assert "alterwert" not in nlp.vocab.strings
            nlp.make_doc("neuerwert")

    with patch.object(nlp, "memory_zone", wraps=nlp.memory_zone) as zone, ThreadPoolExecutor(1) as pool:
        with pytest.raises(ValueError, match="Abbruch"):
            with memory.use(20):
                nlp.make_doc("alterwert")
                job = pool.submit(next_request)
                assert waiting.wait(5)
                assert not job.done()
                raise ValueError("Abbruch")
        job.result(timeout=5)
        assert zone.call_count == 2
    assert "neuerwert" not in nlp.vocab.strings
