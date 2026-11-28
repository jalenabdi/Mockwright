from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..services.delivery import DeliverySummary


class PresenceDeliveryIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    raw_transcript: str = Field(max_length=20000)
    speaking_seconds: float | None = Field(ge=0, le=600)
    answer_seconds: float = Field(ge=0, le=600)


class PresenceMomentIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    t: float = Field(ge=0, le=3600)
    kind: Literal["look_away", "slouch"]
    duration: float = Field(ge=0, le=600)


class PresenceVisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    version: Literal[1]
    sampled_seconds: float = Field(ge=0, le=3600)
    face_visible_ratio: float = Field(ge=0, le=1)
    eye_contact_ratio: float | None = Field(ge=0, le=1)
    slouch_ratio: float | None = Field(ge=0, le=1)
    head_movement_events: int = Field(ge=0, le=500)
    baseline_ok: bool
    moments: list[PresenceMomentIn] = Field(max_length=5)

    @field_validator("version", mode="before")
    @classmethod
    def require_integer_version(cls, value: object) -> object:
        # Literal matching can equate True and 1.0 with 1.
        if type(value) is not int:
            raise ValueError("Version must be the integer 1.")
        return value


class PresenceOut(BaseModel):
    delivery: DeliverySummary | None
    vision: PresenceVisionIn | None
