from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest

from app.engines.base import PiiFinding
from app.engines.gcp_dlp_engine import GcpDlpEngine
from app.main import AnalyzeRequest, app


@pytest.mark.parametrize("separator", [" ", "   ", " \n", "\r\n", "\t", " · ", ""])
def test_presidio_preserves_every_separator_outside_the_detected_ranges(api, monkeypatch, separator):
    from presidio_analyzer import RecognizerResult

    text = f"🙂 Mia{separator}Mia!"
    starts = [2, 5 + len(separator)]
    analyzer = MagicMock()
    analyzer.analyze.return_value = [
        RecognizerResult("PERSON", start, start + 3, 0.9) for start in reversed(starts)
    ]
    monkeypatch.setattr("app.engines.presidio_engine.get_analyzer", lambda: analyzer)
    result = api.post("/v1/anonymize", json={"text": text})
    assert result.status_code == 200
    assert result.json()["span_count"] == 2
    assert result.json()["anonymized_text"] == f"🙂 <PERSON>{separator}<PERSON>!"
    analyzer.analyze.assert_called_once_with(text=text, language="en")
    analyzer.nlp_engine.analysis_memory["en"].use.assert_called_once_with(len(text))


def test_one_placeholder_per_span_regardless_of_adapter_mask(api, monkeypatch):
    engine = Mock()
    engine.info.return_value = SimpleNamespace(status="ready", languages=["en"])
    findings = [
        PiiFinding("NAME", 8, 11, 0.7, "Mia"),
        PiiFinding("SHORT", 2, 4, 1, "Mi"),
        PiiFinding("LOW", 2, 5, 0.6, "Mia"),
        PiiFinding("NAME", 2, 5, 0.9, "Mia"),
        PiiFinding("OVERLAP", 4, 6, 1, "a!"),
    ]
    engine.analyze.return_value = findings
    engine.anonymize.return_value = ("🙂 <NAME>, Mia", findings)
    monkeypatch.setattr("app.main.get_engine", lambda name: engine)
    response = api.post("/v1/anonymize", json={"text": "🙂 Mia!, Mia"})
    assert response.status_code == 200
    assert response.json()["span_count"] == 2
    assert response.json()["anonymized_text"] == "🙂 <NAME>, <NAME>"
    assert len(response.json()["findings"]) == 5
    engine.anonymize.assert_not_called()


def stub_findings(monkeypatch, findings):
    engine = Mock()
    engine.info.return_value = SimpleNamespace(status="ready", languages=["en"])
    engine.analyze.return_value = findings
    monkeypatch.setattr("app.main.get_engine", lambda name: engine)
    return engine


def test_overlaps_and_adjacent_findings_keep_the_original_offsets(api, monkeypatch):
    text = "a1234567b"
    findings = [
        PiiFinding("B", 3, 7, 1, "3456"),
        PiiFinding("A", 1, 5, 1, "1234"),
        PiiFinding("C", 7, 8, 1, "7"),
        PiiFinding("D", 1, 2, 1, "1"),
    ]
    engine = stub_findings(monkeypatch, findings)
    assert api.post("/v1/anonymize", json={"text": text}).json()["anonymized_text"] == "a<A><C>b"
    engine.analyze.return_value = []
    assert api.post("/v1/anonymize", json={"text": text}).json()["anonymized_text"] == text


@pytest.mark.parametrize(("start", "end"), [(-1, 3), (2, 2), (3, 2), (0, 9)])
def test_bad_offsets_stop_masking(api, monkeypatch, start, end):
    stub_findings(monkeypatch, [PiiFinding("NAME", start, end, 1, "abc"[start:end])])
    response = api.post("/v1/anonymize", json={"text": "abc"})
    assert response.status_code == 502


def test_google_masks_repeated_unicode_findings_without_quotes(api, monkeypatch):
    engine = GcpDlpEngine()
    client = Mock()
    monkeypatch.setattr(engine, "_client", lambda: client)
    monkeypatch.setenv("GCP_PROJECT_ID", "test")
    result = client.inspect_content.return_value.result
    result.findings_truncated = False
    result.findings = [
        SimpleNamespace(
            info_type=SimpleNamespace(name="NAME"), likelihood=5,
            location=SimpleNamespace(codepoint_range=SimpleNamespace(start=i, end=i + 3)),
        ) for i in (2, 6)
    ]
    monkeypatch.setattr(engine, "info", lambda: SimpleNamespace(status="ready", languages=["de"]))
    monkeypatch.setattr("app.main.get_engine", lambda name: engine)
    req = {"engine": "gcp-dlp", "language": "de", "text": "🙂 Žoë Žoë"}
    assert api.post("/v1/anonymize", json=req).json()["anonymized_text"] == "🙂 <NAME> <NAME>"
    result.findings_truncated = True
    with pytest.raises(ValueError, match="unvollständig"):
        engine.analyze("🙂 Žoë Žoë", "de")


def test_language_support_matches_inventory(api):
    assert api.get("/v1/engines").status_code == 200
    response = api.post("/v1/analyze", json={"text": "Test", "engine": "scrubadub", "language": "de"})
    assert response.status_code == 422
    assert response.json()["detail"]["error"]["code"] == "unsupported_language"


def test_scrubadub_masks_email(api):
    response = api.post("/v1/anonymize", json={"text": "Email max@example.com", "engine": "scrubadub"})
    assert response.status_code == 200
    assert "max@example.com" not in response.json()["anonymized_text"]
    assert response.json()["span_count"] == 1


@pytest.mark.parametrize("endpoint", ["analyze", "anonymize"])
def test_counts_overlapping_hits_once_and_preserves_every_detection(api, monkeypatch, endpoint):
    findings = [
        PiiFinding("C", 5, 8, 0.6, "567"),
        PiiFinding("A", 0, 6, 0.9, "012345"),
        PiiFinding("B", 0, 4, 0.5, "0123"),
        PiiFinding("D", 8, 10, 0.9, "89"),
    ]
    stub_findings(monkeypatch, findings)
    result = api.post(f"/v1/{endpoint}", json={"text": "0123456789"}).json()
    assert result["span_count"] == 2
    assert len(result["findings"]) == 4
    if endpoint == "anonymize":
        assert result["anonymized_text"] == "<A><D>"
    else:
        assert "anonymized_text" not in result


def test_blank_and_oversized_input_is_rejected_before_processing(api):
    for text in ("  \n ", "a" * 100_001):
        response = api.post("/v1/anonymize", json={"text": text})
        assert response.status_code == 422
        assert set(response.json()["detail"][0]) == {"type", "loc", "msg"}


@pytest.mark.parametrize("finding", [
    PiiFinding("NAME", 0, 7, .9, "Name"),
    PiiFinding("NAME", 0, 2, .9, "Name"),
    PiiFinding("NAME", 0, 4, 1.1, "Name"),
    PiiFinding("NAME", 0, 4, True, "Name"),
    PiiFinding("NAME", False, 4, .9, "Name"),
    PiiFinding(" ", 0, 4, .9, "Name"),
])
def test_inconsistent_engine_results_do_not_become_successful_masks(api, monkeypatch, finding):
    stub_findings(monkeypatch, [finding])
    response = api.post("/v1/anonymize", json={"text": "Name"})
    assert response.status_code == 502
    assert response.json()["detail"]["error"]["code"] == "engine_error"
    assert "Name" not in response.text


def test_mask_equal_to_the_original_is_not_reported_as_success(api, monkeypatch):
    stub_findings(monkeypatch, [PiiFinding("NAME", 0, 6, 1, "<NAME>")])
    result = api.post("/v1/anonymize", json={"text": "<NAME>"})
    assert result.status_code == 502


def test_bad_analyzer_offsets_do_not_expose_unrelated_values(api, monkeypatch):
    stub_findings(monkeypatch, [PiiFinding("PERSON", 1, 4, 1, "Fremder Text")])
    response = api.post("/v1/analyze", json={"text": "🙂ABC"})
    assert response.status_code == 502
    assert "Fremder Text" not in response.text


def test_invalid_selectors_do_not_silently_run_the_default_engine(api, monkeypatch):
    check = Mock()
    monkeypatch.setattr("app.main.get_engine", check)
    for extra in ({"langauge": "de"}, {"engnie": "presidio"}, {"language": "  "}):
        result = api.post("/v1/analyze", json={"text": "Beispiel", **extra})
        assert result.status_code == 422
        assert "Beispiel" not in result.text
    check.assert_not_called()


def test_aws_offsets_mask_repeated_unicode_locations_and_reject_invalid_scores(api, monkeypatch):
    import sys
    from app.engines import aws_comprehend_engine as adapter

    monkeypatch.setattr(adapter, "_INSTALLED", True)
    for key in ("AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.setenv(key, "example")
    boto = Mock()
    monkeypatch.setitem(sys.modules, "boto3", boto)
    detect = boto.client.return_value.detect_pii_entities
    body = {"text": "☎ Mia, Mia", "language": "en", "engine": "aws-comprehend"}
    entity = {"Type": "NAME", "BeginOffset": 7, "EndOffset": 10, "Score": 0.961}
    detect.return_value = {"Entities": [entity]}
    response = api.post("/v1/anonymize", json=body)
    detect.assert_called_once_with(Text=body["text"], LanguageCode="en")
    assert response.json()["anonymized_text"] == "☎ Mia, <NAME>"
    assert response.json()["findings"][0]["score"] == 0.961
    for value in (True, "1", 1.0001, -0.0001):
        detect.return_value = {"Entities": [{**entity, "Score": value}]}
        result = api.post("/v1/anonymize", json=body)
        assert result.status_code == 502
        assert "Mia" not in result.text
    for entities in ({}, "", [{"Type": "NAME", "BeginOffset": True, "EndOffset": 3, "Score": 0.9}]):
        detect.return_value = {"Entities": entities}
        assert api.post("/v1/analyze", json=body).status_code == 502


def test_presidio_languages_match_the_loaded_model_selection(monkeypatch):
    from app.engine import get_languages

    monkeypatch.setenv("PII_LANGUAGES", "de, de, en, ")
    assert get_languages() == ["de", "en"]
    for raw in (" ", ",", "en,it"):
        monkeypatch.setenv("PII_LANGUAGES", raw)
        with pytest.raises(ValueError):
            get_languages()


def test_google_requires_a_project_and_readable_credentials_file(monkeypatch, tmp_path):
    from app.engines import gcp_dlp_engine as adapter

    monkeypatch.setattr(adapter, "_INSTALLED", True)
    engine = GcpDlpEngine()
    file = tmp_path / "example.json"
    monkeypatch.setenv("GCP_PROJECT_ID", "test")
    for path in (str(file), str(tmp_path), " ", ""):
        monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", path)
        assert engine.info().status == "not_configured"
    file.write_text("{}")
    monkeypatch.setenv("GOOGLE_APPLICATION_CREDENTIALS", str(file))
    assert engine.info().status == "ready"
    monkeypatch.setenv("GCP_PROJECT_ID", " ")
    assert engine.info().status == "not_configured"


def test_invalid_google_findings_are_not_coerced_to_valid_offsets_or_scores(monkeypatch):
    engine = GcpDlpEngine()
    client = Mock()
    monkeypatch.setattr(engine, "_client", lambda: client)
    monkeypatch.setenv("GCP_PROJECT_ID", "test")
    result = client.inspect_content.return_value.result
    result.findings_truncated = False
    for findings in ("", {}, b""):
        result.findings = findings
        with pytest.raises(ValueError):
            engine.analyze("🙂 Mia", "de")
    for start, end, likelihood in ((2, 5, 6), (2, 5, True), (2.9, 5, 5), (True, 5, 5), (2, "5", 5)):
        result.findings = [
            SimpleNamespace(
                info_type=SimpleNamespace(name="NAME"), likelihood=likelihood,
                location=SimpleNamespace(codepoint_range=SimpleNamespace(start=start, end=end)),
            )
        ]
        with pytest.raises(ValueError):
            engine.analyze("🙂 Mia", "de")


@pytest.mark.parametrize("endpoint", ["analyze", "anonymize"])
def test_missing_result_lists_are_not_reported_as_empty_results(api, monkeypatch, endpoint):
    engine = stub_findings(monkeypatch, [])
    for invalid in ("", {}, None):
        engine.analyze.return_value = invalid
        response = api.post(f"/v1/{endpoint}", json={"text": "Mia"})
        assert response.status_code == 502
        assert "Mia" not in response.text


def test_repeated_scrubadub_checks_do_not_share_user_text(api):
    from concurrent.futures import ThreadPoolExecutor
    inputs = [f"Email user{i}@example.org" for i in range(120)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda text: api.post("/v1/anonymize", json={
            "text": text, "engine": "scrubadub",
        }), inputs))
    for text, response in zip(inputs, results, strict=True):
        data = response.json()
        assert data["anonymized_text"] == "Email <EMAIL>"
        assert [f["text"] for f in data["findings"]] == [text[6:]]


@pytest.mark.parametrize(("engine", "other_engine"), [("presidio", "scrubadub"), ("scrubadub", "presidio")])
def test_large_analyses_queue_without_holding_up_short_or_other_checks(monkeypatch, engine, other_engine):
    import asyncio

    from app import main

    async def concurrent_requests():
        request = SimpleNamespace(app=app)
        started = asyncio.Event()
        release = asyncio.Event()
        calls = []

        async def threadpool(_function, req, *, mask):
            calls.append((req.text[0], mask))
            if req.text[0] == "a":
                started.set()
                await release.wait()
                raise RuntimeError("Fehler im ersten Auftrag")
            return req.text[0]

        monkeypatch.setattr(main, "get_analyzer", Mock())
        monkeypatch.setattr(main, "run_in_threadpool", threadpool)
        async with main.lifespan(app):
            first = asyncio.create_task(main.analyze(AnalyzeRequest(text="a" * 40_000, engine=engine), request))
            await started.wait()
            second = asyncio.create_task(main.anonymize(AnalyzeRequest(text="b" * 40_000, engine=engine), request))
            await asyncio.sleep(0)
            assert not second.done()
            assert await main.analyze(AnalyzeRequest(text="kurz", engine=engine), request) == "k"
            other = AnalyzeRequest(text="c" * 40_000, engine=other_engine)
            assert await main.anonymize(other, request) == "c"
            assert calls == [("a", False), ("k", False), ("c", True)]
            release.set()
            with pytest.raises(RuntimeError):
                await first
            assert await second == "b"

    asyncio.run(asyncio.wait_for(concurrent_requests(), timeout=5))


@pytest.mark.parametrize("size", [511, 512, 4096])
def test_presidio_endpoints_share_capacity_and_release_it_on_cancellation(monkeypatch, size):
    import asyncio

    from app import main

    async def concurrent_requests():
        request = SimpleNamespace(app=app)
        started = asyncio.Queue()
        release = asyncio.Event()

        async def threadpool(_function, req, *, mask):
            if len(req.text) == size:
                started.put_nowait((req.text[0], mask))
                await release.wait()
            return req.text[0]

        def check(name, mask=False):
            req = AnalyzeRequest(text=name * size)
            endpoint = main.anonymize if mask else main.analyze
            return asyncio.create_task(endpoint(req, request))

        monkeypatch.setattr(main, "get_analyzer", Mock())
        monkeypatch.setattr(main, "run_in_threadpool", threadpool)
        async with main.lifespan(app):
            first, second = check("a"), check("b", mask=True)
            assert await started.get() == ("a", False)
            assert await started.get() == ("b", True)
            waiting, last = check("c", mask=True), check("d")
            await asyncio.sleep(0)
            assert started.empty()
            # Ein kurzer Text wartet nicht hinter längeren Aufträgen.
            if size >= 512:
                assert await main.analyze(AnalyzeRequest(text="kurz"), request) == "k"
            waiting.cancel()
            first.cancel()
            for task in (waiting, first):
                with pytest.raises(asyncio.CancelledError):
                    await task
            assert await started.get() == ("d", False)
            assert started.empty()
            release.set()
            assert await asyncio.gather(second, last) == ["b", "d"]

    asyncio.run(asyncio.wait_for(concurrent_requests(), timeout=5))
