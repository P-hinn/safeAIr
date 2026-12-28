"""Google Cloud DLP – Cloud-Adapter (benötigt GCP-Projekt + Credentials)."""

import importlib.util
import os
from collections.abc import Sequence

from .base import EngineInfo, PiiFinding, cloud_finding

try:
    _INSTALLED = importlib.util.find_spec("google.cloud.dlp_v2") is not None
except ModuleNotFoundError:
    # find_spec importiert bei gepunkteten Namen das Parent-Paket –
    # ohne installiertes google-cloud-dlp schlägt das fehl.
    _INSTALLED = False


def _configured() -> bool:
    path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "")
    return bool(os.environ.get("GCP_PROJECT_ID", "").strip()) and os.path.isfile(path) and os.access(path, os.R_OK)


class GcpDlpEngine:
    name = "gcp-dlp"

    def info(self) -> EngineInfo:
        if not _INSTALLED:
            status, detail = "not_installed", "In requirements.txt 'google-cloud-dlp' aktivieren."
        elif not _configured():
            status, detail = (
                "not_configured",
                "GCP_PROJECT_ID setzen und die Datei unter GOOGLE_APPLICATION_CREDENTIALS lesbar einbinden.",
            )
        else:
            status, detail = "ready", "Cloud-API, sehr breite Infotype-Abdeckung."
        return EngineInfo(
            name=self.name,
            title="Google Cloud DLP",
            status=status,
            languages=["*"],
            detail=detail,
            docs_url="https://cloud.google.com/security/products/dlp",
        )

    def _client(self):
        from google.cloud import dlp_v2

        return dlp_v2.DlpServiceClient()

    def analyze(self, text: str, language: str) -> list[PiiFinding]:
        client = self._client()
        parent = f"projects/{os.environ['GCP_PROJECT_ID'].strip()}"
        response = client.inspect_content(
            request={
                "parent": parent,
                "inspect_config": {"include_quote": False},
                "item": {"value": text},
            }
        )
        items = response.result.findings
        if (response.result.findings_truncated is not False
                or not isinstance(items, Sequence) or isinstance(items, (str, bytes, bytearray))):
            raise ValueError("Die PII-Analyse war unvollständig.")
        findings = []
        for f in items:
            # DLP liefert Unicode-Codepoints, genau wie Python-Strings.
            # Eine Suche nach dem Fundtext würde immer das erste Vorkommen ersetzen.
            location = f.location.codepoint_range
            # Das SDK gibt die sechs Stufen als IntEnum zurück.
            if isinstance(f.likelihood, bool) or not isinstance(f.likelihood, int) or not 0 <= f.likelihood <= 5:
                raise ValueError("Ungültige Bewertung in der DLP-Antwort.")
            findings.append(cloud_finding(text, f.info_type.name, location.start, location.end, f.likelihood / 5))
        return findings
