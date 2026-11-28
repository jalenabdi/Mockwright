"""Calculate delivery metrics from a single voice turn or a whole question."""

import re
from collections import Counter
from collections.abc import Sequence
from typing import Literal, TypedDict

SecondsSource = Literal["speech", "timer"]


class DeliveryTurn(TypedDict):
    follow_up_id: int | None
    words: int
    seconds: float
    seconds_source: SecondsSource
    fillers: dict[str, int]


class DeliverySummary(TypedDict):
    words: int
    seconds: float
    wpm: float
    seconds_source: SecondsSource
    filler_total: int
    filler_per_minute: float
    fillers: dict[str, int]
    top_filler: str | None


_DISFLUENCY = r"\b(?:um|uh|erm|hmm|mhm|mm-hmm)\b"
_DISFLUENCIES = re.compile(
    rf"(?:(?P<before>[,;:])\s*+|(?<!\s)\s++)?{_DISFLUENCY}(?:,?\s*{_DISFLUENCY})*"
    r"(?P<after>[,;:])?\s*(?P<stop>[.!?]+)?\s*",
    re.IGNORECASE,
)
_LIST_CONTINUATION = re.compile(r"[^.!?;:]*,")
_FILLERS = {
    term: re.compile(r"\b" + r"\s+".join(term.split()) + r"\b", re.IGNORECASE)
    for term in ("um", "uh", "you know", "kind of", "sort of", "basically", "actually")
}
_SENTENCE_SO = re.compile(r"""(?:^|[.!?])\s*["'“‘(]*so\b""", re.IGNORECASE)
_LIKE = re.compile(
    r"\b(?:would|i|we|they|you|looks?|feels?|seems?|sounds?|something|just)\s+like\b"
    r"|\b(?P<filler>like)\b(?!\s+to\b)",
    re.IGNORECASE,
)
_WORD = re.compile(r"[^\W_]+(?:['’-][^\W_]+)*")


def strip_disfluencies(text: str) -> str:
    """Remove hesitation tokens and tidy only the text around each removal."""
    pieces: list[str] = []
    end = 0
    capitalize_next = False
    for match in _DISFLUENCIES.finditer(text):
        prefix = text[end:match.start()]
        if prefix:
            pieces.append(prefix[:1].upper() + prefix[1:] if capitalize_next else prefix)
        at_sentence_start = (
            not pieces or (not prefix and capitalize_next) or text[match.start() - 1] in ".!?"
        )
        stop = match["stop"]
        end = match.end()
        next_match = _DISFLUENCIES.search(text, end)
        if not at_sentence_start:
            before, after = match["before"], match["after"]
            if stop:
                pieces.append(stop)
            elif before in (";", ":"):
                pieces.append(before)
            elif after in (";", ":"):
                pieces.append(after)
            elif "," in (before, after) and _LIST_CONTINUATION.match(
                text, end, next_match.start() if next_match else len(text)
            ):
                # A later comma in the same phrase signals a list separator.
                pieces.append(",")
        next_char = text[end:end + 1]
        if pieces and next_char and next_char not in ",;:.!?" and (not next_match or next_match.start() != end):
            pieces.append(" ")
        capitalize_next = at_sentence_start or bool(stop)
    tail = text[end:]
    pieces.append(tail[:1].upper() + tail[1:] if capitalize_next else tail)
    return "".join(pieces)


def measure_turn(
    follow_up_id: int | None,
    raw_transcript: str,
    speaking_seconds: float | None,
    answer_seconds: float,
) -> DeliveryTurn:
    fillers = {term: len(pattern.findall(raw_transcript)) for term, pattern in _FILLERS.items()}
    fillers["so"] = len(_SENTENCE_SO.findall(raw_transcript))
    fillers["like"] = sum(match["filler"] is not None for match in _LIKE.finditer(raw_transcript))
    seconds = answer_seconds
    source: SecondsSource = "timer"
    if speaking_seconds is not None and speaking_seconds > 0:
        seconds, source = speaking_seconds, "speech"
    return {
        "follow_up_id": follow_up_id,
        "words": len(_WORD.findall(strip_disfluencies(raw_transcript))),
        "seconds": seconds,
        "seconds_source": source,
        "fillers": {term: count for term, count in fillers.items() if count},
    }


def aggregate_delivery(turns: Sequence[DeliveryTurn]) -> DeliverySummary | None:
    if not turns:
        return None
    words = sum(turn["words"] for turn in turns)
    seconds = sum(turn["seconds"] for turn in turns)
    # Preserve the measured duration while bounding rates from tiny samples.
    rate_seconds = max(seconds, 1.0)
    fillers: Counter[str] = Counter()
    for turn in turns:
        fillers.update(turn["fillers"])
    filler_total = fillers.total()
    return {
        "words": words,
        "seconds": seconds,
        "wpm": words * 60 / rate_seconds if seconds else 0,
        "seconds_source": "speech" if all(turn["seconds_source"] == "speech" for turn in turns) else "timer",
        "filler_total": filler_total,
        "filler_per_minute": filler_total * 60 / rate_seconds if seconds else 0,
        "fillers": dict(fillers),
        "top_filler": min(fillers, key=lambda term: (-fillers[term], term)) if fillers else None,
    }
