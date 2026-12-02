import pytest

from backend.app.services.delivery import aggregate_delivery, measure_turn, strip_disfluencies


@pytest.mark.parametrize(
    ("sentence", "fillers"),
    [
        ("Um, we used a forum.", {"um": 1}),
        ("Uh, I did it.", {"uh": 1}),
        ("Erm, I did it.", {"erm": 1}),
        ("You know, we shipped it. It worked, you know.", {"you know": 2}),
        ("It was late; you know, everyone was tired. Still: you know, we stayed.", {"you know": 2}),
        ("You know, honestly, this was hard.", {"you know": 1}),
        ("You know the answer. Do you know? Did you know it? I think you know.", {}),
        ("You know, as I do, the answer.", {}),
        ("It was, like, huge.", {"like": 1}),
        ("It was — like — huge. It was - like - difficult.", {"like": 2}),
        ("Like, this was difficult.", {"like": 1}),
        ("Like, but don't share, the post.", {}),
        (
            "I would like tea. I like tea. We like it. They like tea. You like tea. "
            "Like to help. It looks like rain. Look like rain. Feels like rain. "
            "Feel like rain. Seems like rain. Seem like rain. Sounds like rain. "
            "Sound like rain. Something like that. Just like that. She likes tea. "
            "He liked tea. A likeness. A tool like this works.",
            {},
        ),
        (
            "So it worked. Actually, it worked. It was basically done. "
            "It was kind of tricky. It sort of worked.",
            {},
        ),
    ],
)
def test_filler_counts(sentence, fillers):
    assert measure_turn(None, sentence, 1, 2)["fillers"] == fillers


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("Um, I led, uh, the rollout, erm.", "I led the rollout."),
        ("Hmm, mhm, mm-hmm, we shipped! Um, then we tracked adoption.", "We shipped! Then we tracked adoption."),
        ("The forum shipped.", "The forum shipped."),
        ("I  shipped, and it worked.", "I  shipped, and it worked."),
        ("Um, uh.", ""),
        ("We shipped. Um.", "We shipped."),
        ("Um. Uh. We shipped.", "We shipped."),
        ("We shipped, um. Uh, then we tested.", "We shipped. Then we tested."),
    ],
)
def test_strip_disfluencies(raw, clean):
    assert strip_disfluencies(raw) == clean


@pytest.mark.parametrize(
    ("speaking", "timer", "seconds", "source", "wpm"),
    [(2, 4, 2, "speech", 90), (None, 4, 4, "timer", 45), (0, 4, 4, "timer", 45), (0, 0, 0, "timer", 0)],
)
def test_delivery_uses_speech_time_when_available(speaking, timer, seconds, source, wpm):
    turn = measure_turn(7, "Um, I shipped it.", speaking, timer)
    assert turn == {
        "follow_up_id": 7, "words": 3, "seconds": seconds,
        "seconds_source": source, "fillers": {"um": 1},
    }
    report = aggregate_delivery([turn])
    assert report["wpm"] == wpm
    assert report["filler_per_minute"] == (wpm / 3)


def test_subsecond_duration_uses_a_one_second_floor_for_rates():
    turn = measure_turn(None, "Um, I shipped it.", 5e-324, 5)
    report = aggregate_delivery([turn])

    assert report["seconds"] == 5e-324
    assert report["wpm"] == 180
    assert report["filler_per_minute"] == 60


def test_aggregate_filters_fillers_from_old_stored_turns():
    report = aggregate_delivery(
        [
            {
                "follow_up_id": None,
                "words": 100,
                "seconds": 60,
                "seconds_source": "speech",
                "fillers": {
                    "um": 2,
                    "like": 1,
                    "you know": 1,
                    "so": 4,
                    "actually": 3,
                    "basically": 2,
                    "kind of": 2,
                    "sort of": 1,
                },
            }
        ]
    )

    assert report["filler_total"] == 4
    assert report["filler_per_100_words"] == 4
    assert report["fillers"] == {"um": 2, "like": 1, "you know": 1}
    assert report["top_filler"] == "um"


@pytest.mark.parametrize(
    ("words", "fillers", "expected"),
    [
        (59, 20, None),
        (60, 0, "typical"),
        (100, 2, "typical"),
        (100, 3, "above_typical"),
        (100, 4, "high"),
    ],
)
def test_filler_level_boundaries(monkeypatch, words, fillers, expected):
    monkeypatch.setattr("backend.app.services.delivery.TYPICAL_MAX_PER_100_WORDS", 2)
    monkeypatch.setattr("backend.app.services.delivery.HIGH_MIN_PER_100_WORDS", 4)
    report = aggregate_delivery(
        [
            {
                "follow_up_id": None,
                "words": words,
                "seconds": 60,
                "seconds_source": "speech",
                "fillers": {"um": fillers},
            }
        ]
    )

    assert report["filler_level"] == expected
    assert report["filler_typical_max_per_100_words"] == 2
    assert report["filler_high_min_per_100_words"] == 4
