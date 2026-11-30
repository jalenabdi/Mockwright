from pydantic import BaseModel, ConfigDict, Field

from ..services.delivery import DeliverySummary


class PresenceDeliveryIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    raw_transcript: str = Field(max_length=20000)
    speaking_seconds: float | None = Field(ge=0, le=600)
    answer_seconds: float = Field(ge=0, le=600)


class PresenceOut(BaseModel):
    delivery: DeliverySummary | None
