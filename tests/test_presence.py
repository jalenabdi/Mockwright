import pytest
from sqlalchemy import select

from backend.app.models import Answer, FollowUp, PresenceReport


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
        {"speaking_seconds": True},
        {"speaking_seconds": "2"},
        {"answer_seconds": -0.1},
        {"answer_seconds": 600.1},
        {"answer_seconds": "10"},
    ],
)
def test_invalid_answer_delivery_is_rejected(client, auth_headers, start_interview, invalid):
    interview = start_interview()
    response = _answer(client, auth_headers, interview, delivery={**VOICE_DELIVERY, **invalid})
    assert response.status_code == 422


@pytest.mark.parametrize(
    "invalid",
    [
        {"video_offset_seconds": -0.1},
        {"video_offset_seconds": 1800.1},
        {"video_offset_seconds": "1"},
        {"words": [["word", 0, 1]] * 3001},
        {"words": [["x" * 65, 0, 1]]},
        {"words": [["word", -0.1, 1]]},
        {"words": [["word", 0, 900.1]]},
        {"words": [["word", "0", 1]]},
        {"words": [["word", 0, True]]},
        {"words": [["word", 0]]},
    ],
)
def test_invalid_answer_timeline_is_rejected(client, auth_headers, start_interview, invalid):
    response = _answer(
        client, auth_headers, start_interview(),
        delivery={**VOICE_DELIVERY, "timeline": {"video_offset_seconds": 0, "words": [], **invalid}},
    )
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"][:3] == ["body", "delivery", "timeline"]


def test_timelines_are_stored_on_the_main_and_follow_up_answers(
    client, auth_headers, start_interview, question_generator, session_factory,
):
    interview = start_interview()
    question_generator.follow_ups = ["How did it go?"]
    main_timeline = {"video_offset_seconds": 2.5, "words": [["We", 0, 0.3], ["shipped.", 0.3, 1]]}
    follow_up_timeline = {"video_offset_seconds": 45, "words": [["Well.", 0, 0.5]]}
    main = _answer(client, auth_headers, interview, delivery={**VOICE_DELIVERY, "timeline": main_timeline})
    assert main.status_code == 201, main.text
    follow_up_id = main.json()["follow_up"]["id"]
    follow_up = _answer(
        client, auth_headers, interview, follow_up_id=follow_up_id, answer_text="Well.",
        delivery={**VOICE_DELIVERY, "timeline": follow_up_timeline},
    )
    assert follow_up.status_code == 201, follow_up.text
    assert "timeline" not in main.text
    assert "timeline" not in follow_up.text
    with session_factory() as db:
        assert db.get(Answer, main.json()["answer"]["id"]).timeline == main_timeline
        assert db.get(FollowUp, follow_up_id).timeline == follow_up_timeline


def test_answer_validation_response_redacts_the_raw_transcript(client, auth_headers, start_interview):
    interview = start_interview()
    transcript = "Um, a private interview transcript."
    response = _answer(
        client, auth_headers, interview,
        delivery={"raw_transcript": transcript, "speaking_seconds": 2},
    )
    assert response.status_code == 422
    assert transcript not in response.text
    error, = response.json()["detail"]
    assert error["loc"] == ["body", "delivery", "answer_seconds"]
    assert error["type"] == "missing"
    assert "input" not in error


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


def test_vision_upload_route_is_removed(client, auth_headers, start_interview):
    interview = start_interview()
    question_id = interview["current_question"]["id"]
    url = f"/interviews/{interview['id']}/questions/{question_id}/presence"
    assert client.put(url, json=VISION, headers=auth_headers).status_code == 404


def test_interview_detail_aggregates_only_voice_turns(
    client, auth_headers, start_interview, question_generator, session_factory,
):
    interview = start_interview()
    url = f"/interviews/{interview['id']}"
    assert client.get(url, headers=auth_headers).json()["questions"][0]["presence"] is None

    question_generator.follow_ups = ["What changed?", "How did you know?"]
    main = _answer(client, auth_headers, interview)
    assert main.status_code == 201
    first = _answer(
        client, auth_headers, interview, follow_up_id=main.json()["follow_up"]["id"],
        answer_text="We saved time.",
        delivery={"raw_transcript": "Um, uh, we saved time.", "speaking_seconds": 0, "answer_seconds": 3},
    )
    assert first.status_code == 201
    second = _answer(
        client, auth_headers, interview, follow_up_id=first.json()["follow_up"]["id"],
        answer_text="Builds were faster.", delivery=None,
    )
    assert second.status_code == 201
    question_id = interview["current_question"]["id"]
    next_question_id = second.json()["next_question"]["id"]
    with session_factory.begin() as db:
        report = db.scalar(select(PresenceReport).filter_by(interview_question_id=question_id))
        assert report is not None
        report.vision = VISION
        db.add(PresenceReport(interview_question_id=next_question_id, vision=VISION))

    questions = client.get(url, headers=auth_headers).json()["questions"]
    assert questions[0]["presence"] == {
        "delivery": {
            "words": 5, "seconds": 5, "wpm": 60, "seconds_source": "timer",
            "filler_total": 3, "filler_per_minute": 36, "filler_per_100_words": 60,
            "filler_level": None, "filler_typical_max_per_100_words": 5.201587,
            "filler_high_min_per_100_words": 14.357143, "fillers": {"um": 2, "uh": 1},
            "top_filler": "um",
        },
    }
    assert questions[1]["presence"] == {"delivery": None}


def test_history_delete_cascades_to_presence_reports(client, auth_headers, start_interview, session_factory):
    deleted = start_interview()
    kept = start_interview()
    for interview in (deleted, kept):
        assert _answer(client, auth_headers, interview).status_code == 201

    assert client.delete(f"/interviews/{deleted['id']}", headers=auth_headers).status_code == 204
    with session_factory() as db:
        assert db.scalars(select(PresenceReport.interview_question_id)).all() == [
            kept["current_question"]["id"],
        ]
