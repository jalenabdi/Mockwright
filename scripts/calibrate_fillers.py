"""Generate filler-word norms from natural conversational speech."""

import json
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from statistics import quantiles
from typing import Any, Iterator

from datasets.download.download_manager import DownloadManager

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.app.services.delivery import measure_turn  # noqa: E402

DATASET = "TheAgenticDataCompany/open-yap-1k"
REVISION = "cae5c0617b2e225422076599ef99516b73c637e3"
LICENSE = "CC-BY-4.0"
SHARDS = ("shard-00000.tar", "shard-00001.tar")
MIN_WORDS = 60


def _dataset_urls() -> list[str]:
    base = f"https://huggingface.co/datasets/{DATASET}/resolve/{REVISION}"
    return [f"{base}/{shard}" for shard in SHARDS]


def _records(archives: list[str]) -> Iterator[dict[str, Any]]:
    for archive in archives:
        with tarfile.open(archive) as tar:
            for member in tar:
                if not member.isfile() or not member.name.endswith(".json"):
                    continue
                file = tar.extractfile(member)
                if file is None:
                    continue
                yield json.load(file)


def _timed_turns(record: dict[str, Any]) -> list[tuple[str, str]]:
    timed_words: list[tuple[float, float, str, str]] = []
    for speaker, transcript in record["transcripts"].items():
        timed_words.extend(
            (word["start"], word["end"], speaker, word["word"])
            for word in transcript["words"]
            if word["word"].strip()
        )
    timed_words.sort(key=lambda word: (word[0], word[1], word[2]))

    turns: list[tuple[str, str]] = []
    speaker: str | None = None
    words: list[str] = []
    for _, _, word_speaker, word in timed_words:
        if word_speaker != speaker:
            if speaker is not None:
                turns.append((speaker, " ".join(words)))
            speaker = word_speaker
            words = []
        words.append(word)
    if speaker is not None:
        turns.append((speaker, " ".join(words)))
    return turns


def _samples(turns: list[tuple[str, str]]) -> list[str]:
    """Merge only adjacent turns by one speaker until a sample reaches 60 words."""
    samples: list[str] = []
    pending_speaker: str | None = None
    pending_turns: list[str] = []
    pending_words = 0
    for speaker, turn in turns:
        if speaker != pending_speaker:
            pending_speaker = speaker
            pending_turns = []
            pending_words = 0
        pending_turns.append(turn)
        pending_words += measure_turn(None, turn, None, 0)["words"]
        if pending_words >= MIN_WORDS:
            samples.append(" ".join(pending_turns))
            pending_turns = []
            pending_words = 0
    return samples


def _write_norms(sample_size: int, p75: float, p95: float) -> None:
    date = datetime.now(UTC).date().isoformat()
    destination = ROOT / "backend" / "app" / "services" / "filler_norms.py"
    destination.write_text(
        f'''"""Filler norms generated from {DATASET}.

Dataset revision: {REVISION}
Licence: {LICENSE}
Sample size: {sample_size} timed speaker-turn samples of at least {MIN_WORDS} words
Generated: {date}
"""

TYPICAL_MAX_PER_100_WORDS = {p75:.6f}
HIGH_MIN_PER_100_WORDS = {p95:.6f}
MIN_WORDS_FOR_LEVEL = {MIN_WORDS}
''',
        encoding="utf-8",
    )


def main() -> None:
    archives = DownloadManager().download(_dataset_urls())
    rates: list[float] = []
    for record in _records(archives):
        for sample in _samples(_timed_turns(record)):
            turn = measure_turn(None, sample, None, 0)
            rates.append(sum(turn["fillers"].values()) * 100 / turn["words"])

    percentiles = quantiles(rates, n=100, method="inclusive")
    values = {
        "p50": percentiles[49],
        "p75": percentiles[74],
        "p90": percentiles[89],
        "p95": percentiles[94],
    }
    print(f"dataset: {DATASET}@{REVISION}")
    print(f"licence: {LICENSE}")
    print(f"samples: {len(rates)}")
    print(
        "fillers per 100 words: "
        + ", ".join(f"{name}={value:.6f}" for name, value in values.items())
    )
    _write_norms(len(rates), values["p75"], values["p95"])


if __name__ == "__main__":
    main()
