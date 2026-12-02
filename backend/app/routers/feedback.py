import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, selectinload

from ..dependencies import DbSession, OwnedInterview
from ..models import InterviewQuestion
from ..schemas.feedback import FeedbackReport
from ..services.feedback_jobs import FeedbackNotReadyError, get_or_generate_feedback, log_feedback_failure, saved_report
from ..services.gemini_feedback import (
    FeedbackGenerationError,
    FeedbackGenerator,
    FeedbackUnavailableError,
    get_feedback_generator,
)
from ..services.interview_service import feedback_with_highlight_times

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/interviews", tags=["Feedback"])

GENERATION_FAILED_DETAIL = "Could not generate feedback right now. Please try again."


def _report_response(db: Session, interview_id: int, report: FeedbackReport) -> FeedbackReport:
    if not any(grade.highlights for grade in report.question_grades):
        return report
    questions = db.scalars(
        select(InterviewQuestion)
        .where(InterviewQuestion.interview_id == interview_id)
        .options(selectinload(InterviewQuestion.answer), selectinload(InterviewQuestion.follow_ups))
    )
    return feedback_with_highlight_times(report, questions)


@router.post(
    "/{interview_id}/feedback",
    response_model=FeedbackReport,
    status_code=status.HTTP_201_CREATED,
)
def create_feedback(
    response: Response,
    interview: OwnedInterview,
    db: DbSession,
    generator: Annotated[FeedbackGenerator, Depends(get_feedback_generator)],
) -> FeedbackReport:
    """Create the interview's feedback report, or return the one already saved."""
    interview_id = interview.id
    # Authorization used this session. Release its connection before waiting for grading.
    db.rollback()
    try:
        report, created = get_or_generate_feedback(interview_id, generator)
    except FeedbackNotReadyError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Feedback is only available after all questions are answered.",
        )

    except FeedbackUnavailableError:
        logger.warning("Feedback requested but GEMINI_API_KEY is not configured.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Feedback is not available because the AI service is not configured.",
        )
    except FeedbackGenerationError as error:
        log_feedback_failure(interview_id, error)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=GENERATION_FAILED_DETAIL)
    except SQLAlchemyError:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not save the feedback.",
        )

    if not created:
        response.status_code = status.HTTP_200_OK
    return _report_response(db, interview_id, report)


@router.get("/{interview_id}/feedback", response_model=FeedbackReport)
def get_feedback(interview: OwnedInterview, db: DbSession) -> FeedbackReport:
    """Return the saved feedback report for the user's interview."""
    report = saved_report(db, interview.id)
    if report is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Feedback was not found for this interview.",
        )
    return _report_response(db, interview.id, report)
