from pydantic import BaseModel, ConfigDict, Field


class PresenceDeliveryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    raw_transcript: str = Field(max_length=20000)
    speaking_seconds: float | None = Field(ge=0, le=600)
    answer_seconds: float = Field(ge=0, le=600)
