import pytest
from sqlalchemy import select

from backend.app.models import PresenceReport


VOICE_DELIVERY = {
    "raw_transcript": "Um, we shipped.",
    "speaking_seconds": 2,
    "answer_seconds": 10,
}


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
