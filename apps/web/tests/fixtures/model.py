"""Vordefinierte Antworten für den lokalen Durchlauf mit der Ollama-Schnittstelle."""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Model(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def answer(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != "/api/tags":
            return self.answer({}, 404)
        models = (
            "llama3.2", "llama-guard3", "test-empty", "test-incomplete",
            "test-length", "test-chat", "test-user", "test-mismatch", "M" * 200,
        )
        self.answer({"models": [{"name": name} for name in models]})

    def do_POST(self):
        if self.path != "/api/chat":
            return self.answer({}, 404)
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if request.get("stream") is not False:
            return self.answer({}, 400)
        model = request["model"]
        messages = request["messages"]
        text = messages[-1]["content"]
        if model == "llama-guard3":
            content = "safe"
            if "bitte markieren" in text:
                content = "unsafe\nS7"
            elif "status offen" in text:
                content = "unknown"
        elif any("@example." in entry["content"] for entry in messages):
            # Das Chatmodell darf weder aus der Eingabe noch aus dem Verlauf
            # die Testadressen erhalten.
            return self.answer({}, 400)
        elif model == "test-empty":
            content = " "
        elif "antwort prüfen" in text:
            content = "bitte markieren"
        elif "kontaktbeispiel" in text:
            content = "Kontakt über antwort@example.org."
        else:
            content = f"Anzahl {len(messages)}"
        wrong_role = model == "test-user" or (model == "llama-guard3" and "rolle unpassend" in text)
        wrong_model = model == "test-mismatch" or (model == "llama-guard3" and "modell unpassend" in text)
        self.answer({
            "model": "fremdes-modell" if wrong_model else model,
            "message": {"role": "user" if wrong_role else "assistant", "content": content},
            "done": model != "test-incomplete",
            "done_reason": "length" if model == "test-length" else "stop",
        })


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 11434), Model).serve_forever()
