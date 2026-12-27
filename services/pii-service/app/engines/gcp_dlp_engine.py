"""Google Cloud DLP – Cloud-Adapter (benötigt GCP-Projekt + Credentials)."""

import importlib.util
import os

from .base import EngineInfo, PiiFinding, mask_by_findings

try:
    _INSTALLED = importlib.util.find_spec("google.cloud.dlp_v2") is not None
except ModuleNotFoundError:
    # find_spec importiert bei gepunkteten Namen das Parent-Paket –
    # ohne installiertes google-cloud-dlp schlägt das fehl.
    _INSTALLED = False


def _configured() -> bool:
    return bool(os.environ.get("GCP_PROJECT_ID")) and bool(
        os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    )


class GcpDlpEngine:
    name = "gcp-dlp"

    def info(self) -> EngineInfo:
        if not _INSTALLED:
            status, detail = "not_installed", "In requirements.txt 'google-cloud-dlp' aktivieren."
        elif not _configured():
            status, detail = (
                "not_configured",
                "GCP_PROJECT_ID und GOOGLE_APPLICATION_CREDENTIALS in .env setzen.",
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
        parent = f"projects/{os.environ['GCP_PROJECT_ID']}"
        response = client.inspect_content(
            request={
                "parent": parent,
                "inspect_config": {"include_quote": False},
                "item": {"value": text},
            }
        )
        if response.result.findings_truncated:
            raise ValueError("Die PII-Analyse war unvollständig.")
        findings = []
        for f in response.result.findings:
            # DLP liefert Unicode-Codepoints, genau wie Python-Strings.
            # Eine Suche nach dem Fundtext würde immer das erste Vorkommen ersetzen.
            location = f.location.codepoint_range
            start, end = int(location.start), int(location.end)
            if not 0 <= start < end <= len(text):
                raise ValueError("Ungültige Position in der DLP-Antwort.")
            findings.append(
                PiiFinding(
                    entity_type=f.info_type.name,
                    start=start,
                    end=end,
                    score=round({0: 0.0, 1: 0.2, 2: 0.4, 3: 0.6, 4: 0.8, 5: 1.0}.get(int(f.likelihood), 0.5), 3),
                    text=text[start:end],
                )
            )
        return findings

    def anonymize(self, text: str, language: str) -> tuple[str, list[PiiFinding]]:
        findings = self.analyze(text, language)
        return mask_by_findings(text, findings), findings
