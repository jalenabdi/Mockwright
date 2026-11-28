"""Store answer videos on local disk or in a private S3-compatible bucket."""
from __future__ import annotations

import logging
import os
import re
import shutil
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Protocol

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from ..config import get_settings

logger = logging.getLogger(__name__)

# A 3-minute answer at the browser's recording bitrate is ~15 MB; this leaves room.
MAX_RECORDING_BYTES = 60 * 1024 * 1024

# Browser recording formats we accept, and the file extension each is saved with.
EXTENSIONS = {"video/webm": "webm", "video/mp4": "mp4"}


class RecordingTooLargeError(ValueError):
    """The upload went past MAX_RECORDING_BYTES."""


class EmptyRecordingError(ValueError):
    """The upload had no bytes."""


class RecordingStorageError(RuntimeError):
    """The object store could not perform an operation."""


class RecordingStorage(Protocol):
    def exists(self, key: str) -> bool: ...
    def delete(self, key: str) -> None: ...
    def delete_interview(self, user_id: int, interview_id: int) -> None: ...


@dataclass(frozen=True)
class ObjectMetadata:
    size_bytes: int
    mime_type: str


def base_mime_type(content_type: str | None) -> str:
    """'video/webm;codecs=vp9,opus' -> 'video/webm'."""
    return (content_type or "").split(";", 1)[0].strip().lower()


class RecordingStore:
    def __init__(self, root: Path, max_bytes: int = MAX_RECORDING_BYTES):
        self.root = root
        self.max_bytes = max_bytes

    def relative_path(self, user_id: int, interview_id: int, order: int, mime_type: str) -> str:
        return f"{user_id}/{interview_id}/q{order}.{EXTENSIONS[mime_type]}"

    def path_for(self, relative: str) -> Path:
        path = (self.root / relative).resolve()
        if not path.is_relative_to(self.root.resolve()):
            raise ValueError("Recording path is outside the recordings folder.")
        return path

    async def save(self, relative: str, chunks: AsyncIterator[bytes]) -> int:
        """Write the upload to a temp file, then move it into place. Returns its size.

        A half-finished or oversized upload never replaces an existing video.
        """
        final = self.path_for(relative)
        final.parent.mkdir(parents=True, exist_ok=True)
        temp = final.with_name(f".{final.name}.{uuid.uuid4().hex}.part")
        size = 0
        try:
            with temp.open("wb") as file:
                async for chunk in chunks:
                    size += len(chunk)
                    if size > self.max_bytes:
                        raise RecordingTooLargeError(f"Recording is over {self.max_bytes} bytes.")
                    file.write(chunk)
            if size == 0:
                raise EmptyRecordingError("Recording is empty.")
            os.replace(temp, final)
        finally:
            temp.unlink(missing_ok=True)
        return size

    def delete(self, relative: str) -> None:
        self.path_for(relative).unlink(missing_ok=True)

    def exists(self, relative: str) -> bool:
        return self.path_for(relative).is_file()

    def delete_interview(self, user_id: int, interview_id: int) -> None:
        try:
            shutil.rmtree(self.path_for(f"{user_id}/{interview_id}"))
        except FileNotFoundError:
            pass
        except OSError:
            logger.warning("Could not delete local recordings for interview %d", interview_id)


class S3RecordingStore:
    max_bytes = MAX_RECORDING_BYTES

    def __init__(self, client, bucket: str):
        self.client = client
        self.bucket = bucket

    @staticmethod
    def _prefix(user_id: int, interview_id: int) -> str:
        return f"recordings/{user_id}/{interview_id}/"

    def relative_path(self, user_id: int, interview_id: int, order: int, mime_type: str) -> str:
        return f"{self._prefix(user_id, interview_id)}q{order}-{uuid.uuid4()}.{EXTENSIONS[mime_type]}"

    def owns_key(self, key: str, user_id: int, interview_id: int, order: int) -> bool:
        prefix = f"{self._prefix(user_id, interview_id)}q{order}-"
        extensions = "|".join(EXTENSIONS.values())
        uuid4 = r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
        return key.startswith(prefix) and bool(re.fullmatch(rf"{uuid4}\.({extensions})", key[len(prefix):]))

    def upload_url(self, key: str, mime_type: str, size_bytes: int, expires_in: int) -> str:
        # The browser sets Content-Length automatically for a Blob request.
        return self.client.generate_presigned_url(
            "put_object",
            Params={"Bucket": self.bucket, "Key": key, "ContentType": mime_type, "ContentLength": size_bytes},
            ExpiresIn=expires_in,
        )

    def playback_url(self, key: str, expires_in: int) -> str:
        return self.client.generate_presigned_url(
            "get_object", Params={"Bucket": self.bucket, "Key": key}, ExpiresIn=expires_in
        )

    def head(self, key: str) -> ObjectMetadata | None:
        if not key.startswith("recordings/"):  # Legacy local path.
            return None
        try:
            result = self.client.head_object(Bucket=self.bucket, Key=key)
        except ClientError as error:
            if error.response["Error"]["Code"] in {"404", "NoSuchKey", "NotFound"}:
                return None
            raise RecordingStorageError("Could not access recording storage.") from None
        except BotoCoreError:
            raise RecordingStorageError("Could not access recording storage.") from None
        return ObjectMetadata(result["ContentLength"], base_mime_type(result.get("ContentType")))

    def exists(self, key: str) -> bool:
        return self.head(key) is not None

    def delete(self, key: str) -> None:
        if not key.startswith("recordings/"):
            return
        try:
            self.client.delete_object(Bucket=self.bucket, Key=key)
        except (BotoCoreError, ClientError):
            raise RecordingStorageError("Could not delete a recording.") from None

    def delete_interview(self, user_id: int, interview_id: int) -> None:
        prefix = self._prefix(user_id, interview_id)
        try:
            pages = self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix)
            for page in pages:
                for item in page.get("Contents", []):
                    try:
                        self.delete(item["Key"])
                    except RecordingStorageError:
                        logger.warning("Could not delete a recording for interview %d", interview_id)
        except (BotoCoreError, ClientError):
            logger.warning("Could not list recordings for interview %d", interview_id)


@lru_cache
def get_recording_store() -> RecordingStore | S3RecordingStore:
    settings = get_settings()
    if settings.recordings_backend == "local":
        return RecordingStore(settings.recordings_dir)
    if settings.recordings_backend != "s3":
        raise RuntimeError("RECORDINGS_BACKEND must be local or s3.")
    if not all((settings.s3_endpoint_url, settings.s3_bucket, settings.s3_access_key_id, settings.s3_secret_access_key)):
        raise RuntimeError("S3_ENDPOINT_URL, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required for S3.")
    client = boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint_url,
        region_name=settings.s3_region,
        aws_access_key_id=settings.s3_access_key_id,
        aws_secret_access_key=settings.s3_secret_access_key,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        ),
    )
    return S3RecordingStore(client, settings.s3_bucket)
