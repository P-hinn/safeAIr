"""Die lokalen Encoder behalten den Kontext über alle Speicherfenster hinweg."""

from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
import pytest
from spacy.ml.models.tok2vec import MaxoutWindowEncoder
from thinc.api import Model

from app import local_nlp


@pytest.mark.parametrize(("width", "depth"), [(1, 4), (2, 3)])
def test_windowed_vectors_include_both_neighbors_at_every_boundary(monkeypatch, width, depth):
    rng = np.random.default_rng(42)
    monkeypatch.setattr(local_nlp, "WINDOW", 31)
    encode = MaxoutWindowEncoder(width=8, window_size=width, maxout_pieces=3, depth=depth)
    samples = [rng.random((size, 8), dtype=np.float32) for size in (1, 31, 32, 61, 62, 63, 317)]
    encode.initialize(X=[samples[-1]])
    model = Model("test", local_nlp._encode, layers=[encode])
    for sample in samples:
        expected = encode.predict([sample])[0]
        actual = model.predict([sample])[0]
        np.testing.assert_allclose(actual, expected, rtol=1e-5, atol=1e-6)


def test_unknown_vectorizers_are_left_alone():
    nlp = Mock()
    nlp.config = {"components": {
        "tok2vec": {"model": {"encode": {"@architectures": "DifferentEncoder"}}},
        "ner": {"model": {"tok2vec": {"encode": {"@architectures": "DifferentEncoder"}}}},
    }}
    local_nlp._limit_vectors(nlp)
    nlp.get_pipe.return_value.model.replace_node.assert_not_called()


def test_long_german_text_keeps_one_document_and_all_recognizers():
    text = "Mia, " * 5_000
    doc = ["Mia", ","] * 5_000
    parser = Mock(cfg={"learn_tokens": False, "beam_width": 1})
    state = object()
    parser.predict.return_value = [state]
    ner = Mock(return_value=doc)
    nlp = SimpleNamespace(
        make_doc=Mock(return_value=doc),
        pipeline=[("parser", parser), ("ner", ner)],
        meta={"name": "core_news_sm", "version": "3.8.0"},
    )
    engine = local_nlp.LocalSpacyEngine()
    with patch.object(engine, "get_nlp", return_value=nlp), patch.object(engine, "_doc_to_nlp_artifact") as convert:
        assert engine.process_text(text, "de") is convert.return_value
    nlp.make_doc.assert_called_once_with(text)
    parser.predict.assert_called_once_with([doc])
    parser.moves.set_annotations.assert_called_once_with(state, doc)
    ner.assert_called_once_with(doc)
    convert.assert_called_once_with(doc, "de")


def test_unrecognized_pipeline_keeps_its_own_parser():
    doc = ["x"] * 5000
    parser = Mock(return_value=doc, cfg={"learn_tokens": False, "beam_width": 1})
    nlp = SimpleNamespace(
        make_doc=Mock(return_value=doc),
        pipeline=[("parser", parser)],
        meta={"name": "another_model", "version": "3.8.0"},
    )
    engine = local_nlp.LocalSpacyEngine()
    with patch.object(engine, "get_nlp", return_value=nlp), patch.object(engine, "_doc_to_nlp_artifact"):
        engine.process_text("x " * len(doc), "de")
    parser.assert_called_once_with(doc)
    parser.predict.assert_not_called()


def test_missing_encoder_is_left_alone():
    nlp = Mock()
    nlp.config = {"components": {"tok2vec": {"model": {}}, "ner": {"model": {}}}}
    local_nlp._limit_vectors(nlp)
    nlp.get_pipe.return_value.model.replace_node.assert_not_called()


@pytest.mark.parametrize("language", ["de", "en"])
def test_symbol_blocks_preserve_tokenization_and_sentence_boundaries(language):
    import spacy

    nlp = spacy.blank(language)
    block = "🙂!?✅" * 142
    for text in (
        block, f"Anna  {block} und Ben.", f"{block}\n\t{block} \r\nKommentar: info@example.org",
        f"Hello! {block}test@example.org", f"example.org{block}", f"{block} {block} ",
        "Noch ein Test... test@example.org.", "..." * 210, "👍🏽" * 300,
    ):
        expected = nlp.make_doc(text)
        with patch.object(nlp, "make_doc", wraps=nlp.make_doc) as make_doc:
            actual = local_nlp._make_doc(nlp, text)
        if text == block:
            assert all(len(call.args[0]) < len(block) for call in make_doc.call_args_list)
        assert actual.text == text
        assert [(t.idx, t.text, t.norm_, t.is_sent_start) for t in actual] == [
            (t.idx, t.text, t.norm_, t.is_sent_start) for t in expected
        ]


@pytest.mark.parametrize("language", ["de", "en"])
def test_long_dividers_touching_text_keep_addresses_and_tokenizer_exceptions(language):
    import spacy

    nlp = spacy.blank(language)
    for text in (
        "_" * 540 + "test@example.org", "test@example.org" + "─" * 540,
        "Kontakt" + "✅" * 550 + "  Rückfrage\n" + "?" * 550 + "FAQ",
        "🙂" * 550 + "19°C." + "!" * 570, "°" * 540 + "F.",
        ":*" + "#" * 540, "Noch etwas\n" + "*" * 550 + " O.K.\r\n" + "_" * 560,
    ):
        expected = nlp.make_doc(text)
        with patch.object(nlp, "make_doc", wraps=nlp.make_doc) as make_doc:
            actual = local_nlp._make_doc(nlp, text)
        assert actual.text == text
        assert [(t.text, t.idx, t.norm_, t.is_sent_start) for t in actual] == [
            (t.text, t.idx, t.norm_, t.is_sent_start) for t in expected
        ]
        assert max(len(call.args[0]) for call in make_doc.call_args_list) < 512


def test_dividers_also_use_fast_tokenization_below_the_vector_window():
    import spacy

    text = "🙂" * 512
    nlp = spacy.blank("de")
    engine = local_nlp.LocalSpacyEngine()
    engine.nlp = {"de": nlp}
    with (
        patch.object(engine, "_doc_to_nlp_artifact", side_effect=lambda doc, language: doc),
        patch.object(nlp, "make_doc", wraps=nlp.make_doc) as make_doc,
    ):
        doc = engine.process_text(text, "de")
    assert doc.text == text and len(doc) == 512
    assert max(len(call.args[0]) for call in make_doc.call_args_list) < 512
