"""Find a feedback quote in an answer's timed words."""

from .delivery import strip_disfluencies


def _tokens(text: str) -> list[str]:
    words = ("".join(char for char in word if char.isalnum()) for word in text.lower().split())
    return [word for word in words if word]


def resolve_start_seconds(quote: str, timeline: dict | None) -> float | None:
    if timeline is None:
        return None
    quote_tokens = _tokens(quote)
    if not quote_tokens:
        return None

    words = []
    starts = []
    for text, start, _ in timeline["words"]:
        for token in _tokens(strip_disfluencies(text)):
            words.append(token)
            starts.append(start)

    size = len(quote_tokens)
    for index in range(len(words) - size + 1):
        if words[index:index + size] == quote_tokens:
            return round(timeline["video_offset_seconds"] + starts[index], 1)
    return None
