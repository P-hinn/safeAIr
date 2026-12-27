from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.engines.base import PiiFinding, mask_by_findings
from app.engines.gcp_dlp_engine import GcpDlpEngine
from app.main import app


def test_overlaps_and_adjacent_findings_keep_the_original_offsets():
    text = "a1234567b"
    findings = [
        PiiFinding("B", 3, 7, 1, "3456"),
        PiiFinding("A", 1, 5, 1, "1234"),
        PiiFinding("C", 7, 8, 1, "7"),
        PiiFinding("D", 1, 2, 1, "1"),
    ]
    assert mask_by_findings(text, findings) == "a<A><C>b"
    assert mask_by_findings(text, []) == text


@pytest.mark.parametrize(("start", "end"), [(-1, 3), (2, 2), (3, 2), (0, 9)])
def test_bad_offsets_stop_masking(start, end):
    with pytest.raises(ValueError):
        mask_by_findings("abc", [PiiFinding("NAME", start, end, 1, "")])


def test_google_masks_repeated_unicode_findings_without_quotes(monkeypatch):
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
    assert engine.anonymize("🙂 Žoë Žoë", "de")[0] == "🙂 <NAME> <NAME>"
    result.findings_truncated = True
    with pytest.raises(ValueError, match="unvollständig"):
        engine.anonymize("🙂 Žoë Žoë", "de")


def test_language_support_matches_inventory():
    client = TestClient(app)
    assert client.get("/v1/engines").status_code == 200
    response = client.post("/v1/analyze", json={"text": "Test", "engine": "scrubadub", "language": "de"})
    assert response.status_code == 422
    assert response.json()["detail"]["error"]["code"] == "unsupported_language"


def test_scrubadub_masks_email():
    response = TestClient(app).post("/v1/anonymize", json={"text": "Email max@example.com", "engine": "scrubadub"})
    assert response.status_code == 200
    assert "max@example.com" not in response.json()["anonymized_text"]
    assert response.json()["span_count"] == 1


@pytest.mark.parametrize("endpoint", ["analyze", "anonymize"])
def test_counts_overlapping_hits_once_and_preserves_every_detection(monkeypatch, endpoint):
    findings = [
        PiiFinding("C", 5, 8, 0.6, "567"),
        PiiFinding("A", 0, 6, 0.9, "012345"),
        PiiFinding("B", 0, 4, 0.5, "0123"),
        PiiFinding("D", 8, 10, 0.9, "89"),
    ]
    engine = Mock()
    engine.info.return_value = SimpleNamespace(status="ready", languages=["en"])
    engine.analyze.return_value = findings
    engine.anonymize.return_value = ("<A><D>", findings)
    monkeypatch.setattr("app.main.get_engine", lambda name: engine)
    result = TestClient(app).post(f"/v1/{endpoint}", json={"text": "0123456789"}).json()
    assert result["span_count"] == 2
    assert len(result["findings"]) == 4



def test_blank_and_oversized_input_is_rejected_before_processing():
    client = TestClient(app)
    for text in ("  \n ", "a" * 100_001):
        assert client.post("/v1/anonymize", json={"text": text}).status_code == 422
