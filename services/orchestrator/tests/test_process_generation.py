import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.process_generation import (
    DraftActivity,
    DraftFlow,
    DraftLane,
    InvalidDraftError,
    ProcessDraft,
    ProcessGenerationRequest,
    ProviderNotConfiguredError,
    _api_key,
    _extract_response_text,
    generate_process_draft,
    validate_graph,
)
from app.main import app


def valid_draft() -> ProcessDraft:
    return ProcessDraft(
        name="Rechnung prüfen",
        description="Vom Eingang bis zur verbuchten Rechnung.",
        owner="Finance",
        domain="Finance",
        landscape_layer="support",
        lanes=[DraftLane(id="Lane_Finance", name="Finance")],
        activities=[
            DraftActivity(id="Start_1", name="Eingang", bpmn_element_type="startEvent", lane_id="Lane_Finance"),
            DraftActivity(id="Task_1", name="Prüfen", bpmn_element_type="businessRuleTask", lane_id="Lane_Finance", execution_mode="rule_automated", automation_potential="full"),
            DraftActivity(id="End_1", name="Verbucht", bpmn_element_type="endEvent", lane_id="Lane_Finance"),
        ],
        flows=[
            DraftFlow(id="Flow_1", source="Start_1", target="Task_1"),
            DraftFlow(id="Flow_2", source="Task_1", target="End_1"),
        ],
        assumptions=[],
        warnings=[],
    )


def test_valid_graph_is_accepted():
    assert validate_graph(valid_draft()).name == "Rechnung prüfen"


def test_invalid_reference_is_rejected():
    draft = valid_draft()
    draft.flows[0].target = "Missing"
    with pytest.raises(InvalidDraftError, match="ungültigen Referenzen"):
        validate_graph(draft)


def test_missing_end_is_rejected():
    draft = valid_draft()
    draft.activities[-1].bpmn_element_type = "task"
    with pytest.raises(InvalidDraftError, match="Start- und ein Endereignis"):
        validate_graph(draft)


def test_unreachable_activity_is_rejected():
    draft = valid_draft()
    draft.activities.append(DraftActivity(id="Task_Orphan", name="Verwaist", bpmn_element_type="task", lane_id="Lane_Finance"))
    with pytest.raises(InvalidDraftError, match="Nicht vom Start erreichbar"):
        validate_graph(draft)


def test_exactly_one_repair_attempt_is_used():
    invalid = valid_draft()
    invalid.flows[0].target = "Missing"
    request = ProcessGenerationRequest(description="Eine Rechnung wird geprüft und anschließend im ERP verbucht.")
    mocked = AsyncMock(side_effect=[invalid, valid_draft()])
    with patch("app.process_generation._request_draft", mocked):
        result = asyncio.run(generate_process_draft(request))
    assert result.name == "Rechnung prüfen"
    assert mocked.await_count == 2


def test_missing_provider_key_has_stable_error(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    with pytest.raises(ProviderNotConfiguredError):
        _api_key()


def test_refusal_is_reported_as_invalid_draft():
    with pytest.raises(InvalidDraftError, match="nicht unterstützt"):
        _extract_response_text({"output": [{"content": [{"type": "refusal", "refusal": "Anfrage nicht unterstützt"}]}]})


def test_generate_endpoint_reports_missing_provider(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    response = TestClient(app).post("/v1/processes/generate", json={"description": "Eine Rechnung wird geprüft und anschließend im ERP verbucht."})
    assert response.status_code == 503
    assert response.json()["detail"]["error"]["code"] == "provider_not_configured"


def test_audio_endpoint_rejects_wrong_type():
    response = TestClient(app).post("/v1/audio/transcriptions", files={"audio": ("note.txt", b"text", "text/plain")})
    assert response.status_code == 422
    assert response.json()["detail"]["error"]["code"] == "invalid_audio_type"


def test_generate_endpoint_returns_mocked_valid_draft():
    with patch("app.main.generate_process_draft", AsyncMock(return_value=valid_draft())):
        response = TestClient(app).post("/v1/processes/generate", json={"description": "Eine Rechnung wird geprüft und anschließend im ERP verbucht."})
    assert response.status_code == 200
    assert response.json()["activities"][1]["execution_mode"] == "rule_automated"


def test_duplicate_ids_across_lanes_activities_and_flows():
    draft = valid_draft()
    draft.lanes.append(draft.lanes[0])
    with pytest.raises(InvalidDraftError, match="Lane-IDs"):
        validate_graph(draft)
    for element in (draft.lanes[0], draft.flows[0]):
        other = valid_draft()
        other.activities[1].id = element.id
        with pytest.raises(InvalidDraftError, match="gesamten BPMN"):
            validate_graph(other)


def test_malformed_provider_data_and_transport_errors_never_expose_response_text(monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "example")
    request = httpx.Request("POST", "https://provider.test/")
    description = {"description": "Rechnung prüfen und im ERP verbuchen."}
    client = TestClient(app)
    for payload, expected in [
        ({"output": None}, 502),
        ({"output": [{"content": [{"type": "output_text", "text": "nicht-weitergeben"}]}]}, 422),
        ({"output": [{"content": [{"type": "refusal", "refusal": "nicht-weitergeben"}]}]}, 422),
    ]:
        response = httpx.Response(200, request=request, json=payload)
        with patch("app.process_generation.httpx.AsyncClient.post", return_value=response):
            result = client.post("/v1/processes/generate", json=description)
        assert result.status_code == expected
        assert "nicht-weitergeben" not in result.text
    with patch("app.main.generate_process_draft", side_effect=httpx.ConnectError("nicht-weitergeben")):
        result = client.post("/v1/processes/generate", json=description)
    assert result.status_code == 502
    assert "nicht-weitergeben" not in result.text


def test_transcription_requires_a_text_value(monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "example")
    request = httpx.Request("POST", "https://provider.test/")
    for value, expected in [(None, 502), ("  ", 422), (" Text ", 200)]:
        response = httpx.Response(200, request=request, json={"text": value})
        with patch("app.process_generation.httpx.AsyncClient.post", return_value=response):
            result = TestClient(app).post("/v1/audio/transcriptions", files={"audio": ("note.webm", b"test", "audio/webm")})
        assert result.status_code == expected
        if expected == 200:
            assert result.json()["text"] == "Text"


def test_generation_request_keeps_strict_schema_and_disables_storage(monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.setenv("OPENAI_PROCESS_MODEL", "test-model")
    text = valid_draft().model_dump_json()
    payload = {"output": [{"type": "reasoning"}, {"content": [{"type": "output_text", "text": text}]}]}
    response = httpx.Response(200, request=httpx.Request("POST", "https://provider.test/"), json=payload)
    with patch("app.process_generation.httpx.AsyncClient.post", return_value=response) as post:
        draft = asyncio.run(generate_process_draft(ProcessGenerationRequest(description="Eine Rechnung elektronisch prüfen.")))
    assert draft == valid_draft()
    body = post.call_args.kwargs["json"]
    assert body["model"] == "test-model"
    assert body["store"] is False
    output = body["text"]["format"]
    assert output["type"] == "json_schema"
    assert output["strict"] is True
    schema = output["schema"]
    for entry in [schema, *schema["$defs"].values()]:
        assert entry["additionalProperties"] is False
        assert set(entry["required"]) == set(entry["properties"])


@pytest.mark.parametrize("field,value", [
    ("name", "    "), ("name", "Test\x00"), ("unknown", "unklar"),
    ("name", "Test\uffff"), ("description", "\n\t "),
])
def test_unusable_draft_is_rejected_before_publication(field, value):
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        ProcessDraft.model_validate({**valid_draft().model_dump(), field: value})


def test_incomplete_responses_are_not_used_as_final_drafts():
    from app.process_generation import ProviderResponseError

    output = [{"content": [{"type": "output_text", "text": valid_draft().model_dump_json()}]}]
    for status in ("failed", "incomplete", "cancelled"):
        with pytest.raises(ProviderResponseError):
            _extract_response_text({"status": status, "output": output})
    with pytest.raises(InvalidDraftError):
        _extract_response_text({"output": [*output, {"content": [{"type": "refusal"}]}]})


def test_audio_size_and_filename_are_checked_before_sending(monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "example")
    monkeypatch.setattr("app.main.MAX_AUDIO_BYTES", 4)
    request = httpx.Request("POST", "https://provider.test/")
    response = httpx.Response(200, request=request, json={"text": "Diktat"})
    with patch("app.process_generation.httpx.AsyncClient.post", return_value=response) as post:
        for content, expected in [(b"", 422), (b"12345", 422), (b"1234", 200)]:
            result = TestClient(app).post("/v1/audio/transcriptions", files={
                "audio": ("privater-name.mp4", content, "audio/mp4; codecs=mp4a")
            })
            assert result.status_code == expected
        post.assert_awaited_once()
        assert post.call_args.kwargs["files"]["file"] == ("sprachnotiz.mp4", b"1234", "audio/mp4")


def test_upstream_http_errors_do_not_include_body_or_filename(monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "example")
    request = httpx.Request("POST", "https://provider.test/")
    response = httpx.Response(429, request=request, text="interner Inhalt")
    with patch("app.process_generation.httpx.AsyncClient.post", return_value=response):
        for result in (
            TestClient(app).post("/v1/audio/transcriptions", files={"audio": ("privat.webm", b"1234", "audio/webm")}),
            TestClient(app).post("/v1/processes/generate", json={"description": "Eine Rechnung prüfen und bezahlen."}),
        ):
            assert result.status_code == 502
            assert "HTTP 429" in result.text
            assert "interner Inhalt" not in result.text
            assert "privat" not in result.text


@pytest.mark.parametrize(("container", "message"), [
    ({"error": {"message": "Intern"}}, {}),
    ({"incomplete_details": {"reason": "max_output_tokens"}}, {}),
    ({}, {"status": "incomplete"}),
    ({}, {"role": "user"}),
    ({}, {"type": "function_call"}),
])
def test_rejects_misdirected_or_contradictory_drafts(container, message):
    from app.process_generation import ProviderResponseError

    output = {"content": [{"type": "output_text", "text": valid_draft().model_dump_json()}], **message}
    with pytest.raises(ProviderResponseError):
        _extract_response_text({"output": [output], "status": "completed", **container})


def test_failed_transcription_never_exposes_partial_text(monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "example")
    failure = httpx.Response(200, request=httpx.Request("POST", "https://provider.test/"),
                             json={"error": {"message": "Intern"}, "text": "Unvollständiges Diktat"})
    with patch("app.process_generation.httpx.AsyncClient.post", return_value=failure):
        response = TestClient(app).post("/v1/audio/transcriptions", files={"audio": ("probe.mp4", b"1234", "audio/mp4")})
    assert response.status_code == 502
    assert "Intern" not in response.text
    assert "Diktat" not in response.text
