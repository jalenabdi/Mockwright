import pytest

from backend.app.services.delivery import aggregate_delivery, measure_turn, strip_disfluencies


@pytest.mark.parametrize(
    ("sentence", "fillers"),
    [
        ("Um, we used a forum.", {"um": 1}),
        ("Uh, I did it.", {"uh": 1}),
        ("I, YOU KNOW, led it.", {"you know": 1}),
        ("It was kind of tricky.", {"kind of": 1}),
        ("It sort of worked.", {"sort of": 1}),
        ("It was basically done.", {"basically": 1}),
        ("Actually, it worked.", {"actually": 1}),
        ("So it worked! So, we shipped. Did it last? So far, yes. It was so good.", {"so": 3}),
        ("It was, like, huge.", {"like": 1}),
        (
            "I would like tea. I like tea. We like it. They like tea. You like tea. "
            "Like to help. It looks like rain. Look like rain. Feels like rain. "
            "Feel like rain. Seems like rain. Seem like rain. Sounds like rain. "
            "Sound like rain. Something like that. Just like that. She likes tea. "
            "He liked tea. A likeness.",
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
