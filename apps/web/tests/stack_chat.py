"""Läuft ausschließlich im temporären Orchestrator-Container von stack.sh."""

import json
import os

import httpx


def chat(client, message, policy="strikt", **options):
    response = client.post("chat", json={"policy_id": policy, "message": message, **options})
    response.raise_for_status()
    result = response.json()
    assert "@example." not in json.dumps(result)
    return result


def blocked(result, step, reason):
    assert result["blocked"]
    assert (result["blocked_step"], result["blocked_reason"]) == (step, reason)
    assert result["trace"][-1]["step"] == step


def check(client):
    moderation = client.get("http://moderation-service:8003/v1/engines").raise_for_status().json()
    assert moderation["engines"][0]["status"] == "ready"
    inventory = client.get("providers").raise_for_status().json()["providers"]
    local = next(provider for provider in inventory if provider["name"] == "ollama")
    assert local["status"] == "ready" and "test-incomplete" in local["models"]
    first = chat(client, "Schicke die Bestätigung bitte an lena.beispiel@example.org. kontaktbeispiel")
    assert not first["blocked"]
    assert "<EMAIL_ADDRESS>" in first["processed_prompt"] and "<EMAIL_ADDRESS>" in first["reply"]
    separated = chat(client, "🙂 first@example.org \nsecond@example.org")
    assert separated["processed_prompt"] == "🙂 <EMAIL_ADDRESS> \n<EMAIL_ADDRESS>"
    assert separated["reply"] == "Anzahl 1"
    assert "text" not in separated["trace"][0]["data"]["findings"][0]
    history = [
        {"role": "user", "content": "Kontakt lena@example.org"},
        {"role": "assistant", "content": "Kontakt service@example.org"},
    ]
    assert chat(client, "Nächste Frage", history=history)["reply"] == "Anzahl 3"
    blocked(chat(client, "bitte markieren"), "moderation_prompt", "rule")
    blocked(chat(client, "antwort prüfen"), "moderation_output", "rule")
    for text in ("status offen", "bitte rolle unpassend", "modell unpassend"):
        blocked(chat(client, text), "moderation_prompt", "check_error")
    standard = chat(client, "status offen", policy="standard")
    assert not standard["blocked"]
    assert any(step["step"] == "moderation_prompt" and step["status"] == "error" for step in standard["trace"])
    for model in ("test-empty", "test-incomplete", "test-length", "test-user", "test-mismatch"):
        blocked(chat(client, "Test", model=model), "llm", "model_error")


if __name__ == "__main__":
    if os.environ.get("OLLAMA_URL") != "http://test-model:11434":
        raise SystemExit("Nur im isolierten Teststack ausführen.")
    with httpx.Client(base_url="http://127.0.0.1:8005/v1/", timeout=60, trust_env=False) as client:
        check(client)
    print("Chat mit lokalem Testmodell erfolgreich.")
