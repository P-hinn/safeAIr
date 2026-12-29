"""Policy-Eingaben und die von der Pipeline unterstützten Einstellungen."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

Provider = Literal["ollama", "openai", "anthropic", "local"]
# Namen und IDs erscheinen in einzeiligen Eingabefeldern.
SINGLE_LINE = r"^[^\r\n\u0000]+$"
ModelName = Annotated[str, StringConstraints(strip_whitespace=True, pattern=SINGLE_LINE, min_length=1, max_length=200)]
EngineName = Annotated[str, StringConstraints(strip_whitespace=True, pattern=SINGLE_LINE, min_length=1, max_length=80)]


class Settings(BaseModel):
    # Tippfehler in einer Sicherheitsregel dürfen keinen Check lautlos deaktivieren.
    model_config = ConfigDict(extra="forbid")


class PiiCheck(Settings):
    enabled: StrictBool
    engine: EngineName = "presidio"
    mode: Literal["anonymize", "block"] = "anonymize"


class ModerationCheck(Settings):
    enabled: StrictBool
    action: Literal["warn", "block"] = "warn"


class GuardrailCheck(ModerationCheck):
    engine: EngineName = "heuristic"


class ModelSettings(Settings):
    provider: Provider = "ollama"
    model: ModelName = "llama3.2"


class PolicyConfig(Settings):
    fail_closed: StrictBool = False
    language: Literal["de", "en", "es"] = "de"
    llm: ModelSettings = Field(default_factory=ModelSettings)
    pii_prompt: PiiCheck = PiiCheck(enabled=False)
    guardrails_prompt: GuardrailCheck = GuardrailCheck(enabled=False)
    moderation_prompt: ModerationCheck = ModerationCheck(enabled=False)
    guardrails_output: GuardrailCheck = GuardrailCheck(enabled=False)
    moderation_output: ModerationCheck = ModerationCheck(enabled=False)
    pii_output: PiiCheck = PiiCheck(enabled=False)

    @model_validator(mode="after")
    def check_configuration(self):
        if not self.model_fields_set:
            raise ValueError("Die Policy benötigt eine Konfiguration.")
        if self.guardrails_output.enabled and self.guardrails_output.engine == "nemo-guardrails":
            raise ValueError("NeMo unterstützt nur die Prüfung von Eingaben.")
        for check in (self.pii_prompt, self.pii_output):
            if not check.enabled:
                continue
            if check.engine == "scrubadub" and self.language != "en":
                raise ValueError("Scrubadub unterstützt nur Englisch.")
            if check.engine == "aws-comprehend" and self.language not in ("en", "es"):
                raise ValueError("AWS Comprehend unterstützt Englisch und Spanisch.")
            if check.engine == "presidio" and self.language == "es":
                raise ValueError("Presidio unterstützt hier Deutsch und Englisch.")
        return self


class PolicyRequest(Settings):
    name: Annotated[str, StringConstraints(strip_whitespace=True, pattern=SINGLE_LINE, min_length=1, max_length=120)]
    config: PolicyConfig
