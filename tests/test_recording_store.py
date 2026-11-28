from collections.abc import AsyncIterator
from urllib.parse import parse_qs, urlsplit

import boto3
import pytest
from botocore.config import Config
from botocore.stub import Stubber

from backend.app.services.recording_store import RecordingStore, S3RecordingStore


@pytest.fixture
def s3_client():
    return boto3.client(
        "s3",
        endpoint_url="https://storage.example.invalid/storage/v1/s3",
        region_name="auto",
        aws_access_key_id="fake-key",
        aws_secret_access_key="fake-secret",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


def test_local_store_preserves_existing_paths_and_deletes_an_interview(tmp_path):
    import asyncio

    async def chunks() -> AsyncIterator[bytes]:
        yield b"video"

    store = RecordingStore(tmp_path)
    key = store.relative_path(7, 14, 1, "video/webm")
    assert key == "7/14/q1.webm"
    assert asyncio.run(store.save(key, chunks())) == 5
    assert store.exists(key)
    store.delete_interview(7, 14)
    assert not store.exists(key)


def test_s3_store_signs_only_one_object_with_declared_type_and_size(s3_client):
    with Stubber(s3_client):
        store = S3RecordingStore(s3_client, "private-videos")
        key = store.relative_path(7, 14, 1, "video/mp4")
        assert store.owns_key(key, 7, 14, 1)
        assert not store.owns_key(key, 7, 14, 10)
        assert not store.owns_key(key, 8, 14, 1)
        assert not store.owns_key(key, 7, 15, 1)
        assert not store.owns_key("recordings/7/14/q1-../another.mp4", 7, 14, 1)

        signed = urlsplit(store.upload_url(key, "video/mp4", 5, 900))
        assert signed.path == f"/storage/v1/s3/private-videos/{key}"
        options = parse_qs(signed.query)
        assert options["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
        assert options["X-Amz-Expires"] == ["900"]
        assert options["X-Amz-SignedHeaders"] == ["content-length;content-type;host"]
        assert "fake-secret" not in signed.query

        played = urlsplit(store.playback_url(key, 3600))
        assert played.path == signed.path
        assert parse_qs(played.query)["X-Amz-Expires"] == ["3600"]
