"""Prüft die beiden lokalen Engines im begrenzten Container von stack.sh."""

import os
from concurrent.futures import ThreadPoolExecutor, wait

import httpx


def anonymize(client, text, language, engine="presidio"):
    response = client.post("v1/anonymize", json={"text": text, "language": language, "engine": engine})
    result = response.raise_for_status().json()
    assert result["engine"] == engine and result["language"] == language
    for item in result["findings"]:
        assert text[item["start"]:item["end"]] == item["text"]
    return result


def check_list(client, language, count, engine="presidio"):
    value, replacement = ("Mia", "<PERSON>") if language == "de" else ("x@b.de", "<EMAIL_ADDRESS>")
    if engine == "scrubadub":
        replacement = "<EMAIL>"
    result = anonymize(client, f"{value}, " * count, language, engine)
    assert result["span_count"] == count
    assert result["anonymized_text"] == f"{replacement}, " * count


def check_mixed_load(client):
    # Ein Token pro Zeichen, während andere Anfragen dieselben Modelle nutzen.
    text = "🙂" * 99_983 + " mail@example.org"
    with ThreadPoolExecutor(max_workers=42) as pool:
        large = pool.submit(anonymize, client, text, "de")
        jobs = [pool.submit(check_list, client, "en", 12_500, "scrubadub")]
        for _ in range(20):
            jobs.append(pool.submit(check_list, client, "de", 810))
            jobs.append(pool.submit(check_list, client, "en", 500))
        pending = [large, *jobs]
        while pending:
            health = client.get("health", timeout=5).raise_for_status().json()
            assert health["status"] == "ok"
            done, pending = wait(pending, timeout=0.5)
            for job in done:
                job.result()
        result = large.result()
        assert "mail@example.org" not in result["anonymized_text"]
        assert any(item["entity_type"] == "EMAIL_ADDRESS" and item["text"] == "mail@example.org"
                   for item in result["findings"])


if __name__ == "__main__":
    if os.environ.get("OLLAMA_URL") != "http://test-model:11434":
        raise SystemExit("Nur im isolierten Teststack ausführen.")
    with httpx.Client(base_url="http://pii-service:8001/", timeout=90, trust_env=False) as client:
        check_list(client, "en", 1, "scrubadub")
        for lang in ("de", "en"):
            check_list(client, lang, 2500)
        check_mixed_load(client)
    print("PII-Lasttest mit 42 parallelen Anfragen erfolgreich.")
