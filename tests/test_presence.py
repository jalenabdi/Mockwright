import pytest
from sqlalchemy import select

from backend.app.models import PresenceReport


VOICE_DELIVERY = {
    "raw_transcript": "Um, we shipped.",
    "speaking_seconds": 2,
    "answer_seconds": 10,
}
VISION = {
    "version": 1,
    "sampled_seconds": 30,
    "face_visible_ratio": 0.95,
    "eye_contact_ratio": 0.75,
    "slouch_ratio": None,
    "head_movement_events": 3,
    "baseline_ok": True,
    "moments": [{"t": 3.5, "kind": "look_away", "duration": 2}],
}


def _vision_url(interview, question_id=None):
    question_id = question_id or interview["current_question"]["id"]
    return f"/interviews/{interview['id']}/questions/{question_id}/presence"


def _answer(client, headers, interview, **changes):
    return client.post(
        f"/interviews/{interview['id']}/answers",
        headers=headers,
        json={
            "question_id": interview["current_question"]["id"],
            "answer_text": "We shipped.",
            "delivery": VOICE_DELIVERY,
            **changes,
        },
    )


@pytest.mark.parametrize(
    "invalid",
    [
        {"other": 1},
        {"raw_transcript": "x" * 20001},
        {"speaking_seconds": -0.1},
        {"speaking_seconds": 600.1},
        {"answer_seconds": -0.1},
        {"answer_seconds": 600.1},
    ],
)
def test_invalid_answer_delivery_is_rejected(client, auth_headers, start_interview, invalid):
    interview = start_interview()
    response = _answer(client, auth_headers, interview, delivery={**VOICE_DELIVERY, **invalid})
    assert response.status_code == 422


def test_delivery_is_saved_per_turn_and_replaces_an_existing_entry(
    client, auth_headers, start_interview, question_generator, session_factory
):
    interview = start_interview()
    question_id = interview["current_question"]["id"]
    question_generator.follow_ups = ["How did it go?"]
    main = _answer(client, auth_headers, interview)
    assert main.status_code == 201, main.text
    follow_up_id = main.json()["follow_up"]["id"]

    # Seed an earlier metric for the same follow-up. Answer submissions still reject duplicate answers.
    with session_factory.begin() as db:
        report = db.scalar(select(PresenceReport).filter_by(interview_question_id=question_id))
        assert report is not None
        assert report.delivery == {"turns": [
            {"follow_up_id": None, "words": 2, "seconds": 2, "seconds_source": "speech", "fillers": {"um": 1}},
        ]}
        report.delivery = {"turns": [*report.delivery["turns"], {
            "follow_up_id": follow_up_id, "words": 0, "seconds": 1, "seconds_source": "timer", "fillers": {},
        }]}

    follow_up = _answer(
        client, auth_headers, interview, follow_up_id=follow_up_id,
        answer_text="It went well.",
        delivery={"raw_transcript": "Uh, it went well.", "speaking_seconds": None, "answer_seconds": 3},
    )
    assert follow_up.status_code == 201, follow_up.text
    with session_factory() as db:
        report = db.scalar(select(PresenceReport).filter_by(interview_question_id=question_id))
        assert report.delivery == {"turns": [
            {"follow_up_id": None, "words": 2, "seconds": 2, "seconds_source": "speech", "fillers": {"um": 1}},
            {"follow_up_id": follow_up_id, "words": 3, "seconds": 3, "seconds_source": "timer", "fillers": {"uh": 1}},
        ]}


def test_vision_is_owner_and_question_scoped(client, auth_headers, other_auth_headers, start_interview):
    interview = start_interview()
    other = start_interview()
    url = _vision_url(interview)
    assert client.put(url, json=VISION).status_code == 401
    assert client.put(url, json=VISION, headers=other_auth_headers).status_code == 404
    assert client.put(_vision_url(interview, other["current_question"]["id"]),
                      json=VISION, headers=auth_headers).status_code == 404
    assert client.put(url.replace(f"/{interview['id']}/", "/999999/", 1),
                      json=VISION, headers=auth_headers).status_code == 404


@pytest.mark.parametrize(
    "invalid",
    [
        {"unknown": True},
        {"version": 2},
        {"sampled_seconds": 3600.1},
        {"face_visible_ratio": -0.01},
        {"eye_contact_ratio": 1.01},
        {"slouch_ratio": -0.01},
        {"head_movement_events": 501},
        {"moments": VISION["moments"] * 6},
        {"moments": [{**VISION["moments"][0], "extra": True}]},
        {"moments": [{**VISION["moments"][0], "t": 3600.1}]},
        {"moments": [{**VISION["moments"][0], "duration": 600.1}]},
        {"moments": [{**VISION["moments"][0], "kind": "other"}]},
    ],
)
def test_invalid_vision_is_rejected(client, auth_headers, start_interview, invalid):
    response = client.put(
        _vision_url(start_interview()), json={**VISION, **invalid}, headers=auth_headers,
    )
    assert response.status_code == 422


def test_vision_upsert_keeps_delivery(client, auth_headers, start_interview, session_factory):
    interview = start_interview()
    url = _vision_url(interview)
    original = client.put(url, json=VISION, headers=auth_headers)
    assert original.status_code == 200
    assert original.json() == VISION
    assert _answer(client, auth_headers, interview).status_code == 201

    updated = {**VISION, "eye_contact_ratio": None, "baseline_ok": False, "moments": []}
    replaced = client.put(url, json=updated, headers=auth_headers)
    assert replaced.status_code == 200
    assert replaced.json() == updated
    with session_factory() as db:
        report = db.scalars(select(PresenceReport)).one()
        assert report.vision == updated
        assert report.delivery["turns"][0]["fillers"] == {"um": 1}
