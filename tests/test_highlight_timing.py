import pytest

from backend.app.services.highlight_timing import resolve_start_seconds


@pytest.mark.parametrize(
    ("quote", "words", "expected"),
    [
        ("We shipped", [["We", 0.43, 0.51], ["shipped", 0.52, 0.96]], 2.8),
        ("WE shipped.", [["we", 1.23, 1.3], ["shipped!", 1.4, 1.7]], 3.5),
        ("We shipped", [["we", 0.43, 0.51], ["Um,", 0.55, 0.6], ["shipped", 0.7, 1]], 2.8),
        ("We shipped", [["Mm-hmm.", 0, 0.2], ["we", 0.43, 0.51], ["shipped", 0.52, 0.96]], 2.8),
        ("We shipped", [["we", 0.43, 0.51], ["shipped", 0.52, 0.96], ["we", 4, 4.1], ["shipped", 4.2, 4.9]], 2.8),
        ("We shipped", [["we", 0.43, 0.51], ["nearly", 0.52, 0.7], ["shipped", 0.71, 0.96]], None),
        ("...", [["we", 0.43, 0.51]], None),
    ],
)
def test_resolve_start_seconds(quote, words, expected):
    assert resolve_start_seconds(quote, {"video_offset_seconds": 2.32, "words": words}) == expected


def test_resolve_start_seconds_without_a_timeline():
    assert resolve_start_seconds("We shipped", None) is None
