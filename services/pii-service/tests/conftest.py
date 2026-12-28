"""HTTP-Tests starten die App samt Warteschlangen, ohne Modelle herunterzuladen."""

from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr("app.main.get_analyzer", Mock())
    with TestClient(app) as client:
        yield client
