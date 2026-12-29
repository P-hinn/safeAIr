"""Offline BPMN suggestions and voice notes for the desktop profile."""

import io
import json
import os
import re
import subprocess
import wave
from itertools import pairwise
from pathlib import Path
from threading import Lock

from fastapi import HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from orchestrator.process_generation import (
    DraftActivity,
    DraftFlow,
    ProcessDraft,
    ProcessGenerationRequest,
    validate_graph,
)
from orchestrator.providers import ProviderConfigurationError

ROOT = Path(__file__).resolve().parents[1]
WHISPER = ROOT / "python" / ("whisper-cli.exe" if os.name == "nt" else "whisper-cli")
SPEECH_MODEL = "models/ggml-base-q5_1.bin"
SAMPLE_RATE = 16_000
speech_lock = Lock()
INSTRUCTION = (
    'Read a business process and return {"name": "a short process title", '
    '"steps": ["first action", "next action"]}. List the individual tasks in order. '
    'Use concise verb phrases only. Do not invent actions. Match the language of the input.'
)
# Generate only labels. IDs, graph topology and validation are deterministic.
OUTLINE = r'''
root ::= "{" ws "\"name\":" ws text "," ws "\"steps\":" ws "[" ws text ("," ws text){0,14} ws "]" ws "}"
text ::= "\"" [^"\\\n\r\t<>{},. 0-9:\-] [^"\\\n\r\t<>{}]{1,120} "\""
ws ::= [ \t\n]{0,4}
'''


def failure(message, code=422):
    return HTTPException(code, detail={"error": {"code": "local_process", "message": message}})


def draft(model, request):
    description = request.description
    if len(description) > 3_000:
        raise failure("Kürze die lokale Beschreibung auf höchstens 3.000 Zeichen.")
    if len(request.company_context or "") > 1_000:
        raise failure("Kürze den lokalen Kontext auf höchstens 1.000 Zeichen.")
    lines = [line.strip() for line in description.splitlines() if line.strip()]
    if len(lines) > 1 and not request.company_context:
        steps = [re.sub(r"^(?:[-*•]|\d+[.)])\s+", "", line) for line in lines]
        if len(steps) > 78 or any(len(step) > 180 for step in steps):
            raise failure("Verwende bis zu 78 Zeilen mit je höchstens 180 Zeichen oder schreibe einen Fließtext.")
        title = steps[0]
        note = "Jede Zeile wurde als eigener Schritt übernommen. Passe den Prozessnamen bei Bedarf an."
    else:
        content = description
        if request.company_context:
            content += "\n\nKontext:\n" + request.company_context
        outline = json.loads(model.complete(INSTRUCTION, [{"role": "user", "content": content}], OUTLINE))
        title = outline["name"]
        steps = outline["steps"]
        note = "Die lokale KI kann Schritte auslassen oder ergänzen. Vergleiche den Vorschlag mit deiner Beschreibung."

    activities = [DraftActivity(id="Start", name="Start", bpmn_element_type="startEvent")]
    for index, name in enumerate(steps, start=1):
        activities.append(DraftActivity(id=f"Task_{index}", name=name, bpmn_element_type="task"))
    activities.append(DraftActivity(id="End", name="Ende", bpmn_element_type="endEvent"))
    flows = [
        DraftFlow(id=f"Flow_{i}", source=source.id, target=target.id)
        for i, (source, target) in enumerate(pairwise(activities), start=1)
    ]
    return validate_graph(ProcessDraft(
        name=title, description=description, activities=activities, flows=flows,
        assumptions=[note], warnings=[(
            "Der Entwurf ist linear. Ergänze Entscheidungen, Zuständigkeiten und Kontrollen im Designer. "
            "Prüfe die vorbelegten Werte für Ausführung und Risiko."
        )],
    ))


def transcribe(pcm):
    # The renderer decodes its own recording. Pass only a bounded, fresh mono
    # WAV through stdin. No files, custom command arguments or shell.
    import numpy as np

    if not SAMPLE_RATE <= len(pcm) <= SAMPLE_RATE * 2 * 300 or len(pcm) % 2:
        raise failure("Verwende eine Sprachnotiz zwischen einer halben Sekunde und fünf Minuten.")
    samples = np.frombuffer(pcm, dtype="<i2")
    if int(samples.max()) - int(samples.min()) < 128:
        raise failure("Kein Sprachsignal erkannt. Prüfe das Mikrofon und versuche es erneut.")
    if not speech_lock.acquire(blocking=False):
        raise failure("Eine andere Aufnahme wird gerade verarbeitet.", 409)
    try:
        stream = io.BytesIO()
        with wave.open(stream, "wb") as target:
            target.setparams((1, 2, SAMPLE_RATE, 0, "NONE", ""))
            target.writeframes(pcm)
        result = subprocess.run(
            [str(WHISPER), "-m", SPEECH_MODEL, "-l", "auto", "-np", "-nt", "-ng", "-otxt", "-of", "-", "-f", "-"],
            input=stream.getvalue(), cwd=ROOT, timeout=165, check=True,
            env={"PATH": "", **{k: os.environ[k] for k in ("SystemRoot", "WINDIR") if k in os.environ}},
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        text = result.stdout.decode("utf-8").strip()
        if not text:
            raise failure("Keine Sprache erkannt. Bitte prüfe die Aufnahme.")
        return {"text": text, "model": "Whisper base"}
    except (OSError, UnicodeError, subprocess.SubprocessError) as error:
        raise failure("Sprachnotiz konnte nicht lokal verarbeitet werden. Versuche eine kürzere Aufnahme.", 503) from error
    finally:
        speech_lock.release()


def register(app, model):
    if not WHISPER.is_file() or not (ROOT / SPEECH_MODEL).is_file():
        raise FileNotFoundError("Mitgelieferte Spracherkennung fehlt")

    @app.post("/v1/desktop/draft")
    def create_draft(request: ProcessGenerationRequest):
        try:
            return draft(model, request)
        except ProviderConfigurationError as error:
            raise failure(str(error)) from error
        except (ValueError, KeyError, TypeError) as error:
            raise failure("Kein gültiger Entwurf. Schreibe pro Zeile eine einzelne Tätigkeit.") from error

    @app.post("/v1/desktop/transcribe")
    async def create_transcript(request: Request):
        if request.headers.get("content-type") != "application/octet-stream":
            raise failure("Unerwartetes Aufnahmeformat.", 415)
        return await run_in_threadpool(transcribe, await request.body())
