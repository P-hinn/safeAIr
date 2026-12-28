"""AWS Comprehend (PII) – Cloud-Adapter (benötigt AWS-Credentials + Region)."""

import importlib.util
import os

from .base import EngineInfo, PiiFinding, cloud_finding

_INSTALLED = importlib.util.find_spec("boto3") is not None


def _configured() -> bool:
    return all(os.environ.get(key, "").strip() for key in ("AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"))


class AwsComprehendEngine:
    name = "aws-comprehend"

    def info(self) -> EngineInfo:
        if not _INSTALLED:
            status, detail = "not_installed", "In requirements.txt 'boto3' aktivieren."
        elif not _configured():
            status, detail = (
                "not_configured",
                "AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY in .env setzen.",
            )
        else:
            status, detail = "ready", "Cloud-API (detect_pii_entities) für Englisch und Spanisch."
        return EngineInfo(
            name=self.name,
            title="AWS Comprehend (PII)",
            status=status,
            languages=["en", "es"],
            detail=detail,
            docs_url="https://aws.amazon.com/comprehend/",
        )

    def analyze(self, text: str, language: str) -> list[PiiFinding]:
        import boto3

        client = boto3.client("comprehend", region_name=os.environ["AWS_REGION"])
        response = client.detect_pii_entities(Text=text, LanguageCode=language)
        if not isinstance(response.get("Entities"), list):
            raise ValueError("Fehlende Trefferliste von AWS Comprehend.")
        return [
            cloud_finding(text, item["Type"], item["BeginOffset"], item["EndOffset"], item["Score"])
            for item in response["Entities"]
        ]
