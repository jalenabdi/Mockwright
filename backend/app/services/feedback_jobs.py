"""Generate and save feedback once per interview across active requests."""
import logging
from concurrent.futures import Future
from threading import Lock

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import SessionLocal
from ..models import STATUS_COMPLETED, Feedback, Interview
from ..schemas.feedback import FeedbackReport
from .gemini import GeminiRequestError
from .gemini_feedback import FeedbackGenerationError, FeedbackGenerator
from .interview_service import context_for, conversation_so_far
from .question_generator import TOTAL_QUESTIONS

logger = logging.getLogger(__name__)
_lock = Lock()
_in_flight: dict[int, Future[FeedbackReport]] = {}


class FeedbackNotReadyError(RuntimeError):
    """The interview does not have all the answers needed to generate feedback."""


def saved_report(db: Session, interview_id: int) -> FeedbackReport | None:
    saved = db.scalar(select(Feedback).where(Feedback.interview_id == interview_id))
    return FeedbackReport.model_validate(saved) if saved is not None else None


def _generate_and_save(interview_id: int, generator: FeedbackGenerator) -> tuple[FeedbackReport, bool]:
    with SessionLocal() as db:
        existing = saved_report(db, interview_id)
        if existing is not None:
            return existing, False

        interview = db.get(Interview, interview_id)
        if interview is None or interview.status != STATUS_COMPLETED:
            raise FeedbackNotReadyError()
        turns = conversation_so_far(db, interview_id)
        if len(turns) < TOTAL_QUESTIONS:
            raise FeedbackNotReadyError()
        context = context_for(interview)
        # Release the read transaction and connection while Gemini is running.
        db.rollback()

        report = generator.generate(context, turns)
        try:
            db.add(Feedback(interview_id=interview_id, **report.model_dump(mode="json")))
            db.commit()
        except IntegrityError:
            db.rollback()
            # Another process may have saved feedback while this one was grading.
            existing = saved_report(db, interview_id)
            if existing is not None:
                return existing, False
            raise FeedbackGenerationError("Generated feedback rejected by the database.") from None
        return report, True


def get_or_generate_feedback(interview_id: int, generator: FeedbackGenerator) -> tuple[FeedbackReport, bool]:
    """Return the report and whether this caller created it."""
    with _lock:
        flight = _in_flight.get(interview_id)
        if flight is None:
            flight = _in_flight[interview_id] = Future()
            owns_flight = True
        else:
            owns_flight = False

    if not owns_flight:
        return flight.result(), False

    try:
        report, created = _generate_and_save(interview_id, generator)
    except BaseException as error:
        flight.set_exception(error)
        raise
    else:
        flight.set_result(report)
        return report, created
    finally:
        with _lock:
            del _in_flight[interview_id]


def log_feedback_failure(interview_id: int, error: Exception) -> None:
    if isinstance(error, FeedbackGenerationError) and isinstance(error.__cause__, GeminiRequestError):
        logger.warning("Feedback generation failed for interview %s on %s", interview_id, error.__cause__)
    else:
        detail = str(error) if isinstance(error, FeedbackGenerationError) else type(error).__name__
        logger.warning("Feedback generation failed for interview %s: %s", interview_id, detail)


def run_background_feedback(interview_id: int, generator: FeedbackGenerator) -> None:
    try:
        get_or_generate_feedback(interview_id, generator)
    except Exception as error:
        log_feedback_failure(interview_id, error)
