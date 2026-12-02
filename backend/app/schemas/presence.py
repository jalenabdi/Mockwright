from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from ..services.delivery import DeliverySummary


WordTime = Annotated[float, Field(ge=0, le=900)]
WordText = Annotated[str, Field(max_length=64)]
# FastAPI decodes JSON arrays to lists before handing them to Pydantic.
TimedWord = Annotated[tuple[WordText, WordTime, WordTime], Field(strict=False)]


class AnswerTimelineIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    video_offset_seconds: float = Field(ge=0, le=1800)
    words: list[TimedWord] = Field(max_length=3000)


class PresenceDeliveryIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    raw_transcript: str = Field(max_length=20000)
    speaking_seconds: float | None = Field(ge=0, le=600)
    answer_seconds: float = Field(ge=0, le=600)
    timeline: AnswerTimelineIn | None = None


class PresenceOut(BaseModel):
    delivery: DeliverySummary | None
