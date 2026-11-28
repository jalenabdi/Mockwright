"""Owner-only uploads and playback for one answer video per question."""
import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..dependencies import DbSession, OwnedInterview
from ..models import Interview, InterviewQuestion, Recording
from ..services.recording_store import (
    EXTENSIONS,
    EmptyRecordingError,
    RecordingStorageError,
    RecordingStore,
    RecordingTooLargeError,
    S3RecordingStore,
    base_mime_type,
    get_recording_store,
)

router = APIRouter(prefix="/interviews", tags=["Recordings"])
logger = logging.getLogger(__name__)

Store = Annotated[RecordingStore | S3RecordingStore, Depends(get_recording_store)]
UPLOAD_EXPIRY = 900
PLAYBACK_EXPIRY = 3600


class RecordingOut(BaseModel):
    question_id: int
    mime_type: str
    size_bytes: int
    duration_seconds: float | None


class UploadRequest(BaseModel):
    mime_type: str
    size_bytes: int


class DirectUpload(BaseModel):
    mode: Literal["direct"] = "direct"
    url: str
    method: Literal["PUT"] = "PUT"
    headers: dict[str, str]
    object_key: str
    expires_in: int


class ServerUpload(BaseModel):
    mode: Literal["server"] = "server"


class CompleteUpload(BaseModel):
    object_key: Annotated[str, Field(max_length=255)]
    duration_seconds: Annotated[float | None, Field(ge=0, le=3600)]


class PlaybackUrl(BaseModel):
    url: str | None
    mime_type: str
    expires_in: int


def _question_in(
    db: Session, interview: Interview, question_id: int, *, lock: bool = False
) -> InterviewQuestion:
    question = db.get(InterviewQuestion, question_id, with_for_update=lock)
    if question is None or question.interview_id != interview.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Question not found.")
    return question


def _validate_mime_type(mime_type: str) -> None:
    if mime_type not in EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Recordings must be WebM or MP4 video.",
        )


def _validate_size(size: int, max_bytes: int) -> None:
    if size > max_bytes:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="Recording is too large.")
    if size <= 0:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Recording is empty.")


@router.post("/{interview_id}/questions/{question_id}/recording/uploads")
def start_upload(
    upload: UploadRequest, response: Response, interview: OwnedInterview, question_id: int, db: DbSession, store: Store
) -> DirectUpload | ServerUpload:
    question = _question_in(db, interview, question_id)
    mime_type = base_mime_type(upload.mime_type)
    _validate_mime_type(mime_type)
    _validate_size(upload.size_bytes, store.max_bytes)
    if isinstance(store, RecordingStore):
        return ServerUpload()

    key = store.relative_path(interview.user_id, interview.id, question.question_order, mime_type)
    response.headers["Cache-Control"] = "no-store"
    return DirectUpload(
        url=store.upload_url(key, mime_type, upload.size_bytes, UPLOAD_EXPIRY),
        headers={"Content-Type": mime_type},
        object_key=key,
        expires_in=UPLOAD_EXPIRY,
    )


def _store_recording(
    db: Session, question: InterviewQuestion, key: str, mime_type: str, size: int, duration_seconds: float | None
) -> tuple[RecordingOut, str | None]:
    recording = question.recording
    old_key = recording.file_name if recording and recording.file_name != key else None
    if recording is None:
        recording = Recording(interview_question_id=question.id)
        db.add(recording)
    recording.file_name = key
    recording.mime_type = mime_type
    recording.size_bytes = size
    recording.duration_seconds = duration_seconds
    result = RecordingOut(
        question_id=question.id, mime_type=mime_type, size_bytes=size, duration_seconds=duration_seconds
    )
    db.commit()
    return result, old_key


@router.post("/{interview_id}/questions/{question_id}/recording/uploads/complete")
def complete_upload(
    upload: CompleteUpload, interview: OwnedInterview, question_id: int, db: DbSession, store: Store
) -> RecordingOut:
    question = _question_in(db, interview, question_id, lock=True)
    key = upload.object_key
    if not isinstance(store, S3RecordingStore) or not store.owns_key(
        key, interview.user_id, interview.id, question.question_order
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recording upload not found.")
    try:
        metadata = store.head(key)
    except RecordingStorageError as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from None
    if metadata is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recording upload not found.")
    _validate_mime_type(metadata.mime_type)
    _validate_size(metadata.size_bytes, store.max_bytes)

    result, old_key = _store_recording(
        db, question, key, metadata.mime_type, metadata.size_bytes, upload.duration_seconds
    )
    if old_key and db.get(InterviewQuestion, question_id, with_for_update=True):
        # Delete only after commit. A concurrent completion may have restored the old key.
        active_key = db.scalar(select(Recording.file_name).where(Recording.interview_question_id == question_id))
        if active_key != old_key:
            try:
                store.delete(old_key)
            except RecordingStorageError:
                logger.warning("Could not delete the previous recording for question %d", question_id)
    return result


@router.put("/{interview_id}/questions/{question_id}/recording", response_model=RecordingOut)
async def upload_recording(
    request: Request,
    interview: OwnedInterview,
    question_id: int,
    db: DbSession,
    store: Store,
    duration_seconds: Annotated[float | None, Query(ge=0, le=3600)] = None,
) -> RecordingOut:
    """Save the video of this answer, replacing any earlier one."""
    question = _question_in(db, interview, question_id)
    if not isinstance(store, RecordingStore):
        raise HTTPException(status_code=status.HTTP_405_METHOD_NOT_ALLOWED, detail="Use a direct upload.")
    mime_type = base_mime_type(request.headers.get("content-type"))
    _validate_mime_type(mime_type)
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > store.max_bytes:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="Recording is too large.")

    relative = store.relative_path(interview.user_id, interview.id, question.question_order, mime_type)
    try:
        size = await store.save(relative, request.stream())
    except RecordingTooLargeError:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="Recording is too large.")
    except EmptyRecordingError:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Recording is empty.")

    result, old_key = _store_recording(db, question, relative, mime_type, size, duration_seconds)
    if old_key:
        store.delete(old_key)  # format changed, e.g. webm -> mp4
    return result


def _saved_recording(
    interview: OwnedInterview, question_id: int, db: DbSession, store: Store
) -> Recording:
    question = _question_in(db, interview, question_id)
    recording = question.recording
    if recording is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No recording for this question.")
    key = recording.file_name
    try:
        belongs = not isinstance(store, S3RecordingStore) or store.owns_key(
            key, interview.user_id, interview.id, question.question_order
        )
        available = belongs and store.exists(key)
    except RecordingStorageError as error:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(error)) from None
    if not available:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This video is no longer available.")
    return recording


@router.get("/{interview_id}/questions/{question_id}/recording/url")
def get_recording_url(
    response: Response, interview: OwnedInterview, question_id: int, db: DbSession, store: Store
) -> PlaybackUrl:
    recording = _saved_recording(interview, question_id, db, store)
    if isinstance(store, RecordingStore):
        return PlaybackUrl(url=None, mime_type=recording.mime_type, expires_in=0)
    response.headers["Cache-Control"] = "no-store"
    return PlaybackUrl(
        url=store.playback_url(recording.file_name, PLAYBACK_EXPIRY),
        mime_type=recording.mime_type,
        expires_in=PLAYBACK_EXPIRY,
    )


@router.get("/{interview_id}/questions/{question_id}/recording", response_model=None)
def get_recording(
    interview: OwnedInterview, question_id: int, db: DbSession, store: Store
) -> FileResponse | RedirectResponse:
    """Stream a local recording or redirect to a signed object URL."""
    recording = _saved_recording(interview, question_id, db, store)
    if isinstance(store, RecordingStore):
        return FileResponse(store.path_for(recording.file_name), media_type=recording.mime_type)
    return RedirectResponse(
        store.playback_url(recording.file_name, PLAYBACK_EXPIRY), headers={"Cache-Control": "no-store"}
    )
