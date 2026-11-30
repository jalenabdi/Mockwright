from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any, TypedDict

from sqlalchemy import DateTime, ForeignKey, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..services.delivery import DeliveryTurn
from .base import Base, PortableJSON

if TYPE_CHECKING:
    from .interview_question import InterviewQuestion


class StoredDelivery(TypedDict):
    turns: list[DeliveryTurn]


class PresenceReport(Base):
    __tablename__ = "presence_reports"
    __table_args__ = (
        UniqueConstraint("interview_question_id", name="uq_presence_reports_interview_question_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    interview_question_id: Mapped[int] = mapped_column(
        ForeignKey("interview_questions.id", ondelete="CASCADE")
    )
    delivery: Mapped[StoredDelivery | None] = mapped_column(PortableJSON)
    # Unused now that vision tracking is removed. Retained for existing reports.
    vision: Mapped[dict[str, Any] | None] = mapped_column(PortableJSON)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    question: Mapped[InterviewQuestion] = relationship(back_populates="presence")
