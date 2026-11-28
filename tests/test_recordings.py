"""Answer videos: upload, playback, ownership, limits, and deleting interviews."""
import re
from urllib.parse import parse_qs, urlsplit

import pytest

from backend.app.main import app
from backend.app.services.recording_store import RecordingStore, S3RecordingStore, get_recording_store

VIDEO = b"\x1a\x45\xdf\xa3" + b"fake webm bytes" * 100
BUCKET = "private-videos"


@pytest.fixture
def store(client, tmp_path):
    recording_store = RecordingStore(tmp_path / "recordings", max_bytes=10_000)
    app.dependency_overrides[get_recording_store] = lambda: recording_store
    return recording_store


@pytest.fixture
def object_store(client, s3_stub):
    s3, stub = s3_stub
    app.dependency_overrides[get_recording_store] = lambda: S3RecordingStore(s3, BUCKET)
    return stub


def _url(interview, question_id=None):
    question_id = question_id or interview["current_question"]["id"]
    return f"/interviews/{interview['id']}/questions/{question_id}/recording"


def _upload(client, url, headers, body=VIDEO, content_type="video/webm;codecs=vp9,opus", **params):
    return client.put(url, content=body, headers={**headers, "Content-Type": content_type}, params=params)


def _start_upload(client, url, headers, *, mime_type="video/webm;codecs=vp9,opus", size_bytes=len(VIDEO)):
    return client.post(
        f"{url}/uploads", headers=headers, json={"mime_type": mime_type, "size_bytes": size_bytes}
    )


def test_start_upload_uses_server_mode_locally(client, auth_headers, start_interview, store):
    url = _url(start_interview())
    response = _start_upload(client, url, auth_headers)
    assert response.status_code == 200
    assert response.json() == {"mode": "server"}


def test_start_upload_signs_a_new_question_key(client, auth_headers, start_interview, object_store):
    interview = start_interview()
    url = _url(interview)
    response = _start_upload(client, url, auth_headers, size_bytes=60 * 1024 * 1024)
    assert response.status_code == 200
    upload = response.json()
    assert upload["mode"] == "direct"
    assert upload["method"] == "PUT"
    assert upload["headers"] == {"Content-Type": "video/webm"}
    assert upload["expires_in"] == 900
    key = upload["object_key"]
    assert re.fullmatch(rf"recordings/\d+/{interview['id']}/q1-[a-f0-9-]{{36}}\.webm", key)
    assert urlsplit(upload["url"]).path == f"/storage/v1/s3/{BUCKET}/{key}"
    assert _start_upload(client, url, auth_headers).json()["object_key"] != key


@pytest.mark.parametrize(("mime_type", "size_bytes", "status_code"), [
    ("text/plain", 5, 415),
    ("video/webm", 0, 422),
    ("video/webm", 60 * 1024 * 1024 + 1, 413),
])
def test_start_upload_rejects_invalid_videos(
    client, auth_headers, start_interview, object_store, mime_type, size_bytes, status_code
):
    url = _url(start_interview())
    assert _start_upload(client, url, auth_headers, mime_type=mime_type, size_bytes=size_bytes).status_code == status_code


def test_start_upload_hides_other_users_questions(client, auth_headers, other_auth_headers, start_interview, object_store):
    url = _url(start_interview())
    assert _start_upload(client, url, other_auth_headers).status_code == 404


def _upload_key(client, url, headers):
    response = _start_upload(client, url, headers)
    assert response.status_code == 200, response.text
    return response.json()["object_key"]


def _complete(client, url, headers, key):
    return client.post(
        f"{url}/uploads/complete", headers=headers, json={"object_key": key, "duration_seconds": 42.5}
    )


def _head(stub, key, *, mime_type="video/webm", size_bytes=len(VIDEO)):
    stub.add_response(
        "head_object", {"ContentLength": size_bytes, "ContentType": mime_type}, {"Bucket": BUCKET, "Key": key}
    )


def test_complete_upload_checks_owner_and_question_before_touching_s3(
    client, auth_headers, other_auth_headers, start_interview, answer_current, object_store
):
    interview = start_interview()
    first = _url(interview)
    key = _upload_key(client, first, auth_headers)
    interview, _ = answer_current(interview)
    second = _url(interview)
    assert _complete(client, first, other_auth_headers, key).status_code == 404
    assert _complete(client, second, auth_headers, key).status_code == 404
    other_key = _upload_key(client, _url(start_interview(headers=other_auth_headers)), other_auth_headers)
    assert _complete(client, first, auth_headers, other_key).status_code == 404


@pytest.mark.parametrize(("mime_type", "size_bytes", "status_code"), [
    ("text/plain", 5, 415),
    ("video/webm", 0, 422),
    ("video/webm", 60 * 1024 * 1024 + 1, 413),
])
def test_complete_upload_validates_object_metadata(
    client, auth_headers, start_interview, object_store, mime_type, size_bytes, status_code
):
    url = _url(start_interview())
    key = _upload_key(client, url, auth_headers)
    _head(object_store, key, mime_type=mime_type, size_bytes=size_bytes)
    assert _complete(client, url, auth_headers, key).status_code == status_code


def test_complete_upload_replaces_old_object_and_can_be_retried(client, auth_headers, start_interview, object_store):
    interview = start_interview()
    url = _url(interview)
    old_key = _upload_key(client, url, auth_headers)
    _head(object_store, old_key)
    assert _complete(client, url, auth_headers, old_key).status_code == 200

    new_key = _upload_key(client, url, auth_headers)
    _head(object_store, new_key, size_bytes=100)
    object_store.add_response("delete_object", {}, {"Bucket": BUCKET, "Key": old_key})
    completed = _complete(client, url, auth_headers, new_key)
    assert completed.status_code == 200, completed.text
    assert completed.json() == {
        "question_id": interview["current_question"]["id"],
        "mime_type": "video/webm",
        "size_bytes": 100,
        "duration_seconds": 42.5,
    }

    _head(object_store, new_key, size_bytes=100)
    assert _complete(client, url, auth_headers, new_key).json() == completed.json()

    _head(object_store, new_key, size_bytes=100)
    assert urlsplit(client.get(f"{url}/url", headers=auth_headers).json()["url"]).path.endswith(f"/{new_key}")


def test_local_playback_url_uses_the_existing_blob_fetch(client, auth_headers, start_interview, store):
    url = _url(start_interview())
    assert _upload(client, url, auth_headers).status_code == 200
    response = client.get(f"{url}/url", headers=auth_headers)
    assert response.json() == {"url": None, "mime_type": "video/webm", "expires_in": 0}


def test_s3_playback_url_is_owner_only_and_expires_in_an_hour(
    client, auth_headers, other_auth_headers, start_interview, object_store
):
    url = _url(start_interview())
    key = _upload_key(client, url, auth_headers)
    _head(object_store, key)
    assert _complete(client, url, auth_headers, key).status_code == 200
    assert client.get(f"{url}/url", headers=other_auth_headers).status_code == 404

    _head(object_store, key)
    response = client.get(f"{url}/url", headers=auth_headers)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    playback = response.json()
    assert playback["mime_type"] == "video/webm"
    assert playback["expires_in"] == 3600
    signed = urlsplit(playback["url"])
    assert signed.path == f"/storage/v1/s3/{BUCKET}/{key}"
    assert parse_qs(signed.query)["X-Amz-Expires"] == ["3600"]

    _head(object_store, key)
    redirect = client.get(url, headers=auth_headers, follow_redirects=False)
    assert redirect.status_code == 307
    assert urlsplit(redirect.headers["Location"]).path == signed.path


def _assert_unavailable(response):
    assert response.status_code == 404
    assert response.json() == {"detail": "This video is no longer available."}


def test_missing_local_file_has_a_specific_404(client, auth_headers, start_interview, store):
    url = _url(start_interview())
    assert _upload(client, url, auth_headers).status_code == 200
    next(store.root.rglob("*.webm")).unlink()
    _assert_unavailable(client.get(url, headers=auth_headers))
    _assert_unavailable(client.get(f"{url}/url", headers=auth_headers))


def test_missing_s3_object_has_a_specific_404(client, auth_headers, start_interview, object_store):
    url = _url(start_interview())
    key = _upload_key(client, url, auth_headers)
    _head(object_store, key)
    assert _complete(client, url, auth_headers, key).status_code == 200

    for endpoint in (url, f"{url}/url"):
        object_store.add_client_error(
            "head_object", service_error_code="404", http_status_code=404, expected_params={"Bucket": BUCKET, "Key": key}
        )
        _assert_unavailable(client.get(endpoint, headers=auth_headers))


def test_legacy_local_recording_is_unavailable_after_switching_to_s3(
    client, auth_headers, start_interview, store, s3_stub
):
    url = _url(start_interview())
    assert _upload(client, url, auth_headers).status_code == 200
    s3, _ = s3_stub
    app.dependency_overrides[get_recording_store] = lambda: S3RecordingStore(s3, BUCKET)
    _assert_unavailable(client.get(f"{url}/url", headers=auth_headers))


def test_delete_interview_removes_s3_objects_and_logs_failures(
    client, auth_headers, start_interview, object_store, caplog
):
    interview = start_interview()
    url = _url(interview)
    saved_key = _upload_key(client, url, auth_headers)
    pending_key = _upload_key(client, url, auth_headers)
    _head(object_store, saved_key)
    assert _complete(client, url, auth_headers, saved_key).status_code == 200

    prefix = saved_key.rsplit("/", 1)[0] + "/"
    object_store.add_response(
        "list_objects_v2",
        {"Contents": [{"Key": saved_key}, {"Key": pending_key}]},
        {"Bucket": BUCKET, "Prefix": prefix},
    )
    object_store.add_client_error(
        "delete_object", service_error_code="AccessDenied", service_message="private provider detail",
        http_status_code=403, expected_params={"Bucket": BUCKET, "Key": saved_key},
    )
    object_store.add_response("delete_object", {}, {"Bucket": BUCKET, "Key": pending_key})

    assert client.delete(f"/interviews/{interview['id']}", headers=auth_headers).status_code == 204
    assert client.get(url, headers=auth_headers).status_code == 404
    assert f"Could not delete a recording for interview {interview['id']}" in caplog.text
    assert "private provider detail" not in caplog.text


def test_upload_then_play_back(client, auth_headers, start_interview, store):
    interview = start_interview()
    url = _url(interview)

    response = _upload(client, url, auth_headers, duration_seconds=42.5)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "question_id": interview["current_question"]["id"],
        "mime_type": "video/webm",
        "size_bytes": len(VIDEO),
        "duration_seconds": 42.5,
    }

    played = client.get(url, headers=auth_headers)
    assert played.status_code == 200
    assert played.content == VIDEO
    assert played.headers["content-type"] == "video/webm"

    files = list((store.root).rglob("*.webm"))
    assert [f.name for f in files] == ["q1.webm"]


def test_detail_marks_questions_with_a_recording(client, auth_headers, start_interview, answer_current, store):
    interview = start_interview()
    first_url = _url(interview)
    interview, _ = answer_current(interview)
    _upload(client, first_url, auth_headers)

    detail = client.get(f"/interviews/{interview['id']}", headers=auth_headers).json()
    assert [q["has_recording"] for q in detail["questions"]] == [True, False]


def test_upload_again_replaces_the_video(client, auth_headers, start_interview, store):
    interview = start_interview()
    url = _url(interview)
    _upload(client, url, auth_headers)
    _upload(client, url, auth_headers, body=b"second take", content_type="video/mp4")

    played = client.get(url, headers=auth_headers)
    assert played.content == b"second take"
    assert played.headers["content-type"] == "video/mp4"
    assert [f.name for f in store.root.rglob("q1.*")] == ["q1.mp4"]


def test_rejects_non_video_uploads(client, auth_headers, start_interview, store):
    interview = start_interview()
    response = _upload(client, _url(interview), auth_headers, content_type="text/plain")
    assert response.status_code == 415


def test_rejects_empty_and_oversized_uploads(client, auth_headers, start_interview, store):
    interview = start_interview()
    url = _url(interview)
    _upload(client, url, auth_headers)

    assert _upload(client, url, auth_headers, body=b"").status_code == 422
    assert _upload(client, url, auth_headers, body=b"x" * 20_000).status_code == 413

    # The earlier good video is still there, and no partial files are left behind.
    assert client.get(url, headers=auth_headers).content == VIDEO
    assert [f.name for f in store.root.rglob("*") if f.is_file()] == ["q1.webm"]


def test_question_must_belong_to_the_interview(client, auth_headers, start_interview, store):
    first = start_interview()
    second = start_interview()
    url = _url(first, question_id=second["current_question"]["id"])
    assert _upload(client, url, auth_headers).status_code == 404


def test_missing_recording_is_404(client, auth_headers, start_interview, store):
    interview = start_interview()
    assert client.get(_url(interview), headers=auth_headers).status_code == 404


def test_other_users_cannot_upload_or_watch(client, auth_headers, other_auth_headers, start_interview, store):
    interview = start_interview()
    url = _url(interview)
    _upload(client, url, auth_headers)

    assert _upload(client, url, other_auth_headers).status_code == 404
    assert client.get(url, headers=other_auth_headers).status_code == 404
    assert client.get(url).status_code == 401


def test_delete_interview_removes_everything(
    client, auth_headers, start_interview, answer_current, store
):
    interview = start_interview()
    url = _url(interview)
    interview, _ = answer_current(interview)
    _upload(client, url, auth_headers)
    kept = start_interview()

    response = client.delete(f"/interviews/{interview['id']}", headers=auth_headers)
    assert response.status_code == 204

    assert client.get(f"/interviews/{interview['id']}", headers=auth_headers).status_code == 404
    assert [i["id"] for i in client.get("/interviews", headers=auth_headers).json()] == [kept["id"]]
    assert list(store.root.rglob("*.webm")) == []


def test_delete_interview_removes_its_feedback(client, auth_headers, start_interview, answer_current, store):
    from backend.app.services.gemini_feedback import get_feedback_generator
    from backend.app.schemas.feedback import FeedbackReport

    class FixedFeedback:
        def generate(self, context, turns):
            return FeedbackReport(
                relevance_score=10, star_structure_score=10, specificity_score=10,
                individual_contribution_score=10, communication_score=10, total_score=50,
                strengths=["Clear"], improvements=["More numbers"], next_step="Practise STAR.",
            )

    app.dependency_overrides[get_feedback_generator] = lambda: FixedFeedback()
    interview = start_interview()
    for _ in range(5):
        interview, _ = answer_current(interview)
    assert client.post(f"/interviews/{interview['id']}/feedback", headers=auth_headers).status_code == 201

    assert client.delete(f"/interviews/{interview['id']}", headers=auth_headers).status_code == 204
    assert client.get(f"/interviews/{interview['id']}/feedback", headers=auth_headers).status_code == 404


def test_cannot_delete_someone_elses_interview(client, auth_headers, other_auth_headers, start_interview, store):
    interview = start_interview()
    assert client.delete(f"/interviews/{interview['id']}", headers=other_auth_headers).status_code == 404
    assert client.get(f"/interviews/{interview['id']}", headers=auth_headers).status_code == 200
