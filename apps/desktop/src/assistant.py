"""One local, lazy Qwen model. Chat uses the same policy pipeline as web."""

import os
from pathlib import Path
from threading import Lock

from orchestrator import db, providers
from orchestrator.policies import PolicyConfig

MODEL_FILE = Path(__file__).resolve().parents[1] / "models" / "Qwen3-0.6B-Q8_0.gguf"
CONTEXT = 4096
ANSWER = 512
CHAT = (
    "Du bist der lokale Assistent von safAIr. Antworte direkt, kurz und in der Sprache der Frage. "
    "Sage bei Unsicherheit, dass du es nicht weißt. Du siehst nur die Chatnachrichten. "
    "safAIr dokumentiert in der Prozesslandkarte Arbeitsabläufe und Datenflüsse. "
    "BPMN steht für Business Process Model and Notation. Im Playground kann man Policies "
    "vergleichen und Nachrichten auf personenbezogene Daten (PII) prüfen."
)


class OfflineChat:
    name = "Qwen3-0.6B-Q8_0"

    def __init__(self):
        self._lock = Lock()
        self._model = None

    def _load(self):
        if self._model is None:
            from llama_cpp import Llama

            self._model = Llama(model_path=str(MODEL_FILE), n_ctx=CONTEXT,
                                n_threads=min(6, max(1, (os.cpu_count() or 2) - 1)),
                                n_gpu_layers=0, verbose=False)
        return self._model

    def chat(self, messages: list[dict]) -> str:
        return self.complete(CHAT, messages)

    def complete(self, instruction, messages, grammar=None):
        # llama.cpp contexts are mutable. A second window must not interleave
        # messages or silently queue minutes of work behind a long generation.
        if not self._lock.acquire(blocking=False):
            raise providers.ProviderConfigurationError("Das lokale Modell antwortet gerade. Versuche es gleich erneut.")
        try:
            if sum(len(item["content"]) for item in messages) > 32_000:
                raise self._too_long()
            model = self._load()
            prompt = self._prompt(model, instruction, messages)
            if len(prompt) > CONTEXT - ANSWER:
                raise self._too_long()
            if grammar is not None:
                from llama_cpp import LlamaGrammar

                grammar = LlamaGrammar.from_string(grammar, verbose=False)
            result = model(prompt, max_tokens=ANSWER, temperature=0, grammar=grammar,
                           stop=["<|im_end|>", "<|im_start|>"])
            answer = result["choices"][0]
            if answer["finish_reason"] != "stop":
                raise providers.ProviderConfigurationError("Die Antwort war zu lang. Bitte um eine kürzere Antwort.")
            return answer["text"].strip()
        except providers.ProviderConfigurationError:
            raise
        except (OSError, ImportError, ValueError, RuntimeError, MemoryError) as error:
            raise providers.ProviderConfigurationError(
                "Das lokale Modell konnte nicht antworten. Prüfe Arbeitsspeicher und Installation."
            ) from error
        finally:
            self._lock.release()

    @staticmethod
    def _too_long():
        return providers.ProviderConfigurationError(
            "Die Eingabe mit Verlauf ist zu lang für das lokale Modell. Kürze sie oder sende ohne Verlauf."
        )

    @staticmethod
    def _prompt(model, instruction, messages):
        # Only template delimiters are special tokens. Text supplied by the
        # user (including literal role markers) is encoded as ordinary text.
        def encode(text, special=True):
            return model.tokenize(text.encode("utf-8"), add_bos=False, special=special)

        tokens = encode("<|im_start|>system\n" + instruction + "<|im_end|>\n")
        for item in messages:
            if item["role"] not in ("user", "assistant"):
                raise ValueError("Unbekannte Nachrichtenrolle")
            tokens.extend(encode("<|im_start|>" + item["role"] + "\n"))
            tokens.extend(encode(item["content"], special=False))
            tokens.extend(encode("<|im_end|>\n"))
        # Qwen3 non-thinking template. Never store or display internal reasoning.
        tokens.extend(encode("<|im_start|>assistant\n<think>\n\n</think>\n\n"))
        return tokens


def install(app):
    import process_tools

    if not MODEL_FILE.is_file():
        raise FileNotFoundError("Mitgeliefertes Chatmodell fehlt")
    providers.local_model = OfflineChat()
    process_tools.register(app, providers.local_model)
    llm = {"provider": "local", "model": providers.local_model.name}
    for template in db.DEFAULT_POLICIES:
        template["config"]["llm"] = llm.copy()
    # Existing policies and user choices are never overwritten by init_db.
    policy = PolicyConfig.model_validate({
        "fail_closed": True,
        "llm": llm,
        "pii_prompt": {"enabled": True},
        "guardrails_prompt": {"enabled": True, "action": "block"},
        "guardrails_output": {"enabled": True, "action": "warn"},
    })
    db.DEFAULT_POLICIES.append({"id": "lokal", "name": "Lokal", "builtin": True, "config": policy.model_dump()})
