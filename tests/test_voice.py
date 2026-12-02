import asyncio
import json
import logging
from contextlib import asynccontextmanager

import pytest
from starlette.websockets import WebSocketDisconnect

from backend.app.main import app
from backend.app.services.deepgram import SpeechServiceError, SpeechUnavailableError, get_speech_service


class FakeTranscriptionStream:
    def __init__(self):
        self.audio: list[bytes] = []
        self.finished = False
        self._queue: asyncio.Queue | None = None

    async def start(self):
        self._queue = asyncio.Queue()

    async def send_audio(self, chunk: bytes) -> None:
        assert self._queue is not None
        self.audio.append(chunk)
        await self._queue.put({"type": "transcript", "text": f"heard {len(self.audio)}", "is_final": False})

    async def finish(self) -> None:
        assert self._queue is not None
        self.finished = True
        await self._queue.put({"type": "transcript", "text": "I led the launch.", "is_final": True})
        await self._queue.put(None)

    async def events(self):
        assert self._queue is not None
        while (event := await self._queue.get()) is not None:
            yield event


class FakeSpeechService:
    def __init__(self, error: Exception | None = None):
        self.stream = FakeTranscriptionStream()
        self.spoken: list[str] = []
        self.error = error

    @asynccontextmanager
    async def transcription(self):
        if self.error:
            raise self.error
        await self.stream.start()
        yield self.stream

    async def open_speech(self, text: str):
        if self.error:
            raise self.error
        self.spoken.append(text)

        async def chunks():
            for chunk in (b"ID3-", b"fake-", b"mp3"):  # arrives in pieces, like Deepgram's stream
                yield chunk

        return chunks()


@pytest.fixture
def speech(client):
    service = FakeSpeechService()
    app.dependency_overrides[get_speech_service] = lambda: service
    return service


def _token(headers):
    return headers["Authorization"].removeprefix("Bearer ")


def test_voice_relays_audio_up_and_transcripts_down(client, auth_headers, start_interview, speech):
    interview = start_interview()

    with client.websocket_connect(f"/interviews/{interview['id']}/voice") as ws:
        ws.send_json({"token": _token(auth_headers)})
        assert ws.receive_json() == {"type": "ready"}

        ws.send_bytes(b"\x00\x01" * 160)
        assert ws.receive_json() == {"type": "transcript", "text": "heard 1", "is_final": False}

        ws.send_json({"type": "stop"})
        assert ws.receive_json() == {"type": "transcript", "text": "I led the launch.", "is_final": True}
        assert ws.receive_json() == {"type": "closed"}

    assert speech.stream.audio == [b"\x00\x01" * 160]
    assert speech.stream.finished


def test_voice_rejects_a_bad_token(client, start_interview, speech):
    interview = start_interview()
    with client.websocket_connect(f"/interviews/{interview['id']}/voice") as ws:
        ws.send_json({"token": "not-a-jwt"})
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    assert closed.value.code == 4401


def test_voice_hides_other_users_interviews(client, other_auth_headers, start_interview, speech):
    interview = start_interview()
    with client.websocket_connect(f"/interviews/{interview['id']}/voice") as ws:
        ws.send_json({"token": _token(other_auth_headers)})
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    assert closed.value.code == 4404


def test_voice_reports_when_deepgram_is_not_configured(client, auth_headers, start_interview):
    app.dependency_overrides[get_speech_service] = lambda: FakeSpeechService(
        error=SpeechUnavailableError("no key")
    )
    interview = start_interview()
    with client.websocket_connect(f"/interviews/{interview['id']}/voice") as ws:
        ws.send_json({"token": _token(auth_headers)})
        message = ws.receive_json()
        assert message["type"] == "error"
        assert message["code"] == "voice_unavailable"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


def test_question_speech_returns_mp3_for_my_question(client, auth_headers, start_interview, speech):
    interview = start_interview()
    question = interview["current_question"]

    response = client.post(
        f"/interviews/{interview['id']}/questions/{question['id']}/speech", headers=auth_headers
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"ID3-fake-mp3"
    assert speech.spoken == [question["question_text"]]


def test_question_speech_is_owner_scoped(client, other_auth_headers, auth_headers, start_interview, speech):
    interview = start_interview()
    question_id = interview["current_question"]["id"]
    mine = start_interview(target_role="Other role")

    assert client.post(
        f"/interviews/{interview['id']}/questions/{question_id}/speech", headers=other_auth_headers
    ).status_code == 404
    # A real question id under the wrong interview is also a 404.
    assert client.post(
        f"/interviews/{mine['id']}/questions/{question_id}/speech", headers=auth_headers
    ).status_code == 404


@pytest.mark.parametrize(
    ("error", "expected"), [(SpeechUnavailableError("no key"), 503), (SpeechServiceError("boom"), 502)]
)
def test_question_speech_failures_are_controlled(client, auth_headers, start_interview, error, expected):
    app.dependency_overrides[get_speech_service] = lambda: FakeSpeechService(error=error)
    interview = start_interview()
    response = client.post(
        f"/interviews/{interview['id']}/questions/{interview['current_question']['id']}/speech",
        headers=auth_headers,
    )
    assert response.status_code == expected


def test_deepgram_messages_become_simple_events():
    from backend.app.services.deepgram import to_event

    results = {
        "type": "Results",
        "is_final": True,
        "start": 1,
        "duration": 2.5,
        "channel": {"alternatives": [{
            "transcript": " Um, I owned, uh, the rollout. ",
            "words": [
                {"word": "um", "punctuated_word": "Um,", "start": 1.0, "end": 1.2},
                {"word": "i", "start": 1.3, "end": 1.4},
                {"word": "owned", "punctuated_word": "owned,", "start": 1.5, "end": 1.8},
            ],
        }]},
    }
    final = to_event(results)
    assert final == {
        "type": "transcript", "text": "I owned the rollout.",
        "raw": "Um, I owned, uh, the rollout.", "is_final": True, "start": 1.0, "duration": 2.5,
        "words": [["Um,", 1.0, 1.2], ["i", 1.3, 1.4], ["owned,", 1.5, 1.8]],
    }
    assert type(final["start"]) is float
    assert to_event({**results, "is_final": False}) == {
        "type": "transcript", "text": "I owned the rollout.",
        "raw": "Um, I owned, uh, the rollout.", "is_final": False,
    }
    assert to_event({**results, "channel": {"alternatives": [{"transcript": ""}]}}) is None
    assert to_event({"type": "SpeechStarted"}) == {"type": "speech_started"}
    assert to_event({"type": "UtteranceEnd"}) == {"type": "utterance_end"}
    assert to_event({"type": "Metadata"}) is None


@pytest.mark.parametrize(
    ("clean", "with_fillers"),
    [
        ("I owned the rollout.", "Um, I owned, uh, the rollout."),
        ("I planned, tested, and shipped.", "I planned, um, tested, and shipped."),
        ("I led it.", "Um, I led it."),
        ("I led it.", "I led it, um."),
        ("I led it. We shipped.", "I led it, uh. We shipped."),
        ("I led it.", "Uh, um, I led it."),
        ("I agreed.", "Mm-hmm, I agreed."),
        ("We had one goal: ship on time.", "We had one goal: um, ship on time."),
        ("We planned; then we shipped.", "We planned, uh; then we shipped."),
        ("Did it work? It did.", "Did it work, um? Uh, it did."),
    ],
)
def test_voice_answer_saves_identical_bytes_with_or_without_fillers(
    client, auth_headers, start_interview, answer_current, clean, with_fillers,
):
    from backend.app.services.deepgram import to_event

    saved = []
    for transcript in (clean, with_fillers):
        event = to_event({
            "type": "Results", "is_final": True, "start": 0, "duration": 2,
            "channel": {"alternatives": [{"transcript": transcript}]},
        })
        interview, _ = answer_current(start_interview(), event["text"])
        detail = client.get(f"/interviews/{interview['id']}", headers=auth_headers).json()
        saved.append(detail["questions"][0]["answer_text"].encode("utf-8"))

    assert saved == [clean.encode("utf-8")] * 2


def test_deepgram_connection_keeps_transcripts_out_of_logs(monkeypatch, caplog):
    from backend.app.services import deepgram

    private_text = "Um, private interview transcript."

    class Connection:
        async def __aiter__(self):
            yield json.dumps({
                "type": "Results", "is_final": True,
                "channel": {"alternatives": [{"transcript": private_text}]},
            })
            yield json.dumps({"type": "Error", "description": private_text})

        async def close(self):
            pass

    async def connect(*args, logger=None, **kwargs):
        connection_logger = logger or logging.getLogger("websockets.client")
        for level in (logging.DEBUG, logging.INFO, logging.WARNING, logging.ERROR, logging.CRITICAL):
            connection_logger.log(level, "Received frame: %s", private_text)
        return Connection()

    async def relay():
        service = deepgram.DeepgramSpeechService("test-key", "nova-3", "aura-2")
        async with service.transcription() as stream:
            return [event async for event in stream.events()]

    monkeypatch.setattr(deepgram, "connect", connect)
    with caplog.at_level(logging.DEBUG):
        events = asyncio.run(relay())

    assert events[0]["raw"] == private_text
    assert private_text not in caplog.text


class SilentAfterStopStream(FakeTranscriptionStream):
    """A Deepgram stream that never closes after CloseStream."""

    async def finish(self) -> None:
        self.finished = True


def test_voice_session_ends_even_if_deepgram_never_closes(client, auth_headers, start_interview, speech, monkeypatch):
    from backend.app.routers import voice

    monkeypatch.setattr(voice, "FINISH_TIMEOUT_SECONDS", 0.2)
    speech.stream = SilentAfterStopStream()
    interview = start_interview()

    with client.websocket_connect(f"/interviews/{interview['id']}/voice") as ws:
        ws.send_json({"token": _token(auth_headers)})
        assert ws.receive_json() == {"type": "ready"}
        ws.send_json({"type": "stop"})
        assert ws.receive_json() == {"type": "closed"}


def test_follow_up_speech_streams_the_follow_up(client, auth_headers, start_interview, answer_current, question_generator, speech):
    interview = start_interview()
    question_generator.follow_ups = ["Got it. What did you measure?"]
    _, body = answer_current(interview)

    response = client.post(
        f"/interviews/{interview['id']}/follow-ups/{body['follow_up']['id']}/speech", headers=auth_headers
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"ID3-fake-mp3"
    assert speech.spoken == ["Got it. What did you measure?"]


def test_follow_up_speech_is_owner_scoped(
    client, auth_headers, other_auth_headers, start_interview, answer_current, question_generator, speech
):
    interview = start_interview()
    question_generator.follow_ups = ["Why?"]
    _, body = answer_current(interview)
    mine = start_interview(target_role="Other role")
    url = "/interviews/{}/follow-ups/{}/speech"

    assert client.post(url.format(interview["id"], body["follow_up"]["id"]), headers=other_auth_headers).status_code == 404
    assert client.post(url.format(mine["id"], body["follow_up"]["id"]), headers=auth_headers).status_code == 404
